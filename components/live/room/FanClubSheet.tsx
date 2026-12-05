'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { Check, Clock, Flash, Heart, MessageCircle, X } from '@/lib/icons'
import { formatCompactCount } from '@/lib/utils/helpers'
import { LIVE_COPY } from '@/lib/live/copy'
import { HelpTip } from '@/components/ui/Tooltip'

/**
 * The in-room Fan Club sheet: the viewer's own fan standing with
 * this host, from GET /api/live/fan. Her club level and the climb
 * to the next one, today's three missions with their done states
 * (watch 10 minutes, send one Heart Me, comment once), the daily
 * check-in streak with its flame counter and weekly freeze, this
 * week's three rotating tasks with their claim buttons (Phase 3,
 * item 3.5), and the fan club standing line: member since, or
 * the way to join when she is not a member yet. When the
 * Companion named her club, the sheet wears that name (item 3.2).
 */
interface WeeklyTaskStanding {
  id: string
  label: string
  detail: string
  target: number
  progress: number
  done: boolean
  claimed: boolean
}

interface FanStanding {
  points: number
  level: number
  progress: { floor: number; nextAt: number | null; toNext: number | null }
  missions: {
    watch: { pointsToday: number; minutes: number; done: boolean }
    heartMe: { done: boolean }
    comment: { countToday: number; done: boolean }
  }
  member: { isMember: boolean; since: string | null }
  club?: { name: string | null; badgeColor: string | null }
  streak?: {
    current: number
    longest: number
    checkedInToday: boolean
    freezeAvailable: boolean
  }
  weeklyTasks?: WeeklyTaskStanding[]
}

