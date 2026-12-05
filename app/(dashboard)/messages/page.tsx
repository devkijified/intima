'use client'

import { PullToRefresh } from '@/components/shared/PullToRefresh'
import { IntimaLoader } from '@/components/shared/IntimaLoader'
import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/client'
import { ArchiveBox, MapPin, MessageCircle, Search, VolumeMute, X } from '@/lib/icons'
import Ticks, { tickStateFor } from '@/components/chat/Ticks'
import { formatCompactCount } from '@/lib/utils/helpers'
import { CHAT_COPY } from '@/lib/content/copy'
import { showToast } from '@/lib/toast'

interface ThreadRow {
  connectionId: string
  counterpartId: string
  name: string
  avatar: string | null
  lastBody: string | null
  lastAt: string | null
  activityAt: string | null
  unread: number
  lastMine: boolean
  lastDeleted: boolean
  lastTick: 'sent' | 'delivered' | 'read' | null
  pinned: boolean
  muted: boolean
}

interface RpcRow {
  connection_id: string
  counterpart_id: string
  counterpart_name: string | null
  counterpart_avatar: string | null
  last_body: string | null
  last_at: string | null
  last_mine: boolean | null
  last_deleted: boolean | null
  last_read_at: string | null
  last_delivered_at: string | null
  unread_count: number | null
  pinned: boolean | null
  muted: boolean | null
  activity_at: string | null
}

interface SearchHit {
  connection_id: string
  message_id: string | null
  body: string | null
  created_at: string | null
  counterpart_name: string | null
  match_kind: 'person' | 'message'
}

const PAGE = 20

function toRow(r: RpcRow): ThreadRow {
  return {
    connectionId: r.connection_id,
    counterpartId: r.counterpart_id,
    name: r.counterpart_name ?? 'Member',
    avatar: r.counterpart_avatar,
    lastBody: r.last_deleted ? 'This message was deleted' : r.last_body,
    lastAt: r.last_at,
    activityAt: r.activity_at,
    unread: r.unread_count ?? 0,
    lastMine: !!r.last_mine,
    lastDeleted: !!r.last_deleted,
    lastTick:
      r.last_mine && !r.last_deleted && r.last_at
        ? tickStateFor({ read_at: r.last_read_at, delivered_at: r.last_delivered_at })
        : null,
    pinned: !!r.pinned,
    muted: !!r.muted,
  }
}

function timeAgo(iso: string | null): string {
  if (!iso) return ''
  const s = Math.floor((Date.now() - new Date(iso).getTime()) / 1000)
  if (s < 60) return 'now'
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86400) return `${Math.floor(s / 3600)}h`
  return `${Math.floor(s / 86400)}d`
}

