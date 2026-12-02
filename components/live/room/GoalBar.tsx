'use client'

import { useEffect, useRef, useState } from 'react'
import { Check, Flag } from '@/lib/icons'
import { formatCompactCount } from '@/lib/utils/helpers'
import { goalProgressFraction, type LiveGoal } from '@/lib/live/goal'
import { useGiftLeaders } from '@/components/live/GiftLeaderboard'

/**
 * The goal bar under the room's top bar (Phase 2, item 2.2).
 * Progress arrives three ways, freshest first: the gift packet
 * carries the goal the money function just advanced, the goal
 * route announces creates and cancels on the 'goal' topic, and
 * this bar polls GET /api/live/goal every 15 seconds as the
 * fallback that keeps everyone honest.
 *
 * Completion fires once per client per goal: the first time a
 * goal is seen done, a champagne burst plays over the bar and
 * the top 3 contributors show for 20 seconds. The fired set is
 * kept in a ref and in sessionStorage, so a remount or a second
 * poll cannot replay it.
 */
interface GoalBarProps {
  sessionId: string
  goal: LiveGoal
  isHost: boolean
  onGoal: (goal: LiveGoal | null) => void
  onOpenGift: (giftId: string | null) => void
  onOpenGoalPanel: () => void
}

const CELEBRATION_MS = 20000

export function GoalBar({
  sessionId,
  goal,
  isHost,
  onGoal,
  onOpenGift,
  onOpenGoalPanel,
}: GoalBarProps) {
  const leaders = useGiftLeaders(sessionId, 'goal')
  const [celebrating, setCelebrating] = useState(false)
  const [topThree, setTopThree] = useState<typeof leaders>([])
  const firedRef = useRef<Set<string>>(new Set())
  const leadersRef = useRef(leaders)
  leadersRef.current = leaders
  const onGoalRef = useRef(onGoal)
  onGoalRef.current = onGoal

  // Poll fallback: the goal as the database knows it, every 15
  // seconds. Packets keep the bar fresher between polls.
  useEffect(() => {
    let live = true
    const load = async () => {
      try {
        const res = await fetch(
          `/api/live/goal?sessionId=${encodeURIComponent(sessionId)}`
        )
        if (!res.ok) return
        const j = (await res.json()) as { goal?: LiveGoal | null }
        if (live) onGoalRef.current(j.goal ?? null)
      } catch {
        /* packets remain the fresh path */
      }
    }
    void load()
    const t = window.setInterval(load, 15000)
    return () => {
      live = false
      window.clearInterval(t)
    }
  }, [sessionId])

  // Fire the celebration the first time this client sees this
  // goal done, and only then.
  useEffect(() => {
    if (goal.status !== 'done') return
    if (firedRef.current.has(goal.id)) return
    const storageKey = `intima_goal_celebrated_${goal.id}`
    try {
      if (window.sessionStorage.getItem(storageKey)) {
        firedRef.current.add(goal.id)
        return
      }
      window.sessionStorage.setItem(storageKey, '1')
    } catch {
      /* storage unavailable; the ref still guards this mount */
    }
    firedRef.current.add(goal.id)
    setTopThree(leadersRef.current.slice(0, 3))
    setCelebrating(true)
    const t = window.setTimeout(() => setCelebrating(false), CELEBRATION_MS)
    return () => window.clearTimeout(t)
  }, [goal.id, goal.status])

  const done = goal.status === 'done'
  const pct = Math.round(goalProgressFraction(goal) * 100)
  const targetLabel = goal.giftId
    ? `${formatCompactCount(goal.targetQty ?? 0)} ${goal.giftName ?? 'gifts'}`
    : `${formatCompactCount(goal.targetCoins ?? 0)} coins`
  const progressLabel = goal.giftId
    ? `${formatCompactCount(goal.progressQty)} of ${targetLabel}`
    : `${formatCompactCount(goal.progressCoins)} of ${targetLabel}`

  return (
    <button
      onClick={() => (isHost ? onOpenGoalPanel() : onOpenGift(goal.giftId))}
      aria-label={
        done
          ? `Goal reached: ${targetLabel}`
          : `Live goal: ${progressLabel}. ${isHost ? 'Open goal settings' : 'Send a gift toward the goal'}`
      }
      className="relative w-full max-w-md overflow-visible rounded-2xl bg-black/60 px-3 py-2 text-left backdrop-blur-sm transition-transform active:scale-[0.99]"
    >
      {celebrating && (
        <span className="pointer-events-none absolute inset-0" aria-hidden>
          {Array.from({ length: 12 }, (_, i) => (
            <span
              key={i}
              className="live-goal-particle"
              style={
                {
                  left: `${6 + i * 8}%`,
                  width: i % 3 === 0 ? 7 : 5,
                  height: i % 3 === 0 ? 7 : 5,
                  animationDelay: `${(i % 4) * 140}ms`,
                  '--goal-drift': `${((i * 37) % 41) - 20}px`,
                } as React.CSSProperties
              }
            />
          ))}
        </span>
      )}
      <span className="flex items-center gap-1.5">
        {done ? (
          <Check className="h-3.5 w-3.5 shrink-0 text-gold" aria-hidden />
        ) : (
          <Flag className="h-3.5 w-3.5 shrink-0 text-gold" aria-hidden />
        )}
        <span className="min-w-0 flex-1 truncate text-sm font-bold text-white">
          {done ? `Goal reached: ${targetLabel}` : `Goal: ${targetLabel}`}
        </span>
        <span className="shrink-0 text-sm font-semibold text-white/70">
          {progressLabel}
        </span>
      </span>
      <span className="mt-1.5 block h-1.5 overflow-hidden rounded-full bg-white/15">
        <span
          className="block h-full rounded-full bg-gold transition-all duration-500"
          style={{ width: `${done ? 100 : pct}%` }}
        />
      </span>
      {celebrating && topThree.length > 0 ? (
        <span className="mt-1.5 block truncate text-sm text-champagne">
          Top gifters: {topThree.map((r) => r.name).join(' · ')}
        </span>
      ) : goal.rewardText ? (
        <span className="mt-1 block text-sm leading-snug text-white/65">
          When viewers reach it, {goal.rewardText}
        </span>
      ) : done ? (
        <span className="mt-1 block text-sm text-white/65">
          Thank you for getting there.
        </span>
      ) : null}
    </button>
  )
}