function MissionRow({
  icon,
  label,
  reward,
  done,
  detail,
}: {
  icon: React.ReactNode
  label: string
  reward: string
  done: boolean
  detail: string
}) {
  return (
    <div className="flex items-center gap-3 rounded-2xl bg-white/5 px-3.5 py-3 ring-1 ring-white/10">
      <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${done ? 'bg-gold text-charcoal' : 'bg-white/10 text-champagne'}`}>
        {done ? <Check className="h-4 w-4" aria-hidden /> : icon}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-white">{label}</p>
        <p className="text-sm text-white/55">{done ? 'Done' : detail}</p>
      </div>
      <span className="shrink-0 rounded-full bg-gold/15 px-2 py-1 text-[11px] font-bold text-gold">{reward}</span>
    </div>
  )
}

export function FanClubSheet({
  hostId,
  hostName,
  onClose,
}: {
  hostId: string
  hostName: string
  onClose: () => void
}) {
  const [standing, setStanding] = useState<FanStanding | null>(null)
  const [failed, setFailed] = useState(false)
  const [checkinBusy, setCheckinBusy] = useState(false)
  const [freezeNote, setFreezeNote] = useState(false)
  const [claimingId, setClaimingId] = useState<string | null>(null)

  const load = useCallback(async () => {
    const res = await fetch(`/api/live/fan?hostId=${encodeURIComponent(hostId)}`)
    if (!res.ok) throw new Error('fan standing failed')
    return (await res.json()) as FanStanding
  }, [hostId])

  useEffect(() => {
    let live = true
    ;(async () => {
      try {
        const j = await load()
        if (live) setStanding(j)
      } catch {
        if (live) setFailed(true)
      }
    })()
    return () => {
      live = false
    }
  }, [load])

  const checkIn = async () => {
    if (checkinBusy) return
    setCheckinBusy(true)
    try {
      const res = await fetch('/api/live/fan/checkin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hostId }),
      })
      const j = await res.json().catch(() => null)
      if (res.ok && j?.streak) {
        setFreezeNote(Boolean(j.streak.freezeUsedNow))
        setStanding((prev) =>
          prev
            ? {
                ...prev,
                points: prev.points + (typeof j.awarded === 'number' ? j.awarded : 0),
                streak: {
                  current: j.streak.current,
                  longest: j.streak.longest,
                  checkedInToday: true,
                  freezeAvailable: j.streak.freezeAvailable,
                },
              }
            : prev
        )
      }
    } catch {
      /* the button simply stays available */
    } finally {
      setCheckinBusy(false)
    }
  }

  const claimTask = async (taskId: string) => {
    if (claimingId) return
    setClaimingId(taskId)
    try {
      const res = await fetch('/api/live/fan/weekly-claim', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hostId, taskId }),
      })
      if (res.ok) {
        const j = await load().catch(() => null)
        if (j) setStanding(j)
      }
    } catch {
      /* the claim button stays available */
    } finally {
      setClaimingId(null)
    }
  }

  const progressPct =
    standing && standing.progress.nextAt !== null
      ? Math.min(
          100,
          Math.max(
            0,
            ((standing.points - standing.progress.floor) /
              (standing.progress.nextAt - standing.progress.floor)) *
              100
          )
        )
      : 100

  const sinceLabel = standing?.member.since
    ? new Date(standing.member.since).toLocaleDateString(undefined, {
        month: 'long',
        year: 'numeric',
      })
    : null

  const clubTitle = standing?.club?.name
    ? standing.club.name
    : `${hostName}\u2019s fan club`

  return (
    <div className="absolute inset-0 z-40 flex items-end justify-center bg-black/60" onClick={onClose}>
      <div
        className="max-h-[88svh] w-full max-w-md overflow-y-auto rounded-t-3xl border-t border-white/10 bg-live-surface p-5 pb-[max(2rem,env(safe-area-inset-bottom))]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="truncate font-display text-base font-bold text-white">
              {clubTitle}
            </p>
            {standing ? (
              <p className="mt-0.5 text-sm text-white/55">
                {standing.member.isMember
                  ? `Fan club member${sinceLabel ? ` since ${sinceLabel}` : ''}.`
                  : 'Not a member yet. Fans earn levels faster and unlock the Fans Lounge.'}
              </p>
            ) : null}
          </div>
          <button
            onClick={onClose}
            aria-label="Close fan club"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/10 text-white active:scale-95"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {failed ? (
          <p className="mt-5 text-sm text-white/60">Could not load your fan standing. Try again in a moment.</p>
        ) : !standing ? (
          <p className="mt-5 text-sm text-white/60">Loading your fan standing...</p>
        ) : (
          <>
            <div className="mt-4 rounded-2xl bg-white/5 px-4 py-3.5 ring-1 ring-white/10">
              <div className="flex items-baseline justify-between gap-3">
                <p className="font-display text-base font-bold text-white">Fan level {standing.level}</p>
                <p className="text-sm text-white/60">{formatCompactCount(standing.points)} points</p>
              </div>
              <div className="mt-2.5 h-2 overflow-hidden rounded-full bg-white/10">
                <div className="h-full rounded-full bg-gold" style={{ width: `${progressPct}%` }} />
              </div>
              <p className="mt-2 text-sm text-white/55">
                {standing.progress.nextAt !== null && standing.progress.toNext !== null
                  ? `${formatCompactCount(standing.progress.toNext)} points to fan level ${standing.level + 1}.`
                  : 'You hold the top fan level with this Companion.'}
              </p>
            </div>

            {standing.streak && (
              <div className="mt-3 flex items-center gap-3 rounded-2xl bg-white/5 px-3.5 py-3 ring-1 ring-white/10">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gold/15 text-gold">
                  <Flash className="h-4 w-4" aria-hidden />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-1.5 text-sm font-semibold text-white">
                    {LIVE_COPY.streakDays(standing.streak.current)}
                    <HelpTip text={LIVE_COPY.streakHint} />
                  </p>
                  <p className="text-sm text-white/55">
                    {freezeNote
                      ? LIVE_COPY.freezeUsed
                      : standing.streak.freezeAvailable
                        ? 'Your streak freeze for this week is ready.'
                        : 'Your streak freeze for this week is used.'}
                  </p>
                </div>
                {standing.streak.checkedInToday ? (
                  <span className="shrink-0 rounded-full bg-gold px-3 py-1.5 text-[11px] font-bold text-charcoal">
                    {LIVE_COPY.checkedIn}
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => void checkIn()}
                    disabled={checkinBusy}
                    className="shrink-0 rounded-full bg-gold px-3 py-1.5 text-[11px] font-bold text-charcoal active:scale-95 disabled:opacity-60"
                  >
                    {checkinBusy ? '...' : LIVE_COPY.checkIn}
                  </button>
                )}
              </div>
            )}

            <p className="mb-2 mt-5 text-[11px] font-bold uppercase tracking-widest text-gold">
              Today&rsquo;s missions
            </p>
            <div className="space-y-2">
              <MissionRow
                icon={<Clock className="h-4 w-4" aria-hidden />}
                label="Watch 10 minutes"
                reward="5 points"
                done={standing.missions.watch.done}
                detail={`${standing.missions.watch.minutes} of 10 minutes watched`}
              />
              <MissionRow
                icon={<Heart className="h-4 w-4" aria-hidden />}
                label="Send one Heart Me"
                reward="1 point"
                done={standing.missions.heartMe.done}
                detail="Send the 1 coin Heart Me gift"
              />
              <MissionRow
                icon={<MessageCircle className="h-4 w-4" aria-hidden />}
                label="Comment once"
                reward="1 point"
                done={standing.missions.comment.done}
                detail="Say something in the chat"
              />
            </div>

            {standing.weeklyTasks && standing.weeklyTasks.length > 0 && (
              <>
                <p className="mb-2 mt-5 text-[11px] font-bold uppercase tracking-widest text-gold">
                  {LIVE_COPY.weeklyTasks}
                </p>
                <div className="space-y-2">
                  {standing.weeklyTasks.map((t) => (
                    <div
                      key={t.id}
                      className="flex items-center gap-3 rounded-2xl bg-white/5 px-3.5 py-3 ring-1 ring-white/10"
                    >
                      <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${t.done ? 'bg-gold text-charcoal' : 'bg-white/10 text-champagne'}`}>
                        {t.done ? <Check className="h-4 w-4" aria-hidden /> : <Clock className="h-4 w-4" aria-hidden />}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-semibold text-white">{t.label}</p>
                        <p className="text-sm text-white/55">
                          {t.claimed
                            ? LIVE_COPY.claimed
                            : t.done
                              ? LIVE_COPY.taskDone
                              : `${formatCompactCount(t.progress)} of ${formatCompactCount(t.target)} ${t.detail}`}
                        </p>
                      </div>
                      {t.done && !t.claimed ? (
                        <button
                          type="button"
                          onClick={() => void claimTask(t.id)}
                          disabled={claimingId === t.id}
                          className="shrink-0 rounded-full bg-gold px-3 py-1.5 text-[11px] font-bold text-charcoal active:scale-95 disabled:opacity-60"
                        >
                          {claimingId === t.id ? '...' : LIVE_COPY.claim}
                        </button>
                      ) : (
                        <span className="shrink-0 rounded-full bg-gold/15 px-2 py-1 text-[11px] font-bold text-gold">
                          {t.claimed ? LIVE_COPY.claimed : '10 points'}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </>
            )}

            {!standing.member.isMember && (
              <Link
                href={`/companion/${hostId}`}
                className="mt-4 flex min-h-[48px] w-full items-center justify-center rounded-full border border-champagne/60 py-3 text-sm font-bold text-champagne active:scale-[0.98]"
              >
                Join the fan club
              </Link>
            )}
          </>
        )}
      </div>
    </div>
  )
}
