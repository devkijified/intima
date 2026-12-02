import type { SupabaseClient } from '@supabase/supabase-js'
import { ANON_PATRON_NAME } from './access'

/**
 * Gift ranking aggregation shared by /api/live/leaders (one
 * session) and /api/live/rankings (today and this week windows).
 * One implementation so the masking can never drift between
 * surfaces: gift_transactions sums tie to the coin_cost column
 * exactly (coin_cost is the burst total; quantity is already
 * multiplied in), public gifts rank under the sender's name, and
 * anonymous gifts rank in a separate masked bucket per real
 * sender: the entry is named "A Patron", carries no avatar, and
 * its userId is a synthetic per-response key, so an anonymous
 * patron's identity never leaves the server and the named total
 * can never reveal the masked one.
 */
export interface RankedGifter {
  userId: string
  name: string
  coins: number
  gifts: number
  level: number
  avatar: string | null
}

export interface GiftTxRow {
  sender_id: string
  coin_cost: number
  anonymous?: boolean | null
}

type Totals = Map<string, { coins: number; gifts: number }>

function bucket(txs: GiftTxRow[]): { named: Totals; anon: Totals } {
  const named: Totals = new Map()
  const anon: Totals = new Map()
  for (const t of txs) {
    const map = t.anonymous ? anon : named
    const cur = map.get(t.sender_id) ?? { coins: 0, gifts: 0 }
    cur.coins += t.coin_cost
    cur.gifts += 1
    map.set(t.sender_id, cur)
  }
  return { named, anon }
}

/** Rank already-fetched gift rows into display entries. */
export async function rankGifters(
  service: SupabaseClient,
  txs: GiftTxRow[],
  limit = 10
): Promise<RankedGifter[]> {
  const { named, anon } = bucket(txs)
  const ids = [...new Set([...named.keys(), ...anon.keys()])]
  if (ids.length === 0) return []

  const [{ data: profs }, { data: stats }] = await Promise.all([
    service.from('profiles').select('id, display_name, avatar_url').in('id', ids),
    service.from('gifter_stats').select('user_id, level').in('user_id', ids),
  ])
  const names = new Map<string, string>()
  const avatars = new Map<string, string | null>()
  for (const p of (profs ?? []) as {
    id: string
    display_name: string | null
    avatar_url: string | null
  }[]) {
    names.set(p.id, p.display_name ?? 'Someone')
    avatars.set(p.id, p.avatar_url ?? null)
  }
  const levels = new Map<string, number>()
  for (const s of (stats ?? []) as { user_id: string; level: number }[]) {
    levels.set(s.user_id, s.level)
  }

  const namedEntries: RankedGifter[] = [...named.keys()].map((id) => ({
    userId: id,
    name: names.get(id) ?? 'Someone',
    coins: named.get(id)!.coins,
    gifts: named.get(id)!.gifts,
    level: levels.get(id) ?? 1,
    avatar: avatars.get(id) ?? null,
  }))
  // Masked entries: no name, no avatar, no real id. The level
  // (the VIP tier) still shows: an anonymous patron appears as
  // "A Patron" with their tier chip.
  const maskedEntries: RankedGifter[] = [...anon.keys()].map((id, i) => ({
    userId: `patron-${i + 1}`,
    name: ANON_PATRON_NAME,
    coins: anon.get(id)!.coins,
    gifts: anon.get(id)!.gifts,
    level: levels.get(id) ?? 1,
    avatar: null as string | null,
  }))
  return [...namedEntries, ...maskedEntries]
    .sort((a, b) => b.coins - a.coins)
    .slice(0, limit)
}

/** Top gifters for one live session, from its gift rows. */
export async function sessionLeaders(
  service: SupabaseClient,
  sessionId: string,
  limit = 10
): Promise<RankedGifter[]> {
  const { data: txs, error } = await service
    .from('gift_transactions')
    .select('sender_id, coin_cost, anonymous')
    .eq('session_id', sessionId)
    .order('created_at', { ascending: false })
    .limit(5000)
  if (error) throw error
  return rankGifters(service, (txs ?? []) as GiftTxRow[], limit)
}
