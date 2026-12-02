import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Identity recheck bookkeeping on profiles (migration 091).
 *
 * A verified companion is rechecked on a 30-day cycle, and sooner
 * when something identity-shaped changes: her payout bank details
 * or her profile photo. The columns may not exist yet on a database
 * that has not run migration 091, so both helpers swallow every
 * error: a missed bookkeeping write must never break a verification
 * decision or a profile save. Callers that GATE on the due date
 * (the cash-out route) read it defensively for the same reason.
 */

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

/** Record a passed identity check: stamp now, next recheck in 30 days. */
export async function markIdentityChecked(db: SupabaseClient, userId: string): Promise<void> {
  try {
    const now = new Date();
    await db
      .from('profiles')
      .update({
        last_identity_check_at: now.toISOString(),
        identity_recheck_due_at: new Date(now.getTime() + THIRTY_DAYS_MS).toISOString(),
        identity_recheck_reason: null,
      })
      .eq('id', userId);
  } catch {
    /* bookkeeping only; never break the caller's flow */
  }
}

/** Make a recheck due right now, with the reason ('payout_change', 'photo_change'). */
export async function requireIdentityRecheck(
  db: SupabaseClient,
  userId: string,
  reason: string,
): Promise<void> {
  try {
    await db
      .from('profiles')
      .update({
        identity_recheck_due_at: new Date().toISOString(),
        identity_recheck_reason: reason,
      })
      .eq('id', userId);
  } catch {
    /* bookkeeping only; never break the caller's flow */
  }
}
