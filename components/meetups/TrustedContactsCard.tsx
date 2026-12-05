'use client'

import { useCallback, useEffect, useState } from 'react'
import { HelpTip } from '@/components/ui/Tooltip'
import { showToast } from '@/lib/toast'
import { MEETUP_COPY } from '@/lib/meetups/copy'
import type { TrustedContactRow } from '@/lib/meetups/safety'

/**
 * The profile Trusted contacts card (Phase 3). A member names
 * up to 3 people who can receive their meetup plans and safety
 * alerts. A contact receives nothing until they confirm
 * through the emailed link; the card shows that state plainly.
 * WhatsApp numbers can be saved, but WhatsApp sending is not
 * set up yet, so only email contacts can be alerted today.
 */
export function TrustedContactsCard() {
  const [contacts, setContacts] = useState<TrustedContactRow[] | null>(null)
  const [name, setName] = useState('')
  const [channel, setChannel] = useState<'email' | 'whatsapp'>('email')
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/meetups/contacts')
      if (!res.ok) return
      const j = (await res.json()) as { contacts: TrustedContactRow[] }
      setContacts(j.contacts)
    } catch {
      /* the card simply does not render without its data */
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  if (!contacts) return null

  const live = contacts.filter((c) => !c.declined_at)
  const atCap = live.length >= 3

  const add = async () => {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/api/meetups/contacts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, channel, value }),
      })
      const j = (await res.json()) as { error?: string; message?: string }
      if (!res.ok) {
        setError(j.error ?? MEETUP_COPY.failed)
        return
      }
      showToast(j.message ?? MEETUP_COPY.contactAdded)
      setName('')
      setValue('')
      await load()
    } catch {
      setError(MEETUP_COPY.failed)
    } finally {
      setBusy(false)
    }
  }

  const act = async (url: string, init: RequestInit, ok: string) => {
    setBusy(true)
    try {
      const res = await fetch(url, init)
      const j = (await res.json()) as { error?: string; message?: string }
      if (!res.ok) {
        showToast(j.error ?? MEETUP_COPY.failed)
        return
      }
      showToast(j.message ?? ok)
      await load()
    } catch {
      showToast(MEETUP_COPY.failed)
    } finally {
      setBusy(false)
    }
  }

  const stateOf = (c: TrustedContactRow) =>
    c.declined_at
      ? { label: MEETUP_COPY.contactDeclined, cls: 'bg-red-50 text-red-700' }
      : c.confirmed_at
        ? { label: MEETUP_COPY.contactConfirmed, cls: 'bg-emerald-50 text-emerald-700' }
        : { label: MEETUP_COPY.contactWaiting, cls: 'bg-amber-50 text-amber-700' }

  return (
    <div className="card-luxe p-6">
      <div className="flex items-center gap-2">
        <h2 className="font-display text-lg font-semibold tracking-tight text-charcoal">
          {MEETUP_COPY.contactsTitle}
        </h2>
        <HelpTip text={MEETUP_COPY.contactsExplainer} />
      </div>
      <p className="mt-1 text-sm leading-relaxed text-neutral-500">{MEETUP_COPY.contactsAbout}</p>

      {live.length === 0 ? (
        <p className="mt-4 text-sm text-neutral-500">{MEETUP_COPY.noContacts}</p>
      ) : (
        <ul className="mt-4 space-y-2">
          {contacts.map((c) => {
            const s = stateOf(c)
            return (
              <li
                key={c.id}
                className="flex flex-wrap items-center gap-2 rounded-xl bg-white px-4 py-3 ring-1 ring-black/[0.06]"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-charcoal">{c.name}</p>
                  <p className="truncate text-[13px] text-neutral-500">{c.value}</p>
                </div>
                <span className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${s.cls}`}>
                  {s.label}
                </span>
                {!c.confirmed_at && !c.declined_at && (
                  <button
                    disabled={busy}
                    onClick={() =>
                      void act(
                        '/api/meetups/contacts',
                        {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ action: 'resend', id: c.id }),
                        },
                        MEETUP_COPY.contactResent
                      )
                    }
                    className="text-[13px] font-semibold text-primary disabled:opacity-50"
                  >
                    {MEETUP_COPY.contactResend}
                  </button>
                )}
                <button
                  disabled={busy}
                  onClick={() =>
                    void act(
                      `/api/meetups/contacts?id=${encodeURIComponent(c.id)}`,
                      { method: 'DELETE' },
                      MEETUP_COPY.contactRemoved
                    )
                  }
                  className="text-[13px] font-semibold text-red-600 disabled:opacity-50"
                >
                  {MEETUP_COPY.contactRemove}
                </button>
              </li>
            )
          })}
        </ul>
      )}

      {atCap ? (
        <p className="mt-4 text-[13px] text-neutral-500">{MEETUP_COPY.contactLimit}</p>
      ) : (
        <div className="mt-4 space-y-2">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={MEETUP_COPY.contactNameLabel}
            maxLength={60}
            className="w-full rounded-xl bg-white px-4 py-3 text-sm text-charcoal ring-1 ring-black/[0.08] outline-none placeholder:text-neutral-400 focus:ring-primary/40"
          />
          <div className="flex gap-1.5">
            <button
              onClick={() => setChannel('email')}
              className={`min-h-[40px] rounded-full px-4 py-2 text-[13px] font-semibold ${
                channel === 'email'
                  ? 'bg-primary text-white'
                  : 'bg-white text-charcoal ring-1 ring-black/[0.08]'
              }`}
            >
              {MEETUP_COPY.contactChannelEmail}
            </button>
            <button
              onClick={() => setChannel('whatsapp')}
              className={`min-h-[40px] rounded-full px-4 py-2 text-[13px] font-semibold ${
                channel === 'whatsapp'
                  ? 'bg-primary text-white'
                  : 'bg-white text-charcoal ring-1 ring-black/[0.08]'
              }`}
            >
              {MEETUP_COPY.contactChannelWhatsapp}
            </button>
          </div>
          <input
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder={
              channel === 'email' ? MEETUP_COPY.contactEmailLabel : MEETUP_COPY.contactPhoneLabel
            }
            inputMode={channel === 'email' ? 'email' : 'tel'}
            className="w-full rounded-xl bg-white px-4 py-3 text-sm text-charcoal ring-1 ring-black/[0.08] outline-none placeholder:text-neutral-400 focus:ring-primary/40"
          />
          {channel === 'whatsapp' && (
            <p className="text-[13px] text-neutral-500">{MEETUP_COPY.shareWhatsappUnavailable}</p>
          )}
          {error && <p className="text-[13px] font-medium text-red-600">{error}</p>}
          <button
            disabled={busy || !name.trim() || !value.trim()}
            onClick={() => void add()}
            className="btn-luxe inline-flex min-h-[44px] items-center px-6 py-2.5 text-sm disabled:opacity-50"
          >
            {MEETUP_COPY.contactAdd}
          </button>
        </div>
      )}
    </div>
  )
}
