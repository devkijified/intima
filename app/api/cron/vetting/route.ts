import { NextRequest, NextResponse } from 'next/server';
import { withCronRun } from '@/lib/cron/runs';
import {
  createClient as createServiceClient,
  type SupabaseClient,
} from '@supabase/supabase-js';
import { notifyUsers } from '@/lib/push-server';
import {
  refundVetting,
  MATCH_RESULT_KEYS,
  type VettingRow,
} from '@/lib/vetting';
import { vettingExpiringLine } from '@/lib/vetting/copy';

/**
 * /api/cron/vetting
 * The daily Verification sweep (migration 108 schedules it as
 * vetting-daily). Four jobs:
 *   1. Expire verified rows past valid_until, clearing the
 *      profile's vetted_until when it is the expired row's own
 *      date that is showing there.
 *   2. Tell members 30 days before their Verification ends
 *      (vetting_expiring), once per validity period: the
 *      expiring_notified marker in match_result is the guard.
 *   3. Close refund windows: a row paid more than
 *      vetting_refund_window_days ago with no terminal verdict
 *      refunds in full through refundVetting.
 *   4. Purge: match_result may only ever hold the allowed keys
 *      (booleans, coarse reasons, the selfie threshold and
 *      score, the expiring marker). Anything else is stripped,
 *      so no raw payload can sit in a row older than a day.
 *
 * Auth matches the other cron routes: Bearer CRON_SECRET, with
 * the platform_settings reminder_cron_secret token accepted
 * alongside it (the pg_cron caller holds no env access).
 */
async function authorized(req: NextRequest): Promise<boolean> {
  const auth = req.headers.get('authorization');
  if (!auth || !auth.startsWith('Bearer ')) return false;
  const token = auth.slice('Bearer '.length);
  if (process.env.CRON_SECRET && token === process.env.CRON_SECRET) return true;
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

function service(): SupabaseClient {
  return createServiceClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

async function run() {
  const svc = service();
  const now = new Date();
  const nowIso = now.toISOString();
  let expired = 0;
  let expiringNotified = 0;
  let refunded = 0;
  let purged = 0;

  // 1. Expiry.
  const { data: expiredRows } = await svc
    .from('member_vetting')
    .select('*')
    .eq('status', 'verified')
    .lt('valid_until', nowIso)
    .limit(200);
  for (const row of (expiredRows ?? []) as VettingRow[]) {
    await svc
      .from('member_vetting')
      .update({ status: 'expired', updated_at: nowIso })
      .eq('id', row.id);
    if (row.valid_until) {
      await svc
        .from('profiles')
        .update({ vetted_until: null })
        .eq('id', row.user_id)
        .eq('vetted_until', row.valid_until);
    }
    expired++;
  }

  // 2. Expiring soon: verified, ends within 30 days, not yet told.
  const inThirtyDays = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString();
  const { data: expiringRows } = await svc
    .from('member_vetting')
    .select('*')
    .eq('status', 'verified')
    .gt('valid_until', nowIso)
    .lte('valid_until', inThirtyDays)
    .limit(200);
  for (const row of (expiringRows ?? []) as VettingRow[]) {
    const matchResult = (row.match_result ?? {}) as Record<string, unknown>;
    if (matchResult.expiring_notified) continue;
    await notifyUsers({
      userIds: [row.user_id],
      type: 'vetting_expiring',
      title: 'Your Verification is ending soon',
      body: vettingExpiringLine(row.valid_until as string),
      link: '/verification',
    }).catch(() => {});
    await svc
      .from('member_vetting')
      .update({
        match_result: { ...matchResult, expiring_notified: true },
        updated_at: nowIso,
      })
      .eq('id', row.id);
    expiringNotified++;
  }

  // 3. Refund windows: paid or verifying, money in, no verdict,
  // window passed. refundVetting applies the exact policy
  // (including its own window read), so the sweep just offers
  // every candidate to it.
  const { data: refundRows } = await svc
    .from('member_vetting')
    .select('*')
    .in('status', ['paid', 'verifying'])
    .eq('refund_state', 'none')
    .gt('fee_ngn', 0)
    .limit(200);
  for (const row of (refundRows ?? []) as VettingRow[]) {
    if (row.failure_reason === 'review') continue; // a human is looking
    try {
      const outcome = await refundVetting(svc, row.id);
      if (outcome.state === 'refunded' || outcome.state === 'pending') refunded++;
    } catch (e) {
      console.error('[cron/vetting] refund failed', row.id, e);
    }
  }

  // 4. Purge: strip any match_result key outside the allowed set.
  const allowed = new Set<string>(MATCH_RESULT_KEYS as unknown as string[]);
  const { data: allRows } = await svc
    .from('member_vetting')
    .select('id, match_result')
    .limit(500);
  for (const row of (allRows ?? []) as { id: string; match_result: Record<string, unknown> }[]) {
    const current = row.match_result ?? {};
    const keys = Object.keys(current);
    if (keys.every((k) => allowed.has(k))) continue;
    const clean: Record<string, unknown> = {};
    for (const key of keys) {
      if (allowed.has(key)) clean[key] = current[key];
    }
    await svc
      .from('member_vetting')
      .update({ match_result: clean, updated_at: nowIso })
      .eq('id', row.id);
    purged++;
  }

  return { expired, expiringNotified, refunded, purged };
}

async function handlePOST(req: NextRequest) {
  if (!(await authorized(req))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }
  try {
    const result = await run();
    return NextResponse.json({ ok: true, ...result });
  } catch (e) {
    console.error('[cron/vetting] run failed', e);
    return NextResponse.json({ error: 'Sweep failed' }, { status: 500 });
  }
}

export async function GET(req: NextRequest) {
  return POST(req);
}

// Cron health: every run is recorded in cron_runs (migration 112).
export const POST = (req: NextRequest) =>
  withCronRun('vetting', req, () => handlePOST(req));
