'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { coinsWithNgn } from '@/lib/utils/helpers'
import { useParams } from 'next/navigation'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/client'
import { CoinPrice } from '@/components/live/CoinPrice'
import { HighlightStudio } from '@/components/live/room/HighlightStudio'
import { Lock, Play } from '@/lib/icons'
import { LIVE_COPY } from '@/lib/live/copy'

/**
 * The replay page (Phase 5 wave 3): one recorded live, watched
 * through /api/live/replay. The route resolves the caller's
 * standing (host, free, fan club, paid, or a locked state) and
 * this page renders it: the player when a play URL is granted,
 * dark glass locked states otherwise. A priced replay buys
 * through the same route, where buy_live_replay moves the
 * money; the host also gets her highlight studio here.
 */

type ReplayAccess =
  | 'host'
  | 'free'
  | 'fans'
  | 'fans_needed'
  | 'coins_held'
  | 'coins_needed'
  | 'age_required'
  | 'signed_out'

interface ReplayPayload {
  replay: {
    id: string
    sessionId: string
    hostId: string
    status: 'recording' | 'ready' | 'failed'
    durationSeconds: number | null
    mode: 'free' | 'coins' | 'fans'
    coins: number
    title: string
    startedAt: string
    host: { name: string; avatar: string | null; username: string | null }
  }
  access: ReplayAccess
  price: number
}

const PLAYABLE: ReplayAccess[] = ['host', 'free', 'fans', 'coins_held']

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

function formatDuration(totalSeconds: number | null): string | null {
  if (!totalSeconds || totalSeconds <= 0) return null
  const mins = Math.floor(totalSeconds / 60)
  const secs = totalSeconds % 60
  if (mins < 1) return `${secs} sec`
  return secs > 0 ? `${mins} min ${secs} sec` : `${mins} min`
}

