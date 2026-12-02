'use client'

import { useEffect, useState } from 'react'
import { Loader2, ShieldCheck, RefreshCw, CheckCircle2, XCircle } from '@/lib/icons'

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
  const [loading, setLoading] = useState(true)
  const [acting, setActing] = useState<string | null>(null)
  const [rescanning, setRescanning] = useState(false)

  const load = async () => {
    setLoading(true)
    const res = await fetch('/api/admin/safety')
    const data = await res.json().catch(() => ({}))
    setFlags(data.flags ?? [])
    setRecheckDue(data.recheckDue ?? [])
    setLoading(false)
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
    </div>
  )
}
