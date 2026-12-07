import { NextRequest, NextResponse } from 'next/server';
import { withCronRun } from '@/lib/cron/runs';
import {
  createClient as createServiceClient,
  type SupabaseClient,
} from '@supabase/supabase-js';
import {
  SAFETY_BUCKET,
  finalizeSafetyRecording,
  type SafetyRecordingRow,
} from '@/lib/live/egress';

/**
 * /api/cron/safety-retention
 * The daily sweep behind the safety recordings (migration
 * 105): a pg_cron job posts here once a day and every
 * live_safety_recordings row past its expires_at (14 days from
 * the live) is removed. The file goes with the row only when
 * this recording owns it: a shared row points at the opt-in
 * replay's file in the live-replays bucket, and retention must
 * never pull a file from under a replay, so shared rows lose
 * only their row. The same guard is applied by hand for
 * unshared rows: if any live_replays row references the path,
 * the file stays.
 *
 * A row still marked 'recording' gets one finalize attempt
 * first (its session is long over, so the egress should have
 * settled; a ready row past expiry is then deleted like any
 * other). A row whose egress is somehow still running, or
 * whose session never ended, is skipped this round and left
 * for tomorrow.
 *
 * Held rows are out of the sweep entirely (migration 106):
 * a recording under an open report or investigation is never
 * selected, never finalized and never deleted here, however
 * far past its expiry it sits. The response counts them as
 * 'held' so a run can show what it deliberately left alone.
 * Releasing the hold is what returns a row to the sweep.
 *
 * Shared rows settle from their replay, never from a LiveKit
 * poll: a shared row and its live_replays row describe the
 * same egress and the same file, so once the replay is ready
 * (or failed) the safety row takes the same state. A finalize
 * pass runs that check over every unheld shared row still
 * marked 'recording', expired or not, so a shared row does
 * not sit in 'recording' for days after its replay settled
 * (owner decision, 2026-12-04).
 *
 * Auth: callers send `Authorization: Bearer <CRON_SECRET>`,
 * same as the other cron routes, with the platform_settings
 * reminder_cron_secret token accepted alongside it (the
 * pg_cron caller holds no env access). POST is what pg_net
 * sends; GET is accepted too so the route can be checked by
 * hand.
 */
/**
 * Settle one shared safety row from its replay's state. The
 * safety table carries no duration or ready stamp of its own,
 * so the state is all that copies across. A replay that is
 * still recording, or missing entirely, leaves the row in
 * 'recording'. Returns the row's state after the attempt.
 */
async function finalizeSharedFromReplay(
  svc: SupabaseClient,
  row: { id: string; session_id: string }
): Promise<'recording' | 'ready' | 'failed'> {
  const { data: replay } = await svc
    .from('live_replays')
    .select('status')
    .eq('session_id', row.session_id)
    .maybeSingle();
  const replayStatus = (replay as { status?: string } | null)?.status;
  if (replayStatus !== 'ready' && replayStatus !== 'failed') {
    return 'recording';
  }
  const { error } = await svc
    .from('live_safety_recordings')
    .update({ status: replayStatus })
    .eq('id', row.id);
  if (error) throw error;
  return replayStatus;
}

