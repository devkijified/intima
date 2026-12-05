'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { BadgeCheck, Ban, Flag, MapPin } from '@/lib/icons'
import { HelpTip } from '@/components/ui/Tooltip'
import { IntimaLoader } from '@/components/shared/IntimaLoader'
import { showToast } from '@/lib/toast'
import {
  MEETUP_COPY,
  accountAgeBucket,
  timeLine,
  venueLine,
} from '@/lib/meetups/copy'
import type {
  MeetupRequestRow,
  MeetupRow,
  PublicPerson,
  SafeVenueRow,
} from '@/lib/meetups/server'

interface RequestItem {
  request: MeetupRequestRow
  displayStatus: string
  other: PublicPerson | null
  venue: SafeVenueRow | null
}

interface MeetupItem {
  meetup: MeetupRow
  other: PublicPerson | null
  venue: SafeVenueRow | null
}

interface HubData {
  incoming: RequestItem[]
  outgoing: RequestItem[]
  upcoming: MeetupItem[]
  past: MeetupItem[]
}

const REPORT_REASONS = [
  'Harassment',
  'Asked for money',
  'Felt unsafe',
  'Fake identity',
  'Underage',
  'Other',
]

function PersonLine({ person }: { person: PublicPerson | null }) {
  if (!person) return <p className="text-sm font-semibold text-charcoal">Member</p>
  return (
    <p className="flex items-center gap-1.5 text-sm font-semibold text-charcoal">
      {person.display_name ?? 'Member'}
      {person.verified && <BadgeCheck className="h-4 w-4 shrink-0 text-primary" />}
    </p>
  )
}

function Avatar({ person }: { person: PublicPerson | null }) {
  if (person?.avatar_url) {
    return <img src={person.avatar_url} alt="" className="h-11 w-11 rounded-full object-cover" />
  }
  return (
    <div className="flex h-11 w-11 items-center justify-center rounded-full bg-cream font-display text-neutral-400">
      {(person?.display_name?.[0] ?? '?').toUpperCase()}
    </div>
  )
}

/**
 * The /meetups hub: waiting requests (both directions), upcoming
 * plans and past meetups. A decline and an expiry are rendered
 * identically on the requester's side, on purpose.
 */
