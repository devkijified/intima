'use client'

import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type CSSProperties } from 'react'
import { CoinPrice } from '@/components/ui/CoinPrice'
import { getSetting } from '@/lib/settings/platformSettings'
import type { GiftAnimTier, GiftFxEvent } from './giftTypes'
import GiftObjectIcon from './GiftObjectIcon'
import { playGiftSound } from '@/lib/live/giftSound'
import { GiftLottie, type GiftLottieKind } from './GiftLottie'

export type { GiftFxEvent }

/**
 * Which authored Lottie asset (Phase 2, item 2.5) rides a
 * takeover or a top stage gift. Takeovers: the Toy Chest bursts
 * rays, the Golden Rose rises hearts, anything else rays. The
 * five priciest stage gifts get sparkles or hearts. Everything
 * else keeps the CSS show alone.
 */
const TOP_STAGE_LOTTIE: Record<string, GiftLottieKind> = {
  'thrusting-dildo': 'sparkles',
  'stroker-machine': 'sparkles',
  dildo: 'hearts',
  'strap-on': 'sparkles',
  'double-dildo': 'hearts',
}

function takeoverLottie(giftId: string): GiftLottieKind {
  return giftId === 'golden-rose' ? 'hearts' : 'rays'
}

export interface GiftFxHandle {
  push: (evt: GiftFxEvent) => void
}

/**
 * The live gift animation engine. Four tiers, emoji plus CSS
 * (keyframes in globals.css, `giftfx-` prefix), with two Phase 2
 * additions (item 2.5): an optional soft sound per tier (off by
 * default, lib/live/giftSound) and an authored Lottie layer on
 * takeovers and the five priciest stage gifts, with this CSS
 * show as the always-on fallback:
 *
 * FLOAT: right-side lane, emoji rises and fades; at most 6 alive.
 *   Repeat sends of the same gift by the same sender merge into one
 *   float with a xN counter, mirrored by a sender chip on the left
 *   rail (max 3 chips). The Rose carries signature pulse rings.
 * BURST: lower-third spring pop with a particle spray. Strictly one
 *   at a time, queue at most 2 deep; a third waiting burst degrades
 *   to a float so a busy room never falls behind its own chat.
 * STAGE: transparent overlay performance (~3s), object low over
 *   the video with a signature loop per gift and a compact sender
 *   banner at the top left. The companion is never dimmed or
 *   covered. One at a time, and a stage gift waits while a takeover
 *   plays; when the stage lane and its one waiting slot are both
 *   full, the gift plays as a burst with the banner preserved, so
 *   credit is never lost.
 * TAKEOVER: transparent overlay, strict FIFO, never interruptible. Toy
 *   Chest ~4s, Golden Rose ~5s hard cap; once three or more are in
 *   line, the later ones play a compressed 2.5s cut. A sender whose
 *   takeover is queued gets a "yours is next" toast.
 *
 * Sender credit shows at every tier. prefers-reduced-motion
 * collapses all of it to a gentle fade pulse (globals.css).
 */

const FLOAT_LIFE_MS = 3200
const FLOAT_MAX = 6
const BURST_MS = 2100
const BURST_QUEUE_MAX = 2
const STAGE_MS = 3200
const TAKEOVER_COMPRESSED_MS = 2500

/**
 * The FX scale, judged on a burst's total coins: float under
 * the burst bound, burst up to the stage bound, stage up to the
 * takeover bound, takeover above it. Bounds are tunable from
 * platform_settings 'gift_fx_thresholds' ({ burst, stage,
 * takeover } lower bounds in coins), read through the usual
 * public settings path; anything unreadable or malformed keeps
 * the defaults.
 */
interface FxThresholds {
  burst: number
  stage: number
  takeover: number
}

const DEFAULT_FX_THRESHOLDS: FxThresholds = { burst: 50, stage: 500, takeover: 5000 }

function parseFxThresholds(raw: unknown): FxThresholds {
  if (!raw || typeof raw !== 'object') return DEFAULT_FX_THRESHOLDS
  const r = raw as Record<string, unknown>
  const num = (v: unknown, d: number) =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : d
  const burst = num(r.burst, DEFAULT_FX_THRESHOLDS.burst)
  const stage = Math.max(burst + 1, num(r.stage, DEFAULT_FX_THRESHOLDS.stage))
  const takeover = Math.max(stage + 1, num(r.takeover, DEFAULT_FX_THRESHOLDS.takeover))
  return { burst, stage, takeover }
}

