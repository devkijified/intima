'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Loader2, Phone, Shield, X } from '@/lib/icons'
import { HELP_HOTLINES } from '@/lib/safety/hotlines'

/**
 * "I need help": a companion's private way out. The trigger sits
 * quietly at the bottom of her profile settings; the sheet opens
 * a safety support ticket (POST /api/safety/help) that only she
 * and the support team can see, and lists phone lines she can
 * call right away. Nothing here notifies anyone else, and nothing
 * shows on her public profile.
 *
 * The same sheet is the host's discreet help door inside the
 * live room's stream controls (variant 'dark' restyles only the
 * trigger row for the dark panel; the sheet itself, a private
 * surface, is identical everywhere).
 */
export function HelpSheet({ variant = 'light' }: { variant?: 'light' | 'dark' }) {
  const dark = variant === 'dark'
  const [open, setOpen] = useState(false)
  const [message, setMessage] = useState('')
  const [sending, setSending] = useState(false)
  const [sent, setSent] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open ])

  const send = async () => {
    setSending(true)
    setError('')
    try {
      const res = await fetch('/api/safety/help', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: message.trim() }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'We could not send that just now. Please try again.')
      setSent(true)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'We could not send that just now. Please try again.')
    } finally {
      setSending(false)
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={`flex min-h-[44px] w-full items-center gap-3 rounded-2xl px-2 py-2 text-left transition-colors ${
          dark ? 'hover:bg-white/10' : 'hover:bg-white'
        }`}
      >
        <Shield aria-hidden className={`h-5 w-5 shrink-0 ${dark ? 'text-white/50' : 'text-neutral-400'}`} />
        <span>
          <span className={`block text-sm font-medium ${dark ? 'text-white' : 'text-neutral-600'}`}>I need help</span>
          <span className={`block text-xs ${dark ? 'text-white/50' : 'text-neutral-400'}`}>
            Private. Only the Intima support team can see this.
          </span>
        </span>
      </button>

      {open && (
        <div
          className="fixed inset-0 z-[95] flex items-end justify-center p-4 sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-label="Get help privately"
        >
          <button
            type="button"
            aria-label="Close"
            className="absolute inset-0 h-full w-full bg-black/45"
            onClick={() => setOpen(false)}
          />
          <div className="relative max-h-[88dvh] w-full max-w-md overflow-y-auto rounded-[26px] bg-white p-6 shadow-2xl animate-rise-in">
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close"
              className="absolute right-4 top-4 inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full text-neutral-400 hover:bg-neutral-100 hover:text-neutral-600"
            >
              <X aria-hidden className="h-5 w-5" />
            </button>

            <h2 className="t-section-title pr-10 text-charcoal">Get help privately</h2>
            <p className="mt-1.5 text-sm leading-relaxed text-neutral-500">
              If someone is controlling your account, taking your earnings, or making you do
              anything against your will, you are not alone. Message our support team here, or
              call any of these lines. Nobody else is told.
            </p>

            <div className="mt-4 divide-y divide-neutral-100 rounded-2xl border border-neutral-200/80">
              {HELP_HOTLINES.map((line) => (
                <a
                  key={line.tel}
                  href={`tel:${line.tel}`}
                  className="flex min-h-[44px] items-center gap-3 px-4 py-3 transition-colors hover:bg-cream"
                >
                  <Phone aria-hidden className="h-4 w-4 shrink-0 text-primary" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-charcoal">{line.name}</span>
                    <span className="block text-xs text-neutral-400">{line.display}</span>
                  </span>
                </a>
              ))}
            </div>

            {sent ? (
              <div className="mt-4 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3">
                <p className="text-sm text-emerald-700">
                  Sent. Our team will reply inside your support tickets.
                </p>
                <Link
                  href="/tickets"
                  className="btn-luxe mt-3 inline-flex min-h-[44px] w-full items-center justify-center px-4 py-2.5 text-sm"
                >
                  Open my support tickets
                </Link>
              </div>
            ) : (
              <>
                <textarea
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  placeholder="Write anything you want the support team to know (optional)"
                  rows={3}
                  maxLength={1000}
                  className="mt-4 w-full rounded-2xl border border-neutral-200 bg-white px-4 py-3 text-base outline-none focus:border-primary md:text-sm"
                />
                {error && (
                  <p className="mt-3 rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-600">{error}</p>
                )}
                <button
                  type="button"
                  onClick={() => void send()}
                  disabled={sending}
                  className="btn-luxe mt-3 inline-flex min-h-[48px] w-full items-center justify-center gap-2 px-4 py-3 text-sm disabled:opacity-50"
                >
                  {sending && <Loader2 aria-hidden className="h-4 w-4 animate-spin" />}
                  Send privately to the support team
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </>
  )
}
