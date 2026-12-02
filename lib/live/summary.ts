import type { SupabaseClient } from '@supabase/supabase-js'
import { sessionLeaders, type RankedGifter } from './leaders'

/**
 * End-of-live numbers, computed once and shared by
 * /api/live/summary (one session, the host's end screen) and
 * /api/live/center (her past lives list), so the two surfaces
 * can never disagree about the same live.
 *
 * Money discipline: gross and gift count come from
 * gift_transactions (coin_cost is the burst total), and the host
 * net comes from coin_ledger itself, never from re-doing the
 * split math. send_live_gift (migration 093, kept by 095 and
 * 097) credits the recipient through credit_coins with the gift
 * transaction's id as the ledger ref, kind 'gift_receive', so a
 * session's net is exactly the sum of ledger deltas whose refs
 * are that session's gift rows paying this host. The platform
 * share is the remainder, which is how the function itself
 * splits: platform = total - host, per gift.
 */

const ROW_CAP = 20000
const REF_CHUNK = 400

export interface SessionMoney {
  giftCount: number
  grossCoins: number
  hostNetCoins: number
  platformShareCoins: number
}

/** One session's gift money for one host, net read from the ledger. */
export async function sessionMoney(
  service: SupabaseClient,
  sessionId: string,
  hostId: string
): Promise<SessionMoney> {
  const { data: txs, error } = await service
    .from('gift_transactions')
    .select('id, coin_cost')
    .eq('session_id', sessionId)
    .eq('recipient_id', hostId)
    .order('created_at', { ascending: true })
    .limit(ROW_CAP)
  if (error) throw error
  const rows = (txs ?? []) as { id: string; coin_cost: number }[]
  const grossCoins = rows.reduce((n, t) => n + (t.coin_cost ?? 0), 0)

  let hostNetCoins = 0
  const ids = rows.map((t) => t.id)
  for (let i = 0; i < ids.length; i += REF_CHUNK) {
    const chunk = ids.slice(i, i + REF_CHUNK)
    const { data: ledger, error: ledErr } = await service
      .from('coin_ledger')
      .select('delta')
      .eq('user_id', hostId)
      .eq('kind', 'gift_receive')
      .in('ref', chunk)
    if (ledErr) throw ledErr
    for (const row of (ledger ?? []) as { delta: number }[]) {
      hostNetCoins += row.delta ?? 0
    }
  }

  return {
    giftCount: rows.length,
    grossCoins,
    hostNetCoins,
    platformShareCoins: grossCoins - hostNetCoins,
  }
}

export interface SessionRow {
  id: string
  provider_id: string
  title: string
  status: string
  started_at: string
  ended_at: string | null
  peak_viewers: number | null
  like_count: number | string | null
}

export interface BestMoment {
  /** 1-based: minute 1 is the live's first minute. */
  minute: number
  coins: number
}

export interface LiveSessionSummary {
  sessionId: string
  title: string
  status: string
  startedAt: string
  endedAt: string | null
  durationSeconds: number | null
  peakViewers: number
  uniqueViewers: number
  likeCount: number
  newFollowers: number
  newFanMembers: number
  money: SessionMoney
  topGifters: RankedGifter[]
  bestMoment: BestMoment | null
  cutPct: number
  nextScheduled: { id: string; title: string; scheduledFor: string } | null
}

/** The platform gift cut, the same setting the money function reads. */
export async function readGiftCutPct(service: SupabaseClient): Promise<number> {
  try {
    const { data } = await service
      .from('platform_settings')
      .select('value')
      .eq('key', 'gift_platform_cut_pct')
      .maybeSingle()
    const raw = (data as { value?: unknown } | null)?.value
    const n = typeof raw === 'number' ? raw : Number(raw)
    if (Number.isFinite(n) && n >= 0 && n <= 100) return Math.round(n)
  } catch {
    /* fall through to the standing default */
  }
  return 50
}

