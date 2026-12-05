'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { Room, RoomEvent, Track } from 'livekit-client'
import { Radio, Eye, Ban, Star, CheckCircle, ShieldAlert, Play, X } from '@/lib/icons'
import { formatCompactCount } from '@/lib/utils/helpers'

interface Stream {
  id: string
  provider_id: string
  title: string
  price_ngn: number
  viewer_count: number
  status: string
  featured: boolean
  started_at: string
  scheduled_for: string | null
  ended_at: string | null
  provider_name: string | null
  provider_username: string | null
  provider_avatar: string | null
  safety_hold: boolean | null
  open_reports: number | null
  live_banned: boolean | null
  /** Participant limit warning (Phase 2, item 2.7d): stamped
   *  by the admin live route from the live_participant_limit
   *  setting; near_limit is true at 80 percent or more. */
  participant_limit: number | null
  near_limit: boolean | null
}

interface PrivateShow {
  id: string
  host_id: string
  client_id: string
  rate_coins: number
  minutes_billed: number
  coins_charged: number
  started_at: string | null
  host_name: string | null
  client_name: string | null
}

type LiveAction =
  | 'end'
  | 'suspend'
  | 'restore'
  | 'feature'
  | 'unfeature'
  | 'resume'
  | 'ban_live'
  | 'unban_live'

const FILTERS = [
  { value: '', label: 'All' },
  { value: 'live', label: 'Live' },
  { value: 'scheduled', label: 'Scheduled' },
  { value: 'suspended', label: 'Suspended' },
  { value: 'ended', label: 'Ended' },
] as const

function formatWhen(iso: string): string {
  return new Date(iso).toLocaleString('en-NG', {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  })
}

/**
 * The silent watch player: connects to the room with the
 * hidden admin token from POST /api/admin/live (action
 * 'watch') and plays the host's video, muted. The admin is a
 * hidden participant, so the room's audience never sees the
 * visit, and audio is unsubscribed so nothing is heard or
 * recorded here either. Metadata only, by design.
 */
