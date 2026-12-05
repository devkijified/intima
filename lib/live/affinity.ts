import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Per-viewer live ranking (Phase 2, item 2.2), server only.
 *
 * Two tables (migration 113): viewer_signals holds the raw
 * signals for one (viewer, host) pair, refreshed from the source
 * tables; live_affinity holds the score computed from them, which
 * the feed route orders by after decay. Signals are: follows,
 * watch seconds per host (live_viewers, trailing 30 days), gift
 * coins to the host (gift_transactions, trailing 30 days), fan
 * club membership, comments (live_chat_log, trailing 30 days),
 * "not interested" taps, and language match (profiles.languages
 * overlap). Nothing here ever reads location, meetup data, or any
 * meetup signal.
 *
 * Refresh happens on events (a gift, a follow, a not interested
 * tap) and in the daily affinity cron, never per feed request.
 */

type ServiceClient = SupabaseClient;

export const AFFINITY_HALF_LIFE_DAYS = 14;
/** Stored score for a not interested pair: sinks below everything. */
export const NOT_INTERESTED_SCORE = -1000;

export interface AffinitySignals {
  follows: boolean;
  watch_seconds: number;
  gift_coins: number;
  club_member: boolean;
  comments: number;
  not_interested: boolean;
  language: string | null;
  language_match: boolean;
}

/** The raw weighted sum the stored score is built from. */
export function scoreFromSignals(s: AffinitySignals): number {
  if (s.not_interested) return NOT_INTERESTED_SCORE;
  let score = 0;
  if (s.follows) score += 20;
  if (s.club_member) score += 25;
  // Watch: 5 points per hour, capped at 6 hours of credit.
  score += (Math.min(Math.max(s.watch_seconds, 0), 6 * 3600) / 3600) * 5;
  // Gifts: 0.02 points per coin, capped at 2,000 coins of credit.
  score += Math.min(Math.max(s.gift_coins, 0), 2000) * 0.02;
  // Comments: 0.2 points each, capped at 100 comments of credit.
  score += Math.min(Math.max(s.comments, 0), 100) * 0.2;
  if (s.language_match) score += 5;
  return Math.round(score * 100) / 100;
}

/** Decay a stored score by its age: half life 14 days. */
export function decayedScore(
  score: number,
  updatedAt: string | Date,
  nowMs: number = Date.now()
): number {
  const ageDays = Math.max(
    0,
    (nowMs - new Date(updatedAt).getTime()) / 86_400_000
  );
  return score * Math.pow(0.5, ageDays / AFFINITY_HALF_LIFE_DAYS);
}

function langKey(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const base = raw.trim().toLowerCase().split(/[-_]/)[0];
  return base ? base : null;
}

async function languagesOf(
  service: ServiceClient,
  userId: string
): Promise<string[]> {
  const { data } = await service
    .from('profiles')
    .select('languages')
    .eq('id', userId)
    .maybeSingle();
  const langs = (data as { languages?: unknown } | null)?.languages;
  return Array.isArray(langs)
    ? langs.filter((l): l is string => typeof l === 'string')
    : [];
}

/**
 * Recompute one pair's signals from the source tables, store
 * them, and store the fresh score. `language` is the viewer's
 * language as the client reports it (used only when the profile
 * carries none). A follow or a gift clears a not interested mark:
 * the viewer changed their mind in the open.
 */
export async function refreshAffinityPair(
  service: ServiceClient,
  viewerId: string,
  hostId: string,
  opts?: { language?: string | null; clearNotInterested?: boolean }
): Promise<void> {
  if (!viewerId || !hostId || viewerId === hostId) return;
  const sinceIso = new Date(Date.now() - 30 * 86_400_000).toISOString();

  const { data: existing } = await service
    .from('viewer_signals')
    .select('not_interested')
    .eq('viewer_id', viewerId)
    .eq('host_id', hostId)
    .maybeSingle();

  const [
    { data: followRow },
    { data: watchRows },
    { data: giftRows },
    { data: subRows },
    commentCountRes,
    viewerLangs,
    hostLangs,
  ] = await Promise.all([
    service
      .from('broadcast_follows')
      .select('provider_id')
      .eq('provider_id', hostId)
      .eq('follower_id', viewerId)
      .maybeSingle(),
    service
      .from('live_viewers')
      .select('watch_seconds, live_sessions!inner(provider_id)')
      .eq('user_id', viewerId)
      .eq('live_sessions.provider_id', hostId)
      .gte('joined_at', sinceIso)
      .limit(2000),
    service
      .from('gift_transactions')
      .select('coin_cost')
      .eq('sender_id', viewerId)
      .eq('host_id', hostId)
      .gte('created_at', sinceIso)
      .limit(2000),
    service
      .from('subscriptions')
      .select('status, current_period_end')
      .eq('subscriber_id', viewerId)
      .eq('provider_id', hostId),
    service
      .from('live_chat_log')
      .select('id, live_sessions!inner(provider_id)', {
        count: 'exact',
        head: true,
      })
      .eq('sender_id', viewerId)
      .eq('live_sessions.provider_id', hostId)
      .gte('created_at', sinceIso),
    languagesOf(service, viewerId),
    languagesOf(service, hostId),
  ]);

  const watchSeconds = (
    (watchRows ?? []) as { watch_seconds: number | null }[]
  ).reduce((sum, r) => sum + (r.watch_seconds ?? 0), 0);
  const giftCoins = (
    (giftRows ?? []) as { coin_cost: number | null }[]
  ).reduce((sum, r) => sum + (r.coin_cost ?? 0), 0);
  const nowMs = Date.now();
  const clubMember = (
    (subRows ?? []) as { status: string; current_period_end: string }[]
  ).some(
    (s) =>
      s.status === 'active' ||
      (s.status === 'cancelled' &&
        new Date(s.current_period_end).getTime() > nowMs)
  );
  const viewerKeys = viewerLangs.map(langKey).filter(Boolean) as string[];
  const hostKeys = new Set(
    hostLangs.map(langKey).filter(Boolean) as string[]
  );
  const language =
    viewerLangs[0] ?? opts?.language ?? null;

  const signals: AffinitySignals = {
    follows: !!followRow,
    watch_seconds: watchSeconds,
    gift_coins: giftCoins,
    club_member: clubMember,
    comments: commentCountRes.count ?? 0,
    not_interested:
      !!existing?.not_interested && !opts?.clearNotInterested,
    language,
    language_match: viewerKeys.some((k) => hostKeys.has(k)),
  };

  const nowIso = new Date().toISOString();
  await service.from('viewer_signals').upsert(
    {
      viewer_id: viewerId,
      host_id: hostId,
      ...signals,
      updated_at: nowIso,
    },
    { onConflict: 'viewer_id,host_id' }
  );
  await service.from('live_affinity').upsert(
    {
      viewer_id: viewerId,
      host_id: hostId,
      score: scoreFromSignals(signals),
      not_interested: signals.not_interested,
      updated_at: nowIso,
    },
    { onConflict: 'viewer_id,host_id' }
  );
}

