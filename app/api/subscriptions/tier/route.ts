import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createClient as createServiceClient } from '@supabase/supabase-js';
import { requireAdult, ageRequiredResponse } from '@/lib/auth/adult';
import { enqueueEarningRetry } from '@/lib/subscriptions/earnings';
import { POST_COPY } from '@/lib/content/copy';

/**
 * Tier changes for an existing fan club membership (Phase 4).
 *
 * POST /api/subscriptions/tier { provider_id, tier_id }
 *
 * Upgrade (the new tier ranks higher): the member pays the
 * prorated difference now, worked out from the days left in the
 * current period: ceil((new monthly price - current monthly
 * price) x days left / period days). The tier and the renewal
 * price change at once. The Companion is credited her share of
 * the difference at the subscription cut.
 *
 * Downgrade (the new tier ranks lower): nothing is charged. The
 * change is stored as pending_tier_id and the renewal cron
 * applies it, with the lower price, when the paid period ends.
 * Asking for the current tier again clears a pending downgrade.
 */

function service() {
  return createServiceClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

const DAY_MS = 24 * 60 * 60 * 1000;

async function getCutPct(svc: ReturnType<typeof service>): Promise<number> {
  const { data } = await svc
    .from('platform_settings')
    .select('value')
    .eq('key', 'subscription_platform_cut_pct')
    .maybeSingle();
  const raw = data?.value as unknown;
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : 50;
}

interface SubRow {
  id: string;
  status: string;
  current_period_end: string;
  created_at: string;
  price_coins: number;
  tier_id: string | null;
  period_months: number | null;
  is_trial: boolean | null;
}

function isEffective(row: SubRow, now: Date): boolean {
  if (row.status === 'active' || row.status === 'grace') return true;
  if (row.status === 'cancelled') {
    return new Date(row.current_period_end).getTime() > now.getTime();
  }
  return false;
}

export async function POST(req: NextRequest) {
  try {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }
    if (!(await requireAdult(user.id))) return ageRequiredResponse();

    const body = (await req.json().catch(() => null)) as {
      provider_id?: unknown;
      tier_id?: unknown;
    } | null;
    const providerId = body?.provider_id;
    const tierId = body?.tier_id;
    if (typeof providerId !== 'string' || typeof tierId !== 'string') {
      return NextResponse.json({ error: 'provider_id and tier_id required' }, { status: 400 });
    }

    const svc = service();
    const { data: tierData } = await svc
      .from('sub_tiers')
      .select('id, rank, name, price_coins')
      .eq('id', tierId)
      .eq('provider_id', providerId)
      .eq('is_active', true)
      .maybeSingle();
    const tier = tierData as { id: string; rank: number; name: string; price_coins: number } | null;
    if (!tier) {
      return NextResponse.json({ error: 'That tier is not open' }, { status: 400 });
    }

    const { data: rows } = await svc
      .from('subscriptions')
      .select('id, status, current_period_end, created_at, price_coins, tier_id, period_months, is_trial')
      .eq('subscriber_id', user.id)
      .eq('provider_id', providerId)
      .order('created_at', { ascending: false })
      .limit(5);
    const now = new Date();
    const sub = ((rows ?? []) as SubRow[]).find((r) => isEffective(r, now));
    if (!sub) {
      return NextResponse.json(
        { error: 'You are not in this fan club yet.' },
        { status: 404 }
      );
    }
    if (sub.is_trial) {
      return NextResponse.json(
        { error: 'Tier changes open once your free trial turns into a paid membership.' },
        { status: 400 }
      );
    }

    // Current rank and monthly price: from the current tier row
    // when there is one; a legacy row without a tier is rank 1
    // and its per period price divided by its months.
    let currentRank = 1;
    if (sub.tier_id) {
      const { data: cur } = await svc
        .from('sub_tiers')
        .select('rank')
        .eq('id', sub.tier_id)
        .maybeSingle();
      if (cur) currentRank = (cur as { rank: number }).rank;
    }
    const periodMonths = Math.max(1, sub.period_months ?? 1);
    const currentMonthly = Math.round(sub.price_coins / periodMonths);

    if (tier.rank === currentRank) {
      // Back to the current tier: clear any pending downgrade.
      const { error } = await svc
        .from('subscriptions')
        .update({ pending_tier_id: null, tier_id: tier.id })
        .eq('id', sub.id);
      if (error) throw error;
      return NextResponse.json({ ok: true, change: 'none' });
    }

    if (tier.rank < currentRank) {
      const { error } = await svc
        .from('subscriptions')
        .update({ pending_tier_id: tier.id })
        .eq('id', sub.id);
      if (error) throw error;
      return NextResponse.json({
        ok: true,
        change: 'downgrade_at_renewal',
        effectiveAt: sub.current_period_end,
        note: POST_COPY.downgradeSet(
          new Date(sub.current_period_end).toLocaleDateString('en-NG', {
            day: 'numeric',
            month: 'short',
            year: 'numeric',
          })
        ),
      });
    }

    // Upgrade: prorate the difference over the days left.
    const periodEndMs = new Date(sub.current_period_end).getTime();
    const periodStartMs = periodEndMs - periodMonths * 30 * DAY_MS;
    const totalDays = Math.max(1, (periodEndMs - periodStartMs) / DAY_MS);
    const daysLeft = Math.min(
      totalDays,
      Math.max(0, (periodEndMs - now.getTime()) / DAY_MS)
    );
    const diffMonthly = tier.price_coins - currentMonthly;
    const due = Math.max(0, Math.ceil((diffMonthly * daysLeft) / totalDays));

    if (due > 0) {
      const ref = `${sub.id}:upgrade:${tier.id}:${sub.current_period_end}`;
      const { error: spendErr } = await svc.rpc('spend_coins', {
        p_user_id: user.id,
        p_amount: due,
        p_kind: 'subscription_charge',
        p_ref: ref,
        p_meta: {},
      });
      if (spendErr) {
        if (String(spendErr.message).includes('insufficient_balance')) {
          return NextResponse.json({ error: 'Not enough coins' }, { status: 402 });
        }
        throw spendErr;
      }
      const cutPct = await getCutPct(svc);
      const share = Math.floor((due * (100 - cutPct)) / 100);
      if (share > 0) {
        const { error: creditErr } = await svc.rpc('credit_coins', {
          p_user_id: providerId,
          p_amount: share,
          p_kind: 'subscription_earning',
          p_ref: ref,
          p_meta: {},
        });
        if (creditErr) {
          await enqueueEarningRetry(svc, {
            userId: providerId,
            amount: share,
            kind: 'subscription_earning',
            ref,
            error: creditErr.message,
          }).catch(() => {});
        }
      }
    }

    const { error } = await svc
      .from('subscriptions')
      .update({
        tier_id: tier.id,
        pending_tier_id: null,
        price_coins: tier.price_coins * periodMonths,
      })
      .eq('id', sub.id);
    if (error) throw error;

    return NextResponse.json({ ok: true, change: 'upgraded', chargedCoins: due });
  } catch (e) {
    console.error('[subscriptions/tier POST]', e);
    return NextResponse.json({ error: 'Could not change your tier' }, { status: 500 });
  }
}