function tierForCoins(coins: number, t: FxThresholds): GiftAnimTier {
  if (coins >= t.takeover) return 'takeover'
  if (coins >= t.stage) return 'stage'
  if (coins >= t.burst) return 'burst'
  return 'float'
}

/** The merge key for one combo's bursts, or null when the event
 * is not part of a combo. */
function comboKeyOf(evt: GiftFxEvent): string | null {
  return evt.comboId ? `${evt.comboId}:${evt.senderId}:${evt.giftId}` : null
}

function takeoverMs(evt: GiftFxEvent, compressed: boolean): number {
  if (compressed) return TAKEOVER_COMPRESSED_MS
  if (evt.giftId === 'golden-rose') return 5000
  if (evt.giftId === 'chest') return 4000
  return 4500
}

/* Deterministic pseudo-random from a string seed, so particle
   layouts are stable across re-renders of the same event. */
function rng(seed: string) {
  let h = 2166136261
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507)
    h = Math.imul(h ^ (h >>> 13), 3266489909)
    return ((h ^= h >>> 16) >>> 0) / 4294967296
  }
}

interface Particle {
  tx: number
  ty: number
  delay: number
  size: number
  glyph: string
}

function makeParticles(seed: string, n: number, glyphs: string[], spread = 130): Particle[] {
  const rand = rng(seed)
  return Array.from({ length: n }, (_, i) => {
    const ang = (i / n) * Math.PI * 2 + rand() * 0.6
    const dist = spread * (0.55 + rand() * 0.65)
    return {
      tx: Math.round(Math.cos(ang) * dist),
      ty: Math.round(Math.sin(ang) * dist),
      delay: rand() * 0.12,
      size: 13 + rand() * 9,
      glyph: glyphs[Math.floor(rand() * glyphs.length)],
    }
  })
}

interface Faller {
  left: number
  delay: number
  dur: number
  sway: number
  size: number
  dot: boolean
}

function makeFallers(seed: string, n: number): Faller[] {
  const rand = rng(seed + ':fall')
  return Array.from({ length: n }, () => ({
    left: 2 + rand() * 94,
    delay: rand() * 1.5,
    dur: 2.4 + rand() * 1.5,
    sway: Math.round(rand() * 44 - 22),
    size: 12 + rand() * 10,
    dot: rand() > 0.55,
  }))
}

interface FxPlay {
  evt: GiftFxEvent
  particles: Particle[]
  fallers: Faller[]
  compressed: boolean
  /** Degraded stage gift: burst motion, full stage banner. */
  banner: boolean
  /** Gifts this play stands for (grows when combo bursts merge). */
  count: number
  /** Combo merge key, or null for a one-off gift. */
  comboKey: string | null
  /** When the play took its lane; merging never extends it. */
  startedAt: number
}

interface FloatItem {
  key: string
  instance: string
  evt: GiftFxEvent
  count: number
  x: number
}

function SenderDisc({ name, className = 'h-6 w-6 text-[11px]' }: { name: string; className?: string }) {
  return (
    <span className={`flex shrink-0 items-center justify-center rounded-full bg-primary font-bold text-white ${className}`}>
      {(name || 'S')[0]?.toUpperCase()}
    </span>
  )
}

