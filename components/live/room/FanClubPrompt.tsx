'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { Crown, X } from '@/lib/icons'
import { CoinPrice } from '@/components/live/CoinPrice'
import { LIVE_COPY } from '@/lib/live/copy'
import { HelpTip } from '@/components/ui/Tooltip'
import { showToast } from '@/lib/toast'

/**
 * The in-room fan club prompt (Phase 2, item 2.6). A viewer who
 * is not a member sees it once per session, after 90 seconds of
 * watching: the price in coins with its naira twin, what members
 * get, and the renewal truth in one line. Joining runs the same
 * POST /api/subscriptions the profile card uses (30 day period
 * charged in coins), so she joins without leaving the room.
 * Dismissal, joining, and already being a member are remembered
 * in sessionStorage for this session only, so the prompt can
 * never nag twice in one visit.
 */
interface FanClubPromptProps {
  sessionId: string
  hostId: string
  hostName: string
  /** Possessive pronoun for the host ('her', 'his', 'their'). */
  possessive: string
  onOpenChange: (open: boolean) => void
}

const WATCH_BEFORE_PROMPT_MS = 90000

export function FanClubPrompt({
  sessionId,
  hostId,
  hostName,
  possessive,
  onOpenChange,
}: FanClubPromptProps) {
  const [visible, setVisible] = useState(false)
  const [priceCoins, setPriceCoins] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [needCoins, setNeedCoins] = useState(false)
  const decidedRef = useRef(false)
  const onOpenChangeRef = useRef(onOpenChange)
  onOpenChangeRef.current = onOpenChange

  const storageKey = `intima_fan_prompt_${sessionId}`

  useEffect(() => {
    let live = true
    let timer: number | undefined
    ;(async () => {
      try {
        if (window.sessionStorage.getItem(storageKey)) return
      } catch {
        /* storage unavailable; the in-memory guard still applies */
      }
      // Membership through the fan route: members never see the
      // prompt, and the answer is remembered for the session.
      try {
        const fanRes = await fetch(
          `/api/live/fan?hostId=${encodeURIComponent(hostId)}`
        )
        if (!fanRes.ok) return
        const fan = (await fanRes.json()) as {
          member?: { isMember?: boolean }
        }
        if (!live) return
        if (fan.member?.isMember) {
          try {
            window.sessionStorage.setItem(storageKey, 'member')
          } catch { /* best effort */ }
          return
        }
      } catch {
        return
      }
      // No price means the fan club is not open; nothing to offer.
      try {
        const subRes = await fetch(
          `/api/subscriptions?provider_id=${encodeURIComponent(hostId)}`
        )
        if (!subRes.ok) return
        const sub = (await subRes.json()) as { priceCoins?: number | null }
        if (!live) return
        if (!sub.priceCoins || sub.priceCoins <= 0) return
        setPriceCoins(sub.priceCoins)
      } catch {
        return
      }
      if (!live || decidedRef.current) return
      timer = window.setTimeout(() => {
        if (!live || decidedRef.current) return
        decidedRef.current = true
        setVisible(true)
        onOpenChangeRef.current(true)
      }, WATCH_BEFORE_PROMPT_MS)
    })()
    return () => {
      live = false
      if (timer) window.clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, hostId])

  const close = (mark: 'dismissed' | 'joined') => {
    decidedRef.current = true
    try {
      window.sessionStorage.setItem(storageKey, mark)
    } catch { /* best effort */ }
    setVisible(false)
    onOpenChangeRef.current(false)
  }

  const join = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    setNeedCoins(false)
    try {
      const res = await fetch('/api/subscriptions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider_id: hostId }),
      })
      const j = await res.json().catch(() => ({}))
      if (res.status === 402) {
        setNeedCoins(true)
        return
      }
      if (!res.ok) {
        setError(j.error || 'Could not join the fan club. Please try again.')
        return
      }
      window.dispatchEvent(new CustomEvent('intima:subscription-changed'))
      showToast(`You joined ${hostName}'s fan club`)
      close('joined')
    } catch {
      setError('Could not join the fan club. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  if (!visible || priceCoins === null) return null

  return (
    <div
      className="absolute inset-0 z-40 flex items-end justify-center bg-black/60"
      onClick={() => close('dismissed')}
    >
      <div
        className="w-full max-w-md rounded-t-3xl border-t border-white/10 bg-live-surface p-5 pb-[max(2rem,env(safe-area-inset-bottom))]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <p className="flex min-w-0 items-center gap-2 font-display text-base font-bold text-white">
            <Crown className="h-5 w-5 shrink-0 text-gold" aria-hidden />
            <span className="truncate">Join {hostName}&rsquo;s fan club</span>
            <HelpTip text={LIVE_COPY.fanClubHint} />
          </p>
          <button
            onClick={() => close('dismissed')}
            aria-label="Not now"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/10 text-white active:scale-95"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="mt-3 text-sm leading-relaxed text-white/70">
          Fans get a Fan badge in chat, fan level 10 standing, and entry to{' '}
          {possessive} Fans Lounge lives.
        </p>
        <p className="mt-3 flex items-baseline gap-2 text-white">
          <CoinPrice
            coins={priceCoins}
            className="font-display text-lg font-bold text-white"
            twinClassName="ml-1.5 text-white/45"
          />
          <span className="text-sm text-white/60">a month</span>
        </p>
        <p className="mt-2 text-sm leading-relaxed text-white/55">
          Renews every month in coins from your balance. Cancel anytime, and
          you keep access until the month you paid for ends.
        </p>

        {needCoins && (
          <p className="mt-3 text-sm text-red-300">
            {LIVE_COPY.notEnoughCoins}{' '}
            <Link href="/coins" className="font-semibold text-gold underline">
              Buy coins
            </Link>
          </p>
        )}
        {error && <p className="mt-3 text-sm text-red-300">{error}</p>}

        <div className="mt-4 space-y-2">
          <button
            onClick={join}
            disabled={busy}
            className="flex min-h-[48px] w-full items-center justify-center rounded-full bg-gold py-3 text-sm font-bold text-charcoal transition-transform active:scale-[0.98] disabled:opacity-50"
          >
            {busy ? 'Joining...' : 'Join fan club'}
          </button>
          <button
            onClick={() => close('dismissed')}
            className="min-h-[48px] w-full rounded-full bg-white/10 py-3 text-sm font-semibold text-white"
          >
            Not now
          </button>
        </div>
      </div>
    </div>
  )
}
