'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Bell, Calendar, Eye, Lock, Play } from '@/lib/icons'
import { createClient } from '@/lib/supabase/client'
import { formatCompactCount } from '@/lib/utils/helpers'
import { pronounsForGender } from '@/lib/live/hostAway'
import {
  isPagerMounted,
  requestGotoRoom,
  requestNextRoom,
} from '@/lib/live/pagerBus'
import { useFollow } from '@/components/live/room/useFollow'
import type { FeedRoom } from '@/components/live/feed/LivePager'

/**
 * The viewer's end screen (Phase 1.4): what a viewer lands on
 * when the live they were watching ends, in place of the old
 * plain notice. Host, duration, follow and fan club actions,
 * the next rooms from the feed, and her next scheduled live
 * with a Remind me promise (migration 094).
 *
 * Navigation stays in the pager when one is mounted: Watch
 * another and the room cards ask the pager to move, so the
 * viewer keeps swiping from where they landed. Without a
 * pager they route normally. The host never sees this screen;
 * her own end flow routes to /models/live/ended as before.
 */

interface EndedSession {
  hostId: string
  hostName: string
  hostAvatar: string | null
  hostUsername: string | null
  gender: string | null
  title: string
  startedAt: string | null
  endedAt: string | null
  endedReason: string | null
}

interface NextScheduled {
  id: string
  title: string
  scheduledFor: string
}

function formatDuration(startIso: string | null, endIso: string | null): string | null {
  if (!startIso || !endIso) return null
  const ms = new Date(endIso).getTime() - new Date(startIso).getTime()
  if (!Number.isFinite(ms) || ms <= 0) return null
  const mins = Math.round(ms / 60000)
  if (mins < 1) return 'Live for under a minute'
  if (mins < 60) return `Live for ${mins} min`
  const h = Math.floor(mins / 60)
  const m = mins % 60
  return m > 0 ? `Live for ${h} h ${m} min` : `Live for ${h} h`
}

