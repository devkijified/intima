'use client'

import { useCallback, useEffect, useState } from 'react'
import { useParams } from 'next/navigation'
import Link from 'next/link'
import { ArrowLeft, BadgeCheck, Calendar, Clock, MapPin, X } from '@/lib/icons'
import { IntimaLoader } from '@/components/shared/IntimaLoader'
import { showToast } from '@/lib/toast'
import { MEETUP_COPY, timeLine, venueLine } from '@/lib/meetups/copy'
import type { MeetupRow, PublicPerson, SafeVenueRow } from '@/lib/meetups/server'
import { PlanPicker, type PlanChoice } from '@/components/meetups/PlanPicker'
import { SafetyCard } from '@/components/meetups/SafetyCard'

interface PlanData {
  meetup: MeetupRow
  other: PublicPerson | null
  venue: SafeVenueRow | null
  pendingVenue: SafeVenueRow | null
  maxChanges: number
  me: string
}

const CANCEL_REASONS = ['plans_changed', 'not_comfortable', 'unavailable', 'other']

function icsEscape(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,')
}

function icsStamp(iso: string): string {
  return new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
}

/**
 * The plan screen: the agreed public venue, its address, the
 * time window and the two people, with the change and cancel
 * actions. The calendar file carries the venue name and the
 * time only, never a person's name. The safety card (Phase 3)
 * sits under the plan card: check-ins, plan sharing, panic and
 * the private feedback card.
 */
