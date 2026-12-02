import type { RankedGifter } from './leaders'

/**
 * The Live Match shape shared by the match API route, the room
 * packets, and the MatchBar (Phase 3, item 3.2; replaces PK).
 *
 * A match runs inside ONE room, the inviter's: host_a holds the
 * room, host_b joins it as a video co-host when she accepts.
 * Scores live on the live_matches row and move only inside
 * send_live_gift (migration 097); clients render them, never
 * compute them. Status flows pending, active, then ended (the
 * clock ran out) or forfeited (a host left; the other side
 * wins). A tie ends with winnerId null.
 */
export type LiveMatchStatus =
  | 'pending'
  | 'active'
  | 'declined'
  | 'ended'
  | 'forfeited'

export interface MatchHostInfo {
  id: string
  name: string
  avatar: string | null
}

/** One side's top contributor, ranked exactly like the leaders. */
export type MatchContributor = RankedGifter

export interface LiveMatchState {
  id: string
  sessionId: string
  status: LiveMatchStatus
  hostA: MatchHostInfo
  hostB: MatchHostInfo
  durationSeconds: number
  startsAt: string | null
  endsAt: string | null
  /** When the match was decided (decline, forfeit, finalization). */
  decidedAt: string | null
  scoreA: number
  scoreB: number
  winnerId: string | null
  /** The top sender across both sides, once the match has ended. */
  mvp: MatchContributor | null
  topA: MatchContributor[]
  topB: MatchContributor[]
}

/** A live_matches row as PostgREST returns it. */
export interface LiveMatchRow {
  id: string
  session_id: string
  host_a: string
  host_b: string
  status: string
  duration_seconds: number
  starts_at: string | null
  ends_at: string | null
  score_a: number | string
  score_b: number | string
  winner_id: string | null
  mvp_user_id: string | null
  created_at: string
  decided_at: string | null
}

export const MATCH_SELECT =
  'id, session_id, host_a, host_b, status, duration_seconds, starts_at, ends_at, score_a, score_b, winner_id, mvp_user_id, created_at, decided_at'

export function shapeMatch(
  row: LiveMatchRow,
  hosts: Map<string, MatchHostInfo>,
  extras?: {
    mvp?: MatchContributor | null
    topA?: MatchContributor[]
    topB?: MatchContributor[]
  }
): LiveMatchState {
  const fallback = (id: string): MatchHostInfo => ({
    id,
    name: 'Companion',
    avatar: null,
  })
  return {
    id: row.id,
    sessionId: row.session_id,
    status: (row.status as LiveMatchStatus) ?? 'pending',
    hostA: hosts.get(row.host_a) ?? fallback(row.host_a),
    hostB: hosts.get(row.host_b) ?? fallback(row.host_b),
    durationSeconds: row.duration_seconds,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    decidedAt: row.decided_at,
    scoreA: Number(row.score_a) || 0,
    scoreB: Number(row.score_b) || 0,
    winnerId: row.winner_id,
    mvp: extras?.mvp ?? null,
    topA: extras?.topA ?? [],
    topB: extras?.topB ?? [],
  }
}

/** The score half a gift packet reports, for merging into state. */
export interface MatchScorePatch {
  id: string
  scoreA: number
  scoreB: number
  endsAt: string | null
}
