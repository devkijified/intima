import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Live stage acceptance (Standards Phase 5): a member who joins
 * a live stage with video, as a guest or as a co-host, must be a
 * verified member, and her joining leaves a stored acceptance
 * record in live_guest_acceptances. Verified member means she
 * passed the member Verification (the is_vetted function from
 * migration 108) or she is a Companion whose profile stands
 * verified. The guests route keeps its stricter verified
 * Companion bar for video guests; this helper is the floor both
 * routes share for the record.
 */

export async function isVerifiedMember(
  svc: SupabaseClient,
  userId: string
): Promise<boolean> {
  const { data: vetted } = await svc.rpc('is_vetted', { p_user: userId });
  if (vetted === true) return true;
  const { data } = await svc
    .from('profiles')
    .select('is_verified, verification_status')
    .eq('id', userId)
    .maybeSingle();
  if (!data) return false;
  const p = data as {
    is_verified: boolean | null;
    verification_status: string | null;
  };
  return p.is_verified === true || p.verification_status === 'verified';
}

/** Store (or refresh) the acceptance record for a stage join. */
export async function recordStageAcceptance(
  svc: SupabaseClient,
  userId: string,
  sessionId: string,
  role: 'guest' | 'cohost'
): Promise<void> {
  const { error } = await svc.from('live_guest_acceptances').upsert(
    { user_id: userId, session_id: sessionId, role },
    { onConflict: 'user_id,session_id,role' }
  );
  if (error) {
    console.error('[live acceptance] record failed', error.message);
  }
}
