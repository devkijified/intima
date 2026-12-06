'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { Pause, Play } from '@/lib/icons'
import { CHAT_COPY } from '@/lib/content/copy'
import { cn } from '@/lib/utils/helpers'

function fmtSecs(s: number): string {
  if (!isFinite(s) || s < 0) s = 0
  const m = Math.floor(s / 60)
  const r = Math.round(s % 60)
  return `${m}:${String(r).padStart(2, '0')}`
}

/** Deterministic bar heights for legacy notes that carry no
 * stored waveform: seeded by the duration and position, so the
 * bars look like a waveform without decoding the audio. Notes
 * sent since Phase 6 carry real server-computed peaks in the
 * waveform prop and never use this. */
function barHeight(i: number, seed: number): number {
  const x = Math.sin(i * 12.9898 + seed * 78.233) * 43758.5453
  const frac = x - Math.floor(x)
  return 5 + Math.round(frac * 13)
}

/** The mime type a stored note's path implies. Voice notes are
 * stored as m4a (audio/mp4) once finalised; a webm or ogg path
 * is an unconverted recording, which iPhones cannot play. */
function mimeForSrc(src: string): string {
  const clean = src.split('?')[0].toLowerCase()
  if (clean.endsWith('.webm')) return 'audio/webm'
  if (clean.endsWith('.ogg') || clean.endsWith('.oga')) return 'audio/ogg'
  if (clean.endsWith('.mp3')) return 'audio/mpeg'
  return 'audio/mp4'
}

function deviceCanPlay(src: string): boolean {
  try {
    const probe = document.createElement('audio')
    return probe.canPlayType(mimeForSrc(src)) !== ''
  } catch {
    return true
  }
}

/**
 * A WhatsApp-style voice note: round play button, bar waveform that
 * fills as it plays, elapsed and total time. The first play by the
 * recipient calls onPlayed, which is what marks the note played
 * (and read) for the sender, the way WhatsApp turns a played note
 * blue even when read receipts are off.
 *
 * Phase 6: when a waveform prop is present the bars are the real
 * peaks the server computed at finalize time. The stored format
 * is checked with canPlayType before anything tries to play: a
 * device that cannot play it (an iPhone facing an unconverted
 * webm note) sees a plain explanation and, when the parent
 * offers onTranscodeRetry, a Convert it action that asks the
 * server to transcode the stored file to m4a.
 */
