import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { serviceDb } from '@/lib/supabase/service';
import { scanForLeaksV2 } from '@/lib/moderation/contactCheck';
import { CLUB_COPY } from '@/lib/content/copy';
import {
  EMOTE_MAX_BYTES,
  EMOTE_MAX_PER_CLUB,
  EMOTE_NAME_RE,
  EMOTE_SIZE_PX,
  getApprovedEmotes,
  getClubEmotes,
} from '@/lib/live/emotes';
import { hasEffectiveSubscription } from '@/lib/live/access';
import { imageSize } from '@/lib/uploads/imageSize';

const BUCKET = 'club-emotes';

const EXT_BY_FORMAT = { png: 'png', gif: 'gif', jpeg: 'jpg', webp: 'webp' } as const;

/**
 * Club emotes (Phase 3, item 3.3).
 *
 * GET  /api/clubs/emotes?hostId=  the club's approved emotes for
 *      the room, plus the caller's standing with the club
 *      (member, level, canUse). With &manage=1 and hostId = the
 *      caller, every non-rejected row of her own club, so the
 *      settings surface can show review states.
 * POST /api/clubs/emotes (multipart: name, file)  a Companion
 *      uploads an emote. Name is scanned; the image must be a
 *      square 128 by 128 file under 60 KB, checked from its own
 *      bytes on the server. The row starts 'pending' and only an
 *      admin approval makes it usable.
 * DELETE /api/clubs/emotes?id=  the owner removes her emote and
 *      its stored file.
 */
export async function GET(req: NextRequest) {
  try {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }
    const hostId = req.nextUrl.searchParams.get('hostId');
    if (!hostId) {
      return NextResponse.json({ error: 'hostId required' }, { status: 400 });
    }
    const manage =
      req.nextUrl.searchParams.get('manage') === '1' && hostId === user.id;

    const service = serviceDb();
    const [{ data: club }, emotes, member, fanRow, modRow] = await Promise.all([
      service
        .from('profiles')
        .select('club_name, club_badge_color')
        .eq('id', hostId)
        .maybeSingle(),
      manage ? getClubEmotes(service, hostId) : getApprovedEmotes(service, hostId),
      hasEffectiveSubscription(service, user.id, hostId),
      service
        .from('fan_points')
        .select('level')
        .eq('host_id', hostId)
        .eq('user_id', user.id)
        .maybeSingle(),
      service
        .from('live_moderators')
        .select('id')
        .eq('host_id', hostId)
        .eq('user_id', user.id)
        .maybeSingle(),
    ]);
    const level =
      (fanRow.data?.level as number | undefined) ?? 1;
    const isHost = user.id === hostId;
    const isModerator = !!modRow.data;
    return NextResponse.json({
      club: {
        name: (club?.club_name as string | null) ?? null,
        badgeColor: (club?.club_badge_color as string | null) ?? null,
      },
      emotes,
      viewer: {
        isHost,
        isMember: member,
        level,
        // Matches the chat send gate: staff (host, moderators)
        // always see emote images; members see them from level 3.
        canUse: isHost || isModerator || (member && level >= 3),
      },
    });
  } catch (e) {
    console.error('[clubs/emotes GET]', e);
    return NextResponse.json({ error: 'Could not load emotes' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }
    const { data: profile } = await supabase
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .maybeSingle();
    if (profile?.role !== 'model') {
      return NextResponse.json(
        { error: 'Only companions have club emotes' },
        { status: 403 }
      );
    }

    const form = await req.formData().catch(() => null);
    const name = String(form?.get('name') ?? '').trim().toLowerCase();
    const file = form?.get('file');
    if (!EMOTE_NAME_RE.test(name) || !scanForLeaksV2(name).clean) {
      return NextResponse.json({ error: CLUB_COPY.emoteBadName }, { status: 400 });
    }
    if (!(file instanceof File)) {
      return NextResponse.json({ error: CLUB_COPY.emoteBadImage }, { status: 400 });
    }
    if (file.size === 0 || file.size > EMOTE_MAX_BYTES) {
      return NextResponse.json({ error: CLUB_COPY.emoteBadImage }, { status: 400 });
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const size = imageSize(bytes);
    if (
      !size ||
      size.width !== EMOTE_SIZE_PX ||
      size.height !== EMOTE_SIZE_PX
    ) {
      return NextResponse.json({ error: CLUB_COPY.emoteBadImage }, { status: 400 });
    }

    const service = serviceDb();
    const existing = await getClubEmotes(service, user.id);
    if (existing.some((e) => e.name.toLowerCase() === name)) {
      return NextResponse.json(
        { error: 'You already have an emote with that name' },
        { status: 409 }
      );
    }
    if (existing.length >= EMOTE_MAX_PER_CLUB) {
      return NextResponse.json({ error: CLUB_COPY.emoteLimit }, { status: 400 });
    }

    const path = `${user.id}/${name}.${EXT_BY_FORMAT[size.format]}`;
    const { error: upErr } = await service.storage
      .from(BUCKET)
      .upload(path, bytes, {
        contentType: file.type || `image/${size.format}`,
        upsert: true,
      });
    if (upErr) throw upErr;
    const { data: pub } = service.storage.from(BUCKET).getPublicUrl(path);

    const { data: row, error: insErr } = await service
      .from('club_emotes')
      .insert({
        host_id: user.id,
        name,
        image_url: pub.publicUrl,
        storage_path: path,
        status: 'pending',
      })
      .select('id, host_id, name, image_url, status, created_at')
      .single();
    if (insErr) throw insErr;

    return NextResponse.json({
      emote: {
        id: row.id,
        hostId: row.host_id,
        name: row.name,
        imageUrl: row.image_url,
        status: row.status,
        createdAt: row.created_at,
      },
    });
  } catch (e) {
    console.error('[clubs/emotes POST]', e);
    return NextResponse.json({ error: 'Could not add that emote' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }
    const id = req.nextUrl.searchParams.get('id');
    if (!id) {
      return NextResponse.json({ error: 'id required' }, { status: 400 });
    }
    const service = serviceDb();
    const { data: row } = await service
      .from('club_emotes')
      .select('id, host_id, storage_path')
      .eq('id', id)
      .maybeSingle();
    if (!row || row.host_id !== user.id) {
      return NextResponse.json({ error: 'Emote not found' }, { status: 404 });
    }
    await service.from('club_emotes').delete().eq('id', id);
    await service.storage
      .from(BUCKET)
      .remove([row.storage_path as string])
      .catch(() => {});
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error('[clubs/emotes DELETE]', e);
    return NextResponse.json({ error: 'Could not remove that emote' }, { status: 500 });
  }
}
