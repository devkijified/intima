'use client'

import { useState } from 'react'
import { Sparkles } from '@/lib/icons'
import { formatCompactCount } from '@/lib/utils/helpers'

/**
 * The host's highlight studio on the replay page: pick a start
 * second and a length (15 to 60), and the moment posts to her
 * story through POST /api/live/highlight. The story plays the
 * cut inside the normal story viewer and expires in 24 hours
 * like every story. The server judges the range against the
 * replay's real duration; the checks here only save a round
 * trip.
 */
export function HighlightStudio({
  replayId,
  durationSeconds,
}: {
  replayId: string
  durationSeconds: number
}) {
  const [start, setStart] = useState('0')
  const [length, setLength] = useState('30')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [posted, setPosted] = useState(false)

  const post = async () => {
    if (busy) return
    const startSeconds = Math.floor(Number(start))
    const lengthSeconds = Math.floor(Number(length))
    if (!Number.isFinite(startSeconds) || startSeconds < 0) {
      setError('Pick a start inside the replay.')
      return
    }
    if (startSeconds + lengthSeconds > durationSeconds) {
      setError('That moment sits outside the replay.')
      return
    }
    setBusy(true)
    setError('')
    try {
      const res = await fetch('/api/live/highlight', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ replayId, startSeconds, lengthSeconds }),
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(j.error || 'Could not post the highlight')
      setPosted(true)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not post the highlight')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="live-glass mt-6 rounded-3xl p-5">
      <p className="flex items-center gap-2 text-sm font-bold text-white">
        <Sparkles className="h-4 w-4 text-champagne" aria-hidden />
        Highlight studio
      </p>
      <p className="mt-1.5 text-sm leading-relaxed text-white/65">
        Cut a short moment from this replay and post it to your story. It
        plays inside your story for the next 24 hours, like any story.
        The clip is cut as its own short video.
        This replay runs {formatCompactCount(durationSeconds)} seconds.
      </p>
      {posted ? (
        <p className="mt-4 rounded-2xl bg-white/5 px-4 py-3 text-sm font-semibold text-white ring-1 ring-white/10">
          Posted. Your highlight is in your story now.
        </p>
      ) : (
        <>
          <div className="mt-4 grid grid-cols-2 gap-2">
            <label className="block">
              <span className="text-[11px] font-medium text-white/60">
                Start (seconds in)
              </span>
              <input
                type="number"
                min={0}
                max={durationSeconds}
                value={start}
                onChange={(e) => setStart(e.target.value)}
                className="mt-1 w-full rounded-2xl bg-white/5 px-4 py-3 text-sm font-semibold text-white ring-1 ring-white/10 [color-scheme:dark]"
              />
            </label>
            <label className="block">
              <span className="text-[11px] font-medium text-white/60">Length</span>
              <select
                value={length}
                onChange={(e) => setLength(e.target.value)}
                className="mt-1 w-full rounded-2xl bg-white/5 px-4 py-3 text-sm font-semibold text-white ring-1 ring-white/10 [color-scheme:dark]"
              >
                <option value="15">15 seconds</option>
                <option value="30">30 seconds</option>
                <option value="45">45 seconds</option>
                <option value="60">60 seconds</option>
              </select>
            </label>
          </div>
          {error && (
            <p className="mt-3 text-sm font-medium text-red-300">{error}</p>
          )}
          <button
            onClick={() => void post()}
            disabled={busy}
            className="mt-4 flex min-h-[48px] w-full items-center justify-center rounded-full bg-primary py-3 text-sm font-bold text-white shadow-live-glow active:scale-[0.98] disabled:opacity-50"
          >
            {busy ? 'Posting...' : 'Post highlight to my story'}
          </button>
        </>
      )}
    </div>
  )
}
