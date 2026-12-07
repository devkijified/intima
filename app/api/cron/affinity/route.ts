import { NextRequest, NextResponse } from 'next/server';
import { withCronRun } from '@/lib/cron/runs';
import { createClient as createServiceClient } from '@supabase/supabase-js';
import { refreshAllAffinity } from '@/lib/live/affinity';

/**
 * GET /api/cron/affinity
 * The daily per-viewer ranking job (Phase 2, item 2.2). Refreshes
 * every (viewer, host) pair with activity in the last 31 days
 * from the source tables (follows, watch rows, gift rows,
 * subscriptions, chat log), so the trailing 30 day signal windows
 * slide and stored scores stay honest between the event-driven
 * refreshes (gift, follow, not interested). Runs on the daily
 * cron sweeps workflow beside the subscription sweep.
 *
 * Auth: callers send `Authorization: Bearer <CRON_SECRET>`, same
 * as the other cron routes.
 */
async function handleGET(req: NextRequest) {
  const auth = req.headers.get('authorization');
  if (!process.env.CRON_SECRET || auth !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const svc = createServiceClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );

  const { pairs } = await refreshAllAffinity(svc);
  return NextResponse.json({ ok: true, pairs });
}

// Cron health: every run is recorded in cron_runs (migration 112).
export const GET = (req: NextRequest) =>
  withCronRun('affinity', req, () => handleGET(req));
