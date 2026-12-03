'use client'

import { useEffect, useState } from 'react'
import { Loader2, ShieldCheck, RefreshCw, CheckCircle2, XCircle, Play, X } from '@/lib/icons'

interface Flag {
  id: string
  user_id: string
  flag_type: string
  detail: { shared_with?: string; account_last4?: string }
  created_at: string
  userName: string
  sharedWithName: string | null
}

interface RecheckDue {
  id: string
  display_name: string | null
  username: string | null
  identity_recheck_due_at: string
  identity_recheck_reason: string | null
}

interface SafetyRecording {
  id: string
  hostName: string
  sessionTitle: string | null
  status: string
  sharedWithReplay: boolean
  createdAt: string
  expiresAt: string
  hold: boolean
  holdReason: string | null
  heldAt: string | null
}

const FLAG_LABELS: Record<string, string> = {
  shared_payout_account: 'Shares a payout bank account',
  shared_phone: 'Shares a phone number',
  shared_device: 'Shares a device',
  shared_ip: 'Shares an IP address',
}

const REASON_LABELS: Record<string, string> = {
  payout_change: 'Changed her payout bank details',
  photo_change: 'Changed her profile photo',
}

function companionName(p: { display_name: string | null; username: string | null }, id: string) {
  return p.display_name || (p.username ? `@${p.username}` : id.slice(0, 8))
}

/**
 * Admin: the safety review queue. Shared-account flags (several
 * companion accounts that look run by one person) wait here for a
 * human decision, alongside companions whose identity recheck is
 * due. Flags never punish anyone by themselves; reviewing one
 * only records that a person looked.
 */