function WatchPlayer({
  token,
  url,
  hostId,
  title,
  onClose,
}: {
  token: string
  url: string
  hostId: string
  title: string
  onClose: () => void
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const [live, setLive] = useState(false)

  useEffect(() => {
    let cancelled = false
    let room: Room | null = null

    const attachHost = () => {
      if (!room) return
      room.remoteParticipants.forEach((p) => {
        if (p.identity !== hostId) return
        p.videoTrackPublications.forEach((pub) => {
          pub.setSubscribed(true)
          if (pub.track && videoRef.current) {
            pub.track.attach(videoRef.current)
            setLive(true)
          }
        })
      })
    }
    const retry = setInterval(attachHost, 2000)

    async function start() {
      try {
        room = new Room({ adaptiveStream: true, dynacast: true })
        room.on(RoomEvent.TrackPublished, (pub, participant) => {
          if (pub.kind === Track.Kind.Video && participant.identity === hostId) {
            pub.setSubscribed(true)
          }
        })
        room.on(RoomEvent.TrackSubscribed, (track, pub, participant) => {
          if (track.kind === Track.Kind.Audio) {
            pub.setSubscribed(false)
            return
          }
          if (track.kind === Track.Kind.Video && participant.identity === hostId && videoRef.current) {
            track.attach(videoRef.current)
            setLive(true)
          }
        })
        await room.connect(url, token)
        if (cancelled) return
        attachHost()
      } catch {
        /* the card stays dark; the stream list still works */
      }
    }

    void start()
    return () => {
      cancelled = true
      clearInterval(retry)
      void room?.disconnect()
    }
  }, [token, url, hostId])

  return (
    <div className="mt-4 rounded-3xl border border-neutral-200 bg-white p-4">
      <div className="flex items-center justify-between gap-3">
        <p className="min-w-0 truncate text-sm font-semibold text-charcoal">
          Watching silently: {title}
        </p>
        <button
          onClick={onClose}
          className="flex min-h-[44px] shrink-0 items-center gap-1 rounded-full bg-neutral-100 px-4 py-2 text-sm font-semibold text-neutral-600"
        >
          <X aria-hidden className="h-4 w-4" /> Stop watching
        </button>
      </div>
      <div className="relative mt-3 aspect-video overflow-hidden rounded-2xl bg-black">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className={`absolute inset-0 h-full w-full object-contain transition-opacity duration-500 ${live ? 'opacity-100' : 'opacity-0'}`}
        />
        {!live && (
          <p className="absolute inset-0 flex items-center justify-center text-sm text-white/50">
            Connecting to the room...
          </p>
        )}
      </div>
      <p className="mt-2 text-xs text-neutral-400">
        The room cannot see you: a hidden visit, not counted in the room&apos;s audience list, with no sound.
      </p>
    </div>
  )
}

/**
 * Admin: the live monitor. Live rooms with viewer counts, open
 * report counts and safety hold state, a silent watch, and the
 * trust actions: resume a held live, end a stream (full server
 * teardown, not a bare status flip), and ban a companion from
 * live altogether. The standing stream controls (feature,
 * suspend, restore) ride the same list. All reads and writes
 * go through /api/admin/live, which checks the admin role
 * server-side and writes with the service client; the list
 * refreshes itself every 15 seconds.
 */
export default function AdminLivePage() {
  const [streams, setStreams] = useState<Stream[]>([])
  const [privateShows, setPrivateShows] = useState<PrivateShow[]>([])
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = useState('')
  const [msg, setMsg] = useState('')
  const [acting, setActing] = useState<string | null>(null)
  const [watching, setWatching] = useState<{
    token: string
    url: string
    hostId: string
    title: string
  } | null>(null)

  async function load() {
    try {
      const res = await fetch('/api/admin/live')
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error('load failed')
      setStreams((data.streams ?? []) as Stream[])
      setPrivateShows((data.privateShows ?? []) as PrivateShow[])
    } catch {
      setMsg('Could not load the streams. Please try again.')
    }
    setLoading(false)
  }

  useEffect(() => { load() }, [])
  useEffect(() => {
    const t = setInterval(() => { void load() }, 15000)
    return () => clearInterval(t)
  }, [])

  const act = async (id: string, action: LiveAction) => {
    setMsg('')
    setActing(id)
    try {
      const res = await fetch('/api/admin/live', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, action }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setMsg(data.error ?? 'That change did not save. Please try again.')
        setActing(null)
        return
      }
    } catch {
      setMsg('That change did not save. Please try again.')
      setActing(null)
      return
    }
    setActing(null)
    load()
  }

  const watch = async (s: Stream) => {
    setMsg('')
    setActing(s.id)
    try {
      const res = await fetch('/api/admin/live', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: s.id, action: 'watch' }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data.token) {
        setMsg(data.error ?? 'Could not open the silent watch. Please try again.')
        return
      }
      setWatching({ token: data.token, url: data.url, hostId: data.hostId, title: s.title })
    } catch {
      setMsg('Could not open the silent watch. Please try again.')
    } finally {
      setActing(null)
    }
  }

  if (loading) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <div className="inline-block h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent" />
      </div>
    )
  }

  const liveCount = streams.filter((s) => s.status === 'live').length
  const heldCount = streams.filter((s) => s.status === 'live' && s.safety_hold).length
  const shown = filter ? streams.filter((s) => s.status === filter) : streams

  return (
    <div className="mx-auto max-w-5xl">
      <h1 className="t-page-title text-charcoal">Live streams</h1>
      <p className="mt-1 text-sm text-neutral-500">
        The live monitor: watch silently, resume a held live, end a stream, or ban a companion from live.{' '}
        {formatCompactCount(liveCount)} live now
        {heldCount > 0 ? `, ${formatCompactCount(heldCount)} on safety hold` : ''}. The list refreshes every 15 seconds.
      </p>
      {msg && <p className="mt-3 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{msg}</p>}

      {watching && (
        <WatchPlayer
          token={watching.token}
          url={watching.url}
          hostId={watching.hostId}
          title={watching.title}
          onClose={() => setWatching(null)}
        />
      )}

      {privateShows.length > 0 && (
        <div className="mt-4 rounded-3xl border border-neutral-200 bg-white p-4">
          <p className="text-sm font-semibold text-charcoal">
            Private shows in progress: {formatCompactCount(privateShows.length)}
          </p>
          <p className="mt-0.5 text-xs text-neutral-400">
            Metadata only. Admins never see or hear a private show.
          </p>
          <div className="mt-3 space-y-2">
            {privateShows.map((s) => (
              <div key={s.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-2xl bg-neutral-50 px-4 py-3 text-sm text-neutral-600">
                <span className="font-semibold text-charcoal">{s.host_name}</span>
                <span>with {s.client_name}</span>
                <span>{formatCompactCount(s.rate_coins)} coins per minute</span>
                <span>{formatCompactCount(s.minutes_billed)} minutes billed</span>
                <span>{formatCompactCount(s.coins_charged)} coins charged</span>
                {s.started_at && <span>Started {formatWhen(s.started_at)}</span>}
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="scroll-row mt-4 gap-2 pb-1">
        {FILTERS.map((f) => (
          <button
            key={f.value}
            type="button"
            onClick={() => setFilter(f.value)}
            className={`inline-flex min-h-[44px] shrink-0 items-center justify-center whitespace-nowrap rounded-full px-4 py-2 text-sm font-medium ${
              filter === f.value ? 'bg-[#AC244D] text-white' : 'bg-white text-gray-600 ring-1 ring-neutral-200'
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      {shown.length === 0 ? (
        <div className="mt-6 rounded-3xl border border-neutral-200 bg-white p-12 text-center">
          <Radio aria-hidden className="mx-auto h-10 w-10 text-neutral-300" />
          <p className="mt-3 text-neutral-500">No streams in this view yet.</p>
        </div>
      ) : (
        <div className="mt-4 space-y-3">
          {shown.map((s) => (
            <div key={s.id} className="flex flex-wrap items-center gap-4 rounded-2xl border border-neutral-200 bg-white p-4">
              {s.provider_avatar ? (
                <img src={s.provider_avatar} alt="" className="h-10 w-10 shrink-0 rounded-full object-cover" />
              ) : (
                <span className={'flex h-10 w-10 shrink-0 items-center justify-center rounded-full ' + (s.status === 'live' ? 'bg-red-100 text-red-600' : 'bg-neutral-100 text-neutral-400')}>
                  <Radio aria-hidden className="h-5 w-5" />
                </span>
              )}
              <div className="min-w-0 flex-1 basis-40">
                <p className="truncate text-sm font-semibold text-charcoal">
                  {s.title}
                  <span className="ml-2 font-normal text-neutral-400">
                    by{' '}
                    <Link
                      href={s.provider_username ? `/companion/${s.provider_username}` : `/companion/${s.provider_id}`}
                      className="font-medium text-primary hover:underline"
                    >
                      {s.provider_name}
                    </Link>
                  </span>
                </p>
                <p className="mt-0.5 flex flex-wrap items-center gap-3 text-xs text-neutral-500">
                  <span className={'font-semibold ' + (s.status === 'live' ? 'text-red-600' : s.status === 'suspended' ? 'text-amber-600' : 'text-neutral-400')}>
                    {s.status.toUpperCase()}
                  </span>
                  <span className="flex items-center gap-1"><Eye aria-hidden className="h-3 w-3" />{formatCompactCount(s.viewer_count)} watching</span>
                  <span>{s.price_ngn > 0 ? '₦' + s.price_ngn.toLocaleString() + ' paid' : 'Free'}</span>
                  {s.status === 'scheduled' && s.scheduled_for ? (
                    <span>Starts {formatWhen(s.scheduled_for)}</span>
                  ) : s.status === 'ended' && s.ended_at ? (
                    <span>Ended {formatWhen(s.ended_at)}</span>
                  ) : (
                    <span>Started {formatWhen(s.started_at)}</span>
                  )}
                  {s.featured && <span className="font-semibold text-gold">FEATURED</span>}
                  {s.status === 'live' && (s.open_reports ?? 0) > 0 && (
                    <span className="flex items-center gap-1 font-semibold text-red-600">
                      <ShieldAlert aria-hidden className="h-3 w-3" />
                      {formatCompactCount(s.open_reports ?? 0)} open reports
                    </span>
                  )}
                  {s.status === 'live' && s.safety_hold && (
                    <span className="font-semibold text-amber-600">SAFETY HOLD: viewers paused</span>
                  )}
                  {s.status === 'live' && s.near_limit && (
                    <span className="flex items-center gap-1 font-semibold text-amber-600">
                      <ShieldAlert aria-hidden className="h-3 w-3" />
                      Near the room limit
                      {s.participant_limit
                        ? ` (${formatCompactCount(s.viewer_count)} of ${formatCompactCount(s.participant_limit)})`
                        : ''}
                    </span>
                  )}
                  {s.live_banned && (
                    <span className="font-semibold text-red-600">BANNED FROM LIVE</span>
                  )}
                  {s.status === 'live' && (
                    <Link href={`/live/${s.id}`} className="font-semibold text-primary hover:underline">
                      Open room
                    </Link>
                  )}
                </p>
                {s.status === 'live' && (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <button
                      onClick={() => void watch(s)}
                      disabled={acting === s.id}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full bg-neutral-100 px-4 py-2 text-xs font-semibold text-neutral-600 hover:bg-neutral-200 disabled:opacity-50"
                    >
                      <Play aria-hidden className="h-3.5 w-3.5" /> Watch silently
                    </button>
                    {s.safety_hold && (
                      <button
                        onClick={() => act(s.id, 'resume')}
                        disabled={acting === s.id}
                        className="inline-flex min-h-[44px] items-center rounded-full bg-green-100 px-4 py-2 text-xs font-semibold text-green-700 hover:bg-green-200 disabled:opacity-50"
                      >
                        Resume live
                      </button>
                    )}
                    <button
                      onClick={() => act(s.id, s.live_banned ? 'unban_live' : 'ban_live')}
                      disabled={acting === s.id}
                      className="inline-flex min-h-[44px] items-center rounded-full bg-red-100 px-4 py-2 text-xs font-semibold text-red-700 hover:bg-red-200 disabled:opacity-50"
                    >
                      {s.live_banned ? 'Lift live ban' : 'Ban from live'}
                    </button>
                  </div>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <button onClick={() => act(s.id, s.featured ? 'unfeature' : 'feature')} disabled={acting === s.id} title={s.featured ? 'Unfeature' : 'Feature'} aria-label={s.featured ? 'Unfeature' : 'Feature'}
                  className={'flex h-11 w-11 items-center justify-center rounded-full disabled:opacity-50 ' + (s.featured ? 'bg-gold/15 text-gold' : 'bg-neutral-100 text-neutral-400 hover:text-gold')}>
                  <Star className="h-4 w-4" />
                </button>
                {s.status === 'live' && (
                  <>
                    <button onClick={() => act(s.id, 'suspend')} disabled={acting === s.id} title="Suspend stream" aria-label="Suspend stream"
                      className="flex h-11 w-11 items-center justify-center rounded-full bg-amber-100 text-amber-700 hover:bg-amber-200 disabled:opacity-50">
                      <Ban className="h-4 w-4" />
                    </button>
                    <button onClick={() => act(s.id, 'end')} disabled={acting === s.id} title="End stream" aria-label="End stream"
                      className="flex h-11 w-11 items-center justify-center rounded-full bg-red-100 text-red-700 hover:bg-red-200 disabled:opacity-50">
                      <CheckCircle className="h-4 w-4" />
                    </button>
                  </>
                )}
                {s.status === 'suspended' && (
                  <button onClick={() => act(s.id, 'restore')} disabled={acting === s.id} title="Restore stream" aria-label="Restore stream"
                    className="flex h-11 w-11 items-center justify-center rounded-full bg-green-100 text-green-700 hover:bg-green-200 disabled:opacity-50">
                    <CheckCircle className="h-4 w-4" />
                  </button>
                )}
                {s.status === 'scheduled' && (
                  <button onClick={() => act(s.id, 'end')} disabled={acting === s.id} title="Cancel scheduled stream" aria-label="Cancel scheduled stream"
                    className="flex h-11 w-11 items-center justify-center rounded-full bg-red-100 text-red-700 hover:bg-red-200 disabled:opacity-50">
                    <Ban className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
