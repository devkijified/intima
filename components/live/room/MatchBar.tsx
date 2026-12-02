'use client'

import { useEffect, useRef, useState } from 'react'
import { Trophy } from '@/lib/icons'
import { formatCompactCount } from '@/lib/utils/helpers'
import type { LiveMatchState } from '@/lib/live/match'
import { VipBadge } from '@/components/live/VipBadge'

/**
 * The match bar under the room's top bar (Phase 3, item 3.2),
 * in the TopBar's match slot where the PK strip used to sit.
 *
 * State arrives three ways, freshest first: gift packets carry
 * the scores send_live_gift just wrote (the page merges them
 * in), match packets announce invites, starts and ends (the
 * page reloads), and this bar polls GET /api/live/match every
 * 15 seconds while a match is pending or active as the safety
 * net, the GoalBar pattern. No other polling exists.
 *
 * While active, each half of the bar is a button: tapping a
 * side makes it the gift panel's recipient, so a viewer backs
 * a side from the bar itself. When the match ends, a 45 second
 * victory lap shows the winner and the MVP, then the bar hides
 * and the co-host layout simply continues.
 */
interface MatchBarProps {
  sessionId: string
  match: LiveMatchState
  myId: string | null
  onMatch: (match: LiveMatchState | null) => void
  onPickSide: (userId: string) => void
  onLeave: () => void
  onAnswerInvite?: () => void
}

const LAP_MS = 45_000

