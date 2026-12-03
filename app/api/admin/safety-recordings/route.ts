import { NextRequest, NextResponse } from 'next/server';
import { createClient as createServiceClient } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/server';
import { REPLAY_BUCKET, SAFETY_BUCKET } from '@/lib/live/egress';

/**
 * /api/admin/safety-recordings
 * The admin door to the safety recordings (migration 105).
 * The live_safety_recordings table has no member policies at
 * all, so this route, gated to admins and reading through the
 * service role, is the only way the rows or their files are
 * ever seen. GET lists the newest 50 with the host's name and
 * the session's title, including each row's hold state
 * (migration 106). POST { id, action: 'play' } answers a
 * ten minute signed URL for a ready recording: from the
 * live-safety bucket, or from live-replays when the row shares
 * the opt-in replay's file. POST { id, action: 'hold' } holds
 * the recording out of the retention sweep under an open case;
 * POST { id, action: 'release' } lifts the hold, and the next
 * sweep then deletes the row if it is past its expiry, which
 * is the intended end of a resolved case. Nothing here is
 * reachable from any member surface.
 */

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

interface SafetyRow {
  id: string;
  session_id: string;
  host_id: string;
  storage_path: string | null;
  status: string;
  shared_with_replay: boolean;
  created_at: string;
  expires_at: string;
  hold: boolean;
  hold_reason: string | null;
  held_at: string | null;
}

const ROW_COLS =
  'id, session_id, host_id, storage_path, status, shared_with_replay, created_at, expires_at, hold, hold_reason, held_at';

function companionName(
  p: { display_name: string | null; username: string | null } | undefined,
  id: string
) {
  if (!p) return id.slice(0, 8);
  return p.display_name || (p.username ? `@${p.username}` : id.slice(0, 8));
}

export async function GET() {
  const admin = await requireAdmin();
  if (!admin) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }
  const svc = service();
  const { data } = await svc
    .from('live_safety_recordings')
    .select(ROW_COLS)
    .order('created_at', { ascending: false })
    .limit(50);
  const rows = (data ?? []) as SafetyRow[];

  const hostIds = [...new Set(rows.map((r) => r.host_id))];
  const sessionIds = [...new Set(rows.map((r) => r.session_id))];
  const hosts = new Map<string, { display_name: string | null; username: string | null }>();
  const titles = new Map<string, string | null>();
  if (hostIds.length > 0) {
    const { data: profiles } = await svc
      .from('profiles')
      .select('id, display_name, username')
      .in('id', hostIds);
    for (const p of (profiles ?? []) as {
      id: string;
      display_name: string | null;
      username: string | null;
    }[]) {
      hosts.set(p.id, p);
    }
  }
  if (sessionIds.length > 0) {
    const { data: sessions } = await svc
      .from('live_sessions')
      .select('id, title')
      .in('id', sessionIds);
    for (const s of (sessions ?? []) as { id: string; title: string | null }[]) {
      titles.set(s.id, s.title);
    }
  }

  return NextResponse.json({
    recordings: rows.map((r) => ({
      id: r.id,
      hostId: r.host_id,
      hostName: companionName(hosts.get(r.host_id), r.host_id),
      sessionId: r.session_id,
      sessionTitle: titles.get(r.session_id) ?? null,
      status: r.status,
      sharedWithReplay: r.shared_with_replay,
      createdAt: r.created_at,
      expiresAt: r.expires_at,
      hold: r.hold,
      holdReason: r.hold_reason,
      heldAt: r.held_at,
    })),
  });
}

export async function POST(req: NextRequest) {
  const admin = await requireAdmin();
  if (!admin) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }
  const body = await req.json().catch(() => ({}));
  const id = body.id as string | undefined;
  const action = body.action as string | undefined;
  if (!id || (action !== 'play' && action !== 'hold' && action !== 'release')) {
    return NextResponse.json(
      { error: 'id and a valid action required' },
      { status: 400 }
    );
  }

  const svc = service();
  const { data } = await svc
    .from('live_safety_recordings')
    .select(ROW_COLS)
    .eq('id', id)
    .maybeSingle();
  const row = data as SafetyRow | null;
  if (!row) {
    return NextResponse.json({ error: 'Recording not found' }, { status: 404 });
  }

  if (action === 'hold' || action === 'release') {
    const patch =
      action === 'hold'
        ? { hold: true, hold_reason: 'admin', held_at: new Date().toISOString() }
        : { hold: false, hold_reason: null, held_at: null };
    const { error } = await svc
      .from('live_safety_recordings')
      .update(patch)
      .eq('id', id);
    if (error) {
      console.error('[admin/safety-recordings] hold update failed', error);
      return NextResponse.json(
        { error: 'Could not update this recording' },
        { status: 500 }
      );
    }
    return NextResponse.json({ ok: true, hold: action === 'hold' });
  }

  if (row.status !== 'ready' || !row.storage_path) {
    return NextResponse.json(
      { error: 'This recording is not ready to watch.' },
      { status: 409 }
    );
  }

  const bucket = row.shared_with_replay ? REPLAY_BUCKET : SAFETY_BUCKET;
  const { data: signed, error } = await svc.storage
    .from(bucket)
    .createSignedUrl(row.storage_path, 600);
  if (error || !signed?.signedUrl) {
    console.error('[admin/safety-recordings] signed url failed', error);
    return NextResponse.json(
      { error: 'Could not open this recording' },
      { status: 500 }
    );
  }
  return NextResponse.json({ url: signed.signedUrl });
}
