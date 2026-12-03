'use client'

import { useEffect, useState, type ReactNode } from 'react'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/client'
import { CoinPrice } from '@/components/live/CoinPrice'
import { PrivateShowRateCard } from '@/components/live/PrivateShowRateCard'
import { StartsIn } from '@/components/live/NextLive'
import { formatCompactCount } from '@/lib/utils/helpers'
import { MOD_PERM_LABELS, MOD_PERM_KEYS, type ModPerms } from '@/lib/live/modPerms'
import type {
  GoalPreset,
  GuestPolicyDefault,
  ReplayMode,
} from '@/lib/live/hostSettings'
import { HelpTip } from '@/components/ui/Tooltip'
import {
  Calendar,
  ChevronRight,
  Eye,
  Flag,
  Gift,
  Loader2,
  Play,
  Shield,
  Trophy,
  UserX,
  Users,
  Video,
} from '@/lib/icons'

/**
 * The Live Center (Phase 5 wave 2): a Companion's live home.
 * Past lives with the same money the end-of-live summary shows
 * (both read lib/live/summary through their routes), her week
 * ranking, scheduled lives, and every standing setting in one
 * place: goal presets, the guest policy her next lives start
 * with, her replay default, moderators, bans, the private show
 * rate card, and the door to the gift menu editor.
 */

interface PastLife {
  id: string
  title: string
  startedAt: string
  endedAt: string | null
  durationSeconds: number | null
  peakViewers: number
  giftCount: number
  grossCoins: number
  hostNetCoins: number
}

interface CenterData {
  hostSessionId: string | null
  currentLiveSessionId: string | null
  pastLives: PastLife[]
  weekRank: { rank: number | null; coins: number }
  scheduled: {
    id: string
    title: string
    scheduledFor: string
    accessMode: string
    ticketCoins: number
  }[]
  moderators: {
    userId: string
    name: string
    avatar: string | null
    perms: ModPerms
    appointedAt: string
  }[]
  bans: {
    id: string
    userId: string
    name: string
    avatar: string | null
    scope: 'session' | 'all'
    sessionId: string | null
    reason: string | null
    createdAt: string
  }[]
  settings: {
    goalPresets: GoalPreset[]
    guestPolicyDefault: GuestPolicyDefault
    replayMode: ReplayMode
    replayCoins: number
  }
  privateShows: { enabled: boolean; rateCoins: number | null }
}

interface CatalogGift {
  id: string
  name: string
  coin_cost: number
}

interface PresetDraft {
  mode: 'gift' | 'coins'
  giftId: string
  qty: string
  coins: string
  reward: string
}

const EMPTY_DRAFT: PresetDraft = { mode: 'gift', giftId: '', qty: '', coins: '', reward: '' }

const GUEST_OPTIONS: { value: GuestPolicyDefault; label: string; help: string }[] = [
  { value: 'off', label: 'Off', help: 'Nobody can ask to join your stage.' },
  {
    value: 'audio',
    label: 'Audio',
    help: 'Viewers can ask to join with their voice. You approve each one.',
  },
  {
    value: 'video',
    label: 'Video',
    help: 'Viewers can ask with voice, and verified Companions can ask to join on camera. You approve each one.',
  },
]

const REPLAY_OPTIONS: { value: ReplayMode; label: string; help: string }[] = [
  { value: 'off', label: 'Off', help: 'No replay is kept when the live ends.' },
  { value: 'free', label: 'Free', help: 'Anyone who could enter the live can watch its replay free.' },
  { value: 'coins', label: 'Coins', help: 'Viewers pay your price in coins to watch the replay.' },
  { value: 'fans', label: 'Fans only', help: 'Only your fan club members can watch the replay.' },
]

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

function formatDuration(totalSeconds: number | null): string {
  if (totalSeconds === null) return ''
  const mins = Math.max(1, Math.round(totalSeconds / 60))
  if (mins < 60) return `${mins} min`
  const h = Math.floor(mins / 60)
  const m = mins % 60
  return m > 0 ? `${h}h ${m}m` : `${h}h`
}