export default function VoiceNote({
  src,
  durationSeconds,
  mine,
  played,
  onPlayed,
  waveform,
  onTranscodeRetry,
  onResign,
}: {
  src?: string | null
  durationSeconds?: number | null
  mine: boolean
  played: boolean
  onPlayed?: () => void
  waveform?: number[] | null
  onTranscodeRetry?: () => Promise<boolean>
  onResign?: () => void
}) {
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const [playing, setPlaying] = useState(false)
  const [current, setCurrent] = useState(0)
  const [total, setTotal] = useState(durationSeconds ?? 0)
  const [cannotPlay, setCannotPlay] = useState(false)
  const [converting, setConverting] = useState(false)
  const [convertFailed, setConvertFailed] = useState(false)
  const playedRef = useRef(false)

  useEffect(() => {
    if (durationSeconds && durationSeconds > 0) setTotal(durationSeconds)
  }, [durationSeconds])

  // Signed URLs live 600 seconds: if the device can play this
  // format but the file will not load, the signature has most
  // likely expired, so ask the thread for a fresh URL, once per
  // src, instead of sitting silent.
  const resignedForRef = useRef<string | null>(null)

  // A fresh src (a signed URL refresh, or the m4a path after a
  // conversion) earns a fresh playability check.
  useEffect(() => {
    setCannotPlay(false)
    setConvertFailed(false)
    resignedForRef.current = null
    if (src) setCannotPlay(!deviceCanPlay(src))
  }, [src])

  const tryResign = () => {
    if (!src || !onResign) return
    if (resignedForRef.current === src) return
    resignedForRef.current = src
    onResign()
  }

  const bars = useMemo(() => {
    if (waveform && waveform.length > 0) {
      return waveform.slice(0, 40).map((v) => 4 + Math.round((Math.max(0, Math.min(100, v)) / 100) * 16))
    }
    const n = 30
    return Array.from({ length: n }, (_, i) => barHeight(i, (durationSeconds ?? 7) + n))
  }, [waveform, durationSeconds])

  const progress = total > 0 ? Math.min(1, current / total) : 0

  const toggle = () => {
    const a = audioRef.current
    if (!a || !src) return
    if (playing) {
      a.pause()
      setPlaying(false)
      return
    }
    if (!mine && !playedRef.current) {
      playedRef.current = true
      onPlayed?.()
    }
    void a.play().catch(() => {
      setPlaying(false)
      if (!deviceCanPlay(src)) setCannotPlay(true)
      else tryResign()
    })
  }

  const convert = async () => {
    if (!onTranscodeRetry || converting) return
    setConverting(true)
    setConvertFailed(false)
    try {
      const ok = await onTranscodeRetry()
      if (!ok) setConvertFailed(true)
    } catch {
      setConvertFailed(true)
    } finally {
      setConverting(false)
    }
  }

  if (!src) {
    return (
      <div className={cn('flex w-[230px] items-center gap-2.5 px-1 py-1.5', mine ? 'text-white' : 'text-charcoal')}>
        <span className={cn('flex h-10 w-10 shrink-0 items-center justify-center rounded-full', mine ? 'bg-white/20' : 'bg-cream')}>
          <Play className="h-4 w-4 opacity-60" />
        </span>
        <span className="text-sm opacity-70">Loading voice note…</span>
      </div>
    )
  }

  if (cannotPlay) {
    return (
      <div className={cn('flex w-[230px] flex-col gap-1.5 px-1 py-1.5', mine ? 'text-white' : 'text-charcoal')}>
        <p className="text-sm leading-snug">{CHAT_COPY.voiceCannotPlay}</p>
        {convertFailed && <p className="text-sm leading-snug opacity-80">{CHAT_COPY.voiceConvertFailed}</p>}
        {onTranscodeRetry && (
          <button
            type="button"
            onClick={() => void convert()}
            disabled={converting}
            className={cn(
              'self-start rounded-full px-3 py-1.5 text-sm font-semibold [touch-action:manipulation] disabled:opacity-60',
              mine ? 'bg-white text-primary' : 'bg-primary text-white',
            )}
          >
            {converting ? CHAT_COPY.voiceConverting : CHAT_COPY.voiceConvertAction}
          </button>
        )}
      </div>
    )
  }

  return (
    <div className={cn('flex w-[230px] items-center gap-2.5 px-1 py-1.5', mine ? 'text-white' : 'text-charcoal')}>
      <audio
        ref={audioRef}
        src={src}
        preload="metadata"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false)
          setCurrent(0)
        }}
        onError={() => {
          if (!deviceCanPlay(src)) setCannotPlay(true)
          else tryResign()
        }}
        onTimeUpdate={(e) => setCurrent(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration
          if (isFinite(d) && d > 0) setTotal(Math.round(d))
        }}
      />
      <button
        type="button"
        onClick={toggle}
        aria-label={playing ? 'Pause voice note' : 'Play voice note'}
        className={cn(
          'flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition-transform active:scale-95',
          mine ? 'bg-white text-primary' : 'bg-primary text-white',
        )}
      >
        {playing ? <Pause className="h-4 w-4" /> : <Play className="ml-0.5 h-4 w-4" />}
      </button>
      <div className="min-w-0 flex-1">
        <div className="flex h-[22px] items-center gap-[2px]" aria-hidden>
          {bars.map((h, i) => {
            const filled = i / bars.length <= progress
            return (
              <span
                key={i}
                className={cn(
                  'w-[3px] shrink-0 rounded-full',
                  filled
                    ? mine
                      ? 'bg-white'
                      : 'bg-primary'
                    : mine
                      ? 'bg-white/40'
                      : played
                        ? 'bg-primary/35'
                        : 'bg-neutral-300',
                )}
                style={{ height: `${h}px` }}
              />
            )
          })}
        </div>
        <p className={cn('mt-0.5 text-[11px] leading-none', mine ? 'text-white/75' : 'text-neutral-500')}>
          {fmtSecs(playing || current > 0 ? current : total)} · Voice note
        </p>
      </div>
    </div>
  )
}