export default function ReplayPage() {
  const params = useParams()
  const replayId = typeof params?.id === 'string' ? params.id : ''
  const supabase = createClient()
  const [data, setData] = useState<ReplayPayload | null>(null)
  const [missing, setMissing] = useState(false)
  const [playUrl, setPlayUrl] = useState<string | null>(null)
  const [balance, setBalance] = useState<number | null>(null)
  const [buying, setBuying] = useState(false)
  const [error, setError] = useState('')
  const keyRef = useRef<string | null>(null)
  if (!keyRef.current) {
    keyRef.current =
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `replay-${Date.now()}-${Math.floor(Math.random() * 1e9)}`
  }

  const load = useCallback(async () => {
    if (!replayId) return null
    const res = await fetch(`/api/live/replay?id=${encodeURIComponent(replayId)}`)
    if (res.status === 404) {
      setMissing(true)
      return null
    }
    if (!res.ok) return null
    const j = (await res.json()) as ReplayPayload
    setData(j)
    return j
  }, [replayId])

  const loadPlayUrl = useCallback(
    async (payload: ReplayPayload) => {
      if (payload.replay.status !== 'ready') return
      if (!PLAYABLE.includes(payload.access)) return
      const res = await fetch(
        `/api/live/replay?id=${encodeURIComponent(replayId)}&play=1`
      )
      if (!res.ok) return
      const j = (await res.json()) as { url?: string }
      if (j.url) setPlayUrl(j.url)
    },
    [replayId]
  )

  useEffect(() => {
    let live = true
    ;(async () => {
      const j = await load()
      if (live && j) await loadPlayUrl(j)
    })()
    return () => {
      live = false
    }
  }, [load, loadPlayUrl])

  const refreshBalance = useCallback(async () => {
    const {
      data: { user },
    } = await supabase.auth.getUser()
    if (!user) return
    const { data: bal } = await supabase
      .from('coin_balances')
      .select('balance')
      .eq('user_id', user.id)
      .maybeSingle()
    const b = (bal as { balance?: number } | null)?.balance
    if (typeof b === 'number') setBalance(b)
  }, [supabase])

  useEffect(() => {
    if (data?.access === 'coins_needed') void refreshBalance()
  }, [data?.access, refreshBalance])

  const buy = async () => {
    if (buying || !data) return
    setBuying(true)
    setError('')
    try {
      const res = await fetch('/api/live/replay', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: replayId, idempotencyKey: keyRef.current }),
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) {
        if (res.status === 402) void refreshBalance()
        throw new Error(j.error || 'Replay purchase failed')
      }
      if (typeof j.newBalance === 'number') setBalance(j.newBalance)
      const fresh = await load()
      if (fresh) await loadPlayUrl(fresh)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Replay purchase failed')
    } finally {
      setBuying(false)
    }
  }

  if (missing) {
    return (
      <div className="live-theme -mx-4 -my-8 min-h-full bg-live-void px-4 py-8 pb-28 sm:-mx-6 md:pb-10">
        <div className="mx-auto w-full max-w-md text-center">
          <h1 className="font-display text-2xl font-semibold text-white">
            This replay is not here
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-white/60">
            It may have been removed, or the link is wrong.
          </p>
          <Link
            href="/live"
            className="mt-5 inline-block rounded-full bg-primary px-6 py-3 text-sm font-bold text-white"
          >
            Back to live
          </Link>
        </div>
      </div>
    )
  }

  if (!data) {
    return (
      <div className="live-theme -mx-4 -my-8 flex min-h-full items-center justify-center bg-live-void px-4 py-8 sm:-mx-6">
        <div className="text-center">
          <div className="mx-auto h-10 w-10 animate-spin rounded-full border-2 border-white/20 border-t-white" />
          <p className="mt-4 text-sm text-white/60">One moment…</p>
        </div>
      </div>
    )
  }

  const { replay, access, price } = data
  const hostName = replay.host.name
  const duration = formatDuration(replay.durationSeconds)
  const shortBy = balance !== null ? price - balance : 0
  const canAfford = balance !== null && shortBy <= 0

  return (
    <div className="live-theme -mx-4 -my-8 min-h-full bg-live-void px-4 py-8 pb-28 sm:-mx-6 md:pb-10">
      <div className="mx-auto w-full max-w-md">
        <div className="flex items-center gap-3">
          {replay.host.avatar ? (
            <img
              src={replay.host.avatar}
              alt=""
              className="h-12 w-12 rounded-full object-cover ring-2 ring-champagne/70"
              draggable={false}
            />
          ) : (
            <span className="flex h-12 w-12 items-center justify-center rounded-full bg-primary font-display text-xl font-bold text-white">
              {hostName[0]?.toUpperCase() ?? 'C'}
            </span>
          )}
          <div className="min-w-0">
            <h1 className="truncate font-display text-xl font-semibold text-white">
              {replay.title}
            </h1>
            <p className="text-sm text-white/60">
              {hostName} · {formatWhen(replay.startedAt)}
              {duration ? ` · ${duration}` : ''}
            </p>
          </div>
        </div>

        {replay.status === 'recording' && (
          <div className="live-glass mt-6 rounded-3xl p-6 text-center">
            <p className="text-base font-semibold text-white">
              Your replay is being prepared
            </p>
            <p className="mt-2 text-sm leading-relaxed text-white/60">
              The recording is still finishing. Come back in a little while
              and it will be ready to watch here.
            </p>
          </div>
        )}

        {replay.status === 'failed' && (
          <div className="live-glass mt-6 rounded-3xl p-6 text-center">
            <p className="text-base font-semibold text-white">
              This replay could not be saved
            </p>
            <p className="mt-2 text-sm leading-relaxed text-white/60">
              Something went wrong while this live was recording, so there
              is no replay to watch.
            </p>
          </div>
        )}

        {replay.status === 'ready' && playUrl && (
          <div className="mt-6 overflow-hidden rounded-3xl ring-1 ring-white/10">
            <video
              src={playUrl}
              controls
              playsInline
              className="aspect-video w-full bg-black"
            />
          </div>
        )}

        {replay.status === 'ready' && !playUrl && access === 'coins_needed' && (
          <div className="live-glass mt-6 rounded-3xl p-6 text-center">
            <Lock className="mx-auto h-10 w-10 text-champagne" aria-hidden />
            <h2 className="mt-3 font-display text-xl font-semibold text-white">
              Watch this replay
            </h2>
            <CoinPrice
              coins={price}
              className="mt-3 block text-3xl font-bold text-white"
              twinClassName="ml-2 text-sm text-white/50"
            />
            <p className="mt-3 text-sm leading-relaxed text-white/65">
              One payment, watch this replay any time. Your Companion
              receives half.
            </p>
            <div className="mt-4 flex items-center justify-between rounded-2xl bg-white/5 px-4 py-3 ring-1 ring-white/10">
              <span className="text-[11px] font-medium text-white/60">
                Your balance
              </span>
              <span className="text-sm font-bold text-white">
                {balance === null ? (
                  '...'
                ) : (
                  <CoinPrice coins={balance} twinClassName="ml-1.5 text-white/50" />
                )}
              </span>
            </div>
            {canAfford ? (
              <button
                onClick={() => void buy()}
                disabled={buying}
                className="mt-4 flex min-h-[48px] w-full items-center justify-center rounded-full bg-gold py-3 text-sm font-bold text-charcoal hover:bg-gold/90 disabled:opacity-50"
              >
                {buying ? 'Buying...' : 'Buy replay'}
              </button>
            ) : (
              <>
                <button
                  disabled
                  className="mt-4 flex min-h-[48px] w-full items-center justify-center rounded-full bg-gold py-3 text-sm font-bold text-charcoal opacity-50"
                >
                  Buy replay
                </button>
                <p className="mt-2 text-sm text-white/55">
                  {balance === null
                    ? 'Reading your balance...'
                    : `You need ${coinsWithNgn(shortBy)} more for this replay.`}
                </p>
                <Link
                  href="/coins"
                  className="mt-3 flex min-h-[48px] w-full items-center justify-center rounded-full bg-white/10 py-3 text-sm font-bold text-white"
                >
                  Add coins
                </Link>
              </>
            )}
            {error && (
              <p className="mt-3 text-sm font-medium text-red-300">
                {error === LIVE_COPY.notEnoughCoins ? LIVE_COPY.notEnoughCoins : error}
              </p>
            )}
          </div>
        )}

        {replay.status === 'ready' && !playUrl && access === 'fans_needed' && (
          <div className="live-glass mt-6 rounded-3xl p-6 text-center">
            <Lock className="mx-auto h-10 w-10 text-champagne" aria-hidden />
            <h2 className="mt-3 font-display text-xl font-semibold text-white">
              For {hostName}&apos;s fan club
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-white/65">
              This replay is saved for fan club members. Join {hostName}
              &apos;s fan club and it opens here, along with her Fans
              Lounge lives.
            </p>
            <Link
              href={`/companion/${replay.host.username ?? replay.hostId}`}
              className="mt-4 flex min-h-[48px] w-full items-center justify-center rounded-full bg-primary py-3 text-sm font-bold text-white"
            >
              Join the fan club
            </Link>
          </div>
        )}

        {replay.status === 'ready' && !playUrl && access === 'age_required' && (
          <div className="live-glass mt-6 rounded-3xl p-6 text-center">
            <Lock className="mx-auto h-10 w-10 text-champagne" aria-hidden />
            <h2 className="mt-3 font-display text-xl font-semibold text-white">
              {LIVE_COPY.ageRequired}
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-white/65">
              Replays follow the same rule as live rooms. Open any live
              room and confirm you are 18 or over there, once, and this
              replay opens too.
            </p>
            <Link
              href="/live"
              className="mt-4 flex min-h-[48px] w-full items-center justify-center rounded-full bg-primary py-3 text-sm font-bold text-white"
            >
              Go to live
            </Link>
          </div>
        )}

        {replay.status === 'ready' && !playUrl && access === 'signed_out' && (
          <div className="live-glass mt-6 rounded-3xl p-6 text-center">
            <Play className="mx-auto h-10 w-10 text-champagne" aria-hidden />
            <h2 className="mt-3 font-display text-xl font-semibold text-white">
              Sign in to watch
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-white/65">
              Replays are for members. Sign in and this one opens if it
              is free, yours, or in your fan club.
            </p>
            <Link
              href="/login"
              className="mt-4 flex min-h-[48px] w-full items-center justify-center rounded-full bg-primary py-3 text-sm font-bold text-white"
            >
              Sign in
            </Link>
          </div>
        )}

        {access === 'host' &&
          replay.status === 'ready' &&
          typeof replay.durationSeconds === 'number' &&
          replay.durationSeconds > 0 && (
            <HighlightStudio
              replayId={replay.id}
              durationSeconds={replay.durationSeconds}
            />
          )}
      </div>
    </div>
  )
}