function draftFromPreset(p: GoalPreset): PresetDraft {
  return {
    mode: p.giftId ? 'gift' : 'coins',
    giftId: p.giftId ?? '',
    qty: p.targetQty ? String(p.targetQty) : '',
    coins: p.targetCoins ? String(p.targetCoins) : '',
    reward: p.rewardText ?? '',
  }
}

function Card({
  icon,
  title,
  children,
}: {
  icon: ReactNode
  title: string
  children: ReactNode
}) {
  return (
    <section className="live-glass rounded-3xl p-6 shadow-2xl">
      <h2 className="flex items-center gap-2 font-display text-xl font-semibold text-white">
        {icon}
        {title}
      </h2>
      {children}
    </section>
  )
}

export default function LiveCenterPage() {
  const [data, setData] = useState<CenterData | null>(null)
  const [forbidden, setForbidden] = useState(false)
  const [failed, setFailed] = useState(false)
  const [catalog, setCatalog] = useState<CatalogGift[]>([])

  const [drafts, setDrafts] = useState<PresetDraft[]>([EMPTY_DRAFT, EMPTY_DRAFT, EMPTY_DRAFT])
  const [presetsMsg, setPresetsMsg] = useState('')
  const [presetsBusy, setPresetsBusy] = useState(false)

  const [guestPolicy, setGuestPolicy] = useState<GuestPolicyDefault>('off')
  const [guestMsg, setGuestMsg] = useState('')

  const [replayMode, setReplayMode] = useState<ReplayMode>('off')
  const [replayCoins, setReplayCoins] = useState('')
  const [replayMsg, setReplayMsg] = useState('')
  const [replayBusy, setReplayBusy] = useState(false)

  const [peopleMsg, setPeopleMsg] = useState('')
  const [busyPerson, setBusyPerson] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    ;(async () => {
      try {
        const res = await fetch('/api/live/center')
        if (res.status === 403) {
          if (live) setForbidden(true)
          return
        }
        if (!res.ok) throw new Error('center failed')
        const j = (await res.json()) as CenterData
        if (!live) return
        setData(j)
        const filled = j.settings.goalPresets.map(draftFromPreset)
        setDrafts([filled[0] ?? EMPTY_DRAFT, filled[1] ?? EMPTY_DRAFT, filled[2] ?? EMPTY_DRAFT])
        setGuestPolicy(j.settings.guestPolicyDefault)
        setReplayMode(j.settings.replayMode)
        setReplayCoins(j.settings.replayCoins ? String(j.settings.replayCoins) : '')
      } catch {
        if (live) setFailed(true)
      }
    })()
    return () => { live = false }
  }, [])

  // The gift catalog for the preset picker, the same read the
  // room's goal panel makes.
  useEffect(() => {
    let live = true
    ;(async () => {
      const supabase = createClient()
      const { data } = await supabase
        .from('gift_catalog')
        .select('id, name, coin_cost')
        .eq('is_active', true)
        .order('coin_cost', { ascending: true })
      if (live && data) setCatalog(data as CatalogGift[])
    })()
    return () => { live = false }
  }, [])

  const putSettings = async (patch: Record<string, unknown>): Promise<boolean> => {
    const res = await fetch('/api/live/host-settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    })
    if (!res.ok) {
      const j = await res.json().catch(() => ({}))
      throw new Error((j as { error?: string }).error || 'Could not save')
    }
    return true
  }

  const savePresets = async () => {
    if (presetsBusy) return
    setPresetsBusy(true)
    setPresetsMsg('')
    try {
      const presets: GoalPreset[] = []
      for (const d of drafts) {
        const isEmpty =
          !d.giftId && !d.qty.trim() && !d.coins.trim() && !d.reward.trim()
        if (isEmpty) continue
        if (d.mode === 'gift') {
          const giftId = d.giftId || catalog[0]?.id || ''
          const qty = parseInt(d.qty || '0', 10)
          if (!giftId || !qty) {
            throw new Error('Each gift preset needs a gift and how many make the goal.')
          }
          presets.push({ giftId, targetQty: qty, targetCoins: null, rewardText: d.reward.trim() })
        } else {
          const coins = parseInt(d.coins || '0', 10)
          if (!coins) throw new Error('Each coin preset needs a coin target.')
          presets.push({ giftId: null, targetQty: null, targetCoins: coins, rewardText: d.reward.trim() })
        }
      }
      await putSettings({ goalPresets: presets })
      setPresetsMsg('Saved. Your presets wait in the goal section of your live room.')
    } catch (e) {
      setPresetsMsg(e instanceof Error ? e.message : 'Could not save')
    } finally {
      setPresetsBusy(false)
    }
  }

  const chooseGuestPolicy = async (value: GuestPolicyDefault) => {
    if (value === guestPolicy) return
    const prev = guestPolicy
    setGuestPolicy(value)
    setGuestMsg('')
    try {
      await putSettings({ guestPolicyDefault: value })
      setGuestMsg('Saved. Your next lives start with this guest setting.')
    } catch (e) {
      setGuestPolicy(prev)
      setGuestMsg(e instanceof Error ? e.message : 'Could not save')
    }
  }

  const saveReplay = async () => {
    if (replayBusy) return
    setReplayBusy(true)
    setReplayMsg('')
    try {
      await putSettings({
        replayMode,
        replayCoins: replayMode === 'coins' ? parseInt(replayCoins || '0', 10) || 0 : 0,
      })
      setReplayMsg('Saved. Your choice waits here for when replays open.')
    } catch (e) {
      setReplayMsg(e instanceof Error ? e.message : 'Could not save')
    } finally {
      setReplayBusy(false)
    }
  }

  const moderate = async (body: Record<string, unknown>, personId: string) => {
    if (!data?.hostSessionId || busyPerson) return
    setBusyPerson(personId)
    setPeopleMsg('')
    try {
      const res = await fetch('/api/live/moderate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: data.hostSessionId, ...body }),
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error((j as { error?: string }).error || 'Could not do that')
      return true
    } catch (e) {
      setPeopleMsg(e instanceof Error ? e.message : 'Could not do that')
      return false
    } finally {
      setBusyPerson(null)
    }
  }

  const removeModerator = async (userId: string) => {
    const ok = await moderate({ action: 'remove_mod', targetUserId: userId }, userId)
    if (ok) {
      setData((d) => (d ? { ...d, moderators: d.moderators.filter((m) => m.userId !== userId) } : d))
      setPeopleMsg('Moderator removed.')
    }
  }

  const unban = async (ban: CenterData['bans'][number]) => {
    const ok = await moderate(
      {
        action: 'unban',
        targetUserId: ban.userId,
        scope: ban.scope,
        ...(ban.scope === 'session' && ban.sessionId ? { sessionId: ban.sessionId } : {}),
      },
      ban.userId
    )
    if (ok) {
      setData((d) => (d ? { ...d, bans: d.bans.filter((b) => b.id !== ban.id) } : d))
      setPeopleMsg('Ban lifted. They can enter your lives again.')
    }
  }

  // Cancelling a scheduled live is a two-tap confirm, like the
  // room's End flow: the first tap arms the button, the second
  // calls DELETE /api/live/schedule and drops the row.
  const [cancelArm, setCancelArm] = useState<string | null>(null)
  const [cancelBusy, setCancelBusy] = useState<string | null>(null)
  const [cancelMsg, setCancelMsg] = useState('')

  const cancelScheduled = async (s: CenterData['scheduled'][number]) => {
    if (cancelBusy) return
    if (cancelArm !== s.id) {
      setCancelArm(s.id)
      setCancelMsg('')
      return
    }
    setCancelBusy(s.id)
    try {
      const res = await fetch('/api/live/schedule', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: s.id }),
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error((j as { error?: string }).error || 'Could not cancel this live')
      setData((d) => (d ? { ...d, scheduled: d.scheduled.filter((x) => x.id !== s.id) } : d))
      setCancelArm(null)
      setCancelMsg('Scheduled live cancelled.')
    } catch (e) {
      setCancelMsg(e instanceof Error ? e.message : 'Could not cancel this live')
    } finally {
      setCancelBusy(null)
    }
  }

  return (
    <div className="live-theme -mx-4 -my-8 min-h-full bg-live-void px-4 py-8 pb-28 sm:-mx-6 md:pb-10">
      <div className="mx-auto max-w-xl space-y-6">
        <div>
          <h1 className="flex items-center gap-2 font-display text-2xl font-semibold text-white">
            <Video className="h-6 w-6 text-primary" /> Live Center
          </h1>
          <p className="mt-1 text-sm text-white/60">
            Your past lives, your standing settings, and the people who help
            run your room, all in one place.
          </p>
          <Link href="/models/live" className="mt-2 inline-flex min-h-[44px] items-center gap-1 text-sm font-bold text-gold">
            Back to the studio <ChevronRight className="h-4 w-4" aria-hidden />
          </Link>
        </div>

        {!data && !forbidden && !failed && (
          <Loader2 className="mx-auto h-8 w-8 animate-spin text-white/40" />
        )}
        {forbidden && (
          <div className="live-glass rounded-3xl p-6 text-center shadow-2xl">
            <p className="font-display text-xl font-semibold text-white">The Live Center is for Companions</p>
            <p className="mt-1 text-sm text-white/55">This is the home for a Companion's lives and live settings.</p>
          </div>
        )}
        {failed && (
          <div className="live-glass rounded-3xl p-6 text-center shadow-2xl">
            <p className="font-display text-xl font-semibold text-white">The Live Center could not load</p>
            <p className="mt-1 text-sm text-white/55">Check your connection and open this page again.</p>
          </div>
        )}

        {data && (
          <>
            {/* This week: her place in the gift rankings. */}
            <Card icon={<Trophy className="h-5 w-5 text-gold" aria-hidden />} title="This week">
              {data.weekRank.rank ? (
                <>
                  <p className="mt-2 flex flex-wrap items-baseline gap-x-2 text-sm text-white/85">
                    <span className="font-display text-lg font-semibold text-white">
                      Number {data.weekRank.rank} this week
                    </span>
                    <span>with</span>
                    <CoinPrice coins={data.weekRank.coins} className="font-semibold text-white" />
                    <span>in gifts</span>
                  </p>
                  <p className="mt-1 text-[11px] leading-snug text-white/40">
                    Ranked by gift coins received in the last 7 days, across all Companions.
                  </p>
                </>
              ) : (
                <>
                  <p className="mt-2 text-sm text-white/85">No gifts yet this week</p>
                  <p className="mt-1 text-[11px] leading-snug text-white/40">
                    Your place in this week's gift rankings appears here once viewers send you gifts.
                  </p>
                </>
              )}
            </Card>

            {/* Past lives: the same numbers her end screen shows. */}
            <Card icon={<Play className="h-5 w-5 text-primary" aria-hidden />} title="Past lives">
              <p className="mt-1 text-sm text-white/55">
                Tap a live for its full summary. Net is what you kept after Intima's share.
              </p>
              {data.pastLives.length === 0 ? (
                <p className="mt-3 text-sm text-white/55">No finished lives yet. Your first end-of-live summary will land here.</p>
              ) : (
                <ul className="mt-3 divide-y divide-white/5">
                  {data.pastLives.map((s) => (
                    <li key={s.id}>
                      <Link href={`/models/live/ended?id=${s.id}`} className="flex items-center gap-3 py-3">
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-semibold text-white">{s.title}</span>
                          <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-white/45">
                            <span>{formatWhen(s.startedAt)}</span>
                            {s.durationSeconds !== null && <span>· {formatDuration(s.durationSeconds)}</span>}
                            <span className="inline-flex items-center gap-1">
                              <Eye className="h-3 w-3" aria-hidden /> {formatCompactCount(s.peakViewers)} peak
                            </span>
                          </span>
                        </span>
                        <span className="shrink-0 text-right">
                          <CoinPrice coins={s.hostNetCoins} className="block text-sm font-semibold text-gold" twinClassName="ml-1 text-gold/50" />
                          <span className="block text-[11px] text-white/40">
                            of <CoinPrice coins={s.grossCoins} className="text-[11px] text-white/50" twinClassName="hidden" /> gross
                          </span>
                        </span>
                        <ChevronRight className="h-4 w-4 shrink-0 text-white/35" aria-hidden />
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            {/* Scheduled lives: scheduling happens in the studio;
                cancelling happens here, behind a two-tap confirm. */}
            <Card icon={<Calendar className="h-5 w-5 text-primary" aria-hidden />} title="Scheduled lives">
              {data.scheduled.length === 0 ? (
                <p className="mt-2 text-sm text-white/55">Nothing scheduled right now.</p>
              ) : (
                <ul className="mt-3 space-y-3">
                  {data.scheduled.map((s) => (
                    <li key={s.id} className="rounded-2xl bg-white/5 px-4 py-3 ring-1 ring-white/10">
                      <p className="truncate text-sm font-semibold text-white">{s.title}</p>
                      <p className="mt-0.5 text-sm text-white/55">{formatWhen(s.scheduledFor)}</p>
                      <StartsIn iso={s.scheduledFor} className="text-[11px] font-semibold text-gold" />
                      <p className="mt-0.5 text-[11px] text-white/40">
                        {s.accessMode === 'fans'
                          ? 'Fans Lounge'
                          : s.ticketCoins > 0
                            ? 'Ticketed Room'
                            : 'Open Live'}
                      </p>
                      <button
                        onClick={() => void cancelScheduled(s)}
                        disabled={cancelBusy === s.id}
                        className={`mt-3 flex min-h-[44px] w-full items-center justify-center rounded-full py-2.5 text-sm font-bold disabled:opacity-60 ${
                          cancelArm === s.id
                            ? 'bg-red-500/90 text-white'
                            : 'bg-white/10 text-white'
                        }`}
                      >
                        {cancelBusy === s.id
                          ? 'Cancelling...'
                          : cancelArm === s.id
                            ? 'Tap again to cancel'
                            : 'Cancel this live'}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {cancelMsg && <p className="mt-3 text-sm text-white/70">{cancelMsg}</p>}
              <p className="mt-3 text-sm text-white/55">Scheduling lives in the studio.</p>
              <Link href="/models/live" className="mt-2 flex min-h-[48px] w-full items-center justify-center rounded-full bg-white/10 py-3 text-sm font-bold text-white">
                Open the studio
              </Link>
            </Card>

            {/* Goal presets: up to three, filled into the room's
                goal form with one tap. */}
            <Card icon={<Flag className="h-5 w-5 text-primary" aria-hidden />} title="Goal presets">
              <p className="mt-1 text-sm text-white/55">
                Save up to three goals here. In your live room, one tap fills the
                goal form with a preset, so a goal goes up in seconds.
              </p>
              <div className="mt-4 space-y-5">
                {drafts.map((d, i) => (
                  <div key={i} className="rounded-2xl bg-white/5 p-4 ring-1 ring-white/10">
                    <div className="flex items-center justify-between">
                      <p className="text-[11px] font-bold uppercase tracking-wide text-white/40">Preset {i + 1}</p>
                      {(d.giftId || d.qty || d.coins || d.reward) && (
                        <button type="button" onClick={() => setDrafts((all) => all.map((x, xi) => (xi === i ? EMPTY_DRAFT : x)))}
                          className="min-h-[44px] px-2 text-sm font-semibold text-white/60">
                          Clear
                        </button>
                      )}
                    </div>
                    <div className="mt-1 flex gap-2">
                      <button type="button" onClick={() => setDrafts((all) => all.map((x, xi) => (xi === i ? { ...x, mode: 'gift' } : x)))}
                        aria-pressed={d.mode === 'gift'}
                        className={d.mode === 'gift' ? 'min-h-[44px] flex-1 rounded-xl bg-primary px-3 py-2 text-sm font-bold text-white' : 'min-h-[44px] flex-1 rounded-xl bg-white/10 px-3 py-2 text-sm font-semibold text-white'}>
                        One gift
                      </button>
                      <button type="button" onClick={() => setDrafts((all) => all.map((x, xi) => (xi === i ? { ...x, mode: 'coins' } : x)))}
                        aria-pressed={d.mode === 'coins'}
                        className={d.mode === 'coins' ? 'min-h-[44px] flex-1 rounded-xl bg-primary px-3 py-2 text-sm font-bold text-white' : 'min-h-[44px] flex-1 rounded-xl bg-white/10 px-3 py-2 text-sm font-semibold text-white'}>
                        Coin total
                      </button>
                    </div>
                    {d.mode === 'gift' ? (
                      <div className="mt-2 flex gap-2">
                        <select value={d.giftId || catalog[0]?.id || ''} aria-label={`Preset ${i + 1} gift`}
                          onChange={(e) => setDrafts((all) => all.map((x, xi) => (xi === i ? { ...x, giftId: e.target.value } : x)))}
                          className="min-h-[44px] min-w-0 flex-1 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-base text-white outline-none focus:border-primary md:text-sm">
                          {catalog.map((g) => (
                            <option key={g.id} value={g.id}>{g.name} ({g.coin_cost} coins)</option>
                          ))}
                        </select>
                        <input value={d.qty} inputMode="numeric" aria-label={`Preset ${i + 1} how many`} placeholder="How many"
                          onChange={(e) => setDrafts((all) => all.map((x, xi) => (xi === i ? { ...x, qty: e.target.value.replace(/[^0-9]/g, '') } : x)))}
                          className="min-h-[44px] w-24 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-base text-white placeholder:text-white/35 outline-none focus:border-primary md:text-sm" />
                      </div>
                    ) : (
                      <input value={d.coins} inputMode="numeric" aria-label={`Preset ${i + 1} coin target`} placeholder="Coin target, for example 500"
                        onChange={(e) => setDrafts((all) => all.map((x, xi) => (xi === i ? { ...x, coins: e.target.value.replace(/[^0-9]/g, '') } : x)))}
                        className="mt-2 min-h-[44px] w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-base text-white placeholder:text-white/35 outline-none focus:border-primary md:text-sm" />
                    )}
                    <label className="mt-2 block">
                      <span className="flex items-center gap-1 text-sm font-medium text-white/70">
                        Reward when it lands
                        <HelpTip text="Say what viewers get when the goal lands. No meetings, no contact details." />
                      </span>
                      <input value={d.reward} maxLength={200} placeholder="For example: I will sing your requests for ten minutes"
                        onChange={(e) => setDrafts((all) => all.map((x, xi) => (xi === i ? { ...x, reward: e.target.value } : x)))}
                        className="mt-1 min-h-[44px] w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-base text-white placeholder:text-white/35 outline-none focus:border-primary md:text-sm" />
                    </label>
                  </div>
                ))}
              </div>
              <button type="button" onClick={savePresets} disabled={presetsBusy}
                className="mt-4 flex min-h-[48px] w-full items-center justify-center rounded-full bg-white/10 py-3 text-sm font-bold text-white disabled:opacity-40">
                {presetsBusy ? 'Saving...' : 'Save presets'}
              </button>
              {presetsMsg && <p className="mt-2 text-center text-sm text-white/55">{presetsMsg}</p>}
            </Card>

            {/* Guest policy default: what her next lives start with. */}
            <Card icon={<Users className="h-5 w-5 text-primary" aria-hidden />} title="Guests on stage">
              <p className="mt-1 text-sm text-white/55">
                The guest setting your next lives start with. You can still change
                it inside a live, for that live only.
              </p>
              <div className="mt-3 grid grid-cols-3 gap-2">
                {GUEST_OPTIONS.map((o) => (
                  <button key={o.value} type="button" onClick={() => void chooseGuestPolicy(o.value)}
                    aria-pressed={guestPolicy === o.value}
                    className={guestPolicy === o.value ? 'min-h-[44px] rounded-xl bg-primary px-3 py-2 text-sm font-bold text-white' : 'min-h-[44px] rounded-xl bg-white/10 px-3 py-2 text-sm font-semibold text-white'}>
                    {o.label}
                  </button>
                ))}
              </div>
              <p className="mt-2 text-sm text-white/55">
                {GUEST_OPTIONS.find((o) => o.value === guestPolicy)?.help}
              </p>
              {guestMsg && <p className="mt-1 text-sm text-white/55">{guestMsg}</p>}
            </Card>

            {/* Replay default: recorded now, replays open in wave 3. */}
            <Card icon={<Play className="h-5 w-5 text-primary" aria-hidden />} title="Replays">
              <p className="mt-1 text-sm text-white/55">
                Your lives are recorded as replays when this is on. Viewers find them on your profile, under the same access as the room.
              </p>
              <div className="mt-3 space-y-2">
                {REPLAY_OPTIONS.map((o) => (
                  <button key={o.value} type="button" onClick={() => setReplayMode(o.value)}
                    aria-pressed={replayMode === o.value}
                    className={'flex min-h-[44px] w-full items-center justify-between gap-3 rounded-xl px-4 py-2 text-left ' + (replayMode === o.value ? 'bg-primary/20 ring-1 ring-primary' : 'bg-white/5 ring-1 ring-white/10')}>
                    <span>
                      <span className="block text-sm font-bold text-white">{o.label}</span>
                      <span className="block text-[11px] leading-snug text-white/45">{o.help}</span>
                    </span>
                    {replayMode === o.value && <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-gold" />}
                  </button>
                ))}
              </div>
              {replayMode === 'coins' && (
                <div className="mt-3">
                  <label className="mb-1 block text-sm font-medium text-white">Replay price (coins)</label>
                  <input type="number" min={1} step={10} value={replayCoins} onChange={(e) => setReplayCoins(e.target.value)}
                    placeholder="e.g. 100" className="w-full rounded-2xl border border-white/10 bg-white/5 px-4 py-3 text-base text-white placeholder:text-white/35 outline-none focus:border-primary md:text-sm" />
                  <p className="mt-1.5 flex flex-wrap items-center gap-x-2 text-sm text-white/45">
                    <span>Watching a replay costs</span>
                    <CoinPrice coins={Math.max(0, parseInt(replayCoins || '0', 10)) || 0} className="text-sm font-semibold text-white" />
                  </p>
                  <p className="mt-1 text-[11px] leading-snug text-white/40">
                    Paid replays split the same way gifts do: you keep the rest after Intima's share.
                  </p>
                </div>
              )}
              <button type="button" onClick={saveReplay} disabled={replayBusy}
                className="mt-4 flex min-h-[48px] w-full items-center justify-center rounded-full bg-white/10 py-3 text-sm font-bold text-white disabled:opacity-40">
                {replayBusy ? 'Saving...' : 'Save replay choice'}
              </button>
              {replayMsg && <p className="mt-2 text-center text-sm text-white/55">{replayMsg}</p>}
            </Card>

            {/* Moderators: the list and removal live here; what
                each one can do is tuned in the room. */}
            <Card icon={<Shield className="h-5 w-5 text-primary" aria-hidden />} title="Moderators">
              <p className="mt-1 text-sm text-white/55">
                Moderators help run your room. What each one can do is tuned inside
                your live room, in the Mods section.
              </p>
              {data.currentLiveSessionId && (
                <Link href={`/live/${data.currentLiveSessionId}?host=1`} className="mt-2 inline-flex min-h-[44px] items-center gap-1 text-sm font-bold text-gold">
                  Open your live room <ChevronRight className="h-4 w-4" aria-hidden />
                </Link>
              )}
              {data.moderators.length === 0 ? (
                <p className="mt-3 text-sm text-white/55">No moderators yet. Appoint one from your live room.</p>
              ) : (
                <ul className="mt-3 space-y-3">
                  {data.moderators.map((m) => (
                    <li key={m.userId} className="flex items-start gap-3 rounded-2xl bg-white/5 px-4 py-3 ring-1 ring-white/10">
                      {m.avatar ? (
                        <img src={m.avatar} alt="" className="h-10 w-10 shrink-0 rounded-full object-cover ring-1 ring-white/10" />
                      ) : (
                        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/25 font-display text-sm font-semibold text-white">
                          {m.name[0]?.toUpperCase() ?? 'C'}
                        </span>
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold text-white">{m.name}</span>
                        <span className="mt-1 flex flex-wrap gap-1">
                          {MOD_PERM_KEYS.filter((k) => m.perms[k]).map((k) => (
                            <span key={k} className="rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-medium text-white/70">
                              {MOD_PERM_LABELS[k]}
                            </span>
                          ))}
                          {MOD_PERM_KEYS.every((k) => !m.perms[k]) && (
                            <span className="text-[11px] text-white/40">No powers right now</span>
                          )}
                        </span>
                      </span>
                      <button type="button" onClick={() => void removeModerator(m.userId)}
                        disabled={!data.hostSessionId || busyPerson === m.userId}
                        className="min-h-[44px] shrink-0 rounded-full bg-white/10 px-4 py-2 text-sm font-bold text-white disabled:opacity-40">
                        {busyPerson === m.userId ? 'Removing...' : 'Remove'}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            {/* Bans: session and everywhere rows, lifted through
                the moderate route's unban. */}
            <Card icon={<UserX className="h-5 w-5 text-primary" aria-hidden />} title="Banned from your lives">
              <p className="mt-1 text-sm text-white/55">
                People here cannot enter your lives until you lift the ban.
              </p>
              {data.bans.length === 0 ? (
                <p className="mt-3 text-sm text-white/55">Nobody is banned.</p>
              ) : (
                <ul className="mt-3 space-y-3">
                  {data.bans.map((b) => (
                    <li key={b.id} className="flex items-center gap-3 rounded-2xl bg-white/5 px-4 py-3 ring-1 ring-white/10">
                      {b.avatar ? (
                        <img src={b.avatar} alt="" className="h-10 w-10 shrink-0 rounded-full object-cover ring-1 ring-white/10" />
                      ) : (
                        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/25 font-display text-sm font-semibold text-white">
                          {b.name[0]?.toUpperCase() ?? 'C'}
                        </span>
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold text-white">{b.name}</span>
                        <span className="block text-[11px] text-white/45">
                          {b.scope === 'all' ? 'All your lives' : 'One live'} · {formatWhen(b.createdAt)}
                        </span>
                      </span>
                      <button type="button" onClick={() => void unban(b)}
                        disabled={!data.hostSessionId || busyPerson === b.userId}
                        className="min-h-[44px] shrink-0 rounded-full bg-white/10 px-4 py-2 text-sm font-bold text-white disabled:opacity-40">
                        {busyPerson === b.userId ? 'Lifting...' : 'Lift ban'}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {peopleMsg && <p className="mt-2 text-center text-sm text-white/55">{peopleMsg}</p>}
            </Card>

            {/* Private shows: the rate card moved here from the studio. */}
            <PrivateShowRateCard />

            {/* Gift menu: the editor itself stays in the studio. */}
            <Card icon={<Gift className="h-5 w-5 text-primary" aria-hidden />} title="Gift menu">
              <p className="mt-1 text-sm text-white/55">
                The reaction line viewers see when each gift lands. A gift with a
                promise attached gets sent far more than a bare emoji.
              </p>
              <Link href="/models/live#gift-menu" className="mt-4 flex min-h-[48px] w-full items-center justify-center rounded-full bg-white/10 py-3 text-sm font-bold text-white">
                Open the gift menu editor
              </Link>
            </Card>

          </>
        )}
      </div>
    </div>
  )
}
