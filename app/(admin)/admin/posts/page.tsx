'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { ArrowLeft, CheckCircle2, Clock, Lock, XCircle } from '@/lib/icons'
import { POST_COPY } from '@/lib/content/copy'

interface PendingPostMedia {
  id: string
  mediaType: string
  url: string | null
  durationSeconds: number | null
}

interface PendingPost {
  id: string
  providerId: string
  providerName: string | null
  providerUsername: string | null
  caption: string | null
  access: string
  ppvPriceCoins: number | null
  tierMin: number
  status: string
  scheduledFor: string | null
  createdAt: string
  featuresAnotherPerson?: boolean
  media: PendingPostMedia[]
}

function formatWhen(iso: string): string {
  return new Date(iso).toLocaleString('en-NG', {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  })
}

/** Admin: human review queue for feed posts (Phase 4). A post publishes, or waits for its scheduled time, only after approval here. */
export default function AdminPostsPage() {
  const [posts, setPosts] = useState<PendingPost[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)
  const [rejectingId, setRejectingId] = useState<string | null>(null)
  const [reason, setReason] = useState('')
  const [msg, setMsg] = useState('')

  async function load() {
    setError('')
    const res = await fetch('/api/admin/posts')
    const d = await res.json().catch(() => ({}))
    if (res.ok) {
      setPosts(d.posts ?? [])
    } else {
      setError(d.error ?? 'Could not load the review queue.')
    }
    setLoading(false)
  }

  useEffect(() => { load() }, [])

  async function decide(post: PendingPost, decision: 'approved' | 'rejected') {
    if (busyId) return
    setBusyId(post.id)
    setMsg('')
    const res = await fetch('/api/admin/posts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        postId: post.id,
        decision,
        reason: decision === 'rejected' ? reason.trim() : undefined,
      }),
    })
    const d = await res.json().catch(() => ({}))
    setBusyId(null)
    if (res.ok) {
      setPosts((prev) => prev.filter((p) => p.id !== post.id))
      setRejectingId(null)
      setReason('')
      setMsg(
        decision === 'approved'
          ? 'Approved. The post is live, or waits for its scheduled time.'
          : 'Rejected. The post went back to drafts with the reason saved.'
      )
    } else {
      setMsg(d.error ?? 'Could not save that decision.')
    }
  }

  return (
    <div className="mx-auto max-w-4xl px-4 pb-16 pt-6">
      <Link href="/admin" className="inline-flex min-h-[44px] items-center gap-1.5 text-sm text-neutral-500 hover:text-primary">
        <ArrowLeft aria-hidden className="h-4 w-4" /> Admin
      </Link>
      <div className="mt-2 flex items-center gap-3">
        <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-primary-muted">
          <Lock aria-hidden className="h-5 w-5 text-primary" />
        </span>
        <div>
          <h1 className="font-display text-3xl font-semibold tracking-tight text-charcoal">Posts review</h1>
          <p className="text-sm text-neutral-500">
            Every feed post passes a human check before members can see it. Oldest first.
          </p>
        </div>
      </div>

      {msg && <p className="mt-4 text-xs text-neutral-600">{msg}</p>}
      {error && (
        <div className="card-luxe mt-6 p-5 text-center">
          <p className="text-sm text-red-500">{error}</p>
          <button onClick={load} className="btn-luxe mt-3 min-h-[44px] px-4 py-2 text-xs">Try again</button>
        </div>
      )}

      <div className="mt-6 space-y-3">
        {loading ? (
          <p className="py-8 text-center text-sm text-neutral-400">Loading…</p>
        ) : !error && posts.length === 0 ? (
          <p className="py-8 text-center text-sm text-neutral-400">No posts waiting for review.</p>
        ) : (
          posts.map((post) => (
            <div key={post.id} className="card-luxe p-4">
              <div className="flex flex-wrap gap-2">
                {post.media.map((m) =>
                  m.url ? (
                    m.mediaType === 'video' ? (
                      <video
                        key={m.id}
                        src={m.url}
                        controls
                        playsInline
                        preload="metadata"
                        className="h-36 w-28 rounded-xl bg-black object-contain"
                      />
                    ) : (
                      <img
                        key={m.id}
                        src={m.url}
                        alt={post.caption ?? 'Post awaiting review'}
                        className="h-36 w-28 rounded-xl object-cover"
                      />
                    )
                  ) : (
                    <div key={m.id} className="flex h-36 w-28 items-center justify-center rounded-xl bg-cream text-xs text-neutral-400">
                      Preview unavailable
                    </div>
                  )
                )}
              </div>
              <div className="mt-3">
                <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-charcoal">
                  <span className="truncate">{post.providerName ?? 'Companion'}</span>
                  {post.providerUsername && (
                    <span className="text-xs font-medium text-neutral-400">@{post.providerUsername}</span>
                  )}
                  <span className="rounded-full bg-primary-muted px-2 py-0.5 text-[11px] font-bold text-primary">
                    {post.access === 'ppv'
                      ? `Pay to view, ${post.ppvPriceCoins ?? 0} coins`
                      : post.access === 'subscribers'
                        ? `${POST_COPY.tierRankLabel(post.tierMin)} and up`
                        : 'Everyone'}
                  </span>
                  {post.status === 'scheduled' && post.scheduledFor && (
                    <span className="rounded-full bg-neutral-100 px-2 py-0.5 text-[11px] font-medium text-neutral-500">
                      Scheduled {formatWhen(post.scheduledFor)}
                    </span>
                  )}
                  {post.featuresAnotherPerson && (
                    <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-bold text-amber-700 ring-1 ring-amber-200">
                      Features another person: consent must be approved first
                    </span>
                  )}
                </p>
                {post.caption && <p className="mt-1 text-sm text-neutral-600">{post.caption}</p>}
                <p className="mt-2 flex items-center gap-1 text-xs text-neutral-500">
                  <Clock aria-hidden className="h-3 w-3" /> Sent for review {formatWhen(post.createdAt)}
                </p>

                {rejectingId === post.id ? (
                  <div className="mt-3 space-y-2">
                    <input
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      placeholder="Reason for rejecting (saved with the post)"
                      className="min-h-[44px] w-full rounded-2xl border border-neutral-200 bg-white px-4 py-2.5 text-base md:text-sm outline-none focus:border-primary"
                    />
                    <div className="flex gap-2">
                      <button
                        onClick={() => decide(post, 'rejected')}
                        disabled={busyId === post.id}
                        className="inline-flex min-h-[44px] items-center justify-center rounded-full bg-red-500 px-4 py-2 text-xs font-semibold text-white disabled:opacity-50"
                      >
                        {busyId === post.id ? 'Saving…' : 'Confirm reject'}
                      </button>
                      <button
                        onClick={() => { setRejectingId(null); setReason('') }}
                        disabled={busyId === post.id}
                        className="inline-flex min-h-[44px] items-center justify-center rounded-full px-4 py-2 text-xs font-semibold text-neutral-500 ring-1 ring-neutral-200 hover:bg-neutral-50 disabled:opacity-50"
                      >
                        Back
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="mt-3 flex gap-2">
                    <button
                      onClick={() => decide(post, 'approved')}
                      disabled={busyId === post.id}
                      className="btn-luxe min-h-[44px] px-4 py-2 text-xs disabled:opacity-50"
                    >
                      <CheckCircle2 aria-hidden className="h-3 w-3" /> {busyId === post.id ? 'Saving…' : 'Approve'}
                    </button>
                    <button
                      onClick={() => { setRejectingId(post.id); setReason('') }}
                      disabled={busyId === post.id}
                      className="inline-flex min-h-[44px] items-center justify-center gap-1 rounded-full px-4 py-2 text-xs font-semibold text-red-500 ring-1 ring-red-200 hover:bg-red-50 disabled:opacity-50"
                    >
                      <XCircle aria-hidden className="h-3 w-3" /> Reject
                    </button>
                  </div>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  )
}
