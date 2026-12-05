'use client'

import { useCallback, useEffect, useState } from 'react'
import { CheckCircle2, Phone, Share2, ShieldAlert } from '@/lib/icons'
import { HelpTip } from '@/components/ui/Tooltip'
import { showToast } from '@/lib/toast'
import { MEETUP_COPY } from '@/lib/meetups/copy'

interface SafetyState {
  meetupStatus: string
  emergencyNumber: string
  mine: {
    arrivedAt: string | null
    safeConfirmedAt: string | null
    extendedUntil: string | null
    extensionsUsed: number
  } | null
  theirs: { arrivedAt: string | null; safeConfirmedAt: string | null } | null
  canCheckIn: boolean
  canConfirmSafe: boolean
  canExtend: boolean
  canGiveFeedback: boolean
  contacts: { id: string; name: string; channel: string }[]
  myFeedback: { outcome: string } | null
}

const FEEDBACK_OUTCOMES = ['met_safe', 'did_not_meet', 'felt_unsafe', 'behaved_badly']

function StateChip({ done, doneLabel, waitingLabel }: { done: boolean; doneLabel: string; waitingLabel: string }) {
  return (
    <span
      className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${
        done ? 'bg-emerald-50 text-emerald-700' : 'bg-neutral-100 text-neutral-500'
      }`}
    >
      {done ? doneLabel : waitingLabel}
    </span>
  )
}

/**
 * The plan screen safety card (Phase 3): check-in and safe
 * states for both people, the extension action, sharing the
 * plan with a confirmed trusted contact, the Get help now
 * panic action with its confirm sheet, and the private
 * feedback card once the meetup is over. It reads everything
 * from /api/meetups/safety-state; the server and the database
 * functions own every rule.
 */
export function SafetyCard({ meetupId }: { meetupId: string }) {
  const [state, setState] = useState<SafetyState | null>(null)
  const [busy, setBusy] = useState(false)
  const [showPanic, setShowPanic] = useState(false)
  const [panicDone, setPanicDone] = useState<string | null>(null)
  const [shareContact, setShareContact] = useState<string>('')
  const [outcome, setOutcome] = useState<string>('')
  const [note, setNote] = useState('')

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/meetups/safety-state?meetupId=${encodeURIComponent(meetupId)}`)
      if (!res.ok) return
      setState((await res.json()) as SafetyState)
    } catch {
      /* the card simply does not render without its data */
    }
  }, [meetupId])

  useEffect(() => {
    void load()
  }, [load])

  if (!state) return null
  const cancelled = state.meetupStatus === 'cancelled'
  const number = state.emergencyNumber || '112'

  const post = async (url: string, payload: Record<string, unknown>) => {
    setBusy(true)
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const j = (await res.json()) as { error?: string; message?: string; emergencyNumber?: string }
      if (!res.ok) {
        showToast(j.error ?? MEETUP_COPY.failed)
        return null
      }
      if (j.message) showToast(j.message)
      await load()
      return j
    } catch {
      showToast(MEETUP_COPY.failed)
      return null
    } finally {
      setBusy(false)
    }
  }

  const sendPanic = async () => {
    const j = await post('/api/meetups/panic', { meetupId })
    if (j) {
      setPanicDone(
        (j.message as string) ?? MEETUP_COPY.panicSent.replace('{number}', number)
      )
      setShowPanic(false)
    }
  }

  return (
    <>
      {!cancelled && (
        <div className="card-luxe mt-4 p-5">
          <div className="flex items-center gap-2">
            <h2 className="font-display text-base font-semibold text-charcoal">
              {MEETUP_COPY.safetyTitle}
            </h2>
            <HelpTip text={MEETUP_COPY.safetyExplainer} />
          </div>

          <div className="mt-3 space-y-2 text-sm">
            <p className="flex items-center justify-between gap-2">
              <span className="text-neutral-600">{MEETUP_COPY.youLabel}</span>
              <span className="flex gap-1.5">
                <StateChip
                  done={!!state.mine?.arrivedAt}
                  doneLabel={MEETUP_COPY.arrivedState}
                  waitingLabel={MEETUP_COPY.notArrivedState}
                />
                <StateChip
                  done={!!state.mine?.safeConfirmedAt}
                  doneLabel={MEETUP_COPY.safeState}
                  waitingLabel={MEETUP_COPY.notSafeState}
                />
              </span>
            </p>
            <p className="flex items-center justify-between gap-2">
              <span className="text-neutral-600">The other person</span>
              <span className="flex gap-1.5">
                <StateChip
                  done={!!state.theirs?.arrivedAt}
                  doneLabel={MEETUP_COPY.arrivedState}
                  waitingLabel={MEETUP_COPY.theyWaiting}
                />
                <StateChip
                  done={!!state.theirs?.safeConfirmedAt}
                  doneLabel={MEETUP_COPY.safeState}
                  waitingLabel={MEETUP_COPY.notSafeState}
                />
              </span>
            </p>
            {state.mine?.extendedUntil && (
              <p className="text-[13px] text-neutral-500">
                {MEETUP_COPY.extendedNote.replace(
                  '{time}',
                  new Date(state.mine.extendedUntil).toLocaleTimeString('en-NG', {
                    hour: 'numeric',
                    minute: '2-digit',
                    hour12: true,
                    timeZone: 'Africa/Lagos',
                  })
                )}
              </p>
            )}
          </div>

          <div className="mt-4 flex flex-wrap gap-1.5">
            {state.canCheckIn && (
              <button
                disabled={busy}
                onClick={() => void post('/api/meetups/checkin', { meetupId, action: 'arrive' })}
                className="btn-luxe inline-flex min-h-[44px] items-center gap-1.5 px-5 py-2 text-sm disabled:opacity-50"
              >
                <CheckCircle2 className="h-4 w-4" /> {MEETUP_COPY.arrivedAction}
              </button>
            )}
            {state.canConfirmSafe && (
              <button
                disabled={busy}
                onClick={() => void post('/api/meetups/checkin', { meetupId, action: 'safe' })}
                className="btn-luxe inline-flex min-h-[44px] items-center gap-1.5 px-5 py-2 text-sm disabled:opacity-50"
              >
                <CheckCircle2 className="h-4 w-4" /> {MEETUP_COPY.safeAction}
              </button>
            )}
            {state.canExtend && (
              <>
                <button
                  disabled={busy}
                  onClick={() =>
                    void post('/api/meetups/checkin', { meetupId, action: 'extend', minutes: 30 })
                  }
                  className="inline-flex min-h-[44px] items-center rounded-full bg-white px-4 py-2 text-sm font-semibold text-charcoal ring-1 ring-black/[0.08] disabled:opacity-50"
                >
                  {MEETUP_COPY.extendAction}: 30 min
                </button>
                <button
                  disabled={busy}
                  onClick={() =>
                    void post('/api/meetups/checkin', { meetupId, action: 'extend', minutes: 60 })
                  }
                  className="inline-flex min-h-[44px] items-center rounded-full bg-white px-4 py-2 text-sm font-semibold text-charcoal ring-1 ring-black/[0.08] disabled:opacity-50"
                >
                  {MEETUP_COPY.extendAction}: 60 min
                </button>
              </>
            )}
          </div>
          {state.mine && state.mine.extensionsUsed >= 2 && !state.mine.safeConfirmedAt && (
            <p className="mt-2 text-[13px] text-neutral-500">{MEETUP_COPY.extendLimit}</p>
          )}

          <div className="mt-5 border-t border-black/[0.06] pt-4">
            <p className="flex items-center gap-1.5 text-sm font-semibold text-charcoal">
              {MEETUP_COPY.shareAction}
              <HelpTip text={MEETUP_COPY.shareExplainer} />
            </p>
            {state.contacts.length === 0 ? (
              <p className="mt-1.5 text-[13px] leading-relaxed text-neutral-500">
                {MEETUP_COPY.shareNoContacts}
              </p>
            ) : (
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                <select
                  value={shareContact}
                  onChange={(e) => setShareContact(e.target.value)}
                  className="min-h-[44px] rounded-full bg-white px-4 py-2 text-sm text-charcoal ring-1 ring-black/[0.08]"
                >
                  <option value="">Pick a contact</option>
                  {state.contacts.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <button
                  disabled={busy || !shareContact}
                  onClick={() =>
                    void post('/api/meetups/share', { meetupId, contactId: shareContact })
                  }
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full bg-white px-4 py-2 text-sm font-semibold text-charcoal ring-1 ring-black/[0.08] disabled:opacity-50"
                >
                  <Share2 className="h-4 w-4" /> {MEETUP_COPY.shareAction}
                </button>
              </div>
            )}
          </div>

          <div className="mt-5 border-t border-black/[0.06] pt-4">
            {panicDone ? (
              <p className="flex items-start gap-2 rounded-xl bg-red-50 px-3 py-2.5 text-[13px] font-medium leading-relaxed text-red-700">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" /> {panicDone}
              </p>
            ) : (
              <>
                <button
                  disabled={busy}
                  onClick={() => setShowPanic(true)}
                  className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-full bg-red-600 px-5 py-3 text-[15px] font-semibold text-white disabled:opacity-50"
                >
                  <ShieldAlert className="h-5 w-5" /> {MEETUP_COPY.panicAction}
                </button>
                <p className="mt-2 text-center text-[13px] text-neutral-500">
                  {MEETUP_COPY.panicExplainer}
                </p>
              </>
            )}
          </div>
        </div>
      )}

      {state.canGiveFeedback && (
        <div className="card-luxe mt-4 p-5">
          <div className="flex items-center gap-2">
            <h2 className="font-display text-base font-semibold text-charcoal">
              {MEETUP_COPY.feedbackTitle}
            </h2>
            <HelpTip text={MEETUP_COPY.feedbackExplainer} />
          </div>
          {state.myFeedback ? (
            <p className="mt-2 text-sm text-neutral-600">
              {MEETUP_COPY.feedbackDone} ({MEETUP_COPY.feedbackOutcomes[state.myFeedback.outcome]})
            </p>
          ) : (
            <>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {FEEDBACK_OUTCOMES.map((o) => (
                  <button
                    key={o}
                    onClick={() => setOutcome(o)}
                    className={`min-h-[40px] rounded-full px-4 py-2 text-[13px] font-semibold ${
                      outcome === o
                        ? 'bg-primary text-white'
                        : 'bg-white text-charcoal ring-1 ring-black/[0.08]'
                    }`}
                  >
                    {MEETUP_COPY.feedbackOutcomes[o]}
                  </button>
                ))}
              </div>
              <textarea
                value={note}
                onChange={(e) => setNote(e.target.value.slice(0, 300))}
                placeholder={MEETUP_COPY.feedbackNotePlaceholder}
                rows={3}
                className="mt-3 w-full rounded-xl bg-white px-4 py-3 text-sm text-charcoal ring-1 ring-black/[0.08] outline-none placeholder:text-neutral-400 focus:ring-primary/40"
              />
              <button
                disabled={busy || !outcome}
                onClick={() =>
                  void post('/api/meetups/feedback', { meetupId, outcome, note: note.trim() || undefined })
                }
                className="btn-luxe mt-3 inline-flex min-h-[44px] items-center px-6 py-2.5 text-sm disabled:opacity-50"
              >
                {MEETUP_COPY.feedbackSend}
              </button>
            </>
          )}
        </div>
      )}

      {showPanic && (
        <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/50 sm:items-center">
          <div className="w-full max-w-md rounded-t-3xl bg-[#FDF9F6] p-5 pb-8 shadow-xl sm:rounded-3xl">
            <h3 className="font-display text-lg font-semibold text-charcoal">
              {MEETUP_COPY.panicTitle}
            </h3>
            <p className="mt-1 text-sm text-neutral-600">
              {MEETUP_COPY.panicCallFirst.replace('{number}', number)}
            </p>
            <a
              href={`tel:${number}`}
              className="mt-4 flex min-h-[48px] w-full items-center justify-center gap-2 rounded-full bg-red-600 px-5 py-3 text-[15px] font-semibold text-white"
            >
              <Phone className="h-5 w-5" /> {MEETUP_COPY.panicCall.replace('{number}', number)}
            </a>
            <button
              disabled={busy}
              onClick={() => void sendPanic()}
              className="btn-luxe mt-2.5 flex min-h-[48px] w-full items-center justify-center px-5 py-3 text-[15px] disabled:opacity-50"
            >
              {MEETUP_COPY.panicSend}
            </button>
            <button
              onClick={() => setShowPanic(false)}
              className="mt-1 w-full rounded-xl px-4 py-3 text-sm font-semibold text-neutral-500"
            >
              Not now
            </button>
          </div>
        </div>
      )}
    </>
  )
}