async function run() {
  const svc = createServiceClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );

  const nowIso = new Date().toISOString();
  // Held rows are counted for the response, then excluded from
  // the selection itself: the sweep never touches them.
  const { count: heldCount } = await svc
    .from('live_safety_recordings')
    .select('id', { count: 'exact', head: true })
    .lt('expires_at', nowIso)
    .eq('hold', true);
  const held = heldCount ?? 0;

  // Finalize pass for shared rows: settle each one from its
  // replay, whatever its expiry, so the row's state tracks the
  // recording it shares. Held rows stay out of this pass too.
  let finalized = 0;
  const { data: sharedRecording } = await svc
    .from('live_safety_recordings')
    .select('id, session_id')
    .eq('status', 'recording')
    .eq('shared_with_replay', true)
    .eq('hold', false)
    .order('created_at', { ascending: true })
    .limit(200);
  for (const shared of (sharedRecording ?? []) as {
    id: string;
    session_id: string;
  }[]) {
    try {
      const settled = await finalizeSharedFromReplay(svc, shared);
      if (settled !== 'recording') finalized++;
    } catch (e) {
      console.error(
        '[cron/safety-retention] shared finalize failed',
        shared.id,
        e
      );
    }
  }

  const { data } = await svc
    .from('live_safety_recordings')
    .select(
      'id, session_id, host_id, egress_id, storage_path, status, shared_with_replay, created_at, expires_at'
    )
    .lt('expires_at', nowIso)
    .eq('hold', false)
    .order('expires_at', { ascending: true })
    .limit(200);

  let deleted = 0;
  let filesDeleted = 0;
  let skipped = 0;

  for (const raw of (data ?? []) as SafetyRecordingRow[]) {
    let row = raw;

    if (row.status === 'recording') {
      const { data: session } = await svc
        .from('live_sessions')
        .select('status')
        .eq('id', row.session_id)
        .maybeSingle();
      if (!session || (session as { status: string }).status === 'live') {
        skipped++;
        continue;
      }
      try {
        if (row.shared_with_replay) {
          const settled = await finalizeSharedFromReplay(svc, row);
          row = { ...row, status: settled };
        } else {
          row = await finalizeSafetyRecording(svc, row);
        }
      } catch (e) {
        console.error('[cron/safety-retention] finalize failed', row.id, e);
        skipped++;
        continue;
      }
      if (row.status === 'recording') {
        // The egress is somehow still running: leave the row
        // and its file for the next sweep.
        skipped++;
        continue;
      }
    }

    if (!row.shared_with_replay && row.storage_path) {
      const { data: replayRef } = await svc
        .from('live_replays')
        .select('id')
        .eq('storage_path', row.storage_path)
        .limit(1);
      if (!replayRef || replayRef.length === 0) {
        const { error: removeError } = await svc.storage
          .from(SAFETY_BUCKET)
          .remove([row.storage_path]);
        if (removeError) {
          console.error(
            '[cron/safety-retention] file delete failed',
            row.id,
            removeError
          );
          skipped++;
          continue;
        }
        filesDeleted++;
      }
    }

    const { error: deleteError } = await svc
      .from('live_safety_recordings')
      .delete()
      .eq('id', row.id);
    if (deleteError) {
      console.error('[cron/safety-retention] row delete failed', row.id, deleteError);
      skipped++;
      continue;
    }
    deleted++;
  }

  return NextResponse.json({ ok: true, deleted, filesDeleted, skipped, held, finalized });
}

async function authorized(req: NextRequest): Promise<boolean> {
  const auth = req.headers.get('authorization');
  if (!auth || !auth.startsWith('Bearer ')) return false;
  const token = auth.slice('Bearer '.length);
  if (process.env.CRON_SECRET && token === process.env.CRON_SECRET) return true;
  // The pg_cron caller (migration 105) holds no env access, so
  // it presents the token seeded into platform_settings under
  // reminder_cron_secret, a key outside the public settings
  // whitelist, readable only with the service key used here.
  try {
    const svc = createServiceClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );
    const { data } = await svc
      .from('platform_settings')
      .select('value')
      .eq('key', 'reminder_cron_secret')
      .maybeSingle();
    const stored = (data as { value?: unknown } | null)?.value;
    return typeof stored === 'string' && stored.length >= 16 && token === stored;
  } catch {
    return false;
  }
}

async function handlePOST(req: NextRequest) {
  if (!(await authorized(req))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }
  try {
    return await run();
  } catch (e) {
    console.error('[cron/safety-retention]', e);
    return NextResponse.json({ error: 'Retention run failed' }, { status: 500 });
  }
}

async function handleGET(req: NextRequest) {
  if (!(await authorized(req))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }
  try {
    return await run();
  } catch (e) {
    console.error('[cron/safety-retention]', e);
    return NextResponse.json({ error: 'Retention run failed' }, { status: 500 });
  }
}

// Cron health: every run is recorded in cron_runs (migration 112).
export const GET = (req: NextRequest) =>
  withCronRun('safety-retention', req, () => handleGET(req));
export const POST = (req: NextRequest) =>
  withCronRun('safety-retention', req, () => handlePOST(req));
