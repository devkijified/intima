// The Verification state machine (Phase 1 of the meetups
// rebuild). One member_vetting row per attempt; the partial
// unique index in migration 108 guarantees one open row per
// member, so every function here works on that row.
//
// Money: the fee pays for the member's own government ID check.
// Card settles through the Paystack verify route and webhook,
// coins through spend_coins, and both end in
// settleVettingPayment, so a webhook delivered twice, or a
// callback plus a webhook, settles exactly once.
//
// Privacy: the full ID number and both photos exist only in
// memory during runLookup. What persists is the result, the ID
// type, the last 4 digits, and an HMAC of the number in
// identity_hashes. match_result holds only booleans, coarse
// reasons and the selfie threshold and score.
import { createHmac } from 'node:crypto';
import {
  createClient as createServiceClient,
  type SupabaseClient,
} from '@supabase/supabase-js';
import { notifyUsers } from '@/lib/push-server';
import { markIdentityChecked } from '@/lib/verification/recheck';
import { maybeGrantReferralReward } from '@/lib/payments/settleConnection';
import {
  resolvePaystackConfig,
  listRefundsForTransaction,
  refundTransaction,
  refundStateForGatewayStatus,
} from '@/lib/payments/paystack';
import {
  lookupNin,
  lookupBvn,
  lookupDriverLicence,
  matchSelfieToPhoto,
  premblyVettingConfigured,
  type PremblyLookupResult,
  type VettingIdType,
} from './prembly';
import { VETTING_COPY } from './copy';

export type { VettingIdType };

export function createVettingDb(): SupabaseClient {
  return createServiceClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } }
  );
}

export interface VettingRow {
  id: string;
  user_id: string;
  kind: 'paid' | 'companion' | 'credit' | 'grandfathered';
  status:
    | 'awaiting_payment'
    | 'paid'
    | 'verifying'
    | 'verified'
    | 'failed'
    | 'expired'
    | 'revoked'
    | 'refunded';
  fee_ngn: number;
  rail: 'card' | 'coins' | 'none' | null;
  payment_ref: string | null;
  verification_id: string | null;
  id_type: VettingIdType | null;
  id_last4: string | null;
  match_result: Record<string, unknown>;
  failure_reason: string | null;
  valid_from: string | null;
  valid_until: string | null;
  refund_state: 'none' | 'pending' | 'refunded' | 'failed';
  retry_until: string | null;
  created_at: string;
  updated_at: string;
}

const OPEN_STATUSES = ['awaiting_payment', 'paid', 'verifying', 'verified'] as const;

/** The only keys match_result may ever hold (the cron asserts this). */
export const MATCH_RESULT_KEYS = [
  'name_match',
  'dob_match',
  'age_ok',
  'selfie_match',
  'duplicate',
  'banned',
  'selfie_threshold',
  'selfie_score',
  'expiring_notified',
] as const;

