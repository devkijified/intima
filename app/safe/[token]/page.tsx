'use client'

import { useEffect, useState } from 'react'
import { useParams } from 'next/navigation'
import { Clock, MapPin } from '@/lib/icons'
import { IntimaLoader } from '@/components/shared/IntimaLoader'
import { MEETUP_COPY } from '@/lib/meetups/copy'

interface SafePlan {
  venueName: string
  venueAddress: string
  whenLine: string
  memberFirstName: string
}

/**
 * The read-only plan page a trusted contact opens from their
 * email link. No login. It shows only the plan basics: the
 * venue name and address, the date and time window, and the
 * first name of the member who shared it. An expired link and
 * an unknown token each show one plain sentence.
 */
export default function SafePlanPage() {
  const params = useParams()
  const token = String(params.token ?? '')
  const [plan, setPlan] = useState<SafePlan | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    ;(async () => {
      try {
        const res = await fetch(`/api/safe/${encodeURIComponent(token)}`)
        const j = (await res.json()) as SafePlan & { error?: string }
        if (!live) return
        if (!res.ok) {
          setMessage(j.error ?? MEETUP_COPY.safeInvalid)
          return
        }
        setPlan(j)
      } catch {
        if (live) setMessage(MEETUP_COPY.safeInvalid)
      }
    })()
    return () => {
      live = false
    }
  }, [token])

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col px-4 py-10">
      <p className="font-display text-xl font-semibold tracking-tight text-primary">Intima</p>
      {message ? (
        <div className="card-luxe mt-8 p-6 text-center">
          <p className="text-[15px] leading-relaxed text-charcoal">{message}</p>
        </div>
      ) : !plan ? (
        <div className="flex flex-1 items-center justify-center">
          <IntimaLoader size="lg" />
        </div>
      ) : (
        <div className="card-luxe mt-8 p-6">
          <h1 className="font-display text-lg font-semibold tracking-tight text-charcoal">
            {MEETUP_COPY.safePageTitle}
          </h1>
          <p className="mt-1 text-sm text-neutral-500">
            {MEETUP_COPY.safeSharedBy.replace('{name}', plan.memberFirstName)}
          </p>
          <div className="mt-5 space-y-3">
            <p className="flex items-start gap-2 text-sm text-charcoal">
              <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
              <span>
                {plan.venueName}
                {plan.venueAddress && (
                  <span className="block text-[13px] text-neutral-500">{plan.venueAddress}</span>
                )}
              </span>
            </p>
            <p className="flex items-start gap-2 text-sm text-charcoal">
              <Clock className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
              <span>{plan.whenLine}</span>
            </p>
          </div>
          <p className="mt-5 rounded-xl bg-primary/5 px-3 py-2.5 text-[13px] leading-relaxed text-charcoal">
            {MEETUP_COPY.ruleLine}
          </p>
        </div>
      )}
    </main>
  )
}
