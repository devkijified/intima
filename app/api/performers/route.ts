import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createClient as createServiceClient } from '@supabase/supabase-js';
import { scanForLeaksV2 } from '@/lib/moderation/contactCheck';

/**
 * Co-performer consent records, Companion side (Standards
 * Phase 5).
 *
 * GET /api/performers?targetType=post&targetId=<id>: the records
 * she filed for one of her posts, vault items or stories, with
 * their review state. She sees state only: the documents and the
 * review notes stay with the review team.
 *
 * POST: file a record naming one performer on one of her items.
 * A member performer is named by her Intima username and is
 * covered by her own member Verification (no documents). Anyone
 * else is named in full, with her ID document and signed release
 * already uploaded to the private performer-docs bucket under
 * the Companion's own folder.
 *
 * DELETE { id }: withdraw one of her own pending records.
 *
 * A flagged item cannot publish until every record on it is
 * approved; the publish gates read content_performers_ready.
 */

const TARGET_TYPES = ['post', 'vault_item', 'story'] as const;
type TargetType = (typeof TARGET_TYPES)[number];

function service() {
  return createServiceClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

async function ownsTarget(
  svc: ReturnType<typeof service>,
  userId: string,
  targetType: TargetType,
  targetId: string
): Promise<boolean> {
  if (targetType === 'post') {
    const { data } = await svc
      .from('posts')
      .select('id')
      .eq('id', targetId)
      .eq('provider_id', userId)
      .maybeSingle();
    return !!data;
  }
  if (targetType === 'vault_item') {
    const { data } = await svc
      .from('vault_items')
      .select('id')
      .eq('id', targetId)
      .eq('owner_id', userId)
      .maybeSingle();
    return !!data;
  }
  const { data } = await svc
    .from('stories')
    .select('id')
    .eq('id', targetId)
    .eq('provider_id', userId)
    .maybeSingle();
  return !!data;
}

export async function GET(req: NextRequest) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

  const targetType = req.nextUrl.searchParams.get('targetType') as TargetType | null;
  const targetId = req.nextUrl.searchParams.get('targetId');
  const svc = service();
  let query = svc
    .from('content_performers')
    .select(
      'id, target_type, target_id, performer_user_id, performer_name, status, created_at'
    )
    .eq('owner_id', user.id)
    .order('created_at', { ascending: false })
    .limit(50);
  if (targetType && TARGET_TYPES.includes(targetType) && targetId) {
    query = query.eq('target_type', targetType).eq('target_id', targetId);
  }
  const { data } = await query;
  return NextResponse.json({ performers: data ?? [] });
}

export async function POST(req: NextRequest) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

  const body = await req.json().catch(() => null);
  if (!body) return NextResponse.json({ error: 'Invalid request' }, { status: 400 });
  const targetType = body.targetType as TargetType;
  const targetId = typeof body.targetId === 'string' ? body.targetId : '';
  if (!TARGET_TYPES.includes(targetType) || !targetId) {
    return NextResponse.json({ error: 'Pick the content first.' }, { status: 400 });
  }

  const svc = service();
  if (!(await ownsTarget(svc, user.id, targetType, targetId))) {
    return NextResponse.json({ error: 'That content is not yours.' }, { status: 403 });
  }

  const memberUsername =
    typeof body.performerUsername === 'string'
      ? body.performerUsername.trim().toLowerCase()
      : '';
  const performerName =
    typeof body.performerName === 'string' ? body.performerName.trim().slice(0, 120) : '';
  const idDocPath = typeof body.idDocPath === 'string' ? body.idDocPath : '';
  const releasePath = typeof body.releasePath === 'string' ? body.releasePath : '';

  let performerUserId: string | null = null;
  if (memberUsername) {
    const { data: member } = await svc
      .from('profiles')
      .select('id')
      .eq('username', memberUsername)
      .maybeSingle();
    if (!member) {
      return NextResponse.json(
        { error: 'We could not find that member. Check the username and try again.' },
        { status: 400 }
      );
    }
    performerUserId = member.id as string;
  } else {
    if (!performerName) {
      return NextResponse.json(
        { error: 'Add the full name of the person, or their Intima username.' },
        { status: 400 }
      );
    }
    const scan = scanForLeaksV2(performerName);
    if (!scan.clean) {
      return NextResponse.json(
        {
          error: 'That name cannot be used. Please remove any contact details and try again.',
          code: 'scan_blocked',
        },
        { status: 400 }
      );
    }
    // Documents must sit in her own folder of the private bucket.
    for (const p of [idDocPath, releasePath]) {
      if (p && !p.startsWith(`${user.id}/`)) {
        return NextResponse.json(
          { error: 'That document upload did not land. Please try again.' },
          { status: 400 }
        );
      }
    }
    if (!idDocPath || !releasePath) {
      return NextResponse.json(
        {
          error:
            'For someone who is not an Intima member, add both their ID and the signed release. Members are covered by their own Verification instead.',
        },
        { status: 400 }
      );
    }
  }

  const { data, error } = await svc
    .from('content_performers')
    .insert({
      owner_id: user.id,
      target_type: targetType,
      target_id: targetId,
      performer_user_id: performerUserId,
      performer_name: performerUserId ? null : performerName,
      id_doc_path: performerUserId ? null : idDocPath,
      release_path: performerUserId ? null : releasePath,
      status: 'pending',
    })
    .select('id, status')
    .single();
  if (error || !data) {
    console.error('performer insert failed', error?.message);
    return NextResponse.json(
      { error: 'That could not be saved. Please try again.' },
      { status: 500 }
    );
  }
  return NextResponse.json({ ok: true, performer: data });
}

export async function DELETE(req: NextRequest) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

  const body = await req.json().catch(() => null);
  const id = typeof body?.id === 'string' ? body.id : '';
  if (!id) return NextResponse.json({ error: 'Missing record' }, { status: 400 });

  const { error } = await service()
    .from('content_performers')
    .delete()
    .eq('id', id)
    .eq('owner_id', user.id)
    .eq('status', 'pending');
  if (error) {
    return NextResponse.json({ error: 'Could not remove that.' }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