async function readSetting(
  svc: SupabaseClient,
  key: string,
  fallback: number
): Promise<number> {
  const { data } = await svc
    .from('platform_settings')
    .select('value')
    .eq('key', key)
    .maybeSingle();
  const value = Number((data as { value?: unknown } | null)?.value);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

/** The Verification fee for a role, from platform_settings. */
export async function vettingFeeForRole(
  svc: SupabaseClient,
  role: string | null | undefined
): Promise<number> {
  return role === 'model'
    ? readSetting(svc, 'vetting_fee_companion_ngn', 0)
    : readSetting(svc, 'vetting_fee_member_ngn', 5000);
}

export async function vettingValidMonths(svc: SupabaseClient): Promise<number> {
  const months = await readSetting(svc, 'vetting_valid_months', 12);
  return months > 0 ? months : 12;
}

async function roleFor(svc: SupabaseClient, userId: string): Promise<string> {
  const { data } = await svc
    .from('profiles')
    .select('role')
    .eq('id', userId)
    .maybeSingle();
  return ((data as { role?: string } | null)?.role ?? 'client') as string;
}

async function loadRow(svc: SupabaseClient, vettingId: string): Promise<VettingRow | null> {
  const { data } = await svc
    .from('member_vetting')
    .select('*')
    .eq('id', vettingId)
    .maybeSingle();
  return (data as VettingRow | null) ?? null;
}

async function loadOpenRow(svc: SupabaseClient, userId: string): Promise<VettingRow | null> {
  const { data } = await svc
    .from('member_vetting')
    .select('*')
    .eq('user_id', userId)
    .in('status', OPEN_STATUSES as unknown as string[])
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  return (data as VettingRow | null) ?? null;
}

async function loadLatestRow(svc: SupabaseClient, userId: string): Promise<VettingRow | null> {
  const { data } = await svc
    .from('member_vetting')
    .select('*')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  return (data as VettingRow | null) ?? null;
}

async function updateRow(
  svc: SupabaseClient,
  vettingId: string,
  fields: Partial<VettingRow>
): Promise<void> {
  const { error } = await svc
    .from('member_vetting')
    .update({ ...fields, updated_at: new Date().toISOString() })
    .eq('id', vettingId);
  if (error) throw new Error(error.message);
}

function addDays(from: Date, days: number): Date {
  return new Date(from.getTime() + days * 24 * 60 * 60 * 1000);
}

function addMonths(from: Date, months: number): Date {
  const next = new Date(from);
  next.setMonth(next.getMonth() + months);
  return next;
}

/**
 * The moment the fee settled, derived from the row: settle
 * stamps retry_until at payment time plus 30 days, so the paid
 * moment is retry_until minus 30 days. Rows created before any
 * payment fall back to created_at.
 */
function paidAt(row: VettingRow): Date {
  if (row.retry_until) {
    return addDays(new Date(row.retry_until), -30);
  }
  return new Date(row.created_at);
}

// ---------- start ----------

export interface StartVettingResult {
  state: 'already_verified' | VettingRow['status'];
  row: VettingRow;
}

/**
 * Create the member's open vetting row, or return the one that
 * already exists. Pricing is by role; a zero fee (Companions
 * today) settles the row as paid on the spot, rail 'none'.
 */
export async function startVetting(
  svc: SupabaseClient,
  userId: string
): Promise<StartVettingResult> {
  const existing = await loadOpenRow(svc, userId);
  if (existing) {
    if (existing.status === 'verified') {
      if (existing.valid_until && new Date(existing.valid_until) > new Date()) {
        return { state: 'already_verified', row: existing };
      }
      // A verified row past its window leaves the open set so a
      // fresh row can open below.
      await updateRow(svc, existing.id, { status: 'expired' });
    } else {
      return { state: existing.status, row: existing };
    }
  }

  const role = await roleFor(svc, userId);
  const fee = await vettingFeeForRole(svc, role);
  const now = new Date();
  const { data, error } = await svc
    .from('member_vetting')
    .insert({
      user_id: userId,
      kind: role === 'model' ? 'companion' : 'paid',
      status: fee === 0 ? 'paid' : 'awaiting_payment',
      fee_ngn: fee,
      rail: fee === 0 ? 'none' : null,
      retry_until: fee === 0 ? addDays(now, 30).toISOString() : null,
    })
    .select('*')
    .single();
  if (error || !data) {
    // A concurrent start won the unique index: return its row.
    const raced = await loadOpenRow(svc, userId);
    if (raced) return { state: raced.status, row: raced };
    throw new Error(error?.message ?? 'Could not start Verification');
  }
  const row = data as VettingRow;
  return { state: row.status, row };
}

// ---------- payment settlement ----------

/**
 * Move a row from awaiting_payment to paid. Idempotent on the
 * payment reference: a second delivery finds the row already
 * paid (or further along) and changes nothing. Card references
 * are the Paystack reference stored on the row at initialize;
 * coin references are the deterministic verification-{id} ref.
 */
export async function settleVettingPayment(
  svc: SupabaseClient,
  paymentRef: string
): Promise<{ settled: boolean; already?: boolean; row?: VettingRow }> {
  let row: VettingRow | null = null;
  const { data } = await svc
    .from('member_vetting')
    .select('*')
    .eq('payment_ref', paymentRef)
    .maybeSingle();
  row = (data as VettingRow | null) ?? null;
  if (!row) {
    const match = paymentRef.match(/^verification-([0-9a-f-]{36})$/i);
    if (match) row = await loadRow(svc, match[1]);
  }
  if (!row) return { settled: false };
  if (row.status !== 'awaiting_payment') {
    return { settled: true, already: true, row };
  }
  const rail = paymentRef.startsWith('verification-') ? 'coins' : 'card';
  await updateRow(svc, row.id, {
    status: 'paid',
    rail,
    payment_ref: paymentRef,
    retry_until: addDays(new Date(), 30).toISOString(),
  });
  const updated = await loadRow(svc, row.id);
  return { settled: true, row: updated ?? row };
}

// ---------- identity hash ----------

/**
 * HMAC-SHA256 of `${id_type}:${number}`, keyed by
 * IDENTITY_HASH_SECRET. Returns null when the secret is not
 * set: callers must fail closed to manual review, never verify
 * without a hash on file.
 */
export function identityHashFor(idType: VettingIdType, number: string): string | null {
  const secret = process.env.IDENTITY_HASH_SECRET;
  if (!secret) return null;
  const normalized = number.replace(/[\s-]/g, '').toUpperCase();
  return createHmac('sha256', secret).update(`${idType}:${normalized}`).digest('hex');
}

// ---------- the lookup ----------

export interface LookupInput {
  idType: VettingIdType;
  number: string;
  legalName: string;
  dateOfBirth: string; // yyyy-mm-dd
  selfieBase64: string;
}

export interface LookupOutcome {
  ok: boolean;
  state: 'verified' | 'failed' | 'paid' | 'review';
  message: string;
  row: VettingRow | null;
}

function nameParts(name: string): { first: string; last: string } {
  const tokens = name
    .toLowerCase()
    .replace(/[^a-z\s'-]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0) return { first: '', last: '' };
  return { first: tokens[0], last: tokens[tokens.length - 1] };
}

/** Last name exact; first name exact or clearly contained. */
function namesMatch(
  memberName: string,
  officialFirst: string | null,
  officialLast: string | null
): boolean {
  if (!officialFirst || !officialLast) return false;
  const member = nameParts(memberName);
  const first = officialFirst.toLowerCase();
  const last = officialLast.toLowerCase();
  if (!member.first || !member.last) return false;
  if (member.last !== last) return false;
  if (member.first === first) return true;
  if (member.first.length >= 3 && first.length >= 3) {
    return first.includes(member.first) || member.first.includes(first);
  }
  return false;
}

function ageOn(dateOfBirth: string, on: Date): number {
  const dob = new Date(`${dateOfBirth}T00:00:00Z`);
  let age = on.getUTCFullYear() - dob.getUTCFullYear();
  const monthDiff = on.getUTCMonth() - dob.getUTCMonth();
  if (monthDiff < 0 || (monthDiff === 0 && on.getUTCDate() < dob.getUTCDate())) {
    age -= 1;
  }
  return age;
}

/**
 * Run the government ID check for a paid row, in the standing
 * order, stopping at the first failure. Retryable failures (not
 * found, name or date mismatch, no photo, selfie mismatch,
 * provider trouble) return the row to 'paid' with its 30 day
 * free retry window intact. Duplicate and banned IDs end the
 * row as 'failed'. A pass hands over to completeVetting.
 */
export async function runLookup(
  svc: SupabaseClient,
  vettingId: string,
  input: LookupInput
): Promise<LookupOutcome> {
  const row = await loadRow(svc, vettingId);
  if (!row) {
    return { ok: false, state: 'failed', message: VETTING_COPY.notVerified, row: null };
  }
  if (row.status === 'verified') {
    return { ok: true, state: 'verified', message: VETTING_COPY.alreadyVerified, row };
  }
  if (row.status !== 'paid') {
    return { ok: false, state: 'failed', message: VETTING_COPY.payFirst, row };
  }

  const normalizedNumber = input.number.replace(/[\s-]/g, '');
  const idLast4 = normalizedNumber.slice(-4);
  const idHash = identityHashFor(input.idType, normalizedNumber);

  // Fail closed: without the hash secret, or without provider
  // keys, nothing auto-verifies. The row parks in manual review.
  if (!idHash || !premblyVettingConfigured()) {
    await updateRow(svc, vettingId, {
      status: 'verifying',
      id_type: input.idType,
      id_last4: idLast4,
      failure_reason: 'review',
    });
    const parked = await loadRow(svc, vettingId);
    return { ok: false, state: 'review', message: VETTING_COPY.needsReview, row: parked };
  }

  await updateRow(svc, vettingId, {
    status: 'verifying',
    id_type: input.idType,
    id_last4: idLast4,
    failure_reason: null,
  });

  const failRetryable = async (
    reason: string,
    message: string,
    matchResult: Record<string, unknown>
  ): Promise<LookupOutcome> => {
    await updateRow(svc, vettingId, {
      status: 'paid',
      failure_reason: reason,
      match_result: matchResult,
      retry_until: row.retry_until ?? addDays(new Date(), 30).toISOString(),
    });
    const updated = await loadRow(svc, vettingId);
    return { ok: false, state: 'paid', message, row: updated };
  };

  const failTerminal = async (
    reason: 'duplicate' | 'banned',
    message: string,
    matchResult: Record<string, unknown>
  ): Promise<LookupOutcome> => {
    await updateRow(svc, vettingId, {
      status: 'failed',
      failure_reason: reason,
      match_result: matchResult,
    });
    const updated = await loadRow(svc, vettingId);
    return { ok: false, state: 'failed', message, row: updated };
  };

  // (a) The lookup must return a record.
  let record: PremblyLookupResult;
  try {
    record =
      input.idType === 'nin'
        ? await lookupNin(normalizedNumber)
        : input.idType === 'bvn'
          ? await lookupBvn(normalizedNumber)
          : await lookupDriverLicence(normalizedNumber);
  } catch {
    return failRetryable('provider_error', VETTING_COPY.providerError, {});
  }
  if (!record.found) {
    return failRetryable('not_found', VETTING_COPY.notFound, {});
  }

  // (b) Name and date of birth must match the official record.
  const matchResult: Record<string, unknown> = {};
  const nameOk = namesMatch(input.legalName, record.firstName, record.lastName);
  const dobOk = Boolean(record.dateOfBirth) && record.dateOfBirth === input.dateOfBirth;
  matchResult.name_match = nameOk;
  matchResult.dob_match = dobOk;
  if (!nameOk || !dobOk) {
    return failRetryable('name_mismatch', VETTING_COPY.nameMismatch, matchResult);
  }

  // (c) The official date of birth must show 18 or over. A
  // missing date of birth already failed the match above, so
  // reaching here means a date exists.
  const ageOk = record.dateOfBirth ? ageOn(record.dateOfBirth, new Date()) >= 18 : false;
  matchResult.age_ok = ageOk;
  if (!ageOk) {
    return failRetryable('underage', VETTING_COPY.nameMismatch, matchResult);
  }

  // (d) The official record must carry a photo.
  if (!record.photo) {
    matchResult.selfie_match = false;
    return failRetryable('no_photo', VETTING_COPY.noPhoto, matchResult);
  }

  // (e) The selfie must match the official photo at the
  // provider's pass threshold.
  let selfie: { match: boolean; confidence: number | null; threshold: number };
  try {
    selfie = await matchSelfieToPhoto(input.selfieBase64, record.photo, {
      idType: input.idType,
      number: normalizedNumber,
    });
  } catch {
    return failRetryable('provider_error', VETTING_COPY.providerError, matchResult);
  }
  const selfieOk =
    selfie.match && (selfie.confidence === null || selfie.confidence >= selfie.threshold);
  matchResult.selfie_match = selfieOk;
  matchResult.selfie_threshold = selfie.threshold;
  if (selfie.confidence !== null) matchResult.selfie_score = selfie.confidence;
  if (!selfieOk) {
    return failRetryable('selfie_mismatch', VETTING_COPY.selfieMismatch, matchResult);
  }

  // (f) The same ID on another account is refused.
  const { data: hashRow } = await svc
    .from('identity_hashes')
    .select('user_id')
    .eq('id_hash', idHash)
    .maybeSingle();
  if (hashRow && (hashRow as { user_id: string }).user_id !== row.user_id) {
    matchResult.duplicate = true;
    return failTerminal('duplicate', VETTING_COPY.duplicate, matchResult);
  }

  // (g) A banned ID gets only the neutral sentence.
  const { data: banRow } = await svc
    .from('account_bans')
    .select('id')
    .eq('id_hash', idHash)
    .is('lifted_at', null)
    .limit(1)
    .maybeSingle();
  if (banRow) {
    matchResult.banned = true;
    return failTerminal('banned', VETTING_COPY.blocked, matchResult);
  }

  return completeVetting(svc, row, {
    idType: input.idType,
    idLast4,
    idHash,
    matchResult,
    selfieScore: selfie.confidence,
  });
}

// ---------- completion ----------

export interface CompleteVettingInput {
  idType: VettingIdType;
  idLast4: string;
  idHash: string;
  matchResult: Record<string, unknown>;
  selfieScore: number | null;
}

/**
 * Apply a passing check: the vetting row verifies for the
 * settings window, the identity hash lands, a verifications row
 * records the decision in the same shape the older flow writes,
 * the profile syncs (verification_status, is_verified and
 * vetted_until), the member is told, and the referral reward
 * fires for a referred member's first completed Verification.
 */
export async function completeVetting(
  svc: SupabaseClient,
  row: VettingRow,
  input: CompleteVettingInput
): Promise<LookupOutcome> {
  if (!process.env.IDENTITY_HASH_SECRET) {
    await updateRow(svc, row.id, { status: 'verifying', failure_reason: 'review' });
    const parked = await loadRow(svc, row.id);
    return { ok: false, state: 'review', message: VETTING_COPY.needsReview, row: parked };
  }

  const months = await vettingValidMonths(svc);
  const now = new Date();
  const validUntil = addMonths(now, months);

  const { error: hashError } = await svc.from('identity_hashes').upsert(
    {
      user_id: row.user_id,
      id_type: input.idType,
      id_last4: input.idLast4,
      id_hash: input.idHash,
    },
    { onConflict: 'user_id' }
  );
  if (hashError) throw new Error(hashError.message);

  // The decision record, in the verifications shape: created as
  // the member_vetting decision, then stamped approved with the
  // provider fields, mirroring how applyVerificationDecision
  // leaves a decided row.
  const { data: verification, error: verificationError } = await svc
    .from('verifications')
    .insert({
      provider_id: row.user_id,
      status: 'pending',
      id_type: input.idType,
      purpose: 'member_vetting',
      member_vetting_id: row.id,
    })
    .select('id')
    .single();
  if (verificationError || !verification) {
    throw new Error(verificationError?.message ?? 'Could not record the check');
  }
  const verificationId = (verification as { id: string }).id;
  await svc
    .from('verifications')
    .update({
      status: 'approved',
      reviewed_at: now.toISOString(),
      automation_status: 'approved',
      provider: 'prembly',
      provider_result: input.matchResult,
      provider_confidence: input.selfieScore,
      decision_source: 'prembly',
      automated_at: now.toISOString(),
    })
    .eq('id', verificationId);

  await updateRow(svc, row.id, {
    status: 'verified',
    verification_id: verificationId,
    id_type: input.idType,
    id_last4: input.idLast4,
    match_result: input.matchResult,
    failure_reason: null,
    valid_from: now.toISOString(),
    valid_until: validUntil.toISOString(),
  });

  const { error: profileError } = await svc
    .from('profiles')
    .update({
      verification_status: 'verified',
      is_verified: true,
      vetted_until: validUntil.toISOString(),
    })
    .eq('id', row.user_id);
  if (profileError) throw new Error(profileError.message);

  // A passed check starts the 30 day identity recheck clock
  // (migration 091), exactly as the older flow does on approval.
  await markIdentityChecked(svc, row.user_id);

  await notifyUsers({
    userIds: [row.user_id],
    type: 'vetting_verified',
    title: 'You are verified',
    body: `Your government ID check passed. You are verified until ${validUntil.toLocaleDateString(
      'en-NG',
      { day: 'numeric', month: 'long', year: 'numeric' }
    )}.`,
    link: '/verification',
  }).catch(() => {});

  // The referral reward moved here from the first connection:
  // it fires when the referred person completes Verification.
  // Same settings, same one-per-referee guard.
  await maybeGrantReferralReward(svc, row.user_id, null, {
    source: 'verification',
  }).catch(() => {});

  const updated = await loadRow(svc, row.id);
  return {
    ok: true,
    state: 'verified',
    message: VETTING_COPY.alreadyVerified,
    row: updated,
  };
}

// ---------- revoke and refund ----------

/**
 * Revoke a member's Verification (admin action). The vetting
 * row leaves verified standing and the profile's vetted_until
 * clears; the older identity badge is a separate axis and is
 * left alone.
 */
export async function revokeVetting(
  svc: SupabaseClient,
  userId: string,
  reason: string
): Promise<boolean> {
  const row = await loadOpenRow(svc, userId);
  if (!row || row.status !== 'verified') return false;
  await updateRow(svc, row.id, { status: 'revoked', failure_reason: reason });
  await svc
    .from('profiles')
    .update({ vetted_until: null })
    .eq('id', userId)
    .eq('vetted_until', row.valid_until as string);
  return true;
}

export interface RefundOutcome {
  ok: boolean;
  state: 'refunded' | 'pending' | 'failed' | 'completed' | 'too_early' | 'nothing';
  message: string;
}

/**
 * The Verification refund policy: a completed check never
 * refunds. A failed check, or a check with no terminal verdict
 * once vetting_refund_window_days have passed since payment,
 * refunds 100 percent through the original rail. Card refunds
 * adopt a gateway refund that already exists before creating
 * another; coin refunds credit through credit_coins with a
 * deterministic ref, so a retry can never pay twice.
 */
export async function refundVetting(
  svc: SupabaseClient,
  vettingId: string
): Promise<RefundOutcome> {
  const row = await loadRow(svc, vettingId);
  if (!row) return { ok: false, state: 'nothing', message: VETTING_COPY.nothingToRefund };
  if (row.status === 'verified') {
    return { ok: false, state: 'completed', message: VETTING_COPY.refundCompleted };
  }
  if (row.refund_state === 'refunded') {
    return { ok: true, state: 'refunded', message: VETTING_COPY.refundDone };
  }
  if (row.fee_ngn <= 0 || !row.rail || row.rail === 'none' || !row.payment_ref) {
    return { ok: false, state: 'nothing', message: VETTING_COPY.nothingToRefund };
  }

  const windowDays = await readSetting(svc, 'vetting_refund_window_days', 7);
  const stuck = addDays(paidAt(row), windowDays) <= new Date();
  if (row.status !== 'failed' && !stuck) {
    return { ok: false, state: 'too_early', message: VETTING_COPY.refundTooEarly };
  }

  if (row.rail === 'coins') {
    const coins = Math.round(row.fee_ngn / 10);
    const { error } = await svc.rpc('credit_coins', {
      p_user_id: row.user_id,
      p_amount: coins,
      p_kind: 'verification_fee',
      p_ref: `verification-refund-${row.id}`,
      p_meta: { vetting_id: row.id },
    });
    if (error) {
      await updateRow(svc, row.id, { refund_state: 'failed' });
      return { ok: false, state: 'failed', message: VETTING_COPY.refundFailed };
    }
    await updateRow(svc, row.id, { refund_state: 'refunded', status: 'refunded' });
    return { ok: true, state: 'refunded', message: VETTING_COPY.refundDone };
  }

  // Card rail.
  const config = await resolvePaystackConfig(svc);
  const existing = await listRefundsForTransaction(row.payment_ref, config);
  const live = existing.find(
    (r) => refundStateForGatewayStatus(r.status) !== 'failed'
  );
  if (live) {
    const state = refundStateForGatewayStatus(live.status);
    if (state === 'refunded') {
      await updateRow(svc, row.id, { refund_state: 'refunded', status: 'refunded' });
      return { ok: true, state: 'refunded', message: VETTING_COPY.refundDone };
    }
    await updateRow(svc, row.id, { refund_state: 'pending' });
    return { ok: true, state: 'pending', message: VETTING_COPY.refundPending };
  }
  try {
    const result = await refundTransaction(row.payment_ref, row.fee_ngn * 100, config);
    if (result.status === 'success') {
      await updateRow(svc, row.id, { refund_state: 'refunded', status: 'refunded' });
      return { ok: true, state: 'refunded', message: VETTING_COPY.refundDone };
    }
    if (result.status === 'pending') {
      await updateRow(svc, row.id, { refund_state: 'pending' });
      return { ok: true, state: 'pending', message: VETTING_COPY.refundPending };
    }
    await updateRow(svc, row.id, { refund_state: 'failed' });
    return { ok: false, state: 'failed', message: VETTING_COPY.refundFailed };
  } catch {
    await updateRow(svc, row.id, { refund_state: 'failed' });
    return { ok: false, state: 'failed', message: VETTING_COPY.refundFailed };
  }
}

// ---------- reads ----------

/** The database is_vetted function, for routes and gates. */
export async function isVetted(svc: SupabaseClient, userId: string): Promise<boolean> {
  const { data, error } = await svc.rpc('is_vetted', { p_user: userId });
  if (error) return false;
  return data === true;
}

export interface VettingStatePayload {
  state: string;
  status: VettingRow['status'] | 'not_started';
  vettingId: string | null;
  feeNgn: number;
  feeCoins: number;
  validMonths: number;
  validUntil: string | null;
  retryUntil: string | null;
  failureReason: string | null;
  role: string;
}

/** The shape the vetting routes answer with. */
export async function vettingStatePayload(
  svc: SupabaseClient,
  userId: string,
  row: VettingRow | null
): Promise<VettingStatePayload> {
  const role = await roleFor(svc, userId);
  const fee = row ? row.fee_ngn : await vettingFeeForRole(svc, role);
  const months = await vettingValidMonths(svc);
  let state: string = row ? row.status : 'not_started';
  if (
    row?.status === 'verified' &&
    row.valid_until &&
    new Date(row.valid_until) > new Date()
  ) {
    state = 'already_verified';
  }
  if (row?.status === 'verifying' && row.failure_reason === 'review') {
    state = 'review';
  }
  return {
    state,
    status: row ? row.status : 'not_started',
    vettingId: row ? row.id : null,
    feeNgn: fee,
    feeCoins: Math.round(fee / 10),
    validMonths: months,
    validUntil: row?.valid_until ?? null,
    retryUntil: row?.retry_until ?? null,
    failureReason: row?.failure_reason ?? null,
    role,
  };
}

export { loadLatestRow, loadOpenRow, loadRow, updateRow, paidAt };
