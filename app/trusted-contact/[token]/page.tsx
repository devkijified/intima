'use client'

import { useCallback, useEffect, useState } from 'react'
import { useParams } from 'next/navigation'
import { IntimaLoader } from '@/components/shared/IntimaLoader'
import { MEETUP_COPY } from '@/lib/meetups/copy'

interface ConfirmInfo {
  memberFirstName: string
  contactName: string
  state: 'pending' | 'confirmed' | 'declined'
}

/**
 * The page a trusted contact lands on from their confirmation
 * email. No login: the token in the link is the credential.
 * Accepting is what allows the member to share plans with this
 * contact and lets Intima alert them if the member does not
 * confirm they are safe after a meetup.
 */
export default function TrustedContactConfirmPage() {
  const params = useParams()
  const token = String(params.token ?? '')
  const [info, setInfo] = useState<ConfirmInfo | null>(null)
  const [invalid, setInvalid] = useState(false)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/meetups/contacts/confirm?token=${encodeURIComponent(token)}`)
      if (!res.ok) {
        setInvalid(true)
        return
      }
      setInfo((await res.json()) as ConfirmInfo)
    } catch {
      setInvalid(true)
    }
  }, [token])

  useEffect(() => {
    void load()
  }, [load])

  const decide = async (decision: 'accept' | 'decline') => {
    setBusy(true)
    try {
      const res = await fetch('/api/meetups/contacts/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, decision }),
      })
      if (!res.ok) {
        setInvalid(true)
        return
      }
      const j = (await res.json()) as { state: 'confirmed' | 'declined' }
      setInfo((prev) => (prev ? { ...prev, state: j.state } : prev))
    } catch {
      setInvalid(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col px-4 py-10">
      <p className="font-display text-xl font-semibold tracking-tight text-primary">Intima</p>
      {invalid ? (
        <div className="card-luxe mt-8 p-6 text-center">
          <p className="text-[15px] leading-relaxed text-charcoal">{MEETUP_COPY.confirmInvalid}</p>
        </div>
      ) : !info ? (
        <div className="flex flex-1 items-center justify-center">
          <IntimaLoader size="lg" />
        </div>
      ) : info.state === 'confirmed' ? (
        <div className="card-luxe mt-8 p-6 text-center">
          <h1 className="font-display text-lg font-semibold text-charcoal">
            {MEETUP_COPY.confirmDoneTitle}
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-neutral-600">
            {MEETUP_COPY.confirmDoneBody.replace('{name}', info.memberFirstName)}
          </p>
        </div>
      ) : info.state === 'declined' ? (
        <div className="card-luxe mt-8 p-6 text-center">
          <h1 className="font-display text-lg font-semibold text-charcoal">
            {MEETUP_COPY.confirmDeclinedTitle}
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-neutral-600">
            {MEETUP_COPY.confirmDeclinedBody.replace('{name}', info.memberFirstName)}
          </p>
        </div>
      ) : (
        <div className="card-luxe mt-8 p-6">
          <h1 className="font-display text-lg font-semibold tracking-tight text-charcoal">
            {MEETUP_COPY.confirmIntro.replace('{name}', info.memberFirstName)}
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-neutral-600">
            If you accept, {info.memberFirstName} can share meetup plans with you, and we will
            email you if they do not confirm they are safe after a meetup. You will never see
            their messages.
          </p>
          <div className="mt-5 flex flex-col gap-2">
            <button
              disabled={busy}
              onClick={() => void decide('accept')}
              className="btn-luxe flex min-h-[48px] w-full items-center justify-center px-6 py-3 text-[15px] disabled:opacity-50"
            >
              {MEETUP_COPY.confirmAccept}
            </button>
            <button
              disabled={busy}
              onClick={() => void decide('decline')}
              className="flex min-h-[48px] w-full items-center justify-center rounded-full bg-white px-6 py-3 text-[15px] font-semibold text-charcoal ring-1 ring-black/[0.08] disabled:opacity-50"
            >
              {MEETUP_COPY.confirmDecline}
            </button>
          </div>
        </div>
      )}
    </main>
  )
}