export const GiftFxLayer = forwardRef<GiftFxHandle, { myId: string | null }>(function GiftFxLayer({ myId }, ref) {
  const [floats, setFloats] = useState<FloatItem[]>([])
  const [burst, setBurst] = useState<FxPlay | null>(null)
  const [stage, setStage] = useState<FxPlay | null>(null)
  const [take, setTake] = useState<FxPlay | null>(null)
  const [nextToast, setNextToast] = useState<string | null>(null)

  const burstRef = useRef<FxPlay | null>(null)
  const stageRef = useRef<FxPlay | null>(null)
  const takeRef = useRef<FxPlay | null>(null)
  const burstQ = useRef<FxPlay[]>([])
  const stageQ = useRef<FxPlay[]>([])
  const takeQ = useRef<FxPlay[]>([])
  const floatTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const myIdRef = useRef(myId)
  myIdRef.current = myId
  const thresholdsRef = useRef<FxThresholds>(DEFAULT_FX_THRESHOLDS)

  // FX scale bounds from platform settings, the same public
  // read path the rest of the client uses. Defaults govern
  // until (and unless) a stored value arrives.
  useEffect(() => {
    let live = true
    void getSetting<unknown>('gift_fx_thresholds', null).then((raw) => {
      if (live && raw !== null && raw !== undefined) {
        thresholdsRef.current = parseFxThresholds(raw)
      }
    })
    return () => {
      live = false
    }
  }, [])

  /* ------------------------------ floats ------------------------------ */
  const scheduleFloatRemoval = (key: string, instance: string) => {
    const old = floatTimers.current.get(key)
    if (old) clearTimeout(old)
    floatTimers.current.set(
      key,
      setTimeout(() => {
        floatTimers.current.delete(key)
        setFloats((prev) => prev.filter((f) => !(f.key === key && f.instance === instance)))
      }, FLOAT_LIFE_MS)
    )
  }

  const pushFloat = (evt: GiftFxEvent) => {
    // A combo's bursts merge into ONE float with a growing xN
    // counter, keyed by the combo; one-off gifts keep the
    // sender-plus-gift merge they have always had.
    const key = comboKeyOf(evt) ?? `${evt.senderId}:${evt.giftId}`
    const add = Math.max(1, Math.floor(evt.count ?? 1))
    setFloats((prev) => {
      const existing = prev.find((f) => f.key === key)
      if (existing) {
        scheduleFloatRemoval(key, existing.instance)
        return prev.map((f) => (f.key === key ? { ...f, count: f.count + add, evt } : f))
      }
      const rand = rng(evt.id)
      const item: FloatItem = { key, instance: evt.id, evt, count: add, x: Math.floor(rand() * 46) }
      scheduleFloatRemoval(key, item.instance)
      return [...prev, item].slice(-FLOAT_MAX)
    })
  }

  /* ------------------------------ centre lanes ------------------------------ */
  const startStageIfFree = () => {
    if (stageRef.current || takeRef.current) return
    const next = stageQ.current.shift() ?? null
    if (next) {
      stageRef.current = next
      setStage(next)
    }
  }

  const pushBurst = (evt: GiftFxEvent, banner = false) => {
    // A later burst of a combo that is already playing or queued
    // grows that entry instead of stacking a new one: the count
    // and the coin total climb, the lane clock does not restart.
    const ck = comboKeyOf(evt)
    if (ck) {
      const grow = (p: FxPlay): FxPlay => ({
        ...p,
        count: p.count + Math.max(1, Math.floor(evt.count ?? 1)),
        evt: { ...p.evt, coinCost: p.evt.coinCost + evt.coinCost },
      })
      if (burstRef.current?.comboKey === ck) {
        const merged = grow(burstRef.current)
        burstRef.current = merged
        setBurst(merged)
        return
      }
      const qi = burstQ.current.findIndex((p) => p.comboKey === ck)
      if (qi >= 0) {
        burstQ.current[qi] = grow(burstQ.current[qi])
        return
      }
    }
    const play: FxPlay = {
      evt,
      particles: makeParticles(evt.id, 12, ['✦', '♥', '✧']),
      fallers: [],
      compressed: false,
      banner,
      count: Math.max(1, Math.floor(evt.count ?? 1)),
      comboKey: ck,
      startedAt: Date.now(),
    }
    if (!burstRef.current) {
      burstRef.current = play
      setBurst(play)
    } else if (burstQ.current.length < BURST_QUEUE_MAX) {
      burstQ.current.push(play)
    } else {
      // Third waiting burst: degrade to a float, chip intact.
      pushFloat(evt)
    }
  }

  const pushStage = (evt: GiftFxEvent) => {
    const play: FxPlay = {
      evt,
      particles: makeParticles(evt.id, 8, ['✦', '♥']),
      fallers: [],
      compressed: false,
      banner: false,
      count: Math.max(1, Math.floor(evt.count ?? 1)),
      comboKey: null,
      startedAt: Date.now(),
    }
    if (!stageRef.current && !takeRef.current && stageQ.current.length === 0) {
      stageRef.current = play
      setStage(play)
    } else if (stageQ.current.length < 1) {
      stageQ.current.push(play)
    } else {
      // Stage lane and its waiting slot are full: play as a burst,
      // banner preserved so the sender keeps the full credit.
      pushBurst(evt, true)
    }
  }

  const showNextToast = (text: string) => {
    setNextToast(text)
    if (toastTimer.current) clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setNextToast(null), 3000)
  }

  const pushTakeover = (evt: GiftFxEvent) => {
    // In line behind a playing takeover with 2+ already waiting,
    // this one is third or later: compressed cut.
    const compressed = !!takeRef.current && takeQ.current.length >= 2
    // The Toy Chest bursts open with mini toy glyphs; the Golden
    // Rose sprays gold. Anything else keeps the sparkle set.
    const glyphs =
      evt.giftId === 'chest'
        ? ['✦', '♥', '❋', '✧']
        : evt.giftId === 'golden-rose'
          ? ['✦', '❋', '✧']
          : ['✦', '♥', '✧']
    const play: FxPlay = {
      evt,
      particles: makeParticles(evt.id, evt.giftId === 'chest' ? 16 : 14, glyphs, evt.giftId === 'chest' ? 165 : 130),
      fallers: makeFallers(evt.id, 30),
      compressed,
      banner: false,
      count: Math.max(1, Math.floor(evt.count ?? 1)),
      comboKey: null,
      startedAt: Date.now(),
    }
    if (!takeRef.current) {
      takeRef.current = play
      setTake(play)
    } else {
      takeQ.current.push(play)
      if (evt.senderId && evt.senderId === myIdRef.current) {
        showNextToast(`Your ${evt.name} is next`)
      }
    }
  }

  useImperativeHandle(ref, () => ({
    push: (evt: GiftFxEvent) => {
      // A single gift plays the animation the catalog designed
      // for it. A multi-gift burst (a combo) is judged on its
      // total coins against the settings thresholds (defaults:
      // float under 50, burst 50 to 499, stage 500 to 4999,
      // takeover 5000 and up), so a combo of small gifts climbs
      // the same ladder a single big gift does.
      const isBurst = (evt.count ?? 1) > 1 && evt.coinCost > 0
      const tier = isBurst
        ? tierForCoins(evt.coinCost, thresholdsRef.current)
        : evt.animTier
      const scaled = tier === evt.animTier ? evt : { ...evt, animTier: tier }
      // The tier's soft sound, when the viewer turned gift
      // sounds on (off by default; never blocks, never throws).
      playGiftSound(tier)
      if (tier === 'stage') pushStage(scaled)
      else if (tier === 'takeover') pushTakeover(scaled)
      else if (tier === 'burst') pushBurst(scaled)
      else pushFloat(scaled)
    },
  }))

  /* ------------------------------ lane clocks ------------------------------ */
  useEffect(() => {
    if (!burst) return
    // Merging a combo burst replaces the play object; the clock
    // runs from when the play took the lane, so a growing combo
    // never stretches its own slot.
    const remain = Math.max(150, BURST_MS - (Date.now() - burst.startedAt))
    const t = setTimeout(() => {
      const next = burstQ.current.shift() ?? null
      if (next) next.startedAt = Date.now()
      burstRef.current = next
      setBurst(next)
    }, remain)
    return () => clearTimeout(t)
  }, [burst])

  useEffect(() => {
    if (!stage) return
    const t = setTimeout(() => {
      stageRef.current = null
      setStage(null)
      startStageIfFree()
    }, STAGE_MS)
    return () => clearTimeout(t)
  }, [stage])

  useEffect(() => {
    if (!take) return
    const t = setTimeout(() => {
      const next = takeQ.current.shift() ?? null
      takeRef.current = next
      setTake(next)
      // A stage gift that waited out the takeover can play now.
      startStageIfFree()
    }, takeoverMs(take.evt, take.compressed))
    return () => clearTimeout(t)
  }, [take])

  useEffect(() => {
    const timers = floatTimers.current
    return () => {
      timers.forEach((t) => clearTimeout(t))
      if (toastTimer.current) clearTimeout(toastTimer.current)
    }
  }, [])

  const chips = floats.slice(-3)

  return (
    <div className="giftfx-root pointer-events-none absolute inset-0 z-20 overflow-hidden" aria-hidden>
      {/* Sender chips: left rail, newest last, max 3 visible */}
      <div className="absolute left-3 top-20 flex flex-col items-start gap-2">
        {chips.map((f) => (
          <div
            key={f.key}
            className="giftfx-chip flex items-center gap-2 rounded-full bg-black/55 py-1.5 pl-1.5 pr-3 backdrop-blur-sm"
            style={{ animation: `giftfx-chip-life ${FLOAT_LIFE_MS}ms linear forwards` }}
          >
            <SenderDisc name={f.evt.senderName} />
            <div className="leading-tight">
              <p className="max-w-[120px] truncate text-sm font-semibold text-white">{f.evt.senderName}</p>
              <p className="flex items-center gap-1 text-sm text-white/70">
                sent {f.evt.name} <GiftObjectIcon giftId={f.evt.giftId} size={14} />
              </p>
            </div>
            {f.count > 1 && (
              <span className={`rounded-full px-1.5 py-0.5 text-[11px] font-bold ${f.count >= 10 ? 'bg-gold text-charcoal' : 'bg-white/15 text-white'}`}>
                ×{f.count}
              </span>
            )}
          </div>
        ))}
      </div>

      {/* Float lane: right side, clear of the host's face and centre */}
      {floats.map((f) => (
        <span
          key={`${f.key}:${f.instance}`}
          className="giftfx-emoji absolute bottom-[23%] leading-none"
          style={{ right: 16 + f.x, fontSize: 42, animation: 'giftfx-rise 1.7s ease-out forwards' }}
        >
          <span className="relative inline-block">
            {f.evt.giftId === 'rose' && (
              <>
                <span
                  className="giftfx-ring absolute left-1/2 top-1/2 h-10 w-10 rounded-full border-2 border-primary"
                  style={{ animation: 'giftfx-ring 1s ease-out forwards' }}
                />
                <span
                  className="giftfx-ring absolute left-1/2 top-1/2 h-10 w-10 rounded-full border-2 border-gold/80"
                  style={{ animation: 'giftfx-ring 1s ease-out 0.35s forwards' }}
                />
              </>
            )}
            <span
              className="relative inline-block"
              style={f.evt.giftId === 'rose' ? { animation: 'giftfx-heartbeat 1.2s ease-in-out' } : undefined}
            >
              <GiftObjectIcon giftId={f.evt.giftId} size={36} />
            </span>
          </span>
        </span>
      ))}

      {/* Burst: lower third, one at a time */}
      {burst && (
        <div key={burst.evt.id} className="absolute inset-x-0 top-[54%] flex flex-col items-center">
          <div className="relative">
            <span
              className="giftfx-emoji relative block leading-none"
              style={{
                animation:
                  'giftfx-pop 0.45s cubic-bezier(0.34, 1.56, 0.64, 1) both, giftfx-fadeout 0.35s ease-in 1.8s forwards',
              }}
            >
              <GiftObjectIcon giftId={burst.evt.giftId} size={104} />
            </span>
            {burst.particles.map((p, i) => (
              <span
                key={i}
                className="giftfx-particle absolute left-1/2 top-1/2 leading-none"
                style={
                  {
                    fontSize: p.size,
                    '--tx': `${p.tx}px`,
                    '--ty': `${p.ty}px`,
                    animation: `giftfx-particle 1s ease-out ${p.delay}s forwards`,
                  } as CSSProperties
                }
              >
                {p.glyph}
              </span>
            ))}
          </div>
          {burst.banner ? (
            <div
              className="giftfx-banner mt-2 flex items-center gap-2 rounded-2xl border border-gold/40 bg-black/70 px-5 py-2.5 backdrop-blur-sm"
              style={{ animation: 'giftfx-banner-down 0.35s ease-out both, giftfx-fadeout 0.3s ease-in 1.85s forwards' }}
            >
              <SenderDisc name={burst.evt.senderName} className="h-7 w-7 text-[11px]" />
              <p className="font-display text-sm font-semibold text-white">
                {burst.evt.senderName} <span className="font-normal text-white/75">sent {burst.evt.name}{burst.count > 1 ? ` ×${burst.count}` : ''} · <CoinPrice coins={burst.evt.coinCost} twinClassName="ml-1 text-white/50" /></span>
              </p>
            </div>
          ) : (
            <div
              className="giftfx-banner mt-1 flex items-center gap-2 rounded-full bg-primary/90 py-1.5 pl-1.5 pr-4 backdrop-blur-sm"
              style={{ animation: 'giftfx-banner-down 0.3s ease-out both, giftfx-fadeout 0.3s ease-in 1.85s forwards' }}
            >
              <SenderDisc name={burst.evt.senderName} />
              <p className="text-sm font-semibold text-white">
                {burst.evt.senderName} <span className="font-normal text-white/80">sent {burst.evt.name}{burst.count > 1 ? ` ×${burst.count}` : ''} · <CoinPrice coins={burst.evt.coinCost} twinClassName="ml-1 text-white/50" /></span>
              </p>
            </div>
          )}
        </div>
      )}

      {/* Stage: transparent overlay, compact banner, signature loop.
          TikTok pattern: the animation plays OVER the video, the
          companion stays visible, nothing dims or covers the screen. */}
      {stage && (
        <div key={stage.evt.id} className="absolute inset-0">
          <div className="absolute left-3 top-[13%] flex max-w-[86%]">
            <div
              className="giftfx-banner flex min-w-0 items-center gap-2 rounded-full border border-gold/30 bg-black/60 py-1.5 pl-1.5 pr-4 backdrop-blur-sm"
              style={{ animation: 'giftfx-banner-down 0.35s ease-out both, giftfx-fadeout 0.3s ease-in 2.9s forwards' }}
            >
              <SenderDisc name={stage.evt.senderName} className="h-7 w-7 text-[11px]" />
              <p className="truncate font-display text-sm font-semibold text-white">
                {stage.evt.senderName}{' '}
                <span className="font-normal text-white/75">sent {stage.evt.name}{stage.count > 1 ? ` ×${stage.count}` : ''} · <CoinPrice coins={stage.evt.coinCost} twinClassName="ml-1 text-white/50" /></span>
              </p>
            </div>
          </div>
          <div className="absolute bottom-[19%] left-1/2 -translate-x-1/2">
            <span className="relative block" style={{ animation: 'giftfx-stage-in 0.35s ease-out both' }}>
              {TOP_STAGE_LOTTIE[stage.evt.giftId] && (
                <GiftLottie
                  kind={TOP_STAGE_LOTTIE[stage.evt.giftId]}
                  className="pointer-events-none absolute left-1/2 top-1/2 h-64 w-64 -translate-x-1/2 -translate-y-1/2"
                />
              )}
              <span className="absolute left-1/2 top-1/2 h-40 w-40 -translate-x-1/2 -translate-y-1/2 rounded-full bg-gold/10 blur-2xl" />
              {stage.evt.giftId === 'egg' && (
                <>
                  {[0, 0.45, 0.9].map((d) => (
                    <span
                      key={d}
                      className="giftfx-ring absolute left-1/2 top-1/2 h-32 w-32 rounded-full border-2 border-gold/60"
                      style={{ animation: `giftfx-ring 1.35s ease-out ${d}s infinite` }}
                    />
                  ))}
                </>
              )}
              <span
                className="giftfx-emoji relative block leading-none"
                style={{
                  animation:
                    stage.evt.giftId === 'dildo'
                      ? 'giftfx-bounce-arc 1.6s ease-in-out infinite'
                      : 'giftfx-throb 0.9s ease-in-out infinite',
                }}
              >
                <GiftObjectIcon giftId={stage.evt.giftId} size={148} />
              </span>
              {stage.evt.giftId === 'dildo' &&
                stage.particles.map((p, i) => (
                  <span
                    key={i}
                    className="giftfx-particle absolute leading-none"
                    style={
                      {
                        left: `${18 + ((i * 13) % 70)}%`,
                        top: `${12 + ((i * 29) % 66)}%`,
                        fontSize: 16 + (i % 3) * 5,
                        animation: `giftfx-fade-pulse 1.5s ease-in-out ${(i % 4) * 0.3}s infinite`,
                      } as CSSProperties
                    }
                  >
                    {p.glyph}
                  </span>
                ))}
            </span>
          </div>
        </div>
      )}

      {/* Takeover: the premium moment, still a transparent overlay.
          FIFO, never interruptible, but the video is never dimmed or
          covered: the object performs low over the stream with sparse
          falling gold, TikTok style. */}
      {take && (
        <div key={take.evt.id} className="absolute inset-0 z-10">
          {take.fallers.map((p, i) =>
            p.dot ? (
              <span
                key={i}
                className="giftfx-particle absolute top-0 rounded-full bg-gold"
                style={
                  {
                    left: `${p.left}%`,
                    width: 6,
                    height: 6,
                    '--sway': `${p.sway}px`,
                    animation: `giftfx-fall ${p.dur}s linear ${p.delay}s forwards`,
                  } as CSSProperties
                }
              />
            ) : (
              <span
                key={i}
                className="giftfx-particle absolute top-0 leading-none text-gold"
                style={
                  {
                    left: `${p.left}%`,
                    fontSize: p.size,
                    '--sway': `${p.sway}px`,
                    animation: `giftfx-fall ${p.dur}s linear ${p.delay}s forwards`,
                  } as CSSProperties
                }
              >
                ✦
              </span>
            )
          )}
          <div className="absolute bottom-[16%] left-1/2 -translate-x-1/2">
            <span className="relative block">
              <GiftLottie
                kind={takeoverLottie(take.evt.giftId)}
                className="pointer-events-none absolute left-1/2 top-1/2 h-80 w-80 -translate-x-1/2 -translate-y-1/2"
              />
              <span className="absolute left-1/2 top-1/2 h-52 w-52 -translate-x-1/2 -translate-y-1/2 rounded-full bg-gold/10 blur-2xl" />
              {take.evt.giftId === 'golden-rose' && (
                <>
                  {[0, 0.55, 1.1].map((d) => (
                    <span
                      key={d}
                      className="giftfx-ring absolute left-1/2 top-1/2 h-48 w-48 rounded-full border-[3px] border-gold/70"
                      style={{ animation: `giftfx-ring 1.65s ease-out ${d}s infinite` }}
                    />
                  ))}
                </>
              )}
              <span
                className="giftfx-emoji relative block leading-none"
                style={{
                  animation: `giftfx-takeover-in 0.5s cubic-bezier(0.22, 0.9, 0.28, 1) both${
                    take.evt.giftId === 'chest' ? ', giftfx-pop-open 0.6s ease-in-out 0.55s' : ''
                  }, giftfx-fadeout 0.45s ease-in ${takeoverMs(take.evt, take.compressed) - 450}ms forwards`,
                }}
              >
                <GiftObjectIcon giftId={take.evt.giftId} size={188} />
              </span>
              {take.evt.giftId === 'chest' &&
                take.particles.map((p, i) => (
                  <span
                    key={i}
                    className="giftfx-particle absolute left-1/2 top-1/2 leading-none"
                    style={
                      {
                        fontSize: p.size + 6,
                        '--tx': `${p.tx}px`,
                        '--ty': `${p.ty}px`,
                        animation: `giftfx-particle 1.15s ease-out ${0.55 + p.delay}s forwards`,
                        opacity: 0,
                      } as CSSProperties
                    }
                  >
                    {p.glyph}
                  </span>
                ))}
              {take.evt.giftId === 'golden-rose' &&
                take.particles.map((p, i) => (
                  <span
                    key={i}
                    className="giftfx-particle absolute left-1/2 top-1/2 leading-none"
                    style={
                      {
                        fontSize: p.size + 4,
                        '--tx': `${p.tx * 1.7}px`,
                        '--ty': `${p.ty * 1.7}px`,
                        animation: `giftfx-particle 1.1s ease-out ${1.15 + p.delay}s forwards`,
                        opacity: 0,
                      } as CSSProperties
                    }
                  >
                    {p.glyph}
                  </span>
                ))}
            </span>
          </div>
          <div className="absolute left-3 top-[13%] flex max-w-[86%]">
            <p
              className="giftfx-banner rounded-2xl border border-gold/30 bg-black/60 px-4 py-2 font-display text-sm font-bold leading-snug text-gold backdrop-blur-sm"
              style={{
                animation: `giftfx-banner-down 0.4s ease-out 0.25s both, giftfx-fadeout 0.4s ease-in ${takeoverMs(take.evt, take.compressed) - 400}ms forwards`,
              }}
            >
              {take.evt.senderName} sent a {take.evt.name.toUpperCase()}{take.count > 1 ? ` ×${take.count}` : ''} · <CoinPrice coins={take.evt.coinCost} twinClassName="ml-1 text-white/50" />
            </p>
          </div>
        </div>
      )}

      {/* Yours is next: only the queued sender sees it */}
      {nextToast && (
        <div className="absolute inset-x-0 bottom-[27%] flex justify-center px-4">
          <span
            className="rounded-full bg-gold px-4 py-2 text-sm font-bold text-charcoal shadow-lg"
            style={{ animation: 'giftfx-next-in 0.3s ease-out both' }}
          >
            {nextToast}
          </span>
        </div>
      )}
    </div>
  )
})
