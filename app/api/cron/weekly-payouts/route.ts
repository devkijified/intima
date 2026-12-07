import { NextRequest, NextResponse } from 'next/server';
import { createClient as createServiceClient } from '@supabase/supabase-js';
import { notifyUsers } from '@/lib/push-server';
import { withCronRun } from '@/lib/cron/runs';
import { isPaymentFrozen } from '@/lib/payments/disputes';

/**
 * POST /api/cron/weekly-payouts (Standards Phase 5)
 *
 * The weekly payout run for Companions who turned on the weekly
 * payout option on their earnings page. For each opted-in
 * Companion whose available balance (wallet minus earnings still
 * inside the payout hold window) reaches the cash-out minimum,
 * and who has bank details on file from an earlier cash-out, it
 * files a cash-out request into the same admin queue a manual
 * request lands in, spending the coins through spend_coins
 * exactly like the manual flow. Skips anyone with a request
 * already waiting, anyone under a dispute freeze, and anyone
 * without bank details on file. One request per Companion per
 * ISO week: the ledger ref is the guard.
 *
 * Auth: Bearer CRON_SECRET or the platform_settings
 * reminder_cron_secret, same as the other cron routes. Scheduled
 * by pg_cron in migration 116 (Mondays 09:00 Lagos).
 */

export const dynamic = 'force-dynamic';

function service() {
  return createServiceClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

async function authorized(req: NextRequest): Promise<boolean> {
  const auth = req.headers.get('authorization');
  if (!auth || !auth.startsWith('Bearer ')) return false;
  const token = auth.slice('Bearer '.length);
  if (process.env.CRON_SECRET && token === process.env.CRON_SECRET) return true;
  try {
    const svc = service();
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

function isoWeekKey(d: Date): string {
  const date = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dayNum = (date.getUTCDay() + 6) % 7;
  date.setUTCDate(date.getUTCDate() - dayNum + 3);
  const firstThursday = new Date(Date.UTC(date.getUTCFullYear(), 0, 4));
  const week =
    1 +
    Math.round(
      (date.getTime() - firstThursday.getTime()) / (7 * 24 * 60 * 60 * 1000)
    );
  return `${date.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

async function handle(req: NextRequest) {
  if (!(await authorized(req))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }
  const svc = service();

  const { data: settings } = await svc
    .from('platform_settings')
    .select('key, value')
    .in('key', ['cashout_min_coins', 'payout_hold_days']);
  const settingFor = (key: string, fallback: number) => {
    const row = (settings ?? []).find((r: { key: string }) => r.key === key) as
      | { value?: unknown }
      | undefined;
    const v = Number(row?.value);
    return Number.isFinite(v) && v >= 0 ? v : fallback;
  };
  const minCoins = settingFor('cashout_min_coins', 500);
  const holdDays = settingFor('payout_hold_days', 3);
  const holdCutoff = new Date(Date.now() - holdDays * 24 * 60 * 60 * 1000).toISOString();
  const weekKey = isoWeekKey(new Date());

  const { data: optedIn } = await svc
    .from('profiles')
    .select('id')
    .eq('role', 'model')
    .eq('weekly_payout_opt_in', true);

  let filed = 0;
  let skipped = 0;
  for (const profile of optedIn ?? []) {
    const userId = profile.id as string;
    try {
      if (await isPaymentFrozen(svc, userId)) {
        skipped += 1;
        continue;
      }
      const { data: waiting } = await svc
        .from('cashout_requests')
        .select('id')
        .eq('user_id', userId)
        .in('status', ['pending', 'approved'])
        .limit(1)
        .maybeSingle();
      if (waiting) {
        skipped += 1;
        continue;
      }
      const ref = `weekly-payout-${userId}-${weekKey}`;
      const { data: already } = await svc
        .from('coin_ledger')
        .select('id')
        .eq('kind', 'cashout_request')
        .eq('ref', ref)
        .maybeSingle();
      if (already) {
        skipped += 1;
        continue;
      }
      const { data: bal } = await svc
        .from('coin_balances')
        .select('balance')
        .eq('user_id', userId)
        .maybeSingle();
      const balance = Number(bal?.balance ?? 0);
      const { data: pendingRows } = await svc
        .from('coin_ledger')
        .select('delta')
        .eq('user_id', userId)
        .gt('delta', 0)
        .gte('created_at', holdCutoff)
        .in('kind', [
          'gift_receive',
          'ppv_receive',
          'post_receive',
          'subscription_earning',
          'tip_receive',
          'private_show_receive',
          'contest_prize',
          'creator_referral',
        ]);
      const pending = (pendingRows ?? []).reduce(
        (s, r) => s + Number(r.delta ?? 0),
        0
      );
      const available = Math.max(0, balance - pending);
      if (available < minCoins) {
        skipped += 1;
        continue;
      }
      const { data: lastRequest } = await svc
        .from('cashout_requests')
        .select('bank_name, account_number, account_name, bank_code')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (!lastRequest?.bank_name || !lastRequest?.account_number || !lastRequest?.account_name) {
        skipped += 1;
        continue;
      }
      const { error: spendErr } = await svc.rpc('spend_coins', {
        p_user_id: userId,
        p_amount: available,
        p_kind: 'cashout_request',
        p_ref: ref,
        p_meta: { weekly_payout: true, week: weekKey },
      });
      if (spendErr) {
        skipped += 1;
        continue;
      }
      const { error: insertErr } = await svc.from('cashout_requests').insert({
        user_id: userId,
        coins: available,
        amount_ngn: available * 10,
        bank_name: lastRequest.bank_name,
        account_number: lastRequest.account_number,
        account_name: lastRequest.account_name,
        bank_code: lastRequest.bank_code ?? null,
        status: 'pending',
      });
      if (insertErr) {
        console.error('weekly payout insert failed', userId, insertErr.message);
        skipped += 1;
        continue;
      }
      filed += 1;
      await notifyUsers({
        userIds: [userId],
        type: 'cashout_requested',
        title: 'Weekly payout requested',
        body: `Your weekly payout of ${available.toLocaleString()} coins is in the review queue. We will tell you when it is on its way.`,
        link: '/earnings',
      }).catch(() => {});
    } catch (e) {
      console.error('weekly payout failed for', userId, e);
      skipped += 1;
    }
  }

  return NextResponse.json({ ok: true, filed, skipped, week: weekKey });
}

export async function POST(req: NextRequest) {
  return withCronRun('weekly-payouts', req, () => handle(req));
}

export async function GET(req: NextRequest) {
  return withCronRun('weekly-payouts', req, () => handle(req));
}
