'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Video, X } from '@/lib/icons'
import { createClient } from '@/lib/supabase/client'
import { CoinPrice } from '@/components/live/CoinPrice'
import { LIVE_COPY } from '@/lib/live/copy'
import { HelpTip } from '@/components/ui/Tooltip'

/**
 * The private show offer inside a live room (Phase 4 wave 2,
 * pack item 4.1): the rate per minute, the 3 minute minimum,
 * the viewer's balance, and the request. Sending the request
 * books a pending show through /api/private-show; the sheet
 * then waits out the host's 60 second answer window, polling
 * the show state, and routes into the show room the moment she
 * accepts. Cancelling calls the route's end action on the
 * pending show.
 */
interface PrivateShowSheetProps {
  hostId: string
  hostName: string
  hostAvatar: string | null
  sessionId: string
  rateCoins: number
  /** 'She', 'He', or the host's name when her gender is unset:
   * the explainer's subject, never a guessed pronoun. */
  subject: string
  onClose: () => void
}

type Phase = 'offer' | 'waiting' | 'declined' | 'expired'

interface ShowShape {
  id: string
  status: string
  createdAt: string
}

export function PrivateShowSheet({
  hostId,
  hostName,
  hostAvatar,
  sessionId,
  rateCoins,
  subject,
  onClose,
}: PrivateShowSheetProps) {
  const router = useRouter()
  const [phase, setPhase] = useState<Phase>('offer')
  const [balance, setBalance] = useState<number | null>(null)
  const [showId, setShowId] = useState<string | null>(null)
  const [createdAt, setCreatedAt] = useState<string | null>(null)
  const [secondsLeft, setSecondsLeft] = useState(60)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const routedRef = useRef(false)

  const minCost = rateCoins * 3
  const canAfford = balance !== null && balance >= minCost

  // The viewer's own balance, read fresh: the offer is a money
  // decision and a stale room balance would mislead it.
  useEffect(() => {
    let live = true
    ;(async () => {
      const supabase = createClient()
      const {
        data: { user },
      } = await supabase.auth.getUser()
      if (!user) return
      const { data } = await supabase
        .from('coin_balances')
        .select('balance')
        .eq('user_id', user.id)
        .maybeSingle()
      if (live) setBalance((data as { balance?: number } | null)?.balance ?? 0)
    })()
    return () => {
      live = false
    }
  }, [])

  const checkShow = useCallback(async () => {
    if (!showId) return
    try {
      const res = await fetch(`/api/private-show?showId=${showId}`, {
        credentials: 'include',
      })
      if (!res.ok) return
      const j = (await res.json()) as { show?: ShowShape }
      const s = j.show
      if (!s) return
      if (s.status === 'active') {
        if (!routedRef.current) {
          routedRef.current = true
          router.push(`/private-show/${s.id}`)
        }
      } else if (s.status === 'declined') {
        setPhase('declined')
      } else if (s.status === 'expired' || s.status === 'ended') {
        setPhase('expired')
      }
    } catch {
      /* the next poll retries */
    }
  }, [showId, router])

  // While waiting: poll the show state and run the answer
  // window down from the request's own created_at.
  useEffect(() => {
    if (phase !== 'waiting' || !showId) return
    void checkShow()
    const poll = window.setInterval(() => void checkShow(), 2000)
    const tick = window.setInterval(() => {
      if (!createdAt) return
      const left = Math.max(
        0,
        60 - Math.floor((Date.now() - new Date(createdAt).getTime()) / 1000)
      )
      setSecondsLeft(left)
      if (left <= 0) setPhase((p) => (p === 'waiting' ? 'expired' : p))
    }, 500)
    return () => {
      window.clearInterval(poll)
      window.clearInterval(tick)
    }
  }, [phase, showId, createdAt, checkShow])

  const sendRequest = async () => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/api/private-show', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ action: 'request', hostId, sessionId }),
      })
      const j = (await res.json().catch(() => ({}))) as {
        error?: string
        show?: ShowShape
      }
      if (!res.ok || !j.show) {
        throw new Error(j.error || 'Could not send the request.')
      }
      if (j.show.status === 'active') {
        routedRef.current = true
        router.push(`/private-show/${j.show.id}`)
        return
      }
      setShowId(j.show.id)
      setCreatedAt(j.show.createdAt)
      setSecondsLeft(60)
      setPhase('waiting')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not send the request.')
    } finally {
      setBusy(false)
    }
  }

  const cancel = async () => {
    if (showId) {
      try {
        await fetch('/api/private-show', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ action: 'end', showId }),
        })
      } catch {
        /* the request expires on its own within the minute */
      }
    }
    onClose()
  }

  return (
    <div className="absolute inset-0 z-40 flex items-end justify-center bg-black/60" onClick={phase === 'waiting' ? undefined : onClose}>
      <div
        className="w-full max-w-md rounded-t-3xl border-t border-white/10 bg-live-surface p-5 pb-[max(2rem,env(safe-area-inset-bottom))]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start gap-3">
          {hostAvatar ? (
            <img src={hostAvatar} alt={hostName} className="h-12 w-12 shrink-0 rounded-full object-cover" draggable={false} />
          ) : (
            <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-primary text-base font-bold text-white">
              {hostName[0]?.toUpperCase() ?? 'C'}
            </span>
          )}
          <div className="min-w-0 flex-1">
            <p className="flex items-center gap-1 truncate font-display text-base font-bold text-white">
              Private show
              <HelpTip text={LIVE_COPY.privateShowHint} />
            </p>
            <p className="truncate text-sm text-white/50">One to one with {hostName}</p>
          </div>
          <button
            onClick={phase === 'waiting' ? () => void cancel() : onClose}
            aria-label="Close private show"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/10 text-white active:scale-95"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {phase === 'offer' && (
          <>
            <div className="mt-4 space-y-2 rounded-2xl bg-white/5 px-4 py-3 ring-1 ring-white/10">
              <p className="flex flex-wrap items-baseline gap-x-2 text-sm text-white/75">
                <span>Rate</span>
                <CoinPrice coins={rateCoins} className="font-bold text-white" />
                <span>per minute</span>
              </p>
              <p className="flex flex-wrap items-baseline gap-x-2 text-sm text-white/75">
                <span>To start, you need</span>
                <CoinPrice coins={minCost} className="font-bold text-white" />
                <span>for the first 3 minutes</span>
              </p>
              <p className="flex flex-wrap items-baseline gap-x-2 text-sm text-white/75">
                <span>Your balance</span>
                {balance === null ? (
                  <span className="font-bold text-white">Checking...</span>
                ) : (
                  <CoinPrice coins={balance} className="font-bold text-white" />
                )}
              </p>
            </div>
            <p className="mt-3 text-sm leading-relaxed text-white/65">
              You pay per minute in coins. {subject} receives half. Either of you
              can end it at any time. Nothing leaves Intima.
            </p>
            {balance !== null && !canAfford && (
              <p className="mt-2 text-sm text-red-300">{LIVE_COPY.notEnoughCoins}</p>
            )}
            {error && <p className="mt-2 text-sm text-red-300">{error}</p>}
            <button
              onClick={() => void sendRequest()}
              disabled={busy || balance === null || !canAfford}
              className="mt-4 flex min-h-[48px] w-full items-center justify-center gap-2 rounded-full bg-primary px-4 py-3 text-sm font-bold text-white shadow-live-glow disabled:opacity-50"
            >
              <Video className="h-4 w-4" />
              {busy ? 'Sending...' : 'Request private show'}
            </button>
          </>
        )}

        {phase === 'waiting' && (
          <>
            <p className="mt-4 rounded-2xl bg-white/5 px-4 py-3 text-sm leading-relaxed text-white/75 ring-1 ring-white/10">
              Waiting for {hostName} to answer. {subject} has {secondsLeft} seconds.
              The show starts the moment she accepts, and the first minute is
              charged then.
            </p>
            {error && <p className="mt-2 text-sm text-red-300">{error}</p>}
            <button
              onClick={() => void cancel()}
              className="mt-4 flex min-h-[48px] w-full items-center justify-center rounded-2xl bg-white/10 px-4 py-3 text-sm font-semibold text-white"
            >
              Cancel request
            </button>
          </>
        )}

        {phase === 'declined' && (
          <>
            <p className="mt-4 rounded-2xl bg-white/5 px-4 py-3 text-sm leading-relaxed text-white/75 ring-1 ring-white/10">
              {hostName} did not accept this time. Nothing was charged.
            </p>
            <button
              onClick={onClose}
              className="mt-4 flex min-h-[48px] w-full items-center justify-center rounded-2xl bg-white/10 px-4 py-3 text-sm font-semibold text-white"
            >
              Keep watching
            </button>
          </>
        )}

        {phase === 'expired' && (
          <>
            <p className="mt-4 rounded-2xl bg-white/5 px-4 py-3 text-sm leading-relaxed text-white/75 ring-1 ring-white/10">
              {hostName} did not answer in time. Nothing was charged. You can
              ask again whenever she is free.
            </p>
            <button
              onClick={onClose}
              className="mt-4 flex min-h-[48px] w-full items-center justify-center rounded-2xl bg-white/10 px-4 py-3 text-sm font-semibold text-white"
            >
              Keep watching
            </button>
          </>
        )}
      </div>
    </div>
  )
}
