'use client'

import { useState } from 'react'
import { LIVE_COPY } from '@/lib/live/copy'

/**
 * The one-time consent sheet (Phase 4 wave 1, pack item 4.2):
 * shown over the room on a member's first entry to any live,
 * after her token has minted and the room is connecting behind
 * it. "I understand" posts { consent: true } to /api/live/age,
 * which stamps profiles.live_consent_at; the sheet never shows
 * again for that account. Hosts see it too: presenting does not
 * exempt anyone from the house rules.
 */
export function ConsentSheet({ onDone }: { onDone: () => void }) {
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')

  const accept = async () => {
    if (submitting) return
    setSubmitting(true)
    setError('')
    try {
      const res = await fetch('/api/live/age', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ consent: true }),
      })
      if (!res.ok) throw new Error(LIVE_COPY.genericFailure)
      onDone()
    } catch {
      setError(LIVE_COPY.genericFailure)
      setSubmitting(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/70 px-6">
      <div className="live-glass w-full max-w-sm rounded-3xl p-6 text-center">
        <h2 className="font-display text-xl font-semibold text-white">
          Before you watch
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-white/70">
          This is an adult space for people 18 and over. Respect the
          Companion, and keep all contact inside Intima. Public and
          ticketed lives are recorded for safety and kept for 14 days.
          Fans Lounge lives and private shows are never recorded.
        </p>
        <button
          onClick={accept}
          disabled={submitting}
          className="mt-5 w-full rounded-full bg-gold py-3 text-sm font-bold text-charcoal hover:bg-gold/90 disabled:opacity-50"
        >
          {submitting ? 'One moment...' : 'I understand'}
        </button>
        {error && (
          <p className="mt-3 text-sm font-medium text-red-300">{error}</p>
        )}
      </div>
    </div>
  )
}
