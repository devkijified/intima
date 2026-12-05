import { NextRequest, NextResponse } from 'next/server';
import { createClient as createServiceClient } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/server';
import { AccessToken } from 'livekit-server-sdk';
import { deleteRoom, publishToRoom, roomNameFor } from '@/lib/live/server';

async function requireAdmin() {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  const { data: profile } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .single();
  return profile?.role === 'admin' || profile?.role === 'super_admin' ? user : null;
}

function service() {
  return createServiceClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

type Svc = ReturnType<typeof service>;

interface SessionRow {
  id: string;
  provider_id: string;
  status: string;
  livekit_room: string | null;
  [key: string]: unknown;
}

/**
 * End a live session the way the host's own end route does:
 * the row flips to ended, the room hears the 'system' ended
 * packet, and the LiveKit room is deleted so every viewer
 * lands on the ended screen at once. A bare status flip (the
 * old admin behaviour) left rooms technically joinable and
 * viewers staring at a frozen stage.
 */
async function endSessionTeardown(
  svc: Svc,
  session: SessionRow,
  reason: string
): Promise<void> {
  await svc
    .from('live_sessions')
    .update({
      status: 'ended',
      ended_at: new Date().toISOString(),
      ended_reason: reason,
    })
    .eq('id', session.id);
  const roomName = roomNameFor(session);
  try {
    await publishToRoom(roomName, 'system', { topic: 'system', type: 'ended' });
  } catch (e) {
    console.error('[admin/live] ended packet failed', e);
  }
  try {
    await deleteRoom(roomName);
  } catch (e) {
    // The room may already be empty or gone; the session row
    // is the record that matters and it is already flipped.
    console.error('[admin/live] deleteRoom failed', e);
  }
}

/**
 * GET /api/admin/live: the admin live monitor plus the stream
 * list it grew from. Streams of every status (live, scheduled,
 * suspended, ended) with their host's name, username, avatar
 * and live-ban standing; live rows also carry their safety
 * hold state and open report count. Active private shows ride
 * along as metadata only (who, minutes, coins): never media,
 * never message content.
 *
 * The writes go through the service client on purpose:
 * live_sessions RLS only lets a stream's own host update it, so
 * the admin page's old browser-side writes silently changed
 * nothing for anyone else's stream. Every admin write lands
 * here instead, behind the role check above.
 */
export async function GET() {
  const admin = await requireAdmin();
  if (!admin) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

  const svc = service();
  const { data, error } = await svc
    .from('live_sessions')
    .select('id, provider_id, title, price_ngn, viewer_count, status, featured, started_at, scheduled_for, ended_at, safety_hold, livekit_room')
    .order('started_at', { ascending: false })
    .limit(100);
  if (error) {
    return NextResponse.json({ error: 'Could not load the streams. Please try again.' }, { status: 500 });
  }

  const list = (data ?? []) as Record<string, unknown>[];
  if (list.length > 0) {
    const { data: profs } = await svc
      .from('profiles')
      .select('id, display_name, username, avatar_url, live_banned')
      .in('id', list.map((s) => s.provider_id as string));
    const byId = new Map((profs ?? []).map((p) => [p.id, p]));
    for (const s of list) {
      const p = byId.get(s.provider_id as string);
      s.provider_name = p?.display_name ?? 'Unknown';
      s.provider_username = p?.username ?? null;
      s.provider_avatar = p?.avatar_url ?? null;
      s.live_banned = p?.live_banned === true;
    }

    // Open reports per live session: the count the monitor
    // triages by, labelled as such on the page.
    const liveIds = list
      .filter((s) => s.status === 'live')
      .map((s) => s.id as string);
    if (liveIds.length > 0) {
      const { data: reps } = await svc
        .from('live_reports')
        .select('session_id')
        .eq('status', 'open')
        .in('session_id', liveIds);
      const counts = new Map<string, number>();
      for (const r of reps ?? []) {
        const sid = (r as { session_id: string }).session_id;
        counts.set(sid, (counts.get(sid) ?? 0) + 1);
      }
      for (const s of list) {
        s.open_reports = counts.get(s.id as string) ?? 0;
      }
    }
  }

  // Private shows in progress, metadata only.
  const { data: showRows } = await svc
    .from('private_shows')
    .select('id, host_id, client_id, rate_coins, minutes_billed, coins_charged, started_at')
    .eq('status', 'active')
    .order('started_at', { ascending: false })
    .limit(50);
  const shows = (showRows ?? []) as Record<string, unknown>[];
  if (shows.length > 0) {
    const ids = [
      ...new Set([
        ...shows.map((s) => s.host_id as string),
        ...shows.map((s) => s.client_id as string),
      ]),
    ];
    const { data: profs } = await svc
      .from('profiles')
      .select('id, display_name, username')
      .in('id', ids);
    const byId = new Map((profs ?? []).map((p) => [p.id, p]));
    for (const s of shows) {
      s.host_name = byId.get(s.host_id as string)?.display_name ?? 'Unknown';
      s.client_name = byId.get(s.client_id as string)?.display_name ?? 'Unknown';
    }
  }

  // Participant limit warning (Phase 2, item 2.7d): the limit
  // is a platform_settings value (migration 113 seeds it as a
  // placeholder until the real LiveKit plan limit is checked
  // against it, see docs/live-load-test.md). A live room at 80
  // percent or more of it is flagged, so the monitor warns
  // before the ceiling does.
  let participantLimit: number | null = null;
  const { data: limitRow } = await svc
    .from('platform_settings')
    .select('value')
    .eq('key', 'live_participant_limit')
    .maybeSingle();
  const rawLimit = (limitRow as { value?: unknown } | null)?.value;
  const parsedLimit =
    typeof rawLimit === 'number' ? rawLimit : Number(rawLimit);
  if (Number.isFinite(parsedLimit) && parsedLimit > 0) {
    participantLimit = Math.floor(parsedLimit);
  }
  for (const s of list) {
    s.participant_limit = participantLimit;
    s.near_limit =
      participantLimit !== null &&
      s.status === 'live' &&
      Number(s.viewer_count ?? 0) >= participantLimit * 0.8;
  }

  return NextResponse.json({ streams: list, privateShows: shows, participantLimit });
}

type PatchAction = 'suspend' | 'restore' | 'feature' | 'unfeature';

const PATCHES: Record<PatchAction, Record<string, unknown>> = {
  suspend: { status: 'suspended' },
  restore: { status: 'live', ended_at: null },
  feature: { featured: true },
  unfeature: { featured: false },
};

const AUDIT_LABEL: Record<string, string> = {
  end: 'stream_ended',
  suspend: 'stream_suspended',
  restore: 'stream_restored',
  feature: 'stream_featured',
  unfeature: 'stream_unfeatured',
  resume: 'stream_hold_resumed',
  ban_live: 'companion_live_banned',
  unban_live: 'companion_live_unbanned',
};

/**
 * POST /api/admin/live
 * Body: { id, action } where id is a live session id.
 *
 * Standing actions: end, suspend, restore, feature, unfeature.
 * Trust actions (the monitor):
 * - resume: clear a safety hold and tell the room, so the
 *   cover lifts on every screen at once.
 * - watch: mint a hidden admin viewer token (identity
 *   admin-<callerId>, name 'Admin', hidden grant) for the
 *   monitor's silent inline player. The admin never appears
 *   in the room's audience.
 * - ban_live / unban_live: set profiles.live_banned on the
 *   session's companion (migration 101), enforced at live
 *   start, at the scheduled go-live flip, and on the token
 *   route's host path. Banning also ends her live session
 *   on the spot, with the full end teardown.
 */
export async function POST(req: NextRequest) {
  const admin = await requireAdmin();
  if (!admin) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

  const body = (await req.json().catch(() => ({}))) as { id?: string; action?: string };
  if (!body.id || !body.action) {
    return NextResponse.json({ error: 'That action is not available for a stream.' }, { status: 400 });
  }

  const svc = service();
  const audit = async (targetType: string, targetId: string) => {
    await svc.from('admin_audit_logs').insert({
      admin_id: admin.id,
      action: AUDIT_LABEL[body.action as string] ?? body.action,
      target_type: targetType,
      target_id: targetId,
      details: { stream_action: body.action },
    });
  };

  // Simple status and feature patches (the original actions).
  if (body.action in PATCHES) {
    const patch = { ...PATCHES[body.action as PatchAction] };
    const { data: updated, error } = await svc
      .from('live_sessions')
      .update(patch)
      .eq('id', body.id)
      .select('id')
      .maybeSingle();
    if (error || !updated) {
      return NextResponse.json({ error: 'That change did not save. Please try again.' }, { status: 500 });
    }
    await audit('live_session', body.id);
    return NextResponse.json({ ok: true });
  }

  if (
    body.action !== 'end' &&
    body.action !== 'resume' &&
    body.action !== 'watch' &&
    body.action !== 'ban_live' &&
    body.action !== 'unban_live'
  ) {
    return NextResponse.json({ error: 'That action is not available for a stream.' }, { status: 400 });
  }

  const { data: session } = await svc
    .from('live_sessions')
    .select('id, provider_id, status, livekit_room')
    .eq('id', body.id)
    .maybeSingle();
  if (!session) {
    return NextResponse.json({ error: 'Stream not found' }, { status: 404 });
  }
  const row = session as SessionRow;

  if (body.action === 'end') {
    if (row.status === 'live') {
      await endSessionTeardown(svc, row, 'admin');
    } else if (row.status !== 'ended') {
      await svc
        .from('live_sessions')
        .update({ status: 'ended', ended_at: new Date().toISOString(), ended_reason: 'admin' })
        .eq('id', row.id);
    }
    await audit('live_session', row.id);
    return NextResponse.json({ ok: true });
  }

  if (body.action === 'resume') {
    const { error } = await svc
      .from('live_sessions')
      .update({ safety_hold: false })
      .eq('id', row.id);
    if (error) {
      return NextResponse.json({ error: 'That change did not save. Please try again.' }, { status: 500 });
    }
    if (row.status === 'live') {
      try {
        await publishToRoom(roomNameFor(row), 'system', {
          topic: 'system',
          type: 'safetyresume',
        });
      } catch (e) {
        // The row is cleared either way; screens also pick the
        // lift up from the realtime session update.
        console.error('[admin/live] safetyresume packet failed', e);
      }
    }
    await audit('live_session', row.id);
    return NextResponse.json({ ok: true });
  }

  if (body.action === 'watch') {
    if (row.status !== 'live') {
      return NextResponse.json({ error: 'That stream is not live.' }, { status: 400 });
    }
    const at = new AccessToken(
      process.env.LIVEKIT_API_KEY!,
      process.env.LIVEKIT_API_SECRET!,
      { identity: `admin-${admin.id}`, name: 'Admin', ttl: '30m' }
    );
    at.addGrant({
      roomJoin: true,
      room: roomNameFor(row),
      canPublish: false,
      canSubscribe: true,
      canPublishData: false,
      // Hidden: the admin is not part of the room's audience
      // and never shows in its participant list.
      hidden: true,
    });
    return NextResponse.json({
      ok: true,
      token: await at.toJwt(),
      url: process.env.LIVEKIT_URL,
      hostId: row.provider_id,
    });
  }

  // ban_live / unban_live act on the session's companion.
  const banned = body.action === 'ban_live';
  const { error } = await svc
    .from('profiles')
    .update({ live_banned: banned })
    .eq('id', row.provider_id);
  if (error) {
    return NextResponse.json({ error: 'That change did not save. Please try again.' }, { status: 500 });
  }
  if (banned && row.status === 'live') {
    await endSessionTeardown(svc, row, 'admin');
  }
  await audit('profile', row.provider_id);
  return NextResponse.json({ ok: true });
}
