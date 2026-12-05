'use client'

import { useCallback, useEffect, useState } from 'react'
import { isAdmin } from '@/lib/admin/isAdmin'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card'
import { Button } from '@/components/ui/Button'
import { ShieldAlert, CheckCircle2, Loader2 } from '@/lib/icons'

interface Incident {
  id: string
  kind: string
  severity: 'high' | 'normal'
  meetup_id: string | null
  subject_id: string | null
  reporter_id: string | null
  details: string | null
  status: 'open' | 'acknowledged' | 'resolved'
  resolution: string | null
  created_at: string
  acknowledged_at: string | null
  resolved_at: string | null
}

interface AdminMeetup {
  id: string
  person_a: string
  person_b: string
  venue_id: string
  starts_at: string
  ends_at: string
  status: string
}

interface MeetupReport {
  id: string
  reporter_id: string
  reported_provider_id: string
  reason: string
  details: string | null
  status: string
  meetup_id: string | null
  created_at: string
}

interface SuspendedPerson {
  id: string
  display_name: string | null
  meetup_suspended_until: string
}

interface QueueData {
  incidents: Incident[]
  meetups: AdminMeetup[]
  reports: MeetupReport[]
  suspended: SuspendedPerson[]
  names: Record<string, string>
  venues: Record<string, string>
  slaMinutes: number
}

