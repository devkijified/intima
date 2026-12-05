import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createClient as createServiceClient } from '@supabase/supabase-js';
import { notifyUsers } from '@/lib/push-server';
import { getSnapStanding, snapBlockCopy } from '@/lib/snaps/rules';
import { requireAdult, ageRequiredResponse } from '@/lib/auth/adult';
import { enqueueEarningRetry } from '@/lib/subscriptions/earnings';

/**
 * Fan club subscriptions.
 *
 * GET  /api/subscriptions?provider_id=: the fan club price for that
 *      provider plus the viewer's own subscription state with her.
 * POST /api/subscriptions { provider_id }: subscribe. The subscriber
 *      is charged in coins via spend_coins (kind
 *      'subscription_charge'); the provider is credited her share via
 *      credit_coins (kind 'subscription_earning'). The split comes
 *      from the platform_settings key
 *      'subscription_platform_cut_pct' and is never hardcoded; 50 is
 *      only the fallback when the settings row is missing.
 *
 * A subscription is effective while status is 'active', while it
 * is in its renewal 'grace' window (Phase 3), or while it is
 * 'cancelled' with current_period_end still in the future
 * (perks run to the end of the paid period).
 */

function service() {
  return createServiceClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

interface SubRow {
  id: string;
  status: string;
  current_period_end: string;
  created_at: string;
  auto_renew?: boolean | null;
  grace_started_at?: string | null;
  tier_id?: string | null;
  pending_tier_id?: string | null;
  is_trial?: boolean | null;
  trial_ends_at?: string | null;
  period_months?: number | null;
}

function isEffective(row: SubRow, now: Date): boolean {
  if (row.status === 'active') return true;
  // Grace (Phase 3, item 3.6): a failed renewal inside its 3 day
  // window. Access continues until the cron lapses the row.
  if (row.status === 'grace') return true;
  if (row.status === 'cancelled') {
    return new Date(row.current_period_end).getTime() > now.getTime();
  }
  return false;
}

async function getCutPct(svc: ReturnType<typeof service>): Promise<number> {
  const { data } = await svc
    .from('platform_settings')
    .select('value')
    .eq('key', 'subscription_platform_cut_pct')
    .maybeSingle();
  // The value column is JSON, so the row reads back as the number 50,
  // but tolerate a string form too. Fall back to 50 only when the row
  // is missing or unreadable.
  const raw = data?.value as unknown;
  const n =
    typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : 50;
}

export async function GET(req: NextRequest) {
  try {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }
    const providerId = req.nextUrl.searchParams.get('provider_id');
    if (!providerId) {
      return NextResponse.json({ error: 'provider_id required' }, { status: 400 });
    }

    const svc = service();
    const { data: provider } = await svc
      .from('profiles')
      .select('sub_price_coins, club_name, club_badge_color')
      .eq('id', providerId)
      .maybeSingle();
    const priceCoins =
      typeof provider?.sub_price_coins === 'number' && provider.sub_price_coins > 0
        ? provider.sub_price_coins
        : null;

    const { data: rows } = await svc
      .from('subscriptions')
      .select('id, status, current_period_end, created_at, auto_renew, grace_started_at, tier_id, pending_tier_id, is_trial, trial_ends_at, period_months')
      .eq('subscriber_id', user.id)
      .eq('provider_id', providerId)
      .order('created_at', { ascending: false })
      .limit(5);
    const now = new Date();
    const effective = ((rows ?? []) as SubRow[]).find((r) => isEffective(r, now));

    // Phase 4 offers: tiers and bundles ride along so the card
    // can offer them without a second fetch.
    const [{ data: tierRows }, { data: bundleRows }] = await Promise.all([
      svc
        .from('sub_tiers')
        .select('id, rank, name, price_coins, perks, is_active')
        .eq('provider_id', providerId)
        .eq('is_active', true)
        .order('rank', { ascending: true }),
      svc
        .from('sub_bundles')
        .select('id, months, discount_pct, is_active')
        .eq('provider_id', providerId)
        .eq('is_active', true)
        .order('months', { ascending: true }),
    ]);

    return NextResponse.json({
      priceCoins,
      club: {
        name: (provider?.club_name as string | null) ?? null,
        badgeColor: (provider?.club_badge_color as string | null) ?? null,
      },
      tiers: ((tierRows ?? []) as {
        id: string; rank: number; name: string; price_coins: number; perks: string;
      }[]).map((t) => ({
        id: t.id,
        rank: t.rank,
        name: t.name,
        priceCoins: t.price_coins,
        perks: t.perks,
      })),
      bundles: ((bundleRows ?? []) as {
        id: string; months: number; discount_pct: number;
      }[]).map((b) => ({
        id: b.id,
        months: b.months,
        discountPct: b.discount_pct,
      })),
      subscription: effective
        ? {
            status: 'active',
            cancelled: effective.status === 'cancelled',
            grace: effective.status === 'grace',
            autoRenew: effective.auto_renew !== false,
            current_period_end: effective.current_period_end,
            tierId: effective.tier_id ?? null,
            pendingTierId: effective.pending_tier_id ?? null,
            isTrial: effective.is_trial === true,
            trialEndsAt: effective.trial_ends_at ?? null,
            periodMonths: effective.period_months ?? 1,
          }
        : null,
    });
  } catch (e) {
    console.error('[subscriptions GET]', e);
    return NextResponse.json({ error: 'Could not load fan club' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }

    const reqBody = (await req.json().catch(() => ({}))) as {
      provider_id?: unknown;
      tier_id?: unknown;
      bundle_months?: unknown;
      promo_code?: unknown;
    };
    const providerId = reqBody.provider_id;
    if (!providerId || typeof providerId !== 'string') {
      return NextResponse.json({ error: 'provider_id required' }, { status: 400 });
    }
    if (providerId === user.id) {
      return NextResponse.json(
        { error: 'You cannot subscribe to your own fan club' },
        { status: 400 }
      );
    }

    if (!(await requireAdult(user.id))) return ageRequiredResponse();

    const svc = service();
    const { data: provider } = await svc
      .from('profiles')
      .select('id, sub_price_coins, display_name')
      .eq('id', providerId)
      .maybeSingle();
    if (!provider) {
      return NextResponse.json({ error: 'Provider not found' }, { status: 404 });
    }

    // Phase 4: the tier decides the monthly price. Tier 1 is the
    // fan club at profiles.sub_price_coins; when no tier row
    // exists yet the profile price is the fallback, exactly the
    // pre-Phase 4 behaviour.
    const { data: tierRows } = await svc
      .from('sub_tiers')
      .select('id, rank, name, price_coins, is_active')
      .eq('provider_id', providerId)
      .eq('is_active', true)
      .order('rank', { ascending: true });
    const tiers = (tierRows ?? []) as {
      id: string; rank: number; name: string; price_coins: number;
    }[];
    let tier = tiers.find((t) => t.rank === 1) ?? null;
    if (typeof reqBody.tier_id === 'string' && reqBody.tier_id) {
      tier = tiers.find((t) => t.id === reqBody.tier_id) ?? null;
      if (!tier) {
        return NextResponse.json({ error: 'That tier is not open' }, { status: 400 });
      }
    }
    const monthlyPrice = tier
      ? tier.price_coins
      : typeof provider.sub_price_coins === 'number'
        ? provider.sub_price_coins
        : null;
    if (!monthlyPrice || monthlyPrice <= 0) {
      return NextResponse.json({ error: 'This fan club is not open' }, { status: 400 });
    }

    // Earning gate (Private Snaps rules): a fan club only takes new
    // subscriptions while the creator is verified, has enough
    // reviewed content live, and the gallery is fresh. Existing
    // members are untouched; this guards new money only.
    const standing = await getSnapStanding(svc, providerId);
    if (!standing.canEarn) {
      return NextResponse.json(
        {
          error: snapBlockCopy(
            standing.blockedBy,
            (provider.display_name as string | null) ?? 'This creator'
          ),
        },
        { status: 403 }
      );
    }

    // One effective subscription per pair.
    const { data: existing } = await svc
      .from('subscriptions')
      .select('id, status, current_period_end, created_at')
      .eq('subscriber_id', user.id)
      .eq('provider_id', providerId)
      .order('created_at', { ascending: false })
      .limit(5);
    const now = new Date();
    if (((existing ?? []) as SubRow[]).some((r) => isEffective(r, now))) {
      return NextResponse.json(
        { error: 'You are already in this fan club' },
        { status: 409 }
      );
    }

    // Bundle: an active bundle for the requested months sets the
    // period length and the per month price after her discount.
    let months = 1;
    let bundleDiscount = 0;
    if (
      typeof reqBody.bundle_months === 'number' &&
      [3, 6, 12].includes(reqBody.bundle_months)
    ) {
      const { data: bundle } = await svc
        .from('sub_bundles')
        .select('months, discount_pct')
        .eq('provider_id', providerId)
        .eq('months', reqBody.bundle_months)
        .eq('is_active', true)
        .maybeSingle();
      if (bundle) {
        months = (bundle as { months: number }).months;
        bundleDiscount = (bundle as { discount_pct: number }).discount_pct;
      }
    }
    const perMonth = Math.floor((monthlyPrice * (100 - bundleDiscount)) / 100);
    const periodCharge = perMonth * months;

    // Promo: resolve and validate before any money moves. A code
    // belongs to this Companion, must be active and unexpired, and
    // each member can redeem a code once.
    interface PromoRow {
      id: string;
      kind: 'percent' | 'trial';
      percent_off: number | null;
      trial_days: number | null;
      max_redemptions: number | null;
      redeemed_count: number;
      expires_at: string | null;
    }
    let promo: PromoRow | null = null;
    if (typeof reqBody.promo_code === 'string' && reqBody.promo_code.trim()) {
      const code = reqBody.promo_code.trim().toUpperCase();
      const { data: promoData } = await svc
        .from('promo_codes')
        .select('id, kind, percent_off, trial_days, max_redemptions, redeemed_count, expires_at')
        .eq('provider_id', providerId)
        .eq('code', code)
        .eq('is_active', true)
        .maybeSingle();
      const found = (promoData as PromoRow | null) ?? null;
      if (
        !found ||
        (found.expires_at && new Date(found.expires_at).getTime() <= now.getTime()) ||
        (found.max_redemptions !== null && found.redeemed_count >= found.max_redemptions)
      ) {
        return NextResponse.json(
          { error: 'That code does not work. It may have ended or reached its limit.' },
          { status: 400 }
        );
      }
      const { data: priorUse } = await svc
        .from('promo_redemptions')
        .select('id')
        .eq('promo_id', found.id)
        .eq('user_id', user.id)
        .maybeSingle();
      if (priorUse) {
        return NextResponse.json(
          { error: 'You have already used this code.' },
          { status: 400 }
        );
      }
      promo = found;
    }

    // Trial rules: verified members only, and one trial per
    // member ever with this Companion (checked against both past
    // trial subscriptions and past trial redemptions).
    let isTrial = false;
    let trialDays = 0;
    if (promo?.kind === 'trial') {
      const { data: vetted } = await svc.rpc('is_vetted', { p_user: user.id });
      if (vetted !== true) {
        return NextResponse.json(
          { error: 'Free trials are for verified members. Verify your identity first, then use the code.' },
          { status: 403 }
        );
      }
      const { data: pastTrials } = await svc
        .from('subscriptions')
        .select('id')
        .eq('subscriber_id', user.id)
        .eq('provider_id', providerId)
        .eq('is_trial', true)
        .limit(1);
      const { data: trialPromos } = await svc
        .from('promo_codes')
        .select('id')
        .eq('provider_id', providerId)
        .eq('kind', 'trial');
      let redeemedTrial = false;
      const trialPromoIds = ((trialPromos ?? []) as { id: string }[]).map((p) => p.id);
      if (trialPromoIds.length > 0) {
        const { data: pastRedemptions } = await svc
          .from('promo_redemptions')
          .select('id')
          .eq('user_id', user.id)
          .in('promo_id', trialPromoIds)
          .limit(1);
        redeemedTrial = (pastRedemptions ?? []).length > 0;
      }
      if ((pastTrials ?? []).length > 0 || redeemedTrial) {
        return NextResponse.json(
          { error: 'You have already had a free trial with this Companion.' },
          { status: 400 }
        );
      }
      isTrial = true;
      trialDays = promo.trial_days ?? 3;
      // A trial is a single short period; bundles do not apply.
      months = 1;
    }

    // The amount charged now. A percent promo takes its cut off
    // the first month of the period; a trial charges nothing.
    let chargeNow = periodCharge;
    if (promo?.kind === 'percent' && promo.percent_off) {
      const firstMonthOff =
        perMonth - Math.floor((perMonth * (100 - promo.percent_off)) / 100);
      chargeNow = Math.max(0, periodCharge - firstMonthOff);
    }
    if (isTrial) chargeNow = 0;

    // Claim the promo redemption slot before charging, so two
    // parallel joins cannot both spend the last slot. The claim
    // is released again if the join fails below.
    let redemptionId: string | null = null;
    if (promo) {
      let claim = svc
        .from('promo_codes')
        .update({ redeemed_count: promo.redeemed_count + 1 })
        .eq('id', promo.id)
        .eq('redeemed_count', promo.redeemed_count);
      if (promo.max_redemptions !== null) {
        claim = claim.lt('redeemed_count', promo.max_redemptions);
      }
      const { data: claimed } = await claim.select('id');
      if (!claimed || claimed.length === 0) {
        return NextResponse.json(
          { error: 'That code does not work. It may have ended or reached its limit.' },
          { status: 400 }
        );
      }
      const { data: redemption, error: redemptionErr } = await svc
        .from('promo_redemptions')
        .insert({ promo_id: promo.id, user_id: user.id })
        .select('id')
        .single();
      if (redemptionErr) {
        await svc
          .from('promo_codes')
          .update({ redeemed_count: promo.redeemed_count })
          .eq('id', promo.id);
        return NextResponse.json(
          { error: 'You have already used this code.' },
          { status: 400 }
        );
      }
      redemptionId = (redemption as { id: string }).id;
    }
    const releasePromo = async () => {
      if (!promo || !redemptionId) return;
      await svc.from('promo_redemptions').delete().eq('id', redemptionId);
      await svc
        .from('promo_codes')
        .update({ redeemed_count: promo.redeemed_count })
        .eq('id', promo.id);
    };

    // Insert the row first so the ledger refs can carry its id. If
    // the charge fails, the row is deleted again below. The row's
    // price_coins is the normal per period charge (the tier price
    // over the bundle period), so renewals price correctly even
    // when a promo discounted the first period.
    const periodEnd = isTrial
      ? new Date(now.getTime() + trialDays * 24 * 3600 * 1000)
      : new Date(now.getTime() + months * 30 * 24 * 3600 * 1000);
    const { data: sub, error: insErr } = await svc
      .from('subscriptions')
      .insert({
        subscriber_id: user.id,
        provider_id: providerId,
        price_coins: periodCharge,
        status: 'active',
        current_period_end: periodEnd.toISOString(),
        tier_id: tier?.id ?? null,
        period_months: months,
        is_trial: isTrial,
        trial_ends_at: isTrial ? periodEnd.toISOString() : null,
        promo_id: promo?.id ?? null,
      })
      .select('id, current_period_end')
      .single();
    if (insErr) {
      await releasePromo();
      if ((insErr as { code?: string }).code === '23505') {
        return NextResponse.json(
          { error: 'You are already in this fan club' },
          { status: 409 }
        );
      }
      throw insErr;
    }
    if (redemptionId) {
      await svc
        .from('promo_redemptions')
        .update({ subscription_id: sub.id })
        .eq('id', redemptionId);
    }

    if (chargeNow > 0) {
      const { error: spendErr } = await svc.rpc('spend_coins', {
        p_user_id: user.id,
        p_amount: chargeNow,
        p_kind: 'subscription_charge',
        p_ref: sub.id,
        p_meta: {},
      });
      if (spendErr) {
        await svc.from('subscriptions').delete().eq('id', sub.id);
        await releasePromo();
        if (String(spendErr.message).includes('insufficient_balance')) {
          return NextResponse.json({ error: 'Not enough coins' }, { status: 402 });
        }
        throw spendErr;
      }

      // Provider share after the platform cut from platform_settings.
      const cutPct = await getCutPct(svc);
      const share = Math.floor((chargeNow * (100 - cutPct)) / 100);
      if (share > 0) {
        const { error: creditErr } = await svc.rpc('credit_coins', {
          p_user_id: providerId,
          p_amount: share,
          p_kind: 'subscription_earning',
          p_ref: sub.id,
          p_meta: {},
        });
        if (creditErr) {
          console.error('[subscriptions POST] provider credit failed', creditErr);
          await enqueueEarningRetry(svc, {
            userId: providerId,
            amount: share,
            kind: 'subscription_earning',
            ref: sub.id,
            error: creditErr.message,
          }).catch((e) => console.error('[subscriptions POST] retry queue failed', e));
        }
      }
    }

    const { data: subscriber } = await svc
      .from('profiles')
      .select('display_name')
      .eq('id', user.id)
      .maybeSingle();
    await notifyUsers({
      userIds: [providerId],
      type: 'subscription_started',
      title: 'New fan club member',
      body: isTrial
        ? `${subscriber?.display_name ?? 'Someone'} started a free trial of your fan club.`
        : `${subscriber?.display_name ?? 'Someone'} joined your fan club.`,
    }).catch(() => {});

    return NextResponse.json({
      success: true,
      subscription: {
        id: sub.id,
        status: 'active',
        cancelled: false,
        current_period_end: sub.current_period_end,
        tierId: tier?.id ?? null,
        isTrial,
        trialEndsAt: isTrial ? periodEnd.toISOString() : null,
      },
      priceCoins: monthlyPrice,
      chargedCoins: chargeNow,
    });
  } catch (e) {
    console.error('[subscriptions POST]', e);
    return NextResponse.json({ error: 'Subscribe failed' }, { status: 500 });
  }
}
