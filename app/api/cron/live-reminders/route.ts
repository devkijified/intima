import { NextRequest, NextResponse } from 'next/server';
import { withCronRun } from '@/lib/cron/runs';
import { createClient as createServiceClient } from '@supabase/supabase-js';
import { notifyLiveReminder, type FanoutSession } from '@/lib/live/fanout';

/**
 * /api/cron/live-reminders
 * Scheduled-live reminders (pack 5.1). A pg_cron job (migration
 * 102) posts here every minute; each run looks at scheduled
 * sessions entering two windows and sends that window's reminder
 * to the session's Remind me members through
 * lib/live/fanout.notifyLiveReminder:
 *
 *   t30: starts in 25 to 35 minutes, "starts in about 30 minutes"
 *   t5:  starts in 3 to 8 minutes, "about to start"
 *
 * The windows are wide on purpose: a missed minute never loses a
 * reminder. Idempotency does not come from the windows, it comes
 * from live_reminders_sent: the fanout claims a delivery row per
 * member before sending and only sends when the claim landed, so
 * run two inside the same window sends nothing. The 'start' kind
 * is never sent here; the go-live fanout writes those rows when
 * the live actually starts.
 *
 * Auth: callers send `Authorization: Bearer <CRON_SECRET>`, same
 * as the other cron routes. POST is what pg_net sends; GET is
 * accepted too so the route can be checked by hand.
 */
async function run() {
  const svc = createServiceClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );

  const now = Date.now();
  const windows = [
    { kind: 't30' as const, from: now + 25 * 60_000, to: now + 35 * 60_000 },
    { kind: 't5' as const, from: now + 3 * 60_000, to: now + 8 * 60_000 },
  ];

  const summary: Record<string, { sessions: number; sent: number; skipped: number }> = {};

  for (const w of windows) {
    const { data } = await svc
      .from('live_sessions')
      .select('id, provider_id, title, access_mode, ticket_coins, price_ngn, scheduled_for')
      .eq('status', 'scheduled')
      .gte('scheduled_for', new Date(w.from).toISOString())
      .lte('scheduled_for', new Date(w.to).toISOString())
      .order('scheduled_for', { ascending: true })
      .limit(50);

    const sessions = (data ?? []) as FanoutSession[];
    let sent = 0;
    let skipped = 0;
    for (const session of sessions) {
      const r = await notifyLiveReminder(svc, session, w.kind);
      sent += r.sent;
      skipped += r.skipped;
    }
    summary[w.kind] = { sessions: sessions.length, sent, skipped };
  }

  return NextResponse.json({ ok: true, ...summary });
}

async function authorized(req: NextRequest): Promise<boolean> {
  const auth = req.headers.get('authorization');
  if (!auth || !auth.startsWith('Bearer ')) return false;
  const token = auth.slice('Bearer '.length);
  if (process.env.CRON_SECRET && token === process.env.CRON_SECRET) return true;
  // The pg_cron caller (migration 102) holds no env access, so it
  // presents the token seeded into platform_settings under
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
    console.error('[cron/live-reminders]', e);
    return NextResponse.json({ error: 'Reminder run failed' }, { status: 500 });
  }
}

async function handleGET(req: NextRequest) {
  if (!(await authorized(req))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }
  try {
    return await run();
  } catch (e) {
    console.error('[cron/live-reminders]', e);
    return NextResponse.json({ error: 'Reminder run failed' }, { status: 500 });
  }
}

// Cron health: every run is recorded in cron_runs (migration 112).
export const GET = (req: NextRequest) =>
  withCronRun('live-reminders', () => handleGET(req));
export const POST = (req: NextRequest) =>
  withCronRun('live-reminders', () => handlePOST(req));