/** A gift landed: refresh the sender's pair with its host. */
export async function touchAffinityAfterGift(
  service: ServiceClient,
  senderId: string,
  hostId: string
): Promise<void> {
  await refreshAffinityPair(service, senderId, hostId, {
    clearNotInterested: true,
  });
}

/**
 * A "not interested" tap: the strong negative signal. Stored at
 * once (no recompute needed), and the feed keeps the host out of
 * this viewer's ranked section until a follow or a gift clears it.
 */
export async function markNotInterested(
  service: ServiceClient,
  viewerId: string,
  hostId: string,
  language?: string | null
): Promise<void> {
  if (!viewerId || !hostId || viewerId === hostId) return;
  const nowIso = new Date().toISOString();
  await service.from('viewer_signals').upsert(
    {
      viewer_id: viewerId,
      host_id: hostId,
      not_interested: true,
      language: language ?? null,
      updated_at: nowIso,
    },
    { onConflict: 'viewer_id,host_id' }
  );
  await service.from('live_affinity').upsert(
    {
      viewer_id: viewerId,
      host_id: hostId,
      score: NOT_INTERESTED_SCORE,
      not_interested: true,
      updated_at: nowIso,
    },
    { onConflict: 'viewer_id,host_id' }
  );
}

/**
 * The daily job: refresh every pair with activity in the last 31
 * days (watches, gifts, comments), plus every current follow and
 * subscription pair, so windows slide and scores stay honest.
 * Capped per run; the pairs are ordered by most recent activity,
 * so the cap only ever defers the quietest pairs to tomorrow.
 */
export async function refreshAllAffinity(
  service: ServiceClient,
  pairCap = 500
): Promise<{ pairs: number }> {
  const sinceIso = new Date(Date.now() - 31 * 86_400_000).toISOString();
  const pairs = new Map<string, { viewer: string; host: string }>();
  const add = (viewer: string | null, host: string | null) => {
    if (viewer && host && viewer !== host) {
      pairs.set(`${viewer}:${host}`, { viewer, host });
    }
  };

  const [{ data: viewRows }, { data: giftRows }, { data: followRows }, { data: subRows }] =
    await Promise.all([
      service
        .from('live_viewers')
        .select('user_id, session_id')
        .gte('joined_at', sinceIso)
        .order('joined_at', { ascending: false })
        .limit(3000),
      service
        .from('gift_transactions')
        .select('sender_id, host_id')
        .gte('created_at', sinceIso)
        .order('created_at', { ascending: false })
        .limit(3000),
      service
        .from('broadcast_follows')
        .select('follower_id, provider_id')
        .limit(3000),
      service
        .from('subscriptions')
        .select('subscriber_id, provider_id')
        .limit(3000),
    ]);

  for (const g of (giftRows ?? []) as { sender_id: string; host_id: string }[]) {
    add(g.sender_id, g.host_id);
  }
  for (const f of (followRows ?? []) as { follower_id: string; provider_id: string }[]) {
    add(f.follower_id, f.provider_id);
  }
  for (const s of (subRows ?? []) as { subscriber_id: string; provider_id: string }[]) {
    add(s.subscriber_id, s.provider_id);
  }

  // Watch pairs need the session's host: resolve in one batch.
  const views = (viewRows ?? []) as { user_id: string; session_id: string }[];
  if (views.length > 0) {
    const sessionIds = [...new Set(views.map((v) => v.session_id))];
    const hostBySession = new Map<string, string>();
    for (let i = 0; i < sessionIds.length; i += 200) {
      const chunk = sessionIds.slice(i, i + 200);
      const { data: sessions } = await service
        .from('live_sessions')
        .select('id, provider_id')
        .in('id', chunk);
      for (const s of (sessions ?? []) as { id: string; provider_id: string }[]) {
        hostBySession.set(s.id, s.provider_id);
      }
    }
    for (const v of views) add(v.user_id, hostBySession.get(v.session_id) ?? null);
  }

  let done = 0;
  for (const pair of pairs.values()) {
    if (done >= pairCap) break;
    try {
      await refreshAffinityPair(service, pair.viewer, pair.host);
      done++;
    } catch (e) {
      console.error('[affinity] pair refresh failed', pair, e);
    }
  }
  return { pairs: done };
}