export default function MessagesPage() {
  const [me, setMe] = useState<string | null>(null)
  const [threads, setThreads] = useState<ThreadRow[]>([])
  const [archivedThreads, setArchivedThreads] = useState<ThreadRow[]>([])
  const [view, setView] = useState<'main' | 'archived'>('main')
  const [loading, setLoading] = useState(true)
  const [hasMore, setHasMore] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [actionsFor, setActionsFor] = useState<ThreadRow | null>(null)
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<SearchHit[] | null>(null)
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const suppressClickUntilRef = useRef(0)

  const searching = query.trim().length >= 2

  const stampDelivered = async (supabase: ReturnType<typeof createClient>, userId: string, ids: string[]) => {
    if (ids.length === 0) return
    // Opening the messages list means their messages have reached
    // this device: stamp delivered_at (not read; reading happens
    // inside the thread) so the sender's ticks can show delivered.
    await supabase
      .from('messages')
      .update({ delivered_at: new Date().toISOString() })
      .in('connection_id', ids)
      .neq('sender_id', userId)
      .is('delivered_at', null)
      .then(() => {})
  }

  const loadThreads = async (archived: boolean) => {
    const supabase = createClient()
    const {
      data: { user },
    } = await supabase.auth.getUser()
    if (!user) {
      setLoading(false)
      return
    }
    setMe(user.id)
    const [{ data: pinnedData }, { data: pageData }] = await Promise.all([
      supabase.rpc('thread_list', { p_limit: 10, p_group: 'pinned', p_archived: archived }),
      supabase.rpc('thread_list', { p_limit: PAGE, p_group: 'unpinned', p_archived: archived }),
    ])
    const pinned = ((pinnedData ?? []) as RpcRow[]).map(toRow)
    const page = ((pageData ?? []) as RpcRow[]).map(toRow)
    if (archived) {
      setArchivedThreads([...pinned, ...page])
    } else {
      setThreads([...pinned, ...page])
      setHasMore(page.length >= PAGE)
      void stampDelivered(supabase, user.id, [...pinned, ...page].map((t) => t.connectionId))
    }
    setLoading(false)
  }
  const loadThreadsRef = useRef(loadThreads)
  loadThreadsRef.current = loadThreads

  const loadMore = async () => {
    if (loadingMore || !hasMore) return
    const unpinned = threads.filter((t) => !t.pinned)
    const last = unpinned[unpinned.length - 1]
    if (!last?.activityAt) return
    setLoadingMore(true)
    const supabase = createClient()
    const { data } = await supabase.rpc('thread_list', {
      p_limit: PAGE,
      p_group: 'unpinned',
      p_before_at: last.activityAt,
      p_before_id: last.connectionId,
      p_archived: false,
    })
    const page = ((data ?? []) as RpcRow[]).map(toRow)
    setThreads((prev) => {
      const known = new Set(prev.map((t) => t.connectionId))
      return [...prev, ...page.filter((t) => !known.has(t.connectionId))]
    })
    setHasMore(page.length >= PAGE)
    setLoadingMore(false)
  }

  useEffect(() => {
    void loadThreadsRef.current(false)
    // Coming back from a thread (or back to the tab) must show
    // true counts at once: the router can restore this page
    // without a remount, which used to leave stale badges up.
    const refresh = () => {
      void loadThreadsRef.current(false)
    }
    const onVis = () => {
      if (document.visibilityState === 'visible') refresh()
    }
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', onVis)
    return () => {
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [])

  // Realtime row updates (Phase 6): a new message anywhere in
  // my threads re-reads the first page (debounced), so the
  // list order, previews and unread counts move live. RLS
  // scopes the events to threads I belong to.
  useEffect(() => {
    if (!me) return
    const supabase = createClient()
    let timer: ReturnType<typeof setTimeout> | null = null
    const ch = supabase
      .channel('messages-list-live')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, () => {
        if (timer) clearTimeout(timer)
        timer = setTimeout(() => {
          void loadThreadsRef.current(false)
        }, 800)
      })
      .subscribe()
    return () => {
      if (timer) clearTimeout(timer)
      void supabase.removeChannel(ch)
    }
  }, [me])

  // Search (Phase 6): the chat_search RPC, debounced. It only
  // ever returns the caller's own threads, by person name and
  // by message text; deleted messages never match.
  useEffect(() => {
    const q = query.trim()
    if (q.length < 2) {
      setHits(null)
      return
    }
    let cancelled = false
    const t = setTimeout(async () => {
      const supabase = createClient()
      const { data } = await supabase.rpc('chat_search', { p_query: q, p_limit: 30 })
      if (!cancelled) setHits((data ?? []) as SearchHit[])
    }, 300)
    return () => {
      cancelled = true
      clearTimeout(t)
    }
  }, [query])

  const setPref = async (t: ThreadRow, patch: { pinned?: boolean; muted?: boolean; archived?: boolean }) => {
    if (!me) return
    if (patch.pinned === true) {
      const pinnedCount = (view === 'archived' ? archivedThreads : threads).filter((x) => x.pinned).length
      if (!t.pinned && pinnedCount >= 3) {
        showToast(CHAT_COPY.pinLimitReached)
        return
      }
    }
    setActionsFor(null)
    const supabase = createClient()
    const { error } = await supabase
      .from('thread_prefs')
      .upsert(
        { user_id: me, connection_id: t.connectionId, ...patch },
        { onConflict: 'user_id,connection_id' },
      )
    if (error) {
      // The database pin cap raises here too; its sentence is
      // the same one the member needs either way.
      showToast(
        patch.pinned === true ? CHAT_COPY.pinLimitReached : 'That did not save. Please try again.',
      )
      return
    }
    if (patch.archived === true) {
      setThreads((prev) => prev.filter((x) => x.connectionId !== t.connectionId))
      setArchivedThreads((prev) => [{ ...t, ...patch }, ...prev.filter((x) => x.connectionId !== t.connectionId)])
    } else if (patch.archived === false) {
      setArchivedThreads((prev) => prev.filter((x) => x.connectionId !== t.connectionId))
      void loadThreadsRef.current(false)
    } else {
      const apply = (list: ThreadRow[]) =>
        list.map((x) => (x.connectionId === t.connectionId ? { ...x, ...patch } : x))
      setThreads(apply)
      setArchivedThreads(apply)
      if (patch.pinned !== undefined) void loadThreadsRef.current(view === 'archived')
    }
  }

  const openArchived = () => {
    setView('archived')
    void loadThreads(true)
  }

  const rowHandlers = (t: ThreadRow) => ({
    onPointerDown: () => {
      if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current)
      longPressTimerRef.current = setTimeout(() => {
        suppressClickUntilRef.current = Date.now() + 600
        setActionsFor(t)
      }, 480)
    },
    onPointerUp: () => {
      if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current)
    },
    onPointerMove: () => {
      if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current)
    },
    onPointerCancel: () => {
      if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current)
    },
    onClickCapture: (e: React.MouseEvent) => {
      if (Date.now() < suppressClickUntilRef.current) {
        e.preventDefault()
        e.stopPropagation()
      }
    },
  })

  const renderRow = (t: ThreadRow) => (
    <Link
      key={t.connectionId}
      href={`/messages/${t.connectionId}`}
      className="flex items-center gap-3 px-1 py-3.5 transition-colors active:bg-cream/60"
      {...rowHandlers(t)}
    >
      {t.avatar ? (
        <img src={t.avatar} alt="" className="h-12 w-12 shrink-0 rounded-full object-cover" />
      ) : (
        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-cream font-display text-lg text-neutral-400">
          {(t.name[0] ?? '?').toUpperCase()}
        </div>
      )}
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <p className="flex min-w-0 items-center gap-1.5 truncate text-[15px] font-semibold text-charcoal">
            <span className="truncate">{t.name}</span>
            {t.pinned && <MapPin className="h-3.5 w-3.5 shrink-0 text-neutral-400" />}
          </p>
          <span className={`flex shrink-0 items-center gap-1.5 text-xs ${t.unread > 0 ? 'font-semibold text-primary' : 'text-neutral-400'}`}>
            {t.muted && <VolumeMute className="h-4 w-4 text-neutral-400" />}
            {timeAgo(t.activityAt ?? t.lastAt)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-2">
          <p className={`flex min-w-0 items-center truncate text-sm ${t.unread > 0 ? 'font-semibold text-charcoal' : 'text-neutral-500'} ${t.lastDeleted ? 'italic' : ''}`}>
            {t.lastMine && t.lastTick && <Ticks state={t.lastTick} className="mr-1" />}
            <span className="truncate">{t.lastBody ?? 'Connection active. Say hello'}</span>
          </p>
          {t.unread > 0 && (
            <span className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-primary px-1.5 text-[11px] font-bold text-white">
              {formatCompactCount(t.unread)}
            </span>
          )}
        </div>
      </div>
    </Link>
  )

  const shown = view === 'archived' ? archivedThreads : threads
  const peopleHits = (hits ?? []).filter((h) => h.match_kind === 'person')
  const messageHits = (hits ?? []).filter((h) => h.match_kind === 'message')

  return (
    <PullToRefresh
      onRefresh={() => loadThreadsRef.current(view === 'archived')}
      className="mx-auto max-w-2xl px-4 py-6 pb-28 md:pb-10"
    >
      <h1 className="font-display text-2xl font-semibold text-charcoal">
        {view === 'archived' ? CHAT_COPY.archivedHeading : 'Messages'}
      </h1>
      <p className="mt-1 text-sm text-neutral-500">
        {view === 'archived'
          ? 'Archived chats stay here until you unarchive them.'
          : 'Chats open when a connection is active.'}
      </p>

      {view === 'main' && (
        <div className="mt-4 flex items-center gap-2 rounded-full bg-white px-3.5 py-2.5 shadow-sm ring-1 ring-black/[0.04]">
          <Search className="h-4 w-4 shrink-0 text-neutral-400" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={CHAT_COPY.searchChatsPlaceholder}
            className="min-w-0 flex-1 bg-transparent text-base text-charcoal outline-none placeholder:text-neutral-400 md:text-sm"
          />
          {query && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => setQuery('')}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-cream text-neutral-500"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}

      {loading ? (
        <div data-page-loader className="flex items-center justify-center py-16">
          <IntimaLoader size="lg" />
        </div>
      ) : searching ? (
        <div className="mt-3">
          {hits === null ? (
            <p className="py-10 text-center text-sm text-neutral-500">Searching…</p>
          ) : hits.length === 0 ? (
            <p className="py-10 text-center text-sm text-neutral-500">{CHAT_COPY.searchNoResults}</p>
          ) : (
            <>
              {peopleHits.length > 0 && (
                <>
                  <p className="px-1 pb-1 pt-2 text-sm font-semibold text-neutral-500">
                    {CHAT_COPY.searchPeopleHeading}
                  </p>
                  <div className="divide-y divide-neutral-100">
                    {peopleHits.map((h) => (
                      <Link
                        key={`p-${h.connection_id}`}
                        href={`/messages/${h.connection_id}`}
                        className="block px-1 py-3 text-[15px] font-semibold text-charcoal transition-colors active:bg-cream/60"
                      >
                        {h.counterpart_name ?? 'Member'}
                      </Link>
                    ))}
                  </div>
                </>
              )}
              {messageHits.length > 0 && (
                <>
                  <p className="px-1 pb-1 pt-3 text-sm font-semibold text-neutral-500">
                    {CHAT_COPY.searchMessagesHeading}
                  </p>
                  <div className="divide-y divide-neutral-100">
                    {messageHits.map((h) => (
                      <Link
                        key={`m-${h.message_id}`}
                        href={`/messages/${h.connection_id}`}
                        className="block px-1 py-3 transition-colors active:bg-cream/60"
                      >
                        <span className="block truncate text-[15px] font-semibold text-charcoal">
                          {h.counterpart_name ?? 'Member'}
                        </span>
                        <span className="mt-0.5 block truncate text-sm text-neutral-500">{h.body}</span>
                      </Link>
                    ))}
                  </div>
                </>
              )}
            </>
          )}
        </div>
      ) : shown.length === 0 ? (
        view === 'archived' ? (
          <p className="py-10 text-center text-sm text-neutral-500">No archived chats yet.</p>
        ) : (
          <div className="mt-8 rounded-3xl border border-dashed border-neutral-200 bg-white p-10 text-center">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-cream">
              <MessageCircle className="h-7 w-7 text-neutral-400" />
            </div>
            <h2 className="mt-4 font-display text-lg font-semibold text-charcoal">No conversations yet</h2>
            <p className="mt-1 text-sm text-neutral-500">
              Request a connection with a companion and your chat will appear here.
            </p>
            <Link
              href="/"
              className="mt-5 inline-flex min-h-[44px] items-center justify-center rounded-full bg-primary px-6 py-2.5 text-sm font-bold text-white"
            >
              Browse companions
            </Link>
          </div>
        )
      ) : (
        <>
          <div className="mt-3 divide-y divide-neutral-100">{shown.map(renderRow)}</div>
          {view === 'main' && hasMore && (
            <div className="flex justify-center pt-4">
              <button
                type="button"
                onClick={() => void loadMore()}
                disabled={loadingMore}
                className="rounded-full bg-white px-5 py-2.5 text-sm font-semibold text-charcoal shadow-sm ring-1 ring-black/[0.05] disabled:opacity-50"
              >
                {loadingMore ? 'Loading…' : CHAT_COPY.showMoreChats}
              </button>
            </div>
          )}
        </>
      )}

      {view === 'main' && !searching && (
        <button
          type="button"
          onClick={openArchived}
          className="mt-4 flex w-full items-center gap-3 px-1 py-3 text-left transition-colors active:bg-cream/60"
        >
          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-cream">
            <ArchiveBox className="h-5 w-5 text-neutral-500" />
          </span>
          <span className="text-[15px] font-semibold text-charcoal">{CHAT_COPY.archivedHeading}</span>
        </button>
      )}
      {view === 'archived' && (
        <button
          type="button"
          onClick={() => setView('main')}
          className="mt-4 w-full rounded-full bg-white px-5 py-3 text-sm font-semibold text-charcoal shadow-sm ring-1 ring-black/[0.05]"
        >
          Back to all chats
        </button>
      )}

      {/* Long-press actions (Phase 6): pin (up to 3), mute and
          archive, stored per member in thread_prefs. No forward
          action exists here, as everywhere in chat. */}
      {actionsFor && (
        <div className="fixed inset-0 z-[60]">
          <div className="absolute inset-0 bg-black/50" onPointerDown={() => setActionsFor(null)} />
          <div
            className="absolute inset-x-0 bottom-0 rounded-t-3xl bg-white shadow-2xl"
            style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div className="px-4 pb-1 pt-3">
              <div className="mx-auto h-1.5 w-11 rounded-full bg-neutral-300" />
              <p className="mt-3 truncate font-display text-base font-semibold text-charcoal">
                {actionsFor.name}
              </p>
            </div>
            <div className="divide-y divide-neutral-100 px-2 pb-2">
              <button
                type="button"
                onClick={() => void setPref(actionsFor, { pinned: !actionsFor.pinned })}
                className="flex min-h-[52px] w-full items-center gap-3 px-3 py-2.5 text-left text-[15px] text-charcoal transition-colors active:bg-cream"
              >
                <MapPin className="h-5 w-5 text-neutral-500" />
                {actionsFor.pinned ? CHAT_COPY.unpinChat : CHAT_COPY.pinChat}
              </button>
              <button
                type="button"
                onClick={() => void setPref(actionsFor, { muted: !actionsFor.muted })}
                className="flex min-h-[52px] w-full items-center gap-3 px-3 py-2.5 text-left text-[15px] text-charcoal transition-colors active:bg-cream"
              >
                <VolumeMute className="h-5 w-5 text-neutral-500" />
                {actionsFor.muted ? CHAT_COPY.unmuteChat : CHAT_COPY.muteChat}
              </button>
              <button
                type="button"
                onClick={() =>
                  void setPref(actionsFor, { archived: view !== 'archived' })
                }
                className="flex min-h-[52px] w-full items-center gap-3 px-3 py-2.5 text-left text-[15px] text-charcoal transition-colors active:bg-cream"
              >
                <ArchiveBox className="h-5 w-5 text-neutral-500" />
                {view === 'archived' ? CHAT_COPY.unarchiveChat : CHAT_COPY.archiveChat}
              </button>
            </div>
          </div>
        </div>
      )}
    </PullToRefresh>
  )
}
