'use client'

import { useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { CoinPrice } from '@/components/live/CoinPrice'
import { coinsWithNgn } from '@/lib/utils/helpers'
import { getSetting } from '@/lib/settings/platformSettings'
import { Video } from '@/lib/icons'
import { HelpTip } from '@/components/ui/Tooltip'

/**
 * The private shows standing rate card: her on/off switch and
 * her per-minute rate in coins, saved through /api/private-show,
 * which checks her verified standing and the platform bounds
 * again server side. Bounds come from platform_settings through
 * the shared helper (private_show_min_rate /
 * private_show_max_rate); the route enforces the same numbers.
 *
 * This card lived inside the studio page until the Live Center
 * opened (Phase 5 wave 2); the Center is its home now, and the
 * studio keeps a one-line link card pointing there.
 */
export function PrivateShowRateCard() {
  const [psEnabled, setPsEnabled] = useState(false)
  const [psRate, setPsRate] = useState('')
  const [psMin, setPsMin] = useState(10)
  const [psMax, setPsMax] = useState(5000)
  const [psSaving, setPsSaving] = useState(false)
  const [psMsg, setPsMsg] = useState('')

  // Her current switch and rate, plus the platform bounds the
  // input must stay inside.
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const supabase = createClient()
      const { data: { user } } = await supabase.auth.getUser()
      if (!user || cancelled) return
      const { data } = await supabase
        .from('profiles')
        .select('private_shows_enabled, private_show_rate_coins')
        .eq('id', user.id)
        .maybeSingle()
      if (cancelled || !data) return
      const p = data as {
        private_shows_enabled?: boolean | null
        private_show_rate_coins?: number | null
      }
      setPsEnabled(p.private_shows_enabled === true)
      if (p.private_show_rate_coins) setPsRate(String(p.private_show_rate_coins))
    })()
    Promise.all([
      getSetting('private_show_min_rate', 10),
      getSetting('private_show_max_rate', 5000),
    ])
      .then(([min, max]) => {
        if (cancelled) return
        if (typeof min === 'number') setPsMin(min)
        if (typeof max === 'number') setPsMax(max)
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [])

  const savePrivateShows = async () => {
    if (psSaving) return
    setPsSaving(true)
    setPsMsg('')
    try {
      const rate = Math.round(parseInt(psRate || '0', 10)) || 0
      if (psEnabled && (rate < psMin || rate > psMax)) {
        throw new Error(`Set a rate between ${coinsWithNgn(psMin)} and ${coinsWithNgn(psMax)} per minute.`)
      }
      const res = await fetch('/api/private-show', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'rate',
          enabled: psEnabled,
          rateCoins: rate > 0 ? rate : undefined,
        }),
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(j.error || 'Could not save')
      setPsMsg(
        psEnabled
          ? 'Saved. Viewers can now book a private show with you.'
          : 'Saved. Private shows are off.'
      )
    } catch (err: unknown) {
      setPsMsg(err instanceof Error ? err.message : 'Could not save')
    } finally {
      setPsSaving(false)
    }
  }

  return (
    <div className="live-glass rounded-3xl p-6 shadow-2xl">
      <h2 className="flex items-center gap-2 font-display text-xl font-semibold text-white">
        <Video className="h-5 w-5 text-primary" /> Private shows
        <HelpTip text="Viewers pay per minute in coins. You receive half of every minute. Either of you can end the show at any time." />
      </h2>
      <p className="mt-1 text-sm text-white/60">
        One to one video shows, booked from your live room. The viewer pays
        per minute from their coins, and the first minute is charged when
        you accept.
      </p>
      <label className="mt-5 flex cursor-pointer items-center justify-between gap-3">
        <span className="text-sm font-medium text-white">Offer private shows</span>
        <button type="button" role="switch" aria-checked={psEnabled} onClick={() => setPsEnabled((v) => !v)}
          className={'relative h-7 w-12 shrink-0 rounded-full transition-colors ' + (psEnabled ? 'bg-primary' : 'bg-white/15')}>
          <span className={'absolute top-0.5 h-6 w-6 rounded-full bg-white transition-all ' + (psEnabled ? 'left-[22px]' : 'left-0.5')} />
        </button>
      </label>
      <p className="mt-1 text-sm text-white/45">
        {psEnabled
          ? 'Viewers see a Private show button in your live room and can send you a request.'
          : 'Private shows are off. Viewers cannot book one with you.'}
      </p>
      <div className="mt-4">
        <label className="mb-1 block text-sm font-medium text-white">Your rate (coins per minute)</label>
        <input type="number" min={psMin} max={psMax} step={10} value={psRate} onChange={(e) => setPsRate(e.target.value)}
          placeholder="e.g. 100" className="w-full rounded-2xl border border-white/10 bg-white/5 px-4 py-3 text-base text-white placeholder:text-white/35 outline-none focus:border-primary md:text-sm" />
        <p className="mt-1.5 flex flex-wrap items-center gap-x-2 text-sm text-white/45">
          <span>One minute costs</span>
          <CoinPrice coins={Math.max(0, parseInt(psRate || '0', 10)) || 0} className="text-sm font-semibold text-white" />
          <span>· between {coinsWithNgn(psMin)} and {coinsWithNgn(psMax)}</span>
        </p>
      </div>
      <button type="button" onClick={savePrivateShows} disabled={psSaving}
        className="mt-4 flex min-h-[48px] w-full items-center justify-center rounded-full bg-white/10 py-3 text-sm font-bold text-white disabled:opacity-40">
        {psSaving ? 'Saving...' : 'Save private show settings'}
      </button>
      {psMsg && <p className="mt-2 text-center text-sm text-white/55">{psMsg}</p>}
    </div>
  )
}