export default function MeetupsHubPage() {
  const [data, setData] = useState<HubData | null>(null)
  const [tab, setTab] = useState<'requests' | 'upcoming' | 'past'>('requests')
  const [busyId, setBusyId] = useState<string | null>(null)
  const [reportFor, setReportFor] = useState<{
    otherId: string
    meetupId: string | null
  } | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/meetups/hub')
      if (res.ok) setData((await res.json()) as HubData)
    } catch {
      /* the loader stays until a load lands */
    }
  }, [])

  useEffect(() => {
    void load()
    const t = setInterval(() => void load(), 30_000)
    return () => clearInterval(t)
  }, [load])

  const respond = async (requestId: string, accept: boolean) => {
    setBusyId(requestId)
    try {
      const res = await fetch('/api/meetups/respond', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId, accept }),
      })
      const j = (await res.json()) as { meetup?: MeetupRow; error?: string }
      if (!res.ok) {
        showToast(j.error ?? MEETUP_COPY.failed)
      } else if (accept && j.meetup) {
        showToast('Meetup confirmed. The plan is under Upcoming.')
        setTab('upcoming')
      }
      await load()
    } catch {
      showToast(MEETUP_COPY.failed)
    } finally {
      setBusyId(null)
    }
  }

  const block = async (otherId: string) => {
    setBusyId(otherId)
    try {
      const res = await fetch('/api/meetups/block', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: otherId }),
      })
      if (res.ok) showToast(MEETUP_COPY.blockedNote)
      await load()
    } catch {
      showToast(MEETUP_COPY.failed)
    } finally {
      setBusyId(null)
    }
  }

  const report = async (reason: string) => {
    if (!reportFor) return
    try {
      const res = await fetch('/api/reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider_id: reportFor.otherId,
          reason,
          ...(reportFor.meetupId ? { meetup_id: reportFor.meetupId } : {}),
        }),
      })
      if (res.ok) showToast(MEETUP_COPY.reportReceived)
      else showToast(MEETUP_COPY.failed)
    } catch {
      showToast(MEETUP_COPY.failed)
    } finally {
      setReportFor(null)
    }
  }

  if (!data) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <IntimaLoader size="lg" />
      </div>
    )
  }

  const requestCard = (item: RequestItem, incoming: boolean) => {
    const r = item.request
    const other = item.other
    return (
      <div key={r.id} className="card-luxe p-4">
        <div className="flex items-start gap-3">
          <Avatar person={other} />
          <div className="min-w-0 flex-1">
            <PersonLine person={other} />
            <p className="text-xs text-neutral-500">
              {other ? accountAgeBucket(other.created_at) : ''}
              {other ? ` · ${other.completed_meetups} completed meetup${other.completed_meetups === 1 ? '' : 's'}` : ''}
            </p>
            <p className="mt-1.5 flex items-start gap-1 text-sm text-charcoal">
              <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
              <span>
                {item.venue ? venueLine(item.venue.name, item.venue.area) : 'Public place'}
                <span className="block text-[13px] text-neutral-500">
                  {timeLine(r.starts_at, r.duration_minutes)}
                </span>
              </span>
            </p>
            {r.intro && (
              <p className="mt-2 rounded-xl bg-cream/70 px-3 py-2 text-sm text-neutral-600">
                {r.intro}
              </p>
            )}
            {!incoming && (
              <p className="mt-2 text-[13px] font-medium text-neutral-500">
                {item.displayStatus === 'pending'
                  ? MEETUP_COPY.pending
                  : item.displayStatus === 'accepted'
                    ? MEETUP_COPY.confirmed
                    : MEETUP_COPY.noResponse}
              </p>
            )}
          </div>
        </div>
        {incoming && item.displayStatus === 'pending' && (
          <div className="mt-3">
            <div className="flex flex-wrap gap-1.5">
              <button
                onClick={() => void respond(r.id, true)}
                disabled={busyId === r.id}
                className="btn-luxe inline-flex min-h-[44px] items-center px-5 py-2 text-sm disabled:opacity-50"
              >
                {MEETUP_COPY.accept}
              </button>
              <button
                onClick={() => void respond(r.id, false)}
                disabled={busyId === r.id}
                className="inline-flex min-h-[44px] items-center rounded-full bg-white px-5 py-2 text-sm font-semibold text-charcoal ring-1 ring-black/[0.08] disabled:opacity-50"
              >
                {MEETUP_COPY.decline}
              </button>
              <button
                onClick={() => other && void block(other.id)}
                disabled={busyId === (other?.id ?? '')}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full bg-white px-4 py-2 text-sm font-semibold text-neutral-600 ring-1 ring-black/[0.08] disabled:opacity-50"
              >
                <Ban className="h-4 w-4" /> {MEETUP_COPY.block}
              </button>
              <button
                onClick={() =>
                  other && setReportFor({ otherId: other.id, meetupId: null })
                }
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full bg-white px-4 py-2 text-sm font-semibold text-neutral-600 ring-1 ring-black/[0.08]"
              >
                <Flag className="h-4 w-4" /> {MEETUP_COPY.report}
              </button>
            </div>
            <p className="mt-2 flex items-center gap-1 text-xs text-neutral-400">
              {MEETUP_COPY.declineExplainer}
              <HelpTip text={MEETUP_COPY.declineExplainer} />
            </p>
          </div>
        )}
      </div>
    )
  }

  const meetupCard = (item: MeetupItem) => {
    const m = item.meetup
    return (
      <div key={m.id} className="card-luxe p-4">
        <div className="flex items-start gap-3">
          <Avatar person={item.other} />
          <div className="min-w-0 flex-1">
            <PersonLine person={item.other} />
            <p className="mt-1 flex items-start gap-1 text-sm text-charcoal">
              <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
              <span>
                {item.venue ? venueLine(item.venue.name, item.venue.area) : 'Public place'}
                <span className="block text-[13px] text-neutral-500">
                  {timeLine(m.starts_at, Math.round((new Date(m.ends_at).getTime() - new Date(m.starts_at).getTime()) / 60000))}
                </span>
              </span>
            </p>
            <p className="mt-1 text-[13px] font-medium text-neutral-500">
              {m.status === 'cancelled'
                ? MEETUP_COPY.cancelledNote
                : m.status === 'completed'
                  ? 'Completed'
                  : MEETUP_COPY.confirmed}
            </p>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap gap-1.5">
          <Link
            href={`/meetups/${m.id}`}
            className="btn-luxe inline-flex min-h-[44px] items-center px-5 py-2 text-sm"
          >
            {MEETUP_COPY.viewPlan}
          </Link>
          {m.thread_id && m.status !== 'cancelled' && (
            <Link
              href={`/messages/${m.thread_id}`}
              className="inline-flex min-h-[44px] items-center rounded-full bg-white px-5 py-2 text-sm font-semibold text-charcoal ring-1 ring-black/[0.08]"
            >
              {MEETUP_COPY.openChat}
            </Link>
          )}
        </div>
      </div>
    )
  }

  const tabs = [
    ['requests', MEETUP_COPY.requestsTitle],
    ['upcoming', MEETUP_COPY.upcomingTitle],
    ['past', MEETUP_COPY.pastTitle],
  ] as const

  return (
    <div className="mx-auto w-full max-w-2xl px-4 py-6">
      <h1 className="font-display text-2xl font-semibold tracking-tight text-charcoal">
        {MEETUP_COPY.hubTitle}
      </h1>

      <div className="mt-4 flex gap-1.5">
        {tabs.map(([key, label]) => (
          <button
            key={key}
            onClick={() => setTab(key)}
            className={`rounded-full px-4 py-2 text-sm ring-1 transition-all active:scale-[0.97] ${
              tab === key
                ? 'bg-primary font-semibold text-white ring-primary'
                : 'bg-white text-neutral-600 ring-black/[0.06]'
            }`}
          >
            {label}
            {key === 'requests' && data.incoming.length > 0
              ? ` (${data.incoming.length})`
              : ''}
          </button>
        ))}
      </div>

      {tab === 'requests' && (
        <div className="mt-5 space-y-6">
          <section>
            <h2 className="text-sm font-semibold text-charcoal">{MEETUP_COPY.incomingTitle}</h2>
            <div className="mt-2 space-y-3">
              {data.incoming.length === 0 ? (
                <p className="text-sm text-neutral-500">{MEETUP_COPY.noIncoming}</p>
              ) : (
                data.incoming.map((item) => requestCard(item, true))
              )}
            </div>
          </section>
          <section>
            <h2 className="text-sm font-semibold text-charcoal">{MEETUP_COPY.outgoingTitle}</h2>
            <div className="mt-2 space-y-3">
              {data.outgoing.length === 0 ? (
                <p className="text-sm text-neutral-500">{MEETUP_COPY.noOutgoing}</p>
              ) : (
                data.outgoing.map((item) => requestCard(item, false))
              )}
            </div>
          </section>
        </div>
      )}

      {tab === 'upcoming' && (
        <div className="mt-5 space-y-3">
          {data.upcoming.length === 0 ? (
            <p className="text-sm text-neutral-500">{MEETUP_COPY.noUpcoming}</p>
          ) : (
            data.upcoming.map(meetupCard)
          )}
        </div>
      )}

      {tab === 'past' && (
        <div className="mt-5 space-y-3">
          {data.past.length === 0 ? (
            <p className="text-sm text-neutral-500">{MEETUP_COPY.noPast}</p>
          ) : (
            data.past.map(meetupCard)
          )}
        </div>
      )}

      {reportFor && (
        <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/50 sm:items-center">
          <div className="w-full max-w-md rounded-t-3xl bg-[#FDF9F6] p-5 pb-8 shadow-xl sm:rounded-3xl">
            <h3 className="font-display text-lg font-semibold text-charcoal">
              {MEETUP_COPY.report}
            </h3>
            <p className="mt-1 text-sm text-neutral-500">
              What happened? Our team will review it. The other person is not told it was you.
            </p>
            <div className="mt-4 flex flex-col gap-1.5">
              {REPORT_REASONS.map((reason) => (
                <button
                  key={reason}
                  onClick={() => void report(reason)}
                  className="rounded-xl bg-white px-4 py-3 text-left text-sm font-medium text-charcoal ring-1 ring-black/[0.06] transition-all active:scale-[0.99]"
                >
                  {reason}
                </button>
              ))}
              <button
                onClick={() => setReportFor(null)}
                className="mt-1 rounded-xl px-4 py-3 text-sm font-semibold text-neutral-500"
              >
                Never mind
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