function formatClock(msLeft: number): string {
  const s = Math.max(0, Math.ceil(msLeft / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

export function MatchBar({
  sessionId,
  match,
  myId,
  onMatch,
  onPickSide,
  onLeave,
  onAnswerInvite,
}: MatchBarProps) {
  const onMatchRef = useRef(onMatch)
  onMatchRef.current = onMatch
  const clearedRef = useRef<string | null>(null)
  const [, setTick] = useState(0)

  const isHostA = !!myId && match.hostA.id === myId
  const isHostB = !!myId && match.hostB.id === myId
  const inMatch = isHostA || isHostB

  // Safety poll while the match is open, like the goal bar.
  useEffect(() => {
    if (match.status !== 'pending' && match.status !== 'active') return
    let live = true
    const load = async () => {
      try {
        const res = await fetch(
          `/api/live/match?sessionId=${encodeURIComponent(sessionId)}`
        )
        if (!res.ok) return
        const j = (await res.json()) as { match?: LiveMatchState | null }
        if (live) onMatchRef.current(j.match ?? null)
      } catch {
        /* packets remain the fresh path */
      }
    }
    const t = window.setInterval(load, 15000)
    return () => {
      live = false
      window.clearInterval(t)
    }
  }, [sessionId, match.status])

  // One second ticker: the countdown while active, and the
  // victory lap's own clock once the match has ended.
  useEffect(() => {
    if (match.status !== 'active' && match.status !== 'ended' && match.status !== 'forfeited') {
      return
    }
    const t = window.setInterval(() => setTick((n) => n + 1), 1000)
    return () => window.clearInterval(t)
  }, [match.status])

  if (match.status === 'pending') {
    if (isHostA) {
      return (
        <div className="flex w-full max-w-md items-center gap-2 rounded-2xl bg-black/60 px-3 py-2 backdrop-blur-sm">
          <Trophy className="h-3.5 w-3.5 shrink-0 text-champagne" aria-hidden />
          <p className="min-w-0 flex-1 truncate text-sm font-semibold text-white">
            Match invite sent. Waiting for {match.hostB.name} to answer.
          </p>
        </div>
      )
    }
    if (isHostB) {
      return (
        <button
          onClick={onAnswerInvite}
          className="flex w-full max-w-md items-center gap-2 rounded-2xl bg-black/60 px-3 py-2 text-left backdrop-blur-sm transition-transform active:scale-[0.99]"
        >
          <Trophy className="h-3.5 w-3.5 shrink-0 text-champagne" aria-hidden />
          <p className="min-w-0 flex-1 truncate text-sm font-semibold text-white">
            {match.hostA.name} invited you to a Live Match. Tap to answer.
          </p>
        </button>
      )
    }
    return null
  }

  if (match.status === 'ended' || match.status === 'forfeited') {
    // The lap runs 45 seconds from the end of the match: from
    // endsAt when the clock ran out, from the decision when a
    // host left early. Past that, clear the slot once.
    const baseIso = match.status === 'forfeited' ? match.decidedAt : match.endsAt
    const base = baseIso ? new Date(baseIso).getTime() : 0
    if (!base || Date.now() > base + LAP_MS) {
      if (clearedRef.current !== match.id) {
        clearedRef.current = match.id
        // Defer the clear out of render.
        window.setTimeout(() => onMatchRef.current(null), 0)
      }
      return null
    }
    const winner =
      match.winnerId === match.hostA.id
        ? match.hostA
        : match.winnerId === match.hostB.id
          ? match.hostB
          : null
    return (
      <div className="w-full max-w-md rounded-2xl bg-gold px-3 py-2 text-center shadow-live-glow">
        <p className="text-sm font-bold text-charcoal">
          {winner ? `${winner.name} wins the match` : 'The match ended in a tie'}
        </p>
        {match.mvp && (
          <p className="mt-0.5 flex items-center justify-center gap-1.5 text-sm font-semibold text-charcoal/80">
            <span className="truncate">
              Top gifter: {match.mvp.name} · {formatCompactCount(match.mvp.coins)} coins
            </span>
            <VipBadge level={match.mvp.level} />
          </p>
        )}
      </div>
    )
  }

  if (match.status !== 'active') return null

  const total = match.scoreA + match.scoreB
  const pctA = total === 0 ? 50 : (match.scoreA / total) * 100
  const msLeft = match.endsAt ? new Date(match.endsAt).getTime() - Date.now() : 0

  return (
    <div className="w-full max-w-md rounded-2xl bg-black/60 px-3 py-2 backdrop-blur-sm">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-sm font-bold text-white">
          {match.hostA.name}{' '}
          <span className="text-champagne">{match.scoreA.toLocaleString()}</span>
        </span>
        <span className="flex shrink-0 items-center gap-1 rounded-full bg-red-600 px-2 py-0.5 text-[11px] font-bold text-white">
          <Trophy className="h-3 w-3" aria-hidden />
          {formatClock(msLeft)}
        </span>
        <span className="min-w-0 flex-1 truncate text-right text-sm font-bold text-white">
          <span className="text-champagne">{match.scoreB.toLocaleString()}</span>{' '}
          {match.hostB.name}
        </span>
      </div>
      <div
        className="mt-1.5 flex h-3 w-full gap-0.5"
        role="group"
        aria-label="Match score. Tap a side to send gifts to that host."
      >
        <button
          onClick={() => onPickSide(match.hostA.id)}
          aria-label={`Send gifts to ${match.hostA.name}`}
          className="h-full min-w-[18%] rounded-l-full bg-primary transition-all duration-500 active:opacity-80"
          style={{ width: `${pctA}%` }}
        />
        <button
          onClick={() => onPickSide(match.hostB.id)}
          aria-label={`Send gifts to ${match.hostB.name}`}
          className="h-full min-w-[18%] flex-1 rounded-r-full bg-champagne transition-all duration-500 active:opacity-80"
        />
      </div>
      {(match.topA.length > 0 || match.topB.length > 0 || inMatch) && (
        <div className="mt-1.5 flex items-start gap-2">
          <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-white/60">
            {match.topA.map((c) => `${c.name} ${formatCompactCount(c.coins)}`).join(' · ')}
          </span>
          {inMatch && (
            <button
              onClick={onLeave}
              className="shrink-0 rounded-full bg-white/10 px-2.5 py-1 text-[11px] font-bold text-white/85 active:scale-95"
            >
              Leave match
            </button>
          )}
          <span className="min-w-0 flex-1 truncate text-right text-[11px] font-medium text-white/60">
            {match.topB.map((c) => `${c.name} ${formatCompactCount(c.coins)}`).join(' · ')}
          </span>
        </div>
      )}
    </div>
  )
}