export default function MeetupPlanPage() {
  const params = useParams()
  const meetupId = String(params.id ?? '')
  const [data, setData] = useState<PlanData | null>(null)
  const [missing, setMissing] = useState(false)
  const [showChange, setShowChange] = useState(false)
  const [choice, setChoice] = useState<PlanChoice | null>(null)
  const [showCancel, setShowCancel] = useState(false)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/meetups/plan?id=${encodeURIComponent(meetupId)}`)
      if (!res.ok) {
        setMissing(true)
        return
      }
      setData((await res.json()) as PlanData)
    } catch {
      setMissing(true)
    }
  }, [meetupId])

  useEffect(() => {
    void load()
  }, [load])

  if (missing) {
    return (
      <div className="mx-auto w-full max-w-2xl px-4 py-10 text-center">
        <p className="text-sm text-neutral-500">{MEETUP_COPY.failed}</p>
        <Link href="/meetups" className="btn-luxe mt-4 inline-flex min-h-[44px] items-center px-6 py-2 text-sm">
          Back to Meetups
        </Link>
      </div>
    )
  }
  if (!data) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <IntimaLoader size="lg" />
      </div>
    )
  }

  const { meetup, other, venue, pendingVenue, maxChanges, me } = data
  const durationMinutes = Math.round(
    (new Date(meetup.ends_at).getTime() - new Date(meetup.starts_at).getTime()) / 60000
  )
  const cancelled = meetup.status === 'cancelled'
  const pending = meetup.pending_change
  const pendingMine = pending?.proposed_by === me
  const pendingDuration = pending?.duration_minutes ?? durationMinutes

  const act = async (url: string, payload: Record<string, unknown>, okMessage?: string) => {
    setBusy(true)
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const j = (await res.json()) as { error?: string; message?: string }
      if (!res.ok) {
        showToast(j.error ?? MEETUP_COPY.failed)
        return
      }
      if (okMessage) showToast(j.message ?? okMessage)
      setShowChange(false)
      setShowCancel(false)
      await load()
    } catch {
      showToast(MEETUP_COPY.failed)
    } finally {
      setBusy(false)
    }
  }

  const downloadIcs = () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Intima//Meetup plan//EN',
      'BEGIN:VEVENT',
      `UID:${meetup.id}@intimahub.app`,
      `DTSTAMP:${icsStamp(new Date().toISOString())}`,
      `DTSTART:${icsStamp(meetup.starts_at)}`,
      `DTEND:${icsStamp(meetup.ends_at)}`,
      `SUMMARY:Meetup at ${icsEscape(venue?.name ?? 'a public place')}`,
      `LOCATION:${icsEscape(venue?.address ?? '')}`,
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n')
    const url = URL.createObjectURL(new Blob([ics], { type: 'text/calendar' }))
    const a = document.createElement('a')
    a.href = url
    a.download = 'meetup.ics'
    a.click()
    URL.revokeObjectURL(url)
  }

  return (
    <div className="mx-auto w-full max-w-2xl px-4 py-6">
      <Link href="/meetups" className="inline-flex items-center gap-1.5 text-sm font-semibold text-primary">
        <ArrowLeft className="h-4 w-4" /> Meetups
      </Link>
      <h1 className="mt-3 font-display text-2xl font-semibold tracking-tight text-charcoal">
        {MEETUP_COPY.planTitle}
      </h1>

      <div className="card-luxe mt-4 p-5">
        <div className="flex items-center gap-3">
          {other?.avatar_url ? (
            <img src={other.avatar_url} alt="" className="h-12 w-12 rounded-full object-cover" />
          ) : (
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-cream font-display text-neutral-400">
              {(other?.display_name?.[0] ?? '?').toUpperCase()}
            </div>
          )}
          <div>
            <p className="flex items-center gap-1.5 text-[15px] font-semibold text-charcoal">
              {other?.display_name ?? 'Member'}
              {other?.verified && <BadgeCheck className="h-4 w-4 text-primary" />}
            </p>
            <p className="text-xs text-neutral-500">
              {cancelled
                ? MEETUP_COPY.cancelledNote
                : meetup.status === 'completed'
                  ? 'Completed'
                  : MEETUP_COPY.confirmed}
            </p>
          </div>
        </div>

        <div className="mt-4 space-y-2.5">
          <p className="flex items-start gap-2 text-sm text-charcoal">
            <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
            <span>
              {venue ? venueLine(venue.name, venue.area) : 'Public place'}
              {venue && (
                <span className="block text-[13px] text-neutral-500">{venue.address}</span>
              )}
            </span>
          </p>
          <p className="flex items-start gap-2 text-sm text-charcoal">
            <Clock className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
            <span>{timeLine(meetup.starts_at, durationMinutes)}</span>
          </p>
        </div>

        <p className="mt-4 rounded-xl bg-primary/5 px-3 py-2.5 text-[13px] leading-relaxed text-charcoal">
          {MEETUP_COPY.ruleLine}
        </p>

        {!cancelled && meetup.status !== 'completed' && (
          <div className="mt-4 flex flex-wrap gap-1.5">
            {meetup.thread_id && (
              <Link
                href={`/messages/${meetup.thread_id}`}
                className="btn-luxe inline-flex min-h-[44px] items-center px-5 py-2 text-sm"
              >
                {MEETUP_COPY.openChat}
              </Link>
            )}
            <button
              onClick={downloadIcs}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full bg-white px-4 py-2 text-sm font-semibold text-charcoal ring-1 ring-black/[0.08]"
            >
              <Calendar className="h-4 w-4" /> {MEETUP_COPY.addToCalendar}
            </button>
          </div>
        )}
      </div>

      <SafetyCard meetupId={meetupId} />

      {pending && !cancelled && (
        <div className="card-luxe mt-4 p-5">
          <p className="text-sm font-semibold text-charcoal">{MEETUP_COPY.changeProposed}</p>
          <p className="mt-1.5 flex items-start gap-2 text-sm text-neutral-600">
            <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
            <span>
              {pendingVenue ? venueLine(pendingVenue.name, pendingVenue.area) : 'Public place'}
              <span className="block text-[13px] text-neutral-500">
                {timeLine(pending.starts_at, pendingDuration)}
              </span>
            </span>
          </p>
          {!pendingMine ? (
            <div className="mt-3 flex flex-wrap gap-1.5">
              <button
                disabled={busy}
                onClick={() =>
                  void act('/api/meetups/change', {
                    action: 'respond',
                    meetupId,
                    accept: true,
                  })
                }
                className="btn-luxe inline-flex min-h-[44px] items-center px-5 py-2 text-sm disabled:opacity-50"
              >
                {MEETUP_COPY.changeAccept}
              </button>
              <button
                disabled={busy}
                onClick={() =>
                  void act('/api/meetups/change', {
                    action: 'respond',
                    meetupId,
                    accept: false,
                  })
                }
                className="inline-flex min-h-[44px] items-center rounded-full bg-white px-5 py-2 text-sm font-semibold text-charcoal ring-1 ring-black/[0.08] disabled:opacity-50"
              >
                {MEETUP_COPY.changeDecline}
              </button>
            </div>
          ) : (
            <p className="mt-2 text-[13px] text-neutral-500">
              Waiting for the other person to answer.
            </p>
          )}
        </div>
      )}

      {!cancelled && meetup.status !== 'completed' && (
        <div className="mt-4 flex flex-wrap gap-1.5">
          <button
            onClick={() => setShowChange(true)}
            disabled={meetup.changes_used >= maxChanges || !!pending}
            className="inline-flex min-h-[44px] items-center rounded-full bg-white px-5 py-2 text-sm font-semibold text-charcoal ring-1 ring-black/[0.08] disabled:opacity-50"
          >
            {MEETUP_COPY.changeAction}
          </button>
          <button
            onClick={() => setShowCancel(true)}
            className="inline-flex min-h-[44px] items-center rounded-full bg-white px-5 py-2 text-sm font-semibold text-red-600 ring-1 ring-black/[0.08]"
          >
            {MEETUP_COPY.cancelAction}
          </button>
        </div>
      )}
      {!cancelled && meetup.changes_used >= maxChanges && (
        <p className="mt-2 text-[13px] text-neutral-500">{MEETUP_COPY.changeUsedAll}</p>
      )}

      {showChange && (
        <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/50 sm:items-center">
          <div className="max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-[#FDF9F6] p-5 pb-8 shadow-xl sm:rounded-3xl">
            <div className="flex items-start justify-between gap-3">
              <h3 className="font-display text-lg font-semibold text-charcoal">
                {MEETUP_COPY.changeAction}
              </h3>
              <button
                onClick={() => setShowChange(false)}
                aria-label="Close"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white ring-1 ring-black/[0.06]"
              >
                <X className="h-5 w-5 text-charcoal" />
              </button>
            </div>
            <div className="mt-4">
              <PlanPicker onChange={setChoice} />
            </div>
            <button
              disabled={!choice || busy}
              onClick={() =>
                choice &&
                void act(
                  '/api/meetups/change',
                  {
                    action: 'propose',
                    meetupId,
                    venueId: choice.venueId,
                    startsAt: choice.startsAt,
                    durationMinutes: choice.durationMinutes,
                  },
                  MEETUP_COPY.changeSent
                )
              }
              className="btn-luxe mt-5 flex min-h-[48px] w-full items-center justify-center px-6 py-3 text-[15px] disabled:opacity-50"
            >
              Send the suggestion
            </button>
          </div>
        </div>
      )}

      {showCancel && (
        <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/50 sm:items-center">
          <div className="w-full max-w-md rounded-t-3xl bg-[#FDF9F6] p-5 pb-8 shadow-xl sm:rounded-3xl">
            <h3 className="font-display text-lg font-semibold text-charcoal">
              {MEETUP_COPY.cancelTitle}
            </h3>
            <p className="mt-1 text-sm text-neutral-500">{MEETUP_COPY.cancelFree}</p>
            <div className="mt-4 flex flex-col gap-1.5">
              {CANCEL_REASONS.map((reason) => (
                <button
                  key={reason}
                  disabled={busy}
                  onClick={() =>
                    void act('/api/meetups/cancel', { meetupId, reason }, MEETUP_COPY.cancelledNote)
                  }
                  className="rounded-xl bg-white px-4 py-3 text-left text-sm font-medium text-charcoal ring-1 ring-black/[0.06] transition-all active:scale-[0.99] disabled:opacity-50"
                >
                  {MEETUP_COPY.cancelReasons[reason]}
                </button>
              ))}
              <button
                onClick={() => setShowCancel(false)}
                className="mt-1 rounded-xl px-4 py-3 text-sm font-semibold text-neutral-500"
              >
                Keep the plan
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
