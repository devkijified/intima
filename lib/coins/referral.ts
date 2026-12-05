import type { SupabaseClient } from '@supabase/supabase-js';
import { notifyUsers } from '@/lib/push-server';

/**
 * Referral rewards.
 *
 * maybeGrantReferralReward pays the one-time member referral
 * (migration 043): a member who joins through another member's
 * share link earns her referrer a coins reward, once per referred
 * member, guarded by the unique index on referral_rewards.referee_id.
 *
 * The trigger used to be the referred member's first connection,
 * then (Meetups Phase 1) her completed Verification. Verification
 * is a gated, paid flow that most members never finish, so the
 * reward effectively stopped paying. Since Standards Phase 5 the
 * trigger is the referred member's first completed coin top-up,
 * on any rail: maybeGrantReferralOnFirstTopup is called by every
 * top-up settler right after the coin_topups row lands, and it
 * grants only when that row is the member's first.
 *
 * The creator referral (a percent of the platform share on a
 * referred Companion's earnings) lives in the database instead:
 * the coin_ledger_creator_referral trigger in migration 116,
 * because earnings credits land from many places, including SQL
 * functions a TypeScript hook could never see.
 *
 * Best effort by design: any failure is logged and swallowed so
 * the triggering flow never breaks. The referral_rewards row is
 * inserted BEFORE crediting (its unique index is the double-pay
 * guard); if the credit fails, the row stays and an admin can
 * reconcile.
 */

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ReferralSource = 'connection' | 'verification' | 'topup';

export async function maybeGrantReferralReward(
  svc: SupabaseClient,
  clientId: string,
  connectionId: string | null,
  opts?: { source?: ReferralSource }
): Promise<void> {
  try {
    const { data: clientProfile } = await svc
      .from('profiles')
      .select('referred_by')
      .eq('id', clientId)
      .maybeSingle();
    const referredBy = (clientProfile as { referred_by?: string | null } | null)
      ?.referred_by?.trim();
    if (!referredBy) return;

    // referred_by stores a username from the share link (see migration
    // 043); accept a raw profile uuid too.
    let referrer: { id: string; role: string | null } | null = null;
    if (UUID_RE.test(referredBy)) {
      const { data } = await svc
        .from('profiles')
        .select('id, role')
        .eq('id', referredBy)
        .maybeSingle();
      referrer = data;
    } else {
      const { data } = await svc
        .from('profiles')
        .select('id, role')
        .eq('username', referredBy.toLowerCase())
        .maybeSingle();
      referrer = data;
    }
    if (!referrer || referrer.id === clientId) return;

    const { data: existingReward } = await svc
      .from('referral_rewards')
      .select('id')
      .eq('referee_id', clientId)
      .maybeSingle();
    if (existingReward) return;

    // Reward amounts are owner settings (Admin, Settings); the
    // literals are only the fallback when a row cannot be read.
    const { data: rewardRows } = await svc
      .from('platform_settings')
      .select('key, value')
      .in('key', ['referral_reward_companion_coins', 'referral_reward_client_coins']);
    const rewardFor = (key: string, fallback: number) => {
      const row = (rewardRows ?? []).find((r: { key: string }) => r.key === key) as { value?: unknown } | undefined;
      const v = Number(row?.value);
      return Number.isFinite(v) && v >= 0 ? Math.round(v) : fallback;
    };
    const coins = referrer.role === 'model'
      ? rewardFor('referral_reward_companion_coins', 500)
      : rewardFor('referral_reward_client_coins', 100);

    const { error: rewardErr } = await svc.from('referral_rewards').insert({
      referrer_id: referrer.id,
      referee_id: clientId,
      reward_kind: 'coins',
      coins,
      connection_id: connectionId,
    });
    if (rewardErr) {
      // Unique violation means a concurrent request already granted it.
      console.error('referral reward insert failed', rewardErr.message);
      return;
    }

    try {
      const { error: creditErr } = await svc.rpc('credit_coins', {
        p_user_id: referrer.id,
        p_amount: coins,
        p_kind: 'referral',
        p_ref: `referral-${clientId}`,
        p_meta: {
          referee_id: clientId,
          connection_id: connectionId,
          source: opts?.source ?? 'connection',
        },
      });
      if (creditErr) {
        console.error('referral credit_coins failed', creditErr.message);
      } else {
        await notifyUsers({
          userIds: [referrer.id],
          type: 'referral_reward',
          title: 'Referral reward',
          body:
            opts?.source === 'verification'
              ? `You earned ${coins} coins because someone you referred completed their Verification. The coins are in your wallet.`
              : opts?.source === 'topup'
                ? `You earned ${coins} coins because someone you referred bought coins for the first time. The coins are in your wallet.`
                : `You earned ${coins} coins because someone you referred made their first connection. The coins are in your wallet.`,
          link: '/wallet',
        }).catch(() => {});
      }
    } catch (e) {
      console.error('referral credit_coins failed', e);
    }
  } catch (e) {
    console.error('referral reward failed', e);
  }
}

/**
 * The Phase 5 trigger: call right after a member's coin_topups
 * row lands, on any rail (card, transfer, crypto). Grants the
 * member referral only when this top-up is the member's first
 * completed one. A member whose earlier top-up predates the call
 * sites simply never grants, which is correct: the reward is for
 * the first top-up, and the referral_rewards guard still caps it
 * at one per referred member ever.
 */
export async function maybeGrantReferralOnFirstTopup(
  svc: SupabaseClient,
  userId: string
): Promise<void> {
  try {
    const { count } = await svc
      .from('coin_topups')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId);
    if (count !== 1) return;
    await maybeGrantReferralReward(svc, userId, null, { source: 'topup' });
  } catch (e) {
    console.error('referral on first topup failed', e);
  }
}
