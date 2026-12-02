import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Premium (Fans Lounge) stream eligibility.
 *
 * Premium is earned, not given: a companion unlocks fans only
 * streams with digital-creator standing, not by asking and not
 * from her in-person booking history. The bar is four marks, all
 * read from her Intima record: she is ID verified, her account is
 * old enough, she has real streamed hours behind her, and she
 * carries no strikes. This evaluator is the single source of
 * truth. The create, start, schedule, and go-live routes enforce
 * it server-side, and GET /api/live/premium-status feeds the same
 * checklist to the studio UI so she can see exactly what is left.
 *
 * The numeric thresholds come from platform_settings so they can
 * be tuned from the admin panel. The constants below are only the
 * fallback when a settings row is missing.
 *
 * Strikes are upheld reports: reports an admin reviewed and
 * resolved against her, counted from live_reports (resolved rows
 * naming her as the target, or filed on one of her sessions) plus
 * the general reports table (resolved rows naming her as the
 * reported provider). A profile hidden after reports
 * (profiles.is_hidden) fails the same check outright: that flag is
 * the platform's own enforced consequence, set when open reports
 * pile up and lifted only by an admin.
 */

export interface PremiumCheck {
  key: string;
  label: string;
  passed: boolean;
  current: string;
  target: string;
}

export interface PremiumEligibility {
  eligible: boolean;
  checks: PremiumCheck[];
}

export const PREMIUM_DEFAULTS = {
  minAccountDays: 30,
  minStreamHours: 10,
};

interface Thresholds {
  minAccountDays: number;
  minStreamHours: number;
}

async function readThresholds(db: SupabaseClient): Promise<Thresholds> {
  const t: Thresholds = { ...PREMIUM_DEFAULTS };
  const { data } = await db
    .from('platform_settings')
    .select('key, value')
    .in('key', ['premium_min_account_days', 'premium_min_stream_hours']);
  const num = (v: unknown): number | null => {
    const n =
      typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
    return Number.isFinite(n) ? n : null;
  };
  for (const row of data ?? []) {
    const n = num((row as { value: unknown }).value);
    if (n === null) continue;
    switch ((row as { key: string }).key) {
      case 'premium_min_account_days':
        t.minAccountDays = n;
        break;
      case 'premium_min_stream_hours':
        t.minStreamHours = n;
        break;
    }
  }
  return t;
}

interface Standing {
  accountDays: number;
  streamHours: number;
  strikes: number;
}

/**
 * The digital record the bar is judged on: account age from the
 * profile's creation stamp, streamed hours summed over her ended
 * sessions (ended_at minus started_at), and her upheld reports.
 */
async function readStanding(
  db: SupabaseClient,
  providerId: string,
  createdAt: string | null
): Promise<Standing> {
  const accountDays = createdAt
    ? Math.max(
        0,
        Math.floor((Date.now() - new Date(createdAt).getTime()) / 86_400_000)
      )
    : 0;

  const { data: sessions } = await db
    .from('live_sessions')
    .select('id, started_at, ended_at')
    .eq('provider_id', providerId)
    .eq('status', 'ended')
    .not('ended_at', 'is', null);
  const rows = (sessions ?? []) as {
    id: string;
    started_at: string | null;
    ended_at: string | null;
  }[];
  let streamMs = 0;
  for (const s of rows) {
    if (!s.started_at || !s.ended_at) continue;
    const span = new Date(s.ended_at).getTime() - new Date(s.started_at).getTime();
    if (Number.isFinite(span) && span > 0) streamMs += span;
  }
  const streamHours = streamMs / 3_600_000;

  // Upheld reports: an admin resolved the report, which is the
  // platform's word that it stood up. Live reports count once per
  // report even when a row names her both as the target and as
  // the session host, so the ids are unioned before counting.
  const { data: allSessions } = await db
    .from('live_sessions')
    .select('id')
    .eq('provider_id', providerId);
  const sessionIds = (allSessions ?? []).map((s) => (s as { id: string }).id);
  const upheld = new Set<string>();
  const [{ data: byTarget }, { data: general }] = await Promise.all([
    db
      .from('live_reports')
      .select('id')
      .eq('target_user_id', providerId)
      .eq('status', 'resolved'),
    db
      .from('reports')
      .select('id')
      .eq('reported_provider_id', providerId)
      .eq('status', 'resolved'),
  ]);
  for (const r of byTarget ?? []) upheld.add((r as { id: string }).id);
  for (const r of general ?? []) upheld.add((r as { id: string }).id);
  if (sessionIds.length > 0) {
    const { data: bySession } = await db
      .from('live_reports')
      .select('id')
      .eq('status', 'resolved')
      .in('session_id', sessionIds);
    for (const r of bySession ?? []) upheld.add((r as { id: string }).id);
  }

  return { accountDays, streamHours, strikes: upheld.size };
}

export async function getPremiumEligibility(
  db: SupabaseClient,
  providerId: string
): Promise<PremiumEligibility> {
  const [thresholds, profileRes] = await Promise.all([
    readThresholds(db),
    db
      .from('profiles')
      .select('verification_status, sub_price_coins, is_hidden, created_at')
      .eq('id', providerId)
      .maybeSingle(),
  ]);
  const profile = profileRes.data as {
    verification_status: string | null;
    sub_price_coins: number | null;
    is_hidden: boolean | null;
    created_at: string | null;
  } | null;
  const standing = await readStanding(db, providerId, profile?.created_at ?? null);
  const t = thresholds;
  const checks: PremiumCheck[] = [];

  const verified = profile?.verification_status === 'verified';
  checks.push({
    key: 'verified',
    label: 'ID verified',
    passed: verified,
    current: verified ? 'Verified' : 'Not verified',
    target: 'Verified',
  });

  checks.push({
    key: 'account_age',
    label: `${t.minAccountDays} days on Intima`,
    passed: standing.accountDays >= t.minAccountDays,
    current: `${standing.accountDays} day${standing.accountDays === 1 ? '' : 's'}`,
    target: `${t.minAccountDays} days`,
  });

  const hoursShown = Math.round(standing.streamHours * 10) / 10;
  checks.push({
    key: 'stream_hours',
    label: `${t.minStreamHours} hours streamed live`,
    passed: standing.streamHours >= t.minStreamHours,
    current: `${hoursShown} hour${hoursShown === 1 ? '' : 's'} streamed`,
    target: `${t.minStreamHours} hours`,
  });

  const hidden = profile?.is_hidden === true;
  checks.push({
    key: 'strikes',
    label: 'No upheld reports',
    passed: !hidden && standing.strikes === 0,
    current: hidden
      ? 'Hidden after reports'
      : standing.strikes === 0
        ? 'Clean record'
        : `${standing.strikes} upheld report${standing.strikes === 1 ? '' : 's'}`,
    target: 'No upheld reports',
  });

  // The fan club price stays a requirement for a practical reason:
  // without one the subscriptions route refuses every join ("This
  // fan club is not open"), so a Fans Lounge nobody can enter
  // would be unlocked. It is the one product setting in the list;
  // the standing marks above are all earned.
  const fanPrice = profile?.sub_price_coins ?? 0;
  checks.push({
    key: 'fanclub',
    label: 'Fan club open',
    passed: fanPrice > 0,
    current: fanPrice > 0 ? `${fanPrice} coins a month` : 'Not set',
    target: 'Fan club price set',
  });

  return { eligible: checks.every((c) => c.passed), checks };
}

/** The checks she still has to clear, for 403 responses and UI copy. */
export function unmetChecks(result: PremiumEligibility): PremiumCheck[] {
  return result.checks.filter((c) => !c.passed);
}
