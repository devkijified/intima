'use client'

import { useEffect, useState, type ReactNode } from 'react'
import { useSearchParams } from 'next/navigation'
import Link from 'next/link'
import { CoinPrice } from '@/components/live/CoinPrice'
import { StartsIn } from '@/components/live/NextLive'
import { formatCompactCount } from '@/lib/utils/helpers'
import type { LiveSessionSummary } from '@/lib/live/summary'
import {
  Calendar,
  Clock,
  Coins,
  Crown,
  Eye,
  Gift,
  Heart,
  Loader2,
  Star,
  Trophy,
  Users,
} from '@/lib/icons'

/**
 * The host's end-of-live summary (Phase 5 wave 2): the full
 * picture of one finished live, served by /api/live/summary and
 * computed in lib/live/summary, the same code the Live Center
 * uses for its past lives list. Money is read from the ledger
 * side (her net is the gift_receive sum for this session's
 * gifts), and every coin figure carries its naira twin through
 * CoinPrice.
 */

function formatDuration(totalSeconds: number | null): string {
  if (totalSeconds === null) return '...'
  const mins = Math.max(1, Math.round(totalSeconds / 60))
  if (mins < 60) return `${mins} min`
  const h = Math.floor(mins / 60)
  const m = mins % 60
  return m > 0 ? `${h}h ${m}m` : `${h}h`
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

function StatTile({
  icon,
  label,
  value,
  help,
}: {
  icon: ReactNode
  label: string
  value: string
  help?: string
}) {
  return (
    <div className="rounded-2xl bg-white/5 p-4 ring-1 ring-white/10">
      <div className="flex items-center gap-1.5 text-white/45">
        {icon}
        <p className="text-[11px] font-semibold uppercase tracking-wide">{label}</p>
      </div>
      <p className="mt-1.5 font-display text-xl font-semibold text-white">{value}</p>
      {help && <p className="mt-0.5 text-[11px] leading-snug text-white/40">{help}</p>}
    </div>
  )
}

export default function StreamEndedPage() {
  const params = useSearchParams()
  const id = params.get('id')
  const [summary, setSummary] = useState<LiveSessionSummary | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!id) return
    let live = true
    ;(async () => {
      try {
        const res = await fetch(`/api/live/summary?sessionId=${encodeURIComponent(id)}`)
        if (!res.ok) throw new Error('summary failed')
        const j = (await res.json()) as { summary?: LiveSessionSummary }
        if (live && j.summary) setSummary(j.summary)
        else if (live) setFailed(true)
      } catch {
        if (live) setFailed(true)
      }
    })()
    return () => { live = false }
  }, [id])

  return (
    <div className="live-theme -mx-4 -my-8 min-h-full bg-live-void px-4 py-8 pb-28 sm:-mx-6 md:pb-10">
      <div className="mx-auto max-w-xl">
        <div className="live-glass rounded-3xl p-6 shadow-2xl">
          {!summary && !failed ? (
            <Loader2 className="mx-auto h-8 w-8 animate-spin text-white/40" />
          ) : failed || !summary ? (
            <div className="text-center">
              <p className="font-display text-xl font-semibold text-white">This summary is not available</p>
              <p className="mt-1 text-sm text-white/55">
                It may still be finishing, or this live belongs to another Companion.
              </p>
              <Link href="/models/live/center" className="mt-5 flex min-h-[48px] items-center justify-center rounded-full bg-primary py-3 text-sm font-bold text-white">
                Open the Live Center
              </Link>
            </div>
          ) : (
            <>
              <p className="text-center text-[11px] font-bold uppercase tracking-widest text-gold">Stream ended</p>
              <h1 className="mt-2 text-center font-display text-2xl font-semibold text-white">{summary.title}</h1>
              <p className="mt-1 text-center text-sm text-white/50">{formatWhen(summary.startedAt)}</p>

              <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3">
                <StatTile icon={<Clock className="h-4 w-4" aria-hidden />} label="Duration" value={formatDuration(summary.durationSeconds)} />
                <StatTile icon={<Eye className="h-4 w-4" aria-hidden />} label="Peak viewers" value={formatCompactCount(summary.peakViewers)} help="Most people watching at one moment." />
                <StatTile icon={<Users className="h-4 w-4" aria-hidden />} label="Unique viewers" value={formatCompactCount(summary.uniqueViewers)} help="Different people who opened your live." />
                <StatTile icon={<Heart className="h-4 w-4" aria-hidden />} label="Likes" value={formatCompactCount(summary.likeCount)} />
                <StatTile icon={<Star className="h-4 w-4" aria-hidden />} label="New followers" value={formatCompactCount(summary.newFollowers)} help="People who followed you during this live." />
                <StatTile icon={<Crown className="h-4 w-4" aria-hidden />} label="New fan members" value={formatCompactCount(summary.newFanMembers)} help="People who joined your fan club during this live." />
              </div>

              {/* Money: gross, the platform share, and what she
                  keeps. Net is the ledger sum for this session's
                  gifts, not a re-done split. */}
              <div className="mt-4 rounded-2xl bg-white/5 p-4 ring-1 ring-white/10">
                <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-white/45">
                  <Coins className="h-4 w-4" aria-hidden /> Gift money
                </p>
                <div className="mt-3 space-y-2.5">
                  <p className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                    <span className="text-white/70">
                      Gross, from {formatCompactCount(summary.money.giftCount)}{' '}
                      {summary.money.giftCount === 1 ? 'gift' : 'gifts'}
                    </span>
                    <CoinPrice coins={summary.money.grossCoins} className="font-semibold text-white" />
                  </p>
                  <p className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                    <span className="text-white/70">Intima's share ({summary.cutPct}%)</span>
                    <CoinPrice coins={summary.money.platformShareCoins} className="font-semibold text-white/70" twinClassName="ml-1.5 text-white/35" />
                  </p>
                  <p className="flex flex-wrap items-baseline justify-between gap-2 border-t border-white/10 pt-2.5 text-sm">
                    <span className="font-semibold text-white">You keep</span>
                    <CoinPrice coins={summary.money.hostNetCoins} className="font-display text-lg font-semibold text-gold" twinClassName="ml-1.5 text-gold/60" />
                  </p>
                </div>
                <p className="mt-3 text-[11px] leading-snug text-white/40">
                  Net is what you keep after Intima's share. Intima takes {summary.cutPct}% of every gift; the rest is yours.
                </p>
              </div>

              {summary.bestMoment && (
                <div className="mt-4 rounded-2xl bg-white/5 p-4 ring-1 ring-white/10">
                  <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-white/45">
                    <Trophy className="h-4 w-4 text-gold" aria-hidden /> Best minute
                  </p>
                  <p className="mt-1.5 flex flex-wrap items-baseline gap-x-2 text-sm text-white/85">
                    <span>
                      Minute {summary.bestMoment.minute} brought in
                    </span>
                    <CoinPrice coins={summary.bestMoment.coins} className="font-semibold text-white" />
                  </p>
                  <p className="mt-0.5 text-[11px] leading-snug text-white/40">
                    The minute when the most gift coins landed.
                  </p>
                </div>
              )}

              <div className="mt-4 rounded-2xl bg-white/5 p-4 ring-1 ring-white/10">
                <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-white/45">
                  <Gift className="h-4 w-4" aria-hidden /> Top gifters
                </p>
                {summary.topGifters.length === 0 ? (
                  <p className="mt-2 text-sm text-white/55">No gifts this live.</p>
                ) : (
                  <ul className="mt-2 space-y-2.5">
                    {summary.topGifters.map((g, i) => (
                      <li key={g.userId} className="flex items-center gap-3">
                        <span className="w-5 shrink-0 text-center text-sm font-bold text-gold">{i + 1}</span>
                        {g.avatar ? (
                          <img src={g.avatar} alt="" className="h-9 w-9 shrink-0 rounded-full object-cover ring-1 ring-white/10" />
                        ) : (
                          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary/25 font-display text-sm font-semibold text-white">
                            {g.name[0]?.toUpperCase() ?? 'A'}
                          </span>
                        )}
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-semibold text-white">{g.name}</span>
                          <span className="block text-[11px] text-white/40">
                            {formatCompactCount(g.gifts)} {g.gifts === 1 ? 'gift' : 'gifts'}
                          </span>
                        </span>
                        <CoinPrice coins={g.coins} className="shrink-0 text-sm font-semibold text-white" />
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {summary.nextScheduled && (
                <div className="mt-4 rounded-2xl border border-gold/25 bg-gold/10 p-4">
                  <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-gold">
                    <Calendar className="h-4 w-4" aria-hidden /> Your next live
                  </p>
                  <p className="mt-1.5 text-sm font-semibold text-white">{summary.nextScheduled.title}</p>
                  <p className="text-sm text-white/60">{formatWhen(summary.nextScheduled.scheduledFor)}</p>
                  <StartsIn iso={summary.nextScheduled.scheduledFor} className="text-[11px] font-semibold text-gold" />
                </div>
              )}

              <div className="mt-6 space-y-3">
                <Link href="/models/live" className="flex min-h-[52px] items-center justify-center rounded-full bg-primary py-3 text-[15px] font-bold text-white shadow-live-glow transition-all active:scale-[0.99]">
                  Schedule your next live
                </Link>
                <div className="flex gap-3">
                  <Link href="/models/live/center" className="flex min-h-[48px] flex-1 items-center justify-center rounded-full bg-white/10 py-3 text-sm font-bold text-white">
                    Live Center
                  </Link>
                  <Link href="/dashboard" className="flex min-h-[48px] flex-1 items-center justify-center rounded-full bg-white/10 py-3 text-sm font-bold text-white">
                    Dashboard
                  </Link>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