export default function AdminSafetyPage() {
  const [flags, setFlags] = useState<Flag[]>([])
  const [recheckDue, setRecheckDue] = useState<RecheckDue[]>([])
  const [recordings, setRecordings] = useState<SafetyRecording[]>([])
  const [watching, setWatching] = useState<{ url: string; title: string } | null>(null)
  const [watchBusy, setWatchBusy] = useState<string | null>(null)
  const [holdBusy, setHoldBusy] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [acting, setActing] = useState<string | null>(null)
  const [rescanning, setRescanning] = useState(false)

  const load = async () => {
    setLoading(true)
    const res = await fetch('/api/admin/safety')
    const data = await res.json().catch(() => ({}))
    setFlags(data.flags ?? [])
    setRecheckDue(data.recheckDue ?? [])
    const recRes = await fetch('/api/admin/safety-recordings')
    const recData = await recRes.json().catch(() => ({}))
    setRecordings(recData.recordings ?? [])
    setLoading(false)
  }

  const watch = async (rec: SafetyRecording) => {
    setWatchBusy(rec.id)
    const res = await fetch('/api/admin/safety-recordings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: rec.id, action: 'play' }),
    })
    const data = await res.json().catch(() => ({}))
    setWatchBusy(null)
    if (res.ok && data.url) {
      setWatching({
        url: data.url,
        title: `${rec.hostName}${rec.sessionTitle ? ` · ${rec.sessionTitle}` : ''}`,
      })
    }
  }

  const toggleHold = async (rec: SafetyRecording) => {
    setHoldBusy(rec.id)
    const res = await fetch('/api/admin/safety-recordings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: rec.id, action: rec.hold ? 'release' : 'hold' }),
    })
    setHoldBusy(null)
    if (res.ok) await load()
  }

  useEffect(() => { void load() }, [])

  const act = async (flagId: string, action: 'reviewed' | 'dismissed') => {
    setActing(flagId)
    await fetch('/api/admin/safety', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ flagId, action }),
    })
    setActing(null)
    await load()
  }

  const rescan = async () => {
    setRescanning(true)
    await fetch('/api/admin/safety', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rescan: true }),
    })
    setRescanning(false)
    await load()
  }

  return (
    <div>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 font-display text-2xl font-semibold tracking-tight text-gray-900">
            <ShieldCheck aria-hidden className="h-6 w-6 text-[#AC244D]" /> Safety review
          </h1>
          <p className="mt-1 max-w-xl text-sm text-gray-500">
            Companion accounts that appear to be run by the same person, and identity rechecks
            that are due. Look, decide, and record what you found. Nothing here blocks or bans
            anyone on its own.
          </p>
        </div>
        <button
          onClick={() => void rescan()}
          disabled={rescanning}
          className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-full bg-[#AC244D] px-4 py-2 text-sm font-medium text-white disabled:opacity-60"
        >
          {rescanning ? (
            <Loader2 aria-hidden className="h-4 w-4 animate-spin" />
          ) : (
            <RefreshCw aria-hidden className="h-4 w-4" />
          )}
          Rescan
        </button>
      </div>

      <h2 className="mt-8 text-sm font-bold uppercase tracking-widest text-gray-400">Review queue</h2>
      {loading ? (
        <p className="mt-4 text-gray-500">
          <Loader2 aria-hidden className="inline h-4 w-4 animate-spin" /> Loading…
        </p>
      ) : flags.length === 0 ? (
        <p className="mt-4 text-sm text-gray-500">
          No open flags. No companion accounts are sharing payout details, phones, devices, or
          addresses right now.
        </p>
      ) : (
        <div className="mt-4 space-y-3">
          {flags.map((f) => (
            <div key={f.id} className="rounded-2xl border bg-white p-5">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <p className="font-semibold text-gray-900">{f.userName}</p>
                  <p className="mt-0.5 text-sm text-gray-500">
                    {FLAG_LABELS[f.flag_type] ?? f.flag_type}
                    {f.sharedWithName ? (
                      <>
                        {' '}with <span className="font-medium text-gray-700">{f.sharedWithName}</span>
                      </>
                    ) : null}
                    {f.detail?.account_last4 ? (
                      <span className="text-gray-400"> · account ending {f.detail.account_last4}</span>
                    ) : null}
                  </p>
                  <p className="mt-1.5 text-xs text-gray-400">
                    Flagged {new Date(f.created_at).toLocaleString()}
                  </p>
                </div>
                <div className="flex shrink-0 flex-col gap-2">
                  <button
                    onClick={() => void act(f.id, 'reviewed')}
                    disabled={acting === f.id}
                    className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-full bg-blue-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-60"
                  >
                    <CheckCircle2 aria-hidden className="h-4 w-4" /> Mark reviewed
                  </button>
                  <button
                    onClick={() => void act(f.id, 'dismissed')}
                    disabled={acting === f.id}
                    className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-full border border-red-200 px-4 py-2 text-sm font-medium text-red-600 disabled:opacity-60"
                  >
                    <XCircle aria-hidden className="h-4 w-4" /> Dismiss
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      <h2 className="mt-10 text-sm font-bold uppercase tracking-widest text-gray-400">
        Identity rechecks due
      </h2>
      {loading ? (
        <p className="mt-4 text-gray-500">
          <Loader2 aria-hidden className="inline h-4 w-4 animate-spin" /> Loading…
        </p>
      ) : recheckDue.length === 0 ? (
        <p className="mt-4 text-sm text-gray-500">No identity rechecks are due.</p>
      ) : (
        <div className="mt-4 space-y-3">
          {recheckDue.map((p) => (
            <div key={p.id} className="rounded-2xl border bg-white p-5">
              <p className="font-semibold text-gray-900">{companionName(p, p.id)}</p>
              <p className="mt-0.5 text-sm text-gray-500">
                {p.identity_recheck_reason
                  ? (REASON_LABELS[p.identity_recheck_reason] ?? 'Identity recheck due')
                  : 'Regular 30-day recheck'}
              </p>
              <p className="mt-1.5 text-xs text-gray-400">
                Due since{' '}
                {new Date(p.identity_recheck_due_at).toLocaleString([], {
                  day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
                })}
              </p>
            </div>
          ))}
        </div>
      )}

      <h2 className="mt-10 text-sm font-bold uppercase tracking-widest text-gray-400">
        Safety recordings
      </h2>
      <p className="mt-2 max-w-xl text-sm text-gray-500">
        Public and ticketed lives are recorded for safety and kept for 14 days. Only admins can
        watch these.
      </p>
      {watching && (
        <div className="mt-4 rounded-2xl border bg-white p-5">
          <div className="flex items-start justify-between gap-4">
            <p className="font-semibold text-gray-900">{watching.title}</p>
            <button
              onClick={() => setWatching(null)}
              className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-full border px-4 py-2 text-sm font-medium text-gray-600"
            >
              <X aria-hidden className="h-4 w-4" /> Stop watching
            </button>
          </div>
          <div className="relative mt-3 aspect-video overflow-hidden rounded-2xl bg-black">
            <video
              src={watching.url}
              controls
              autoPlay
              playsInline
              className="h-full w-full"
            />
          </div>
        </div>
      )}
      {loading ? (
        <p className="mt-4 text-gray-500">
          <Loader2 aria-hidden className="inline h-4 w-4 animate-spin" /> Loading…
        </p>
      ) : recordings.length === 0 ? (
        <p className="mt-4 text-sm text-gray-500">
          No safety recordings yet. They appear here once a public or ticketed live has been
          recorded.
        </p>
      ) : (
        <div className="mt-4 space-y-3">
          {recordings.map((r) => (
            <div key={r.id} className="rounded-2xl border bg-white p-5">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <p className="font-semibold text-gray-900">{r.hostName}</p>
                  <p className="mt-0.5 text-sm text-gray-500">
                    {r.sessionTitle || 'Untitled live'}
                    {r.sharedWithReplay ? ' · shares the replay recording' : ''}
                  </p>
                  <p className="mt-1.5 text-xs text-gray-400">
                    Recorded {new Date(r.createdAt).toLocaleString()} · kept until{' '}
                    {new Date(r.expiresAt).toLocaleString([], {
                      day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
                    })}{' '}
                    · {r.status}
                  </p>
                  {r.hold && (
                    <p className="mt-2">
                      <span className="inline-flex items-center rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-800">
                        Held{r.holdReason === 'report' ? ' · open report' : ' · by an admin'}
                      </span>
                      <span className="ml-2 text-xs text-gray-400">
                        Kept past its 14 days until the hold is released.
                      </span>
                    </p>
                  )}
                </div>
                <div className="flex shrink-0 flex-col gap-2">
                  {r.status === 'ready' && (
                    <button
                      onClick={() => void watch(r)}
                      disabled={watchBusy === r.id}
                      className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-full bg-[#AC244D] px-4 py-2 text-sm font-medium text-white disabled:opacity-60"
                    >
                      {watchBusy === r.id ? (
                        <Loader2 aria-hidden className="h-4 w-4 animate-spin" />
                      ) : (
                        <Play aria-hidden className="h-4 w-4" />
                      )}
                      Watch
                    </button>
                  )}
                  <button
                    onClick={() => void toggleHold(r)}
                    disabled={holdBusy === r.id}
                    className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-full border border-amber-300 px-4 py-2 text-sm font-medium text-amber-700 disabled:opacity-60"
                  >
                    {holdBusy === r.id ? (
                      <Loader2 aria-hidden className="h-4 w-4 animate-spin" />
                    ) : (
                      <ShieldCheck aria-hidden className="h-4 w-4" />
                    )}
                    {r.hold ? 'Release hold' : 'Hold'}
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