function formatWhen(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

export function EndedScreen({
  sessionId,
  myId,
  matchRedirect,
}: {
  sessionId: string
  myId: string | null
  /** Set when the room heard the match redirect packet before
   * it ended; the fetch below is the fallback for viewers whose
   * client missed the packet. */
  matchRedirect?: { sessionId: string; hostName: string } | null
}) {
  const router = useRouter()
  const supabase = createClient()
  const [session, setSession] = useState<EndedSession | null>(null)
  const [redirect, setRedirect] = useState<{ sessionId: string; hostName: string } | null>(
    matchRedirect ?? null
  )
  const [loaded, setLoaded] = useState(false)
  const [nextRooms, setNextRooms] = useState<FeedRoom[]>([])
  const [replayId, setReplayId] = useState<string | null>(null)
  const [scheduled, setScheduled] = useState<NextScheduled | null>(null)
  const [reminding, setReminding] = useState(false)
  const [remindBusy, setRemindBusy] = useState(false)

  const hostId = session?.hostId ?? null
  const { following, toggleFollow } = useFollow(hostId, myId)
  const isSelf = !!myId && !!hostId && myId === hostId

  // The ended session and its host, read directly: the room
  // page's own stream state does not carry the started and
  // ended stamps this screen shows.
  useEffect(() => {
    let live = true
    ;(async () => {
      const { data: row } = await supabase
        .from('live_sessions')
        .select('id, provider_id, title, started_at, ended_at, ended_reason')
        .eq('id', sessionId)
        .maybeSingle()
      if (!live) return
      if (!row) {
        setLoaded(true)
        return
      }
      const { data: prof } = await supabase
        .from('profiles')
        .select('display_name, full_name, avatar_url, username, gender')
        .eq('id', row.provider_id)
        .maybeSingle()
      if (!live) return
      setSession({
        hostId: row.provider_id,
        hostName: prof?.display_name || prof?.full_name || 'Companion',
        hostAvatar: prof?.avatar_url ?? null,
        hostUsername: prof?.username ?? null,
        gender: prof?.gender ?? null,
        title: row.title ?? 'Live',
        startedAt: row.started_at ?? null,
        endedAt: row.ended_at ?? null,
        endedReason: row.ended_reason ?? null,
      })
      setLoaded(true)
    })()
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId])

  // Match redirect: when this live ended because its host
  // accepted a Live Match elsewhere, the way over comes from
  // the packet (the prop) or from the match route, which knows
  // the match this session's host joined as the invitee.
  useEffect(() => {
    if (matchRedirect) setRedirect(matchRedirect)
  }, [matchRedirect])

  useEffect(() => {
    if (redirect || session?.endedReason !== 'match') return
    let live = true
    ;(async () => {
      try {
        const res = await fetch(
          `/api/live/match?sessionId=${encodeURIComponent(sessionId)}`
        )
        if (!res.ok) return
        const j = (await res.json()) as {
          redirect?: { sessionId: string; hostName: string } | null
        }
        if (live && j.redirect) setRedirect(j.redirect)
      } catch {
        /* the screen stands without the redirect */
      }
    })()
    return () => {
      live = false
    }
  }, [redirect, session?.endedReason, sessionId])

  // A ready replay of this very live (wave 3): best effort,
  // the button simply never appears while the recording is
  // still finishing or when this live kept no replay.
  useEffect(() => {
    let live = true
    ;(async () => {
      try {
        const res = await fetch(
          `/api/live/replay?sessionId=${encodeURIComponent(sessionId)}`
        )
        if (!res.ok) return
        const j = (await res.json()) as {
          replay?: { id: string; status: string }
        }
        if (live && j.replay?.status === 'ready') setReplayId(j.replay.id)
      } catch {
        /* the screen stands without the replay button */
      }
    })()
    return () => {
      live = false
    }
  }, [sessionId])

  // The next rooms worth offering, from the same ranked feed
  // the pager swipes through.
  useEffect(() => {
    let live = true
    ;(async () => {
      try {
        const res = await fetch('/api/live/feed')
        if (!res.ok) return
        const j = (await res.json()) as { rooms?: FeedRoom[] }
        if (!live || !Array.isArray(j.rooms)) return
        setNextRooms(j.rooms.filter((r) => r.id !== sessionId).slice(0, 3))
      } catch {
        /* the screen stands without suggestions */
      }
    })()
    return () => {
      live = false
    }
  }, [sessionId])

  // Her next scheduled live, and whether my reminder is set.
  useEffect(() => {
    if (!hostId) return
    let live = true
    ;(async () => {
      const { data: rows } = await supabase
        .from('live_sessions')
        .select('id, title, scheduled_for')
        .eq('provider_id', hostId)
        .eq('status', 'scheduled')
        .gt('scheduled_for', new Date().toISOString())
        .order('scheduled_for', { ascending: true })
        .limit(1)
      if (!live) return
      const next = (rows ?? [])[0] as
        | { id: string; title: string; scheduled_for: string }
        | undefined
      if (!next) {
        setScheduled(null)
        return
      }
      setScheduled({
        id: next.id,
        title: next.title,
        scheduledFor: next.scheduled_for,
      })
      if (myId) {
        const { data: mine } = await supabase
          .from('live_reminders')
          .select('id')
          .eq('scheduled_session_id', next.id)
          .eq('user_id', myId)
          .maybeSingle()
        if (live) setReminding(!!mine)
      }
    })()
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hostId, myId])

  const toggleRemind = useCallback(async () => {
    if (!scheduled || remindBusy) return
    setRemindBusy(true)
    const next = !reminding
    setReminding(next)
    try {
      const res = await fetch('/api/live/remind', {
        method: next ? 'POST' : 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: scheduled.id }),
      })
      if (!res.ok) throw new Error('remind failed')
    } catch {
      setReminding(!next)
    } finally {
      setRemindBusy(false)
    }
  }, [scheduled, remindBusy, reminding])

  const watchAnother = useCallback(() => {
    if (isPagerMounted()) requestNextRoom()
    else router.push('/live')
  }, [router])

  const openRoom = useCallback(
    (roomId: string) => {
      if (isPagerMounted()) requestGotoRoom(roomId)
      else router.push(`/live/${roomId}`)
    },
    [router]
  )

  if (!loaded) {
    return (
      <div className="live-theme fixed inset-0 z-[70] flex items-center justify-center overflow-y-auto bg-live-void">
        <div className="text-center">
          <div className="mx-auto h-10 w-10 animate-spin rounded-full border-2 border-white/20 border-t-white" />
          <p className="mt-4 text-sm text-white/60">One moment…</p>
        </div>
      </div>
    )
  }

  const hostName = session?.hostName ?? 'Companion'
  const pro = pronounsForGender(session?.gender)
  const duration = formatDuration(session?.startedAt ?? null, session?.endedAt ?? null)
  const replayLine = pro
    ? `Replays appear on ${pro.possessiveMid} profile if ${pro.subject.toLowerCase()} saves one.`
    : `Replays appear on ${hostName}'s profile when a replay is saved.`
  const fanClubLabel = pro
    ? `Join ${pro.possessiveMid} fan club`
    : `Join ${hostName}'s fan club`

  return (
    <div className="live-theme fixed inset-0 z-[70] overflow-y-auto bg-live-void">
      <div className="mx-auto flex min-h-full w-full max-w-md flex-col px-6 py-10">
        <div className="flex flex-col items-center text-center">
          {session?.hostAvatar ? (
            <img
              src={session.hostAvatar}
              alt=""
              className="h-20 w-20 rounded-full object-cover ring-2 ring-champagne/70"
              draggable={false}
            />
          ) : (
            <span className="flex h-20 w-20 items-center justify-center rounded-full bg-primary font-display text-3xl font-bold text-white">
              {hostName[0]?.toUpperCase() ?? 'C'}
            </span>
          )}
          <h1 className="mt-4 font-display text-2xl font-semibold text-white">
            {hostName}
          </h1>
          <p className="mt-1 text-base font-semibold text-white/85">This live has ended.</p>
          <p className="mt-2 max-w-[300px] text-sm leading-relaxed text-white/55">
            {replayLine}
          </p>
          {duration && (
            <span className="mt-3 rounded-full bg-white/10 px-3 py-1 text-[11px] font-semibold text-white/75">
              {duration}
            </span>
          )}
          {replayId && (
            <Link
              href={`/live/replay/${replayId}`}
              className="mt-4 flex min-h-[48px] w-full items-center justify-center gap-2 rounded-full bg-gold px-6 py-3 text-sm font-bold text-charcoal active:scale-[0.98]"
            >
              <Play className="h-4 w-4" aria-hidden />
              Watch the replay
            </Link>
          )}
        </div>

        {redirect && (
          <div className="live-glass mt-6 rounded-3xl p-4 text-center">
            <p className="text-sm font-bold text-white">
              {hostName} is in a Live Match now
            </p>
            <p className="mt-1 text-sm text-white/65">
              The live moved into a match with {redirect.hostName}. Join the
              room to keep watching.
            </p>
            <button
              onClick={() => openRoom(redirect.sessionId)}
              className="mt-3 flex min-h-[48px] w-full items-center justify-center rounded-full bg-primary py-3 text-sm font-bold text-white shadow-live-glow active:scale-[0.98]"
            >
              Watch the match
            </button>
          </div>
        )}

        {!isSelf && hostId && (
          <div className="mt-6 flex flex-col gap-2">
            <button
              onClick={() => void toggleFollow()}
              className={`flex min-h-[48px] w-full items-center justify-center rounded-full px-6 py-3 text-center text-sm font-bold leading-snug active:scale-[0.98] ${
                following
                  ? 'bg-white/12 text-white ring-1 ring-white/20'
                  : 'bg-primary text-white shadow-live-glow'
              }`}
            >
              {following ? 'Following' : 'Follow'}
            </button>
            <Link
              href={`/companion/${session?.hostUsername ?? hostId}`}
              className="flex min-h-[48px] w-full items-center justify-center rounded-full bg-gold px-6 py-3 text-center text-sm font-bold leading-snug text-charcoal active:scale-[0.98]"
            >
              {fanClubLabel}
            </Link>
          </div>
        )}

        <button
          onClick={watchAnother}
          className="mt-3 flex min-h-[48px] w-full items-center justify-center rounded-full bg-primary py-3 text-sm font-bold text-white shadow-live-glow active:scale-[0.98]"
        >
          Watch another live
        </button>

        {scheduled && !isSelf && (
          <div className="live-glass mt-6 rounded-3xl p-4">
            <p className="flex items-center gap-2 text-sm font-bold text-white">
              <Calendar className="h-4 w-4 text-champagne" aria-hidden />
              Next live with {hostName}
            </p>
            <p className="mt-1.5 text-sm text-white/65">
              {scheduled.title} · {formatWhen(scheduled.scheduledFor)}
            </p>
            <button
              onClick={() => void toggleRemind()}
              disabled={remindBusy}
              aria-pressed={reminding}
              className={`mt-3 flex min-h-[44px] w-full items-center justify-center gap-2 rounded-full py-2.5 text-sm font-bold active:scale-[0.98] disabled:opacity-60 ${
                reminding
                  ? 'bg-white/12 text-white ring-1 ring-white/25'
                  : 'bg-primary text-white'
              }`}
            >
              <Bell className="h-4 w-4" aria-hidden />
              {reminding ? 'Reminder set' : 'Remind me'}
            </button>
          </div>
        )}

        {nextRooms.length > 0 && (
          <div className="mt-8">
            <h2 className="text-sm font-bold uppercase tracking-widest text-white/45">
              Live now
            </h2>
            <div className="mt-3 space-y-2">
              {nextRooms.map((r) => (
                <button
                  key={r.id}
                  onClick={() => openRoom(r.id)}
                  className="flex w-full items-center gap-3 rounded-3xl bg-white/[0.06] p-3 text-left ring-1 ring-white/10 active:scale-[0.99]"
                >
                  {r.poster ? (
                    <img
                      src={r.poster}
                      alt=""
                      className="h-16 w-24 shrink-0 rounded-2xl object-cover"
                      draggable={false}
                    />
                  ) : (
                    <span className="flex h-16 w-24 shrink-0 items-center justify-center rounded-2xl bg-live-surface font-display text-xl font-bold text-white">
                      {r.hostName[0]?.toUpperCase() ?? 'L'}
                    </span>
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <span className="flex items-center gap-1 rounded-md bg-red-600 px-1.5 py-0.5 text-[11px] font-bold text-white">
                        <span className="h-1 w-1 animate-pulse rounded-full bg-white" />
                        LIVE
                      </span>
                      <span className="flex items-center gap-1 text-[11px] font-medium text-white/55">
                        <Eye className="h-3 w-3" />
                        {formatCompactCount(r.viewerCount)}
                      </span>
                      {r.locked && (
                        <span className="flex items-center gap-1 text-[11px] font-semibold text-champagne">
                          <Lock className="h-3 w-3" />
                          {r.access === 'fans'
                            ? 'Fans only'
                            : r.access === 'ticket'
                              ? 'Ticketed'
                              : 'Paid'}
                        </span>
                      )}
                    </span>
                    <span className="mt-1 block truncate text-sm font-semibold text-white">
                      {r.hostName}
                    </span>
                    <span className="block truncate text-sm text-white/55">{r.title}</span>
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        <Link
          href="/live"
          className="mt-8 pb-2 text-center text-sm font-medium text-white/50"
        >
          Back to all lives
        </Link>
      </div>
    </div>
  )
}
