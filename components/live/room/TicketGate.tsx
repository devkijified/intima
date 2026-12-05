'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { coinsWithNgn } from '@/lib/utils/helpers'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/client'
import { CoinPrice } from '@/components/live/CoinPrice'
import { COIN_PACKAGES } from '@/lib/coins/packages'
import { Ticket, ChevronLeft } from '@/lib/icons'
import { LIVE_COPY } from '@/lib/live/copy'
import { HelpTip } from '@/components/ui/Tooltip'

/**
 * The ticket gate for a Ticketed Room: dark glass over the
 * session's teaser poster (never a live peek into the room). The
 * price is in coins and renders through CoinPrice, so the naira
 * twin is always beside it. Buying runs through POST
 * /api/live/ticket, where buy_live_ticket moves the money; on
 * success the parent retries its join and the viewer walks in
 * without a reload. A short balance opens the coin packages in
 * place, the same recharge pattern as the gift panel: checkout in
 * a tab over this screen, the balance polling until it lands, and
 * the gift return stash covering the full-page fallback.
 */
export function TicketGate({
  sessionId,
  title,
  hostName,
  hostAvatar,
  teaserUrl,
  ticketCoins,
  onSuccess,
}: {
  sessionId: string
  title: string
  hostName: string
  hostAvatar: string | null
  teaserUrl: string | null
  ticketCoins: number
  onSuccess: () => void
}) {
  const supabase = createClient()
  const [balance, setBalance] = useState<number | null>(null)
  const [view, setView] = useState<'gate' | 'packages'>('gate')
  const [buying, setBuying] = useState(false)
  const [error, setError] = useState('')
  const [pkgBuying, setPkgBuying] = useState<string | null>(null)
  const [buyError, setBuyError] = useState('')
  const [awaitingPay, setAwaitingPay] = useState(false)
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)
  // One idempotency key per gate mount: retries of this purchase
  // attempt replay instead of charging twice.
  const keyRef = useRef<string | null>(null)
  if (!keyRef.current) {
    keyRef.current =
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `ticket-${Date.now()}-${Math.floor(Math.random() * 1e9)}`
  }

  const refreshBalance = useCallback(async () => {
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return null
    const { data } = await supabase
      .from('coin_balances')
      .select('balance')
      .eq('user_id', user.id)
      .maybeSingle()
    const b = (data as { balance?: number } | null)?.balance ?? null
    if (typeof b === 'number') setBalance(b)
    return b
  }, [supabase])

  useEffect(() => {
    void refreshBalance()
  }, [refreshBalance])

  useEffect(() => () => { if (pollRef.current) clearInterval(pollRef.current) }, [])

  const buyTicket = async () => {
    if (buying) return
    setBuying(true)
    setError('')
    try {
      const res = await fetch('/api/live/ticket', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, idempotencyKey: keyRef.current }),
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) {
        // A 402 means the balance moved under us; re-read it so
        // the gate shows the true shortfall and the top-up path.
        if (res.status === 402) void refreshBalance()
        throw new Error(j.error || 'Ticket purchase failed')
      }
      if (typeof j.newBalance === 'number') setBalance(j.newBalance)
      onSuccess()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ticket purchase failed')
      setBuying(false)
    }
  }

  const startBalancePoll = (startBalance: number) => {
    if (pollRef.current) clearInterval(pollRef.current)
    let tries = 0
    pollRef.current = setInterval(async () => {
      tries += 1
      if (tries > 40) {
        if (pollRef.current) clearInterval(pollRef.current)
        setAwaitingPay(false)
        return
      }
      const b = await refreshBalance().catch(() => null)
      if (typeof b === 'number' && b > startBalance) {
        if (pollRef.current) clearInterval(pollRef.current)
        setAwaitingPay(false)
        setPkgBuying(null)
        setView('gate')
      }
    }, 3000)
  }

  const buyPackage = async (packageId: string) => {
    if (pkgBuying) return
    setPkgBuying(packageId)
    setBuyError('')
    // Stash the return before checkout, like the gift panel: if
    // the browser blocks the tab and checkout takes the whole
    // page, the callback offers the way back to this room and the
    // room lands on this gate again with the new balance.
    try {
      sessionStorage.setItem(
        'intima_gift_return',
        JSON.stringify({ sessionId, giftId: null, purpose: 'ticket' })
      )
    } catch {
      /* storage unavailable */
    }
    const startBalance = balance ?? 0
    // Pre-open inside the tap: after an await, window.open loses
    // the user-gesture allowance on mobile browsers.
    const win = typeof window !== 'undefined' ? window.open('', '_blank') : null
    try {
      const res = await fetch('/api/coins/buy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ packageId }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data.authorizationUrl) {
        throw new Error(data.error || 'Could not start checkout')
      }
      if (win) {
        win.location.href = data.authorizationUrl
        setAwaitingPay(true)
        setPkgBuying(null)
        startBalancePoll(startBalance)
      } else {
        window.location.href = data.authorizationUrl
      }
    } catch (e) {
      if (win) win.close()
      setBuyError(e instanceof Error ? e.message : 'Could not start checkout')
      setPkgBuying(null)
    }
  }

  const poster = teaserUrl || hostAvatar
  const shortBy = balance !== null ? ticketCoins - balance : 0
  const canAfford = balance !== null && shortBy <= 0

  return (
    <div className="live-theme fixed inset-0 z-[70] flex items-center justify-center overflow-y-auto bg-live-void px-6">
      {poster && (
        <img
          src={poster}
          alt=""
          className="absolute inset-0 h-full w-full object-cover opacity-30 blur-sm"
          draggable={false}
        />
      )}
      <div className="live-glass relative w-full max-w-sm rounded-3xl p-6 text-center">
        {view === 'packages' ? (
          <>
            <div className="mb-3 flex items-center justify-between">
              <button
                onClick={() => setView('gate')}
                className="flex min-h-[44px] items-center gap-1 rounded-full bg-white/10 py-2 pl-2 pr-4 text-sm font-bold text-white"
              >
                <ChevronLeft className="h-4 w-4" aria-hidden /> Ticket
              </button>
              <p className="text-sm font-bold text-white">Buy coins</p>
              <span className="w-[76px]" />
            </div>
            <div className="mb-3 flex items-center justify-between rounded-2xl bg-white/5 px-4 py-3 ring-1 ring-white/10">
              <span className="text-[11px] font-medium text-white/60">Your balance</span>
              <span className="text-sm font-bold text-white">
                {balance === null ? '...' : <CoinPrice coins={balance} twinClassName="ml-1.5 text-white/50" />}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2 text-left">
              {COIN_PACKAGES.map((p) => (
                <button
                  key={p.id}
                  onClick={() => buyPackage(p.id)}
                  disabled={pkgBuying !== null}
                  className={`relative rounded-2xl px-4 py-3.5 transition-all active:scale-[0.98] disabled:opacity-50 ${
                    p.id === 'popular'
                      ? 'bg-gradient-to-br from-gold/25 to-gold/5 ring-2 ring-gold'
                      : 'bg-white/5 ring-1 ring-white/10'
                  }`}
                >
                  {p.id === 'popular' && (
                    <span className="absolute -top-2 right-3 rounded-full bg-gold px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-charcoal">
                      Most popular
                    </span>
                  )}
                  <span className="block text-lg font-extrabold leading-tight text-white">
                    {p.coins.toLocaleString()} <span className="text-sm font-bold text-white/60">coins</span>
                  </span>
                  <span className="mt-0.5 block text-sm font-semibold text-gold">₦{p.priceNgn.toLocaleString()}</span>
                  <span className="mt-1 block text-[11px] font-medium uppercase tracking-wide text-white/40">{p.label}</span>
                  {pkgBuying === p.id && <span className="mt-1 block text-[11px] font-semibold text-white/70">Opening checkout...</span>}
                </button>
              ))}
            </div>
            {awaitingPay && (
              <div className="mt-3 flex items-center gap-2.5 rounded-2xl bg-gold/15 px-4 py-3 ring-1 ring-gold/50">
                <span className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-gold/30 border-t-gold" aria-hidden />
                <p className="text-left text-sm leading-relaxed text-white/85">
                  Checkout is open in a new tab. Pay there and your coins appear here on their own.
                </p>
              </div>
            )}
            {buyError && <p className="mt-3 text-center text-sm font-medium text-red-300">{buyError}</p>}
            <p className="mt-3 text-center text-[11px] text-white/40">
              Secure checkout by Paystack: card, transfer, or USSD. Coins land as soon as payment confirms.
            </p>
          </>
        ) : (
          <>
            <Ticket className="mx-auto h-10 w-10 text-champagne" />
            <h2 className="mt-3 font-display text-xl font-semibold text-white">{title}</h2>
            <HelpTip text={LIVE_COPY.ticketHint} className="mt-1" />
            <p className="mt-1 text-sm text-white/65">
              {hostName} is live now. This room takes a ticket.
            </p>
            <CoinPrice
              coins={ticketCoins}
              className="mt-3 block text-3xl font-bold text-white"
              twinClassName="ml-2 text-sm text-white/50"
            />
            <p className="mt-3 text-sm leading-relaxed text-white/65">
              One ticket, this live only. Your Companion receives half. No refund after you enter.
            </p>
            <div className="mt-4 flex items-center justify-between rounded-2xl bg-white/5 px-4 py-3 ring-1 ring-white/10">
              <span className="text-[11px] font-medium text-white/60">Your balance</span>
              <span className="text-sm font-bold text-white">
                {balance === null ? '...' : <CoinPrice coins={balance} twinClassName="ml-1.5 text-white/50" />}
              </span>
            </div>
            {canAfford ? (
              <button
                onClick={buyTicket}
                disabled={buying}
                className="mt-4 w-full rounded-full bg-gold py-3 text-sm font-bold text-charcoal hover:bg-gold/90 disabled:opacity-50"
              >
                {buying ? 'Buying your ticket...' : 'Buy ticket'}
              </button>
            ) : (
              <>
                <button
                  disabled
                  className="mt-4 w-full rounded-full bg-gold py-3 text-sm font-bold text-charcoal opacity-50"
                >
                  Buy ticket
                </button>
                <p className="mt-2 text-sm text-white/55">
                  {balance === null
                    ? 'Reading your balance...'
                    : `You need ${coinsWithNgn(shortBy)} more for this ticket.`}
                </p>
                <button
                  onClick={() => setView('packages')}
                  className="mt-3 w-full rounded-full bg-white/10 py-3 text-sm font-bold text-white"
                >
                  Add coins
                </button>
              </>
            )}
            {error && (
              <p className="mt-3 text-sm font-medium text-red-300">
                {error === LIVE_COPY.notEnoughCoins ? LIVE_COPY.notEnoughCoins : error}
              </p>
            )}
            <Link href="/live" className="mt-4 inline-block text-sm font-medium text-champagne">
              Back to live
            </Link>
          </>
        )}
      </div>
    </div>
  )
}