function ageLabel(iso: string): string {
  const mins = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60000))
  if (mins < 60) return `${mins}m old`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h ${mins % 60}m old`
  return `${Math.floor(hours / 24)}d ${hours % 24}h old`
}

function whenLabel(iso: string): string {
  return new Date(iso).toLocaleString('en-NG', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Africa/Lagos',
  })
}

/**
 * The meetup safety queue (Phase 3): open incidents first
 * (high severity, then oldest), with SLA badges against
 * safety_sla_minutes; today's and upcoming meetups; the
 * meetup-linked reports from the hub; and the people whose
 * meetups are paused, with lift controls. Acknowledge,
 * resolve and suspension actions go through
 * /api/admin/meetups, which writes admin_audit_logs for every
 * action.
 */
export default function AdminMeetupsPage() {
  const [authorized, setAuthorized] = useState<boolean | null>(null)
  const [data, setData] = useState<QueueData | null>(null)
  const [acting, setActing] = useState<string | null>(null)
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [notice, setNotice] = useState('')

  const load = useCallback(async () => {
    const res = await fetch('/api/admin/meetups')
    if (!res.ok) return
    setData((await res.json()) as QueueData)
  }, [])

  useEffect(() => {
    let live = true
    ;(async () => {
      const ok = await isAdmin()
      if (!live) return
      setAuthorized(ok)
      if (ok) await load()
    })()
    return () => {
      live = false
    }
  }, [load])

  const act = async (payload: Record<string, unknown>, key: string, okMessage: string) => {
    setActing(key)
    setNotice('')
    try {
      const res = await fetch('/api/admin/meetups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const j = (await res.json()) as { error?: string }
      if (!res.ok) {
        setNotice(j.error ?? 'That action did not work. Try again.')
        return
      }
      setNotice(okMessage)
      await load()
    } catch {
      setNotice('That action did not work. Try again.')
    } finally {
      setActing(null)
    }
  }

  if (authorized === null) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-neutral-400" />
      </div>
    )
  }
  if (!authorized) {
    return <p className="p-6 text-sm text-neutral-500">Admin access required.</p>
  }

  const name = (id: string | null) => (id ? (data?.names[id] ?? 'Member') : 'No one')
  const openIncidents = data?.incidents.filter((i) => i.status !== 'resolved') ?? []
  const resolvedIncidents = data?.incidents.filter((i) => i.status === 'resolved') ?? []

  const slaBadge = (i: Incident) => {
    if (i.status === 'resolved') return null
    const ageMins = Math.floor((Date.now() - new Date(i.created_at).getTime()) / 60000)
    const over = i.severity === 'high' && ageMins > (data?.slaMinutes ?? 10)
    return (
      <span
        className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${
          over ? 'bg-red-100 text-red-700' : 'bg-neutral-100 text-neutral-600'
        }`}
      >
        {over ? `Past the ${data?.slaMinutes ?? 10} min response time` : ageLabel(i.created_at)}
      </span>
    )
  }

  const incidentCard = (i: Incident) => (
    <div key={i.id} className="rounded-xl bg-white p-4 ring-1 ring-black/[0.06]">
      <div className="flex flex-wrap items-center gap-2">
        <span
          className={`rounded-full px-2.5 py-1 text-[11px] font-bold uppercase tracking-wide ${
            i.severity === 'high' ? 'bg-red-600 text-white' : 'bg-amber-100 text-amber-800'
          }`}
        >
          {i.severity}
        </span>
        <span className="text-sm font-semibold text-charcoal">
          {i.kind.replace(/_/g, ' ')}
        </span>
        <span className="rounded-full bg-neutral-100 px-2.5 py-1 text-[11px] font-semibold text-neutral-600">
          {i.status}
        </span>
        {slaBadge(i)}
        <span className="text-[12px] text-neutral-400">{whenLabel(i.created_at)}</span>
      </div>
      <p className="mt-2 text-sm text-neutral-600">
        About: <span className="font-medium text-charcoal">{name(i.subject_id)}</span>
        {i.reporter_id && (
          <>
            {' · '}Reported by:{' '}
            <span className="font-medium text-charcoal">{name(i.reporter_id)}</span>
          </>
        )}
        {i.meetup_id && <> {' · '}Meetup {i.meetup_id.slice(0, 8)}</>}
      </p>
      {i.details && <p className="mt-1 text-sm leading-relaxed text-neutral-600">{i.details}</p>}
      {i.status === 'resolved' && i.resolution && (
        <p className="mt-1 flex items-start gap-1.5 text-sm text-emerald-700">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" /> {i.resolution}
        </p>
      )}
      {i.status !== 'resolved' && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {i.status === 'open' && (
            <Button
              disabled={acting === i.id}
              onClick={() =>
                void act({ action: 'acknowledge', incidentId: i.id }, i.id, 'Incident acknowledged.')
              }
            >
              Acknowledge
            </Button>
          )}
          <input
            value={notes[i.id] ?? ''}
            onChange={(e) => setNotes((prev) => ({ ...prev, [i.id]: e.target.value }))}
            placeholder="Resolution note (needed to resolve)"
            className="min-w-[220px] flex-1 rounded-lg bg-neutral-50 px-3 py-2 text-sm ring-1 ring-black/[0.08] outline-none"
          />
          <Button
            disabled={acting === i.id || !(notes[i.id] ?? '').trim()}
            onClick={() =>
              void act(
                { action: 'resolve', incidentId: i.id, resolution: (notes[i.id] ?? '').trim() },
                i.id,
                'Incident resolved.'
              )
            }
          >
            Resolve
          </Button>
          {i.subject_id && (
            <Button
              disabled={acting === `s-${i.id}`}
              onClick={() =>
                void act(
                  { action: 'suspend', userId: i.subject_id, days: 14 },
                  `s-${i.id}`,
                  'Meetups paused for 14 days.'
                )
              }
            >
              Pause their meetups (14 days)
            </Button>
          )}
        </div>
      )}
    </div>
  )

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6 p-4 sm:p-6">
      <div className="flex items-center gap-2">
        <ShieldAlert className="h-6 w-6 text-primary" />
        <h1 className="font-display text-2xl font-semibold tracking-tight text-charcoal">
          Meetup safety
        </h1>
      </div>
      {notice && (
        <p className="rounded-xl bg-primary/5 px-4 py-3 text-sm font-medium text-charcoal">{notice}</p>
      )}

      <Card>
        <CardHeader>
          <CardTitle>
            Incidents ({openIncidents.length} open)
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {!data ? (
            <Loader2 className="h-5 w-5 animate-spin text-neutral-400" />
          ) : openIncidents.length === 0 ? (
            <p className="text-sm text-neutral-500">No open incidents. The queue is clear.</p>
          ) : (
            openIncidents.map(incidentCard)
          )}
          {resolvedIncidents.length > 0 && (
            <>
              <p className="pt-2 text-[13px] font-semibold uppercase tracking-wide text-neutral-400">
                Resolved
              </p>
              {resolvedIncidents.slice(0, 10).map(incidentCard)}
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Meetups from today</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {!data ? (
            <Loader2 className="h-5 w-5 animate-spin text-neutral-400" />
          ) : data.meetups.length === 0 ? (
            <p className="text-sm text-neutral-500">No meetups today or coming up.</p>
          ) : (
            data.meetups.map((m) => (
              <div
                key={m.id}
                className="flex flex-wrap items-center gap-2 rounded-xl bg-white px-4 py-3 ring-1 ring-black/[0.06]"
              >
                <span className="text-sm font-medium text-charcoal">
                  {name(m.person_a)} and {name(m.person_b)}
                </span>
                <span className="text-[13px] text-neutral-500">
                  {data.venues[m.venue_id] ?? 'Public place'} · {whenLabel(m.starts_at)}
                </span>
                <span className="rounded-full bg-neutral-100 px-2.5 py-1 text-[11px] font-semibold text-neutral-600">
                  {m.status}
                </span>
              </div>
            ))
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>People paused from meetups</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {!data ? (
            <Loader2 className="h-5 w-5 animate-spin text-neutral-400" />
          ) : data.suspended.length === 0 ? (
            <p className="text-sm text-neutral-500">Nobody is paused right now.</p>
          ) : (
            data.suspended.map((p) => (
              <div
                key={p.id}
                className="flex flex-wrap items-center gap-2 rounded-xl bg-white px-4 py-3 ring-1 ring-black/[0.06]"
              >
                <span className="flex-1 text-sm font-medium text-charcoal">
                  {p.display_name ?? data.names[p.id] ?? 'Member'}
                  <span className="block text-[13px] font-normal text-neutral-500">
                    Paused until {whenLabel(p.meetup_suspended_until)}
                  </span>
                </span>
                <Button
                  disabled={acting === `lift-${p.id}`}
                  onClick={() =>
                    void act(
                      { action: 'lift_suspension', userId: p.id },
                      `lift-${p.id}`,
                      'Meetups restored for this person.'
                    )
                  }
                >
                  Lift the pause
                </Button>
              </div>
            ))
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Reports from meetups</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {!data ? (
            <Loader2 className="h-5 w-5 animate-spin text-neutral-400" />
          ) : data.reports.length === 0 ? (
            <p className="text-sm text-neutral-500">No meetup reports yet.</p>
          ) : (
            data.reports.map((r) => (
              <div key={r.id} className="rounded-xl bg-white px-4 py-3 ring-1 ring-black/[0.06]">
                <p className="text-sm text-charcoal">
                  <span className="font-medium">{name(r.reporter_id)}</span> reported{' '}
                  <span className="font-medium">{name(r.reported_provider_id)}</span>:{' '}
                  {r.reason}
                  <span className="ml-2 rounded-full bg-neutral-100 px-2.5 py-1 text-[11px] font-semibold text-neutral-600">
                    {r.status}
                  </span>
                </p>
                {r.details && (
                  <p className="mt-1 text-[13px] leading-relaxed text-neutral-500">{r.details}</p>
                )}
                <p className="mt-1 text-[12px] text-neutral-400">{whenLabel(r.created_at)}</p>
              </div>
            ))
          )}
        </CardContent>
      </Card>
    </div>
  )
}
