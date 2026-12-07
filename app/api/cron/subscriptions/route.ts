import { NextRequest, NextResponse } from 'next/server';
import { withCronRun } from '@/lib/cron/runs';
import { createClient as createServiceClient } from '@supabase/supabase-js';
import { notifyUsers } from '@/lib/push-server';
import { getSnapStanding, snapBlockCopy } from '@/lib/snaps/rules';
import { CLUB_COPY, POST_COPY } from '@/lib/content/copy';
import { coinsWithNgn } from '@/lib/utils/helpers';
import {
  enqueueEarningRetry,
  processEarningRetries,
} from '@/lib/subscriptions/earnings';

/**
 * Fan club renewal sweep (Phase 3, item 3.6, extends the system
 * from migration 041). Daily, bearer CRON_SECRET.
 *
 * Order of work:
 *   0. Settle any pending earning retry jobs first.
 *   1. Reminders: subscriptions with Auto renew on whose paid
 *      period ends within 3 days get one reminder per period,
 *      with the amount, its naira twin, and a Cancel link.
 *   2. Due renewals (status 'active' or 'grace', period ended):
 *      - Auto renew off: the subscription ends ('cancelled')
 *        with one notice. Access already ran to the period end.
 *      - Companion under a standing restriction: the renewal is
 *        paused ('cancelled'), the member is never charged.
 *      - Charge ok: the period rolls forward 30 days from the
 *        old end, the Companion is credited her share (or an
 *        idempotent retry job is queued when the credit fails),
 *        grace state clears, both sides are told.
 *      - Insufficient balance on an 'active' row: the row enters
 *        'grace' for 3 days and access continues. Later daily
 *        runs retry the charge (about 24 and 48 hours later on
 *        this cadence).
 *      - Insufficient balance on a 'grace' row whose grace is 3
 *        days old or more: the row lapses and the member is told.
 */