/** The full end-of-live summary for one session row. */
export async function sessionSummary(
  service: SupabaseClient,
  session: SessionRow
): Promise<LiveSessionSummary> {
  const hostId = session.provider_id
  const startMs = new Date(session.started_at).getTime()
  const endIso = session.ended_at ?? new Date().toISOString()
  const endMs = new Date(endIso).getTime()

  const [money, topGifters, cutPct, viewersRes, followersRes, fansRes, allTxsRes, nextRes] =
    await Promise.all([
      sessionMoney(service, session.id, hostId),
      sessionLeaders(service, session.id, 5),
      readGiftCutPct(service),
      service
        .from('live_viewers')
        .select('user_id')
        .eq('session_id', session.id)
        .limit(ROW_CAP),
      service
        .from('broadcast_follows')
        .select('follower_id', { count: 'exact', head: true })
        .eq('provider_id', hostId)
        .gte('created_at', session.started_at)
        .lte('created_at', endIso),
      service
        .from('subscriptions')
        .select('id', { count: 'exact', head: true })
        .eq('provider_id', hostId)
        .gte('created_at', session.started_at)
        .lte('created_at', endIso),
      service
        .from('gift_transactions')
        .select('created_at, coin_cost')
        .eq('session_id', session.id)
        .order('created_at', { ascending: true })
        .limit(ROW_CAP),
      service
        .from('live_sessions')
        .select('id, title, scheduled_for')
        .eq('provider_id', hostId)
        .eq('status', 'scheduled')
        .gte('scheduled_for', new Date().toISOString())
        .order('scheduled_for', { ascending: true })
        .limit(1),
    ])

  const uniqueViewers = new Set(
    ((viewersRes.data ?? []) as { user_id: string }[]).map((r) => r.user_id)
  ).size

  // Best moment: the one-minute bucket of the live with the most
  // gift coins in it, across every gift the session took (hers
  // and any co-host's: it is the room's hottest minute).
  let bestMoment: BestMoment | null = null
  const buckets = new Map<number, number>()
  for (const t of (allTxsRes.data ?? []) as { created_at: string; coin_cost: number }[]) {
    const at = new Date(t.created_at).getTime()
    if (Number.isNaN(at) || Number.isNaN(startMs)) continue
    const bucket = Math.max(0, Math.floor((at - startMs) / 60000))
    buckets.set(bucket, (buckets.get(bucket) ?? 0) + (t.coin_cost ?? 0))
  }
  for (const [bucket, coins] of buckets) {
    if (!bestMoment || coins > bestMoment.coins) {
      bestMoment = { minute: bucket + 1, coins }
    }
  }

  const next = ((nextRes.data ?? []) as {
    id: string
    title: string
    scheduled_for: string
  }[])[0]

  return {
    sessionId: session.id,
    title: session.title,
    status: session.status,
    startedAt: session.started_at,
    endedAt: session.ended_at,
    durationSeconds:
      session.ended_at && !Number.isNaN(startMs) && !Number.isNaN(endMs)
        ? Math.max(0, Math.round((endMs - startMs) / 1000))
        : null,
    peakViewers: session.peak_viewers ?? 0,
    uniqueViewers,
    likeCount: Number(session.like_count ?? 0) || 0,
    newFollowers: followersRes.count ?? 0,
    newFanMembers: fansRes.count ?? 0,
    money,
    topGifters,
    bestMoment,
    cutPct,
    nextScheduled: next
      ? { id: next.id, title: next.title, scheduledFor: next.scheduled_for }
      : null,
  }
}

/**
 * A Companion's standing in this week's gift rankings: the same
 * window and the same host sums as /api/live/rankings?scope=week
 * (UTC midnight today, six days back, gift_transactions summed
 * per host on coin_cost). Rank counts the hosts ahead of her, so
 * tied hosts share a rank. Null rank when she took no gifts.
 */
export async function companionWeekRank(
  service: SupabaseClient,
  hostId: string
): Promise<{ rank: number | null; coins: number }> {
  const now = new Date()
  const start = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  )
  start.setUTCDate(start.getUTCDate() - 6)

  const { data, error } = await service
    .from('gift_transactions')
    .select('host_id, coin_cost')
    .gte('created_at', start.toISOString())
    .order('created_at', { ascending: false })
    .limit(ROW_CAP)
  if (error) throw error

  const totals = new Map<string, number>()
  for (const t of (data ?? []) as { host_id: string; coin_cost: number }[]) {
    totals.set(t.host_id, (totals.get(t.host_id) ?? 0) + (t.coin_cost ?? 0))
  }
  const mine = totals.get(hostId) ?? 0
  if (mine <= 0) return { rank: null, coins: 0 }
  let ahead = 0
  for (const coins of totals.values()) {
    if (coins > mine) ahead += 1
  }
  return { rank: ahead + 1, coins: mine }
}
