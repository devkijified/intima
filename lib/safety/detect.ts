import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Shared-account detection (migration 091): several companion
 * accounts run by one person is the strongest automated signal of
 * a trafficking or pimping operation, so companions who share a
 * payout bank account, a phone number, a device, or an IP address
 * land in the account_flags review queue for a human to look at.
 * Detection only flags; it never blocks, bans, or tells the
 * companions. Every function here swallows its own errors:
 * detection runs inside cash-out and page-load paths and must
 * never break them.
 */

type FlagType = 'shared_payout_account' | 'shared_phone' | 'shared_device' | 'shared_ip';

/** Flag both sides of a pair, once per pair and type while a flag is open or reviewed. */
async function flagPair(
  db: SupabaseClient,
  a: string,
  b: string,
  flagType: FlagType,
  extraDetail: Record<string, unknown>,
): Promise<void> {
  const sides: Array<[string, string]> = [
    [a, b],
    [b, a],
  ];
  for (const [userId, otherId] of sides) {
    const { data: existing } = await db
      .from('account_flags')
      .select('id, detail')
      .eq('user_id', userId)
      .eq('flag_type', flagType)
      .in('status', ['open', 'reviewed']);
    const duplicate = (existing ?? []).some(
      (f) => (f.detail as { shared_with?: unknown } | null)?.shared_with === otherId,
    );
    if (duplicate) continue;
    await db.from('account_flags').insert({
      user_id: userId,
      flag_type: flagType,
      detail: { ...extraDetail, shared_with: otherId },
    });
  }
}

/** Run every sharing check for one companion. */
export async function detectFlagsForUser(db: SupabaseClient, userId: string): Promise<void> {
  try {
    // Shared payout account: any other account that has ever asked
    // to be paid into one of her bank accounts.
    const { data: myCashouts } = await db
      .from('cashout_requests')
      .select('account_number')
      .eq('user_id', userId);
    const myAccounts = [
      ...new Set((myCashouts ?? []).map((r) => r.account_number).filter(Boolean) as string[]),
    ];
    for (const accountNumber of myAccounts) {
      const { data: rows } = await db
        .from('cashout_requests')
        .select('user_id')
        .eq('account_number', accountNumber)
        .neq('user_id', userId);
      const otherIds = [...new Set((rows ?? []).map((r) => r.user_id))];
      for (const otherId of otherIds) {
        await flagPair(db, userId, otherId, 'shared_payout_account', {
          account_last4: accountNumber.slice(-4),
        });
      }
    }

    // Shared phone: another companion profile with the same number.
    const { data: me } = await db
      .from('profiles')
      .select('phone')
      .eq('id', userId)
      .maybeSingle();
    const phone = typeof me?.phone === 'string' ? me.phone.trim() : '';
    if (phone) {
      const { data: others } = await db
        .from('profiles')
        .select('id')
        .eq('role', 'model')
        .eq('phone', phone)
        .neq('id', userId);
      for (const other of others ?? []) {
        await flagPair(db, userId, other.id, 'shared_phone', {});
      }
    }

    // Shared device or IP: another account with the same hashed signal.
    const { data: mySignals } = await db
      .from('account_signals')
      .select('kind, value_hash')
      .eq('user_id', userId);
    const seen = new Set<string>();
    for (const signal of mySignals ?? []) {
      const key = `${signal.kind}:${signal.value_hash}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const { data: rows } = await db
        .from('account_signals')
        .select('user_id')
        .eq('kind', signal.kind)
        .eq('value_hash', signal.value_hash)
        .neq('user_id', userId);
      const otherIds = [...new Set((rows ?? []).map((r) => r.user_id))];
      const flagType: FlagType = signal.kind === 'device' ? 'shared_device' : 'shared_ip';
      for (const otherId of otherIds) {
        await flagPair(db, userId, otherId, flagType, {});
      }
    }
  } catch {
    /* detection is best effort; never throw */
  }
}

/** Rescan every companion (admin-triggered; capped so it stays one request). */
export async function detectFlagsAll(db: SupabaseClient): Promise<void> {
  try {
    const { data: models } = await db
      .from('profiles')
      .select('id')
      .eq('role', 'model')
      .limit(200);
    for (const model of models ?? []) {
      await detectFlagsForUser(db, model.id);
    }
  } catch {
    /* detection is best effort; never throw */
  }
}
