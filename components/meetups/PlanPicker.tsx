'use client'

import { useEffect, useMemo, useState } from 'react'
import { MapPin } from '@/lib/icons'
import { MEETUP_COPY, venueLine } from '@/lib/meetups/copy'
import {
  MEETUP_DURATIONS,
  durationLabel,
  meetupDayOptions,
  meetupSlotOptions,
} from '@/lib/meetups/time'
import type { SafeVenueRow } from '@/lib/meetups/server'

export interface PlanChoice {
  venueId: string
  startsAt: string
  durationMinutes: number
}

/**
 * The shared plan picker: a curated venue, a day, a start time
 * inside the meetup window, and a duration. Used by the request
 * sheet and by the plan screen's change sheet, so both offer
 * exactly the plans the database will accept. Venues load from
 * /api/meetups/venues; until an admin enters real venues the
 * list is empty and the sheet says so plainly.
 */
export function PlanPicker({
  onChange,
}: {
  onChange: (choice: PlanChoice | null) => void
}) {
  const [venues, setVenues] = useState<SafeVenueRow[] | null>(null)
  const [venueId, setVenueId] = useState<string | null>(null)
  const [dayKey, setDayKey] = useState<string | null>(null)
  const [duration, setDuration] = useState<number>(60)
  const [slotIso, setSlotIso] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    ;(async () => {
      try {
        const res = await fetch('/api/meetups/venues')
        const j = (await res.json()) as { venues?: SafeVenueRow[] }
        if (live) setVenues(j.venues ?? [])
      } catch {
        if (live) setVenues([])
      }
    })()
    return () => {
      live = false
    }
  }, [])

  const days = useMemo(() => meetupDayOptions(14), [])
  const slots = useMemo(
    () => (dayKey ? meetupSlotOptions(dayKey, duration) : []),
    [dayKey, duration]
  )

  useEffect(() => {
    if (venueId && slotIso) {
      onChange({ venueId, startsAt: slotIso, durationMinutes: duration })
    } else {
      onChange(null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [venueId, slotIso, duration])

  const cities = useMemo(() => {
    const map = new Map<string, SafeVenueRow[]>()
    for (const v of venues ?? []) {
      const list = map.get(v.city) ?? []
      list.push(v)
      map.set(v.city, list)
    }
    return [...map.entries()]
  }, [venues])

  return (
    <div className="space-y-5">
      <div>
        <p className="text-sm font-semibold text-charcoal">{MEETUP_COPY.venueLabel}</p>
        {venues === null ? (
          <p className="mt-2 text-sm text-neutral-500">Loading places…</p>
        ) : venues.length === 0 ? (
          <p className="mt-2 rounded-xl bg-cream px-3 py-2.5 text-sm text-neutral-600">
            {MEETUP_COPY.noVenues}
          </p>
        ) : (
          <div className="mt-2 space-y-3">
            {cities.map(([city, list]) => (
              <div key={city}>
                <p className="text-xs font-semibold uppercase tracking-wide text-neutral-400">
                  {city}
                </p>
                <div className="mt-1.5 space-y-1.5">
                  {list.map((v) => (
                    <button
                      key={v.id}
                      type="button"
                      onClick={() => setVenueId(v.id)}
                      className={`flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-left text-sm ring-1 transition-all active:scale-[0.99] ${
                        venueId === v.id
                          ? 'bg-primary/10 font-semibold text-charcoal ring-primary'
                          : 'bg-white text-neutral-600 ring-black/[0.06]'
                      }`}
                    >
                      <MapPin className="h-4 w-4 shrink-0 text-primary" />
                      <span className="min-w-0">
                        <span className="block truncate">{venueLine(v.name, v.area)}</span>
                        <span className="block truncate text-xs text-neutral-400">
                          {v.address}
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div>
        <p className="text-sm font-semibold text-charcoal">{MEETUP_COPY.dayLabel}</p>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {days.map((d) => (
            <button
              key={d.key}
              type="button"
              onClick={() => {
                setDayKey(d.key)
                setSlotIso(null)
              }}
              className={`rounded-full px-3 py-2 text-[13px] ring-1 transition-all active:scale-[0.97] ${
                dayKey === d.key
                  ? 'bg-primary font-semibold text-white ring-primary'
                  : 'bg-white text-neutral-600 ring-black/[0.06]'
              }`}
            >
              {d.isToday ? `Today, ${d.label}` : d.label}
            </button>
          ))}
        </div>
      </div>

      <div>
        <p className="text-sm font-semibold text-charcoal">{MEETUP_COPY.durationLabel}</p>
        <div className="mt-2 flex gap-1.5">
          {MEETUP_DURATIONS.map((mins) => (
            <button
              key={mins}
              type="button"
              onClick={() => {
                setDuration(mins)
                setSlotIso(null)
              }}
              className={`rounded-full px-3.5 py-2 text-[13px] ring-1 transition-all active:scale-[0.97] ${
                duration === mins
                  ? 'bg-primary font-semibold text-white ring-primary'
                  : 'bg-white text-neutral-600 ring-black/[0.06]'
              }`}
            >
              {durationLabel(mins)}
            </button>
          ))}
        </div>
      </div>

      <div>
        <p className="text-sm font-semibold text-charcoal">{MEETUP_COPY.timeLabel}</p>
        {!dayKey ? (
          <p className="mt-2 text-sm text-neutral-500">Pick a day first.</p>
        ) : slots.length === 0 ? (
          <p className="mt-2 text-sm text-neutral-500">
            No start times left on this day inside the meetup window. Pick another day.
          </p>
        ) : (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {slots.map((s) => (
              <button
                key={s.iso}
                type="button"
                onClick={() => setSlotIso(s.iso)}
                className={`rounded-full px-3 py-2 text-[13px] ring-1 transition-all active:scale-[0.97] ${
                  slotIso === s.iso
                    ? 'bg-primary font-semibold text-white ring-primary'
                    : 'bg-white text-neutral-600 ring-black/[0.06]'
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