function service() {
  return createServiceClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

type Svc = ReturnType<typeof service>;

const DAY_MS = 24 * 60 * 60 * 1000;
const GRACE_MS = 3 * DAY_MS;
const REMINDER_WINDOW_MS = 3 * DAY_MS;

interface DueRow {
  id: string;
  subscriber_id: string;
  provider_id: string;
  price_coins: number;
  status: string;
  auto_renew: boolean | null;
  current_period_end: string;
  grace_started_at: string | null;
  grace_retry_count: number | null;
  renewal_reminded_at: string | null;
  tier_id: string | null;
  pending_tier_id: string | null;
  period_months: number | null;
  is_trial: boolean | null;
  trial_ends_at: string | null;
  trial_reminder_sent_at: string | null;
}

const DUE_SELECT =
  'id, subscriber_id, provider_id, price_coins, status, auto_renew, current_period_end, grace_started_at, grace_retry_count, renewal_reminded_at, tier_id, pending_tier_id, period_months, is_trial, trial_ends_at, trial_reminder_sent_at';

async function getCutPct(svc: Svc): Promise<number> {
  const { data } = await svc
    .from('platform_settings')
    .select('value')
    .eq('key', 'subscription_platform_cut_pct')
    .maybeSingle();
  const v = data?.value;
  return typeof v === 'number' && v >= 0 && v <= 100 ? v : 50;
}

async function clubNameFor(svc: Svc, providerId: string): Promise<string> {
  const { data } = await svc
    .from('profiles')
    .select('club_name, display_name')
    .eq('id', providerId)
    .maybeSingle();
  return (
    (data?.club_name as string | null) ||
    (data?.display_name as string | null) ||
    'fan club'
  );
}

async function handleGET(req: NextRequest) {
  const expected = process.env.CRON_SECRET;
  const provided = req.headers.get('authorization');
  if (!expected || provided !== `Bearer ${expected}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const svc = service();
  const now = new Date();
  const nowIso = now.toISOString();

  // 0. Earning retry jobs from earlier settlement failures.
  const retries = await processEarningRetries(svc).catch((e) => {
    console.error('[cron/subscriptions] retry pass failed', e);
    return { settled: 0, failed: 0 };
  });

  // 1. Renewal reminders, 3 days out, once per period.
  let reminded = 0;
  {
    const windowEnd = new Date(now.getTime() + REMINDER_WINDOW_MS);
    const { data: soon } = await svc
      .from('subscriptions')
      .select(DUE_SELECT)
      .eq('status', 'active')
      .eq('auto_renew', true)
      .eq('is_trial', false)
      .gt('current_period_end', nowIso)
      .lte('current_period_end', windowEnd.toISOString())
      .limit(200);
    for (const sub of (soon ?? []) as DueRow[]) {
      const periodEnd = new Date(sub.current_period_end);
      const remindedAt = sub.renewal_reminded_at
        ? new Date(sub.renewal_reminded_at).getTime()
        : 0;
      // Once per period: a reminder counts for this period only
      // when it was sent inside this period's window.
      if (remindedAt >= periodEnd.getTime() - REMINDER_WINDOW_MS) continue;
      const clubName = await clubNameFor(svc, sub.provider_id);
      const dateLabel = periodEnd.toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'long',
        timeZone: 'Africa/Lagos',
      });
      await notifyUsers({
        userIds: [sub.subscriber_id],
        type: 'subscription_renewal_reminder',
        title: CLUB_COPY.renewalReminderTitle,
        body: CLUB_COPY.renewalReminderBody(clubName, sub.price_coins, dateLabel),
        link: `/companion/${sub.provider_id}`,
      }).catch(() => {});
      await svc
        .from('subscriptions')
        .update({ renewal_reminded_at: nowIso })
        .eq('id', sub.id);
      reminded += 1;
    }
  }

  // 1b. Trial reminders (Phase 4): a trial converts only when a
  // reminder was sent 24 hours before its end, so this pass runs
  // daily and stamps trial_reminder_sent_at as it notifies.
  let trialReminded = 0;
  {
    const dayAhead = new Date(now.getTime() + DAY_MS);
    const { data: trials } = await svc
      .from('subscriptions')
      .select(DUE_SELECT)
      .eq('status', 'active')
      .eq('is_trial', true)
      .is('trial_reminder_sent_at', null)
      .gt('trial_ends_at', nowIso)
      .lte('trial_ends_at', dayAhead.toISOString())
      .limit(200);
    for (const sub of (trials ?? []) as DueRow[]) {
      const clubName = await clubNameFor(svc, sub.provider_id);
      await notifyUsers({
        userIds: [sub.subscriber_id],
        type: 'trial_reminder',
        title: POST_COPY.trialReminderTitle,
        body: POST_COPY.trialReminderBody(clubName, sub.price_coins),
        link: `/companion/${sub.provider_id}`,
      }).catch(() => {});
      await svc
        .from('subscriptions')
        .update({ trial_reminder_sent_at: nowIso })
        .eq('id', sub.id);
      trialReminded += 1;
    }
  }

  // 2. Due renewals.
  const { data: due, error } = await svc
    .from('subscriptions')
    .select(DUE_SELECT)
    .in('status', ['active', 'grace'])
    .lte('current_period_end', nowIso)
    .order('current_period_end', { ascending: true })
    .limit(200);
  if (error) {
    console.error('[cron/subscriptions] due query failed', error);
    return NextResponse.json({ error: 'Renewal sweep failed' }, { status: 500 });
  }

  let renewed = 0;
  let lapsed = 0;
  let graced = 0;
  let ended = 0;
  let paused = 0;
  let skipped = 0;
  let trialConverted = 0;
  let trialEnded = 0;
  const cutPct = await getCutPct(svc);

  for (const sub of (due ?? []) as DueRow[]) {
    const inGrace = sub.status === 'grace';
    const graceStartMs = sub.grace_started_at
      ? new Date(sub.grace_started_at).getTime()
      : 0;
    const clubName = await clubNameFor(svc, sub.provider_id);
    const periodMonths = Math.max(1, sub.period_months ?? 1);

    // Trials (Phase 4): a trial converts only when auto renew is
    // on AND the 24 hour reminder went out. Anything else ends
    // the trial here, with no charge and no grace.
    if (sub.is_trial) {
      const endTrial = async (status: 'lapsed' | 'cancelled') => {
        await svc
          .from('subscriptions')
          .update({ status })
          .eq('id', sub.id);
        await notifyUsers({
          userIds: [sub.subscriber_id],
          type: 'subscription_lapsed',
          title: POST_COPY.trialEndedTitle,
          body: POST_COPY.trialEndedBody(clubName),
          link: `/companion/${sub.provider_id}`,
        }).catch(() => {});
        trialEnded += 1;
      };
      if (sub.auto_renew === false || !sub.trial_reminder_sent_at) {
        await endTrial('lapsed');
        continue;
      }
      const standingTrial = await getSnapStanding(svc, sub.provider_id);
      if (!standingTrial.canEarn) {
        await endTrial('cancelled');
        continue;
      }
      const trialNewEnd = new Date(
        new Date(sub.current_period_end).getTime() + periodMonths * 30 * DAY_MS
      );
      const trialRef = `${sub.id}:trial:${trialNewEnd.toISOString()}`;
      const { error: trialSpendErr } = await svc.rpc('spend_coins', {
        p_user_id: sub.subscriber_id,
        p_amount: sub.price_coins,
        p_kind: 'subscription_charge',
        p_ref: trialRef,
        p_meta: {},
      });
      if (trialSpendErr) {
        await endTrial('lapsed');
        continue;
      }
      await svc
        .from('subscriptions')
        .update({
          status: 'active',
          is_trial: false,
          trial_ends_at: null,
          current_period_end: trialNewEnd.toISOString(),
          grace_started_at: null,
          grace_retry_count: 0,
        })
        .eq('id', sub.id);
      const trialShare = Math.floor((sub.price_coins * (100 - cutPct)) / 100);
      if (trialShare > 0) {
        const { error: trialCreditErr } = await svc.rpc('credit_coins', {
          p_user_id: sub.provider_id,
          p_amount: trialShare,
          p_kind: 'subscription_earning',
          p_ref: trialRef,
          p_meta: {},
        });
        if (trialCreditErr) {
          await enqueueEarningRetry(svc, {
            userId: sub.provider_id,
            amount: trialShare,
            kind: 'subscription_earning',
            ref: trialRef,
            error: trialCreditErr.message,
          }).catch((e) => console.error('[cron/subscriptions] trial retry queue failed', e));
        }
      }
      await notifyUsers({
        userIds: [sub.subscriber_id],
        type: 'subscription_renewed',
        title: 'Your free trial turned into a membership',
        body: `Your ${clubName} trial ended and your paid membership has started at ${coinsWithNgn(sub.price_coins)} a month.`,
        link: `/companion/${sub.provider_id}`,
      }).catch(() => {});
      await notifyUsers({
        userIds: [sub.provider_id],
        type: 'subscription_started',
        title: 'A trial became a paid membership',
        body: `A free trial of ${clubName} turned into a paid membership.`,
        link: '/models/subscribers',
      }).catch(() => {});
      trialConverted += 1;
      continue;
    }

    // Auto renew off: the paid period has ended, so the
    // subscription ends here. No charge, no grace.
    if (sub.auto_renew === false) {
      await svc.from('subscriptions').update({ status: 'cancelled' }).eq('id', sub.id);
      await notifyUsers({
        userIds: [sub.subscriber_id],
        type: 'subscription_lapsed',
        title: CLUB_COPY.autoRenewOffTitle,
        body: CLUB_COPY.autoRenewOffBody(clubName),
        link: `/companion/${sub.provider_id}`,
      }).catch(() => {});
      ended += 1;
      continue;
    }

    // Standing gate: never charge for a Companion under a
    // restriction. The renewal is paused, not retried.
    const standing = await getSnapStanding(svc, sub.provider_id);
    if (!standing.canEarn) {
      await svc.from('subscriptions').update({ status: 'cancelled' }).eq('id', sub.id);
      await notifyUsers({
        userIds: [sub.subscriber_id],
        type: 'subscription_paused',
        title: 'Your fan club renewal was paused',
        body: snapBlockCopy(standing.blockedBy, clubName),
        link: '/messages',
      }).catch(() => {});
      paused += 1;
      continue;
    }

    // A pending downgrade (Phase 4) lands at this renewal: the
    // charge becomes the lower tier's period price, and the row
    // takes the new tier. Bundles roll by their own period
    // length (period_months), not a flat 30 days.
    let chargeAmount = sub.price_coins;
    let applyTierId: string | null = null;
    if (sub.pending_tier_id) {
      const { data: pendingTier } = await svc
        .from('sub_tiers')
        .select('id, price_coins')
        .eq('id', sub.pending_tier_id)
        .maybeSingle();
      if (pendingTier) {
        const pt = pendingTier as { id: string; price_coins: number };
        applyTierId = pt.id;
        chargeAmount = pt.price_coins * periodMonths;
      }
    }

    const newEnd = new Date(
      new Date(sub.current_period_end).getTime() + periodMonths * 30 * DAY_MS
    );
    const { error: spendErr } = await svc.rpc('spend_coins', {
      p_user_id: sub.subscriber_id,
      p_amount: chargeAmount,
      p_kind: 'subscription_charge',
      p_ref: `${sub.id}:${newEnd.toISOString()}`,
      p_meta: {},
    });

    if (spendErr) {
      if (/insufficient/i.test(spendErr.message)) {
        if (!inGrace) {
          // First failure: enter the 3 day grace window.
          await svc
            .from('subscriptions')
            .update({
              status: 'grace',
              grace_started_at: nowIso,
              grace_retry_count: 0,
            })
            .eq('id', sub.id);
          await notifyUsers({
            userIds: [sub.subscriber_id],
            type: 'subscription_grace',
            title: CLUB_COPY.graceTitle,
            body: CLUB_COPY.graceBody(clubName, sub.price_coins),
            link: '/coins',
          }).catch(() => {});
          graced += 1;
        } else if (now.getTime() - graceStartMs >= GRACE_MS) {
          // Grace is over: lapse the subscription.
          await svc.from('subscriptions').update({ status: 'lapsed' }).eq('id', sub.id);
          await notifyUsers({
            userIds: [sub.subscriber_id],
            type: 'subscription_lapsed',
            title: CLUB_COPY.lapsedTitle,
            body: CLUB_COPY.lapsedBody(clubName),
            link: `/companion/${sub.provider_id}`,
          }).catch(() => {});
          lapsed += 1;
        } else {
          // A retry inside grace (about 24 and 48 hours on the
          // daily cadence): count it and wait for the next run.
          await svc
            .from('subscriptions')
            .update({ grace_retry_count: (sub.grace_retry_count ?? 0) + 1 })
            .eq('id', sub.id);
          skipped += 1;
        }
      } else {
        console.error('[cron/subscriptions] spend failed', sub.id, spendErr);
        skipped += 1;
      }
      continue;
    }

    // Charged: roll the period forward and clear grace state. A
    // pending downgrade lands in the same write.
    const { error: updErr } = await svc
      .from('subscriptions')
      .update({
        status: 'active',
        current_period_end: newEnd.toISOString(),
        grace_started_at: null,
        grace_retry_count: 0,
        ...(applyTierId
          ? { tier_id: applyTierId, pending_tier_id: null, price_coins: chargeAmount }
          : {}),
      })
      .eq('id', sub.id);
    if (updErr) {
      console.error('[cron/subscriptions] period update failed', sub.id, updErr);
      skipped += 1;
      continue;
    }

    // Settle the Companion's share. A failed credit becomes an
    // idempotent retry job keyed on the ledger (kind, ref) pair.
    const share = Math.floor((chargeAmount * (100 - cutPct)) / 100);
    if (share > 0) {
      const ref = `${sub.id}:${newEnd.toISOString()}`;
      const { error: creditErr } = await svc.rpc('credit_coins', {
        p_user_id: sub.provider_id,
        p_amount: share,
        p_kind: 'subscription_earning',
        p_ref: ref,
        p_meta: {},
      });
      if (creditErr) {
        console.error('[cron/subscriptions] provider credit failed', sub.id, creditErr);
        await enqueueEarningRetry(svc, {
          userId: sub.provider_id,
          amount: share,
          kind: 'subscription_earning',
          ref,
          error: creditErr.message,
        }).catch((e) => console.error('[cron/subscriptions] retry queue failed', e));
      }
    }

    await notifyUsers({
      userIds: [sub.subscriber_id],
      type: 'subscription_renewed',
      title: 'Your fan club renewed',
      body: `Your membership of ${clubName} renewed for ${coinsWithNgn(chargeAmount)}.`,
      link: `/companion/${sub.provider_id}`,
    }).catch(() => {});
    await notifyUsers({
      userIds: [sub.provider_id],
      type: 'subscription_renewed',
      title: 'A fan club membership renewed',
      body: `A membership of ${clubName} renewed.`,
      link: '/models/subscribers',
    }).catch(() => {});
    renewed += 1;
  }

  return NextResponse.json({
    ok: true,
    retriesSettled: retries.settled,
    reminded,
    trialReminded,
    trialConverted,
    trialEnded,
    renewed,
    graced,
    lapsed,
    ended,
    paused,
    skipped,
  });
}

// Cron health: every run is recorded in cron_runs (migration 112).
export const GET = (req: NextRequest) =>
  withCronRun('subscriptions', req, () => handleGET(req));
