'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { HelpTip } from '@/components/ui/Tooltip'
import { showToast } from '@/lib/toast'
import { MEETUP_COPY } from '@/lib/meetups/copy'
import type { MeetupSettingsRow } from '@/lib/meetups/server'

interface SettingsPayload {
  settings: MeetupSettingsRow
  launched: boolean
  vetted: boolean
}

/**
 * The profile Meetups card: a member's own consent settings.
 * Off by default; only a Verified member can switch it on (the
 * switch sends an unverified member to Get verified, and the
 * server refuses as well). The card stays reachable from the
 * profile while meetups_launched is false so the whole flow can
 * be set up and tested before launch; it says plainly that
 * meetups are not launched yet.
 */
export function MeetupsCard() {
  const router = useRouter()
  const [payload, setPayload] = useState<SettingsPayload | null>(null)
  const [draft, setDraft] = useState<MeetupSettingsRow | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    ;(async () => {
      try {
        const res = await fetch('/api/meetups/settings')
        if (!res.ok) return
        const j = (await res.json()) as SettingsPayload
        if (live) {
          setPayload(j)
          setDraft(j.settings)
        }
      } catch {
        /* the card simply does not render without its data */
      }
    })()
    return () => {
      live = false
    }
  }, [])

  if (!payload || !draft) return null

  const pausedActive =
    draft.paused_until !== null && new Date(draft.paused_until).getTime() > Date.now()

  const save = async (next: MeetupSettingsRow, extra?: Record<string, unknown>) => {
    setSaving(true)
    setError(null)
    try {
      const res = await fetch('/api/meetups/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled: next.enabled,
          who: next.who,
          min_account_days: next.min_account_days,
          min_completed_meetups: next.min_completed_meetups,
          max_pending: next.max_pending,
          paused_until: next.paused_until,
          ...extra,
        }),
      })
      const j = (await res.json()) as {
        settings?: MeetupSettingsRow
        message?: string
        error?: string
      }
      if (!res.ok || !j.settings) {
        setError(j.error ?? MEETUP_COPY.saveFailed)
        return false
      }
      setDraft(j.settings)
      setPayload((p) => (p ? { ...p, settings: j.settings as MeetupSettingsRow } : p))
      showToast(j.message ?? MEETUP_COPY.saved)
      return true
    } catch {
      setError(MEETUP_COPY.saveFailed)
      return false
    } finally {
      setSaving(false)
    }
  }

  const toggle = async () => {
    if (!draft.enabled && !payload.vetted) {
      router.push('/verification')
      return
    }
    const next = { ...draft, enabled: !draft.enabled }
    setDraft(next)
    await save(next)
  }

  const numberField = (
    label: string,
    key: 'min_account_days' | 'min_completed_meetups' | 'max_pending',
    min: number,
    max: number
  ) => (
    <label className="block">
      <span className="text-[13px] font-medium text-neutral-600">{label}</span>
      <input
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        value={draft[key]}
        onChange={(e) => {
          const n = Math.max(min, Math.min(max, Math.floor(Number(e.target.value) || 0)))
          setDraft({ ...draft, [key]: n })
        }}
        className="mt-1 w-full rounded-xl bg-white px-3 py-2.5 text-sm text-charcoal ring-1 ring-black/[0.08] focus:outline-none focus:ring-primary"
      />
    </label>
  )

  return (
    <div className="card-luxe p-6">
      <div className="flex items-center gap-2">
        <h2 className="font-display text-lg font-semibold tracking-tight text-charcoal">
          {MEETUP_COPY.settingsTitle}
        </h2>
        <HelpTip text={MEETUP_COPY.settingsExplainer} />
      </div>
      <p className="mt-1 text-sm text-neutral-500">{MEETUP_COPY.settingsExplainer}</p>
      {!payload.launched && (
        <p className="mt-2 rounded-xl bg-cream px-3 py-2.5 text-[13px] text-neutral-600">
          {MEETUP_COPY.notLaunchedNote}
        </p>
      )}

      <div className="mt-4 flex items-center justify-between gap-3">
        <span className="text-sm font-semibold text-charcoal">
          {MEETUP_COPY.switchLabel}
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={draft.enabled}
          aria-label={MEETUP_COPY.switchLabel}
          onClick={toggle}
          disabled={saving}
          className={`relative h-8 w-14 shrink-0 rounded-full transition-colors ${
            draft.enabled ? 'bg-primary' : 'bg-neutral-300'
          }`}
        >
          <span
            className={`absolute top-1 h-6 w-6 rounded-full bg-white shadow transition-all ${
              draft.enabled ? 'left-7' : 'left-1'
            }`}
          />
        </button>
      </div>
      {!payload.vetted && (
        <p className="mt-2 text-[13px] text-neutral-500">
          {MEETUP_COPY.turnOnNeedsVerified}
        </p>
      )}

      {draft.enabled && (
        <div className="mt-5 space-y-4">
          <div>
            <p className="text-[13px] font-medium text-neutral-600">
              {MEETUP_COPY.whoLabel}
            </p>
            <div className="mt-1.5 flex flex-col gap-1.5">
              {(
                [
                  ['vetted', MEETUP_COPY.whoVetted],
                  ['vetted_with_history', MEETUP_COPY.whoHistory],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setDraft({ ...draft, who: value })}
                  className={`rounded-xl px-3 py-2.5 text-left text-sm ring-1 transition-all active:scale-[0.99] ${
                    draft.who === value
                      ? 'bg-primary/10 font-semibold text-charcoal ring-primary'
                      : 'bg-white text-neutral-600 ring-black/[0.06]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2">
            {numberField(MEETUP_COPY.minAccountDaysLabel, 'min_account_days', 0, 365)}
            {numberField(MEETUP_COPY.minCompletedLabel, 'min_completed_meetups', 0, 20)}
            {numberField(MEETUP_COPY.maxPendingLabel, 'max_pending', 1, 10)}
          </div>

          <div>
            <p className="text-[13px] font-medium text-neutral-600">
              {MEETUP_COPY.pauseLabel}
            </p>
            {pausedActive ? (
              <div className="mt-1.5 flex items-center gap-2">
                <p className="text-sm text-neutral-600">
                  {MEETUP_COPY.pausedUntil.replace(
                    '{date}',
                    new Date(draft.paused_until as string).toLocaleDateString('en-NG', {
                      day: 'numeric',
                      month: 'long',
                      year: 'numeric',
                    })
                  )}
                </p>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => {
                    const next = { ...draft, paused_until: null }
                    setDraft(next)
                    void save(next, { paused_until: null })
                  }}
                  className="rounded-full bg-white px-3 py-1.5 text-[13px] font-semibold text-primary ring-1 ring-black/[0.08]"
                >
                  {MEETUP_COPY.pauseClear}
                </button>
              </div>
            ) : (
              <div className="mt-1.5 flex gap-1.5">
                {([7, 30] as const).map((days) => (
                  <button
                    key={days}
                    type="button"
                    disabled={saving}
                    onClick={() => {
                      const until = new Date(
                        Date.now() + days * 24 * 3600 * 1000
                      ).toISOString()
                      const next = { ...draft, paused_until: until }
                      setDraft(next)
                      void save(next, { pause_days: days })
                    }}
                    className="rounded-full bg-white px-3 py-2 text-[13px] font-semibold text-charcoal ring-1 ring-black/[0.08] transition-all active:scale-[0.97]"
                  >
                    {days === 7 ? MEETUP_COPY.pause7 : MEETUP_COPY.pause30}
                  </button>
                ))}
              </div>
            )}
          </div>

          {error && (
            <p className="rounded-xl bg-red-50 px-3 py-2.5 text-sm text-red-700">{error}</p>
          )}

          <button
            type="button"
            disabled={saving}
            onClick={() => void save(draft)}
            className="btn-luxe inline-flex min-h-[44px] items-center justify-center px-6 py-2.5 text-sm disabled:opacity-50"
          >
            {saving ? 'Saving…' : 'Save settings'}
          </button>
        </div>
      )}
      {error && !draft.enabled && (
        <p className="mt-3 rounded-xl bg-red-50 px-3 py-2.5 text-sm text-red-700">{error}</p>
      )}
    </div>
  )
}
