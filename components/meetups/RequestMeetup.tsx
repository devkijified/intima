'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { X } from '@/lib/icons'
import { getSetting } from '@/lib/settings/platformSettings'
import { showToast } from '@/lib/toast'
import { MEETUP_COPY } from '@/lib/meetups/copy'
import { scanMeetupText } from '@/lib/meetups/scan'
import { PlanPicker, type PlanChoice } from './PlanPicker'

/**
 * The Request a meetup button and its sheet, for a person's
 * profile page. The button follows the launch rules: while
 * meetups_launched is false it is disabled with the opening
 * soon line; once launched, an unverified viewer is sent to Get
 * verified first, and a verified viewer opens the sheet. The
 * sheet never shows a price or a payment step: a request is a
 * structured plan (public venue, day, start time, duration) and
 * an optional short intro, and the server enforces everything.
 */
export function RequestMeetup({
  recipientId,
  recipientName,
}: {
  recipientId: string
  recipientName: string
}) {
  const [launched, setLaunched] = useState<boolean | null>(null)
  const [verified, setVerified] = useState(false)
  const [open, setOpen] = useState(false)
  const [choice, setChoice] = useState<PlanChoice | null>(null)
  const [intro, setIntro] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [sent, setSent] = useState(false)

  useEffect(() => {
    let live = true
    ;(async () => {
      const flag = await getSetting<boolean>('meetups_launched', false)
      if (live) setLaunched(flag === true)
      try {
        const res = await fetch('/api/vetting/status')
        if (res.ok) {
          const j = (await res.json()) as { state?: string }
          if (live) setVerified(j.state === 'already_verified')
        }
      } catch {
        /* an unverified read leaves the Get verified button */
      }
    })()
    return () => {
      live = false
    }
  }, [])

  const introScan = intro.trim() ? scanMeetupText(intro.trim()) : null

  const send = async () => {
    if (!choice || sending) return
    setSending(true)
    setError(null)
    try {
      const res = await fetch('/api/meetups/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          recipientId,
          venueId: choice.venueId,
          startsAt: choice.startsAt,
          durationMinutes: choice.durationMinutes,
          intro: intro.trim() || undefined,
        }),
      })
      const j = (await res.json()) as { error?: string; message?: string }
      if (!res.ok) {
        setError(j.error ?? MEETUP_COPY.failed)
        return
      }
      setSent(true)
      showToast(j.message ?? MEETUP_COPY.sent)
    } catch {
      setError(MEETUP_COPY.failed)
    } finally {
      setSending(false)
    }
  }

  if (launched === null) {
    return (
      <button
        disabled
        className="btn-luxe h-12 min-w-[218px] flex-1 gap-1.5 whitespace-nowrap px-4 text-[15px] opacity-60"
      >
        {MEETUP_COPY.requestButton}
      </button>
    )
  }

  if (!launched) {
    return (
      <button
        disabled
        className="btn-luxe h-12 min-w-[218px] flex-1 gap-1.5 whitespace-nowrap px-4 text-[15px] opacity-60"
      >
        {MEETUP_COPY.notLaunched}
      </button>
    )
  }

  if (!verified) {
    return (
      <Link
        href="/verification"
        className="btn-luxe flex h-12 min-w-[218px] flex-1 items-center justify-center gap-1.5 whitespace-nowrap px-4 text-[15px]"
      >
        {MEETUP_COPY.getVerifiedToRequest}
      </Link>
    )
  }

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className="btn-luxe h-12 min-w-[218px] flex-1 gap-1.5 whitespace-nowrap px-4 text-[15px]"
      >
        {MEETUP_COPY.requestButton}
      </button>

      {open && (
        <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/50 sm:items-center">
          <div className="max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-[#FDF9F6] p-5 pb-8 shadow-xl sm:rounded-3xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="font-display text-lg font-semibold text-charcoal">
                  {MEETUP_COPY.sheetTitle}
                </h3>
                <p className="mt-0.5 text-sm text-neutral-500">With {recipientName}</p>
              </div>
              <button
                onClick={() => setOpen(false)}
                aria-label="Close"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white ring-1 ring-black/[0.06]"
              >
                <X className="h-5 w-5 text-charcoal" />
              </button>
            </div>

            <p className="mt-3 rounded-xl bg-primary/5 px-3 py-2.5 text-[13px] leading-relaxed text-charcoal">
              {MEETUP_COPY.ruleLine}
            </p>
            <p className="mt-2 text-[13px] text-neutral-500">{MEETUP_COPY.freeLine}</p>

            {sent ? (
              <div className="mt-6 rounded-2xl bg-green-50 px-4 py-5 text-center">
                <p className="text-sm font-semibold text-green-700">{MEETUP_COPY.sent}</p>
                <button
                  onClick={() => setOpen(false)}
                  className="btn-luxe mt-4 inline-flex min-h-[44px] items-center px-6 py-2 text-sm"
                >
                  Done
                </button>
              </div>
            ) : (
              <>
                <div className="mt-5">
                  <PlanPicker onChange={setChoice} />
                </div>

                <div className="mt-5">
                  <label
                    htmlFor="meetup-intro"
                    className="text-sm font-semibold text-charcoal"
                  >
                    {MEETUP_COPY.introLabel}
                  </label>
                  <textarea
                    id="meetup-intro"
                    value={intro}
                    onChange={(e) => setIntro(e.target.value.slice(0, 140))}
                    placeholder={MEETUP_COPY.introPlaceholder}
                    rows={2}
                    maxLength={140}
                    className="mt-1.5 w-full rounded-xl bg-white px-3 py-2.5 text-sm text-charcoal ring-1 ring-black/[0.08] focus:outline-none focus:ring-primary"
                  />
                  <div className="mt-1 flex items-center justify-between">
                    <p className="text-xs text-neutral-400">
                      {introScan && !introScan.clean
                        ? introScan.kind === 'solicitation'
                          ? MEETUP_COPY.blockedMoney
                          : MEETUP_COPY.blockedContact
                        : 'Keep it friendly. Contact details are not allowed.'}
                    </p>
                    <p className="text-xs text-neutral-400">{intro.length}/140</p>
                  </div>
                </div>

                {error && (
                  <p className="mt-3 rounded-xl bg-red-50 px-3 py-2.5 text-sm text-red-700">
                    {error}
                  </p>
                )}

                <button
                  onClick={send}
                  disabled={!choice || sending || (introScan !== null && !introScan.clean)}
                  className="btn-luxe mt-5 flex min-h-[48px] w-full items-center justify-center px-6 py-3 text-[15px] disabled:opacity-50"
                >
                  {sending ? 'Sending…' : MEETUP_COPY.sendRequest}
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </>
  )
}
