'use client'

import { useState } from 'react'
import Link from 'next/link'
import { ShieldCheck } from '@/lib/icons'
import { LIVE_COPY } from '@/lib/live/copy'

/**
 * The age assurance sheet (Phase 4 wave 1, pack item 4.2): the
 * room boot lands here when the token route answers
 * age_required, meaning the signed-in viewer has not yet
 * confirmed 18 or over server side. She declares her date of
 * birth once; POST /api/live/age stores the declaration as
 * evidence and stamps her profile, and on success the parent
 * re-runs the boot so the room opens without a reload. An
 * under-18 answer is refused by the server and nothing is
 * stored; the refusal sentence shows here in the sheet.
 */
export function AgeConfirmSheet({
  onConfirmed,
}: {
  onConfirmed: () => void
}) {
  const [dob, setDob] = useState('')
  const [declared, setDeclared] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')

  const today = new Date().toISOString().slice(0, 10)
  const canSubmit = dob !== '' && declared && !submitting

  const submit = async () => {
    if (!canSubmit) return
    setSubmitting(true)
    setError('')
    try {
      const res = await fetch('/api/live/age', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dateOfBirth: dob }),
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(j.error || LIVE_COPY.genericFailure)
      }
      onConfirmed()
    } catch (e) {
      setError(e instanceof Error ? e.message : LIVE_COPY.genericFailure)
      setSubmitting(false)
    }
  }

  return (
    <div className="live-theme fixed inset-0 z-[70] flex items-center justify-center overflow-y-auto bg-live-void px-6">
      <div className="live-glass relative w-full max-w-sm rounded-3xl p-6 text-center">
        <ShieldCheck className="mx-auto h-10 w-10 text-champagne" />
        <h2 className="mt-3 font-display text-xl font-semibold text-white">
          This is an adult space for people 18 and over.
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-white/65">
          We ask once. Your date of birth is stored with your confirmation, and
          it is never shown to Companions or other viewers.
        </p>
        <label
          htmlFor="age-dob"
          className="mt-5 block text-left text-sm font-medium text-white/80"
        >
          Your date of birth
        </label>
        <input
          id="age-dob"
          type="date"
          value={dob}
          max={today}
          onChange={(e) => setDob(e.target.value)}
          className="mt-1.5 w-full rounded-2xl bg-white/5 px-4 py-3 text-base text-white ring-1 ring-white/10 [color-scheme:dark] focus:outline-none focus:ring-2 focus:ring-champagne"
        />
        <label className="mt-4 flex cursor-pointer items-start gap-3 text-left">
          <input
            type="checkbox"
            checked={declared}
            onChange={(e) => setDeclared(e.target.checked)}
            className="mt-0.5 h-5 w-5 shrink-0 accent-[#AC244D]"
          />
          <span className="text-sm leading-relaxed text-white/80">
            I confirm I am 18 or over and this date of birth is mine.
          </span>
        </label>
        <button
          onClick={submit}
          disabled={!canSubmit}
          className="mt-5 w-full rounded-full bg-gold py-3 text-sm font-bold text-charcoal hover:bg-gold/90 disabled:opacity-50"
        >
          {submitting ? 'Confirming...' : 'Confirm'}
        </button>
        {error && (
          <p className="mt-3 text-sm font-medium text-red-300">{error}</p>
        )}
        <Link
          href="/live"
          className="mt-4 inline-block text-sm font-medium text-champagne"
        >
          Back to live
        </Link>
      </div>
    </div>
  )
}
