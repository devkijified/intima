'use client'

import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { useParams, useRouter } from 'next/navigation'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/client'
import { useIsOnlineGated, useShowLastActivePref } from '@/lib/presence/online'
import { CHAT_TEMPLATES, PROVIDER_QUICK_REPLIES } from '@/lib/chat/templates'
import ConnectionCare from '@/components/connections/ConnectionCare'
import { FanBadge } from '@/components/social/FanBadge'
import { CoinPrice } from '@/components/ui/CoinPrice'
import { Tooltip, HelpTip } from '@/components/ui/Tooltip'
import { IntimaLoader } from '@/components/shared/IntimaLoader'
import { formatCompactPrice, coinsWithNgn } from '@/lib/utils/helpers'
import { serviceTypeLabel } from '@/lib/connections/serviceType'
import { ArrowLeft, Send, Sparkles, Lock, Timer, X, Image as ImageIcon, Smile, Mic, ReplyArrow, Edit, Copy, Trash2, Flag, Gift, Search, Clock, ChevronUp, ChevronDown, LinkIcon } from '@/lib/icons'
import { TipSheet } from '@/components/social/TipSheet'
import { POST_COPY, CHAT_COPY } from '@/lib/content/copy'
import {
  newClientId,
  outboxList,
  outboxPut,
  outboxRemove,
  OUTBOX_BLOB_LIMIT,
  type OutboxEntry,
} from '@/lib/chat/outbox'
import Ticks from '@/components/chat/Ticks'
import VoiceNote from '@/components/chat/VoiceNote'
import EmojiPicker from '@/components/chat/EmojiPicker'
import { REACTION_EMOJIS } from '@/lib/chat/emojis'
import { useSheetDrag } from '@/lib/hooks/useSheetDrag'
import { reencodeImage } from '@/lib/uploads/reencode'
import { showToast } from '@/lib/toast'
import { MEETUP_COPY } from '@/lib/meetups/copy'
import {
  isPrivateMediaPath,
  mediaUrlStale,
  noteMediaUnlocked,
  resolveMediaUrls,
  useMediaUrlWithResign,
  MediaGalleryOverlay,
} from '@/components/chat/MediaImage'

interface ReplySnapshot {
  body?: string
  media_type?: string | null
  sender_id?: string
}

interface Msg {
  id: string
  sender_id: string
  body: string
  created_at: string
  media_url?: string | null
  media_type?: string | null
  ppv_price_coins?: number | null
  unlocked_by?: string[]
  expires_at?: string | null
  view_once?: boolean | null
  read_at?: string | null
  delivered_at?: string | null
  edited_at?: string | null
  deleted_at?: string | null
  reply_to_id?: string | null
  reply_snapshot?: ReplySnapshot | null
  media_duration_seconds?: number | null
  /** The sender-minted uuid (migration 117): the offline
   * outbox key and the server dedupe key for this message. */
  client_id?: string | null
  /** Real voice note peaks (0 to 100), computed server-side. */
  waveform?: number[] | null
  /** Local only: an optimistic bubble whose insert is in flight. */
  _pending?: boolean
  /** Local only: a queued send that has not landed. The bubble
   * stays, marked "Not sent, tap to retry". */
  _failed?: boolean
  /** Local only: the outbox client_id this bubble belongs to. */
  _clientId?: string
}

const MSG_COLS =
  'id, sender_id, body, created_at, media_url, media_type, ppv_price_coins, unlocked_by, view_once, read_at, delivered_at, edited_at, deleted_at, reply_to_id, reply_snapshot, media_duration_seconds, client_id, waveform'

interface ReactionRow {
  message_id: string
  user_id: string
  emoji: string
}

interface Counterpart {
  id: string
  display_name: string | null
  avatar_url: string | null
  last_seen_at: string | null
  isProvider: boolean
}

/** The report reasons, the same list the meetups hub offers. */
const REPORT_REASONS = [
  'Harassment',
  'Asked for money',
  'Felt unsafe',
  'Fake identity',
  'Underage',
  'Other',
]

function fmtTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

/**
 * The line under the name in the chat header, WhatsApp style:
 * "Active now" when their app heartbeat landed in the last two
 * minutes, otherwise when they were last active, in Lagos time.
 */
function formatLastActive(iso: string): string {
  const then = new Date(iso)
  if (Date.now() - then.getTime() < 2 * 60_000) return 'Active now'
  const time = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Africa/Lagos', hour: 'numeric', minute: '2-digit', hour12: true,
  }).format(then)
  const dayKey = (d: Date) =>
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Africa/Lagos', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(d)
  const thatDay = dayKey(then)
  if (thatDay === dayKey(new Date())) return `Last active today at ${time}`
  if (thatDay === dayKey(new Date(Date.now() - 86_400_000))) return `Last active yesterday at ${time}`
  const date = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Lagos', day: 'numeric', month: 'short',
  }).format(then)
  return `Last active ${date} at ${time}`
}

/** WhatsApp-style day separators between message groups. */
function dayKey(iso: string): string {
  return new Date(iso).toDateString()
}
function dayLabel(iso: string): string {
  const d = new Date(iso)
  if (d.toDateString() === new Date().toDateString()) return 'Today'
  const y = new Date(Date.now() - 24 * 3600 * 1000)
  if (d.toDateString() === y.toDateString()) return 'Yesterday'
  return d.toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' })
}

/**
 * Upload one chat media file into the private 'chat-media' bucket
 * (migration 052), under the sender's own folder. Images are
 * re-encoded first (EXIF stripped, capped size), like profile
 * photos. Returns the storage path stored on the message plus a
 * local object URL for the sender's own immediate render.
 *
 * The bucket deliberately has NO select policy (052), so the
 * client cannot mint signed URLs for it: an earlier version of
 * this helper tried, the sign call failed with a 400, and every
 * chat upload died AFTER the file had landed. Signed URLs come
 * from POST /api/chat/media-urls on the normal resolve path; the
 * object URL covers only this session's instant preview.
 */
async function uploadChatMedia(file: File): Promise<{ path: string; previewUrl: string }> {
  const supabase = createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) throw new Error('not signed in')
  const isVideo = file.type.startsWith('video/')
  const blob: Blob = isVideo ? file : await reencodeImage(file)
  const ext = isVideo
    ? (file.name.split('.').pop() || 'mp4').toLowerCase().replace(/[^a-z0-9]/g, '') || 'mp4'
    : blob.type === 'image/png'
      ? 'png'
      : 'jpg'
  const path = `${user.id}/${Date.now()}-${Math.random().toString(36).slice(2, 10)}.${ext}`
  const { error } = await supabase.storage.from('chat-media').upload(path, blob, {
    contentType: blob.type || file.type,
    upsert: false,
  })
  if (error) throw error
  return { path, previewUrl: URL.createObjectURL(blob) }
}

async function uploadChatBlob(
  blob: Blob,
  ext: string,
  contentType: string,
): Promise<{ path: string; previewUrl: string }> {
  const supabase = createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) throw new Error('not signed in')
  const path = `${user.id}/${Date.now()}-${Math.random().toString(36).slice(2, 10)}.${ext}`
  const { error } = await supabase.storage.from('chat-media').upload(path, blob, {
    contentType,
    upsert: false,
  })
  if (error) throw error
  return { path, previewUrl: URL.createObjectURL(blob) }
}

/** The quote snapshot stored on a reply: enough to render the
 * quote block even when the original sits outside the loaded
 * window. The live original wins at render time when present. */
function snapshotOf(m: Msg): ReplySnapshot {
  return {
    body: m.deleted_at ? '' : (m.body ?? '').slice(0, 140),
    media_type: m.media_type ?? null,
    sender_id: m.sender_id,
  }
}

function quoteSnippet(m: { body?: string; media_type?: string | null; media_url?: string | null } | null | undefined): string {
  if (!m) return 'Message'
  if (m.media_type === 'audio') return 'Voice note'
  if (m.media_type === 'image') return m.body && m.body !== 'Photo' ? m.body : 'Photo'
  if (m.media_type === 'video') return m.body && m.body !== 'Video' ? m.body : 'Video'
  if (m.media_url !== undefined && m.media_url && (!m.body || m.body === 'Locked media')) return 'Locked media'
  return m.body?.trim() ? m.body : 'Message'
}

export default function ThreadPage() {
  const { id: connectionId } = useParams<{ id: string }>()
  const router = useRouter()
  const [me, setMe] = useState<string | null>(null)
  const [msgs, setMsgs] = useState<Msg[]>([])
  const [other, setOther] = useState<Counterpart | null>(null)
  const [otherRating, setOtherRating] = useState<{ avg: number; count: number } | null>(null)
  const [connInfo, setConnInfo] = useState<{ feeNgn: number | null; feeState: string | null; disputeDeadline: string | null; serviceType: string | null; offerNgn: number | null } | null>(null)
  // Meetup threads (kind = 'meetup') send through the server
  // route, show the Masked chat header, and never carry the
  // legacy fee, intake or locked media surfaces.
  const [isMeetupThread, setIsMeetupThread] = useState(false)
  const [isFanThread, setIsFanThread] = useState(false)
  const [fanMuted, setFanMuted] = useState(false)
  const [tipOpen, setTipOpen] = useState(false)
  const [meetupId, setMeetupId] = useState<string | null>(null)
  // Thread history loads in pages of 50, newest first; earlier
  // pages prepend on scroll to top (see loadEarlier).
  const [hasEarlier, setHasEarlier] = useState(false)
  const [loadingEarlier, setLoadingEarlier] = useState(false)
  const loadingEarlierRef = useRef(false)
  // False until the opening page has landed at the bottom and
  // settled. While the first scroll to the bottom is still in
  // flight, the container sits near the top, so its scroll
  // events must not read as a scroll to top. The timer that
  // flips this lives with the initial load below.
  const historySettledRef = useRef(false)
  const historySettledTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const suppressScrollRef = useRef(false)
  // The message whose report sheet is open (meetup threads).
  const [reportMsgFor, setReportMsgFor] = useState<Msg | null>(null)
  const [intakeAnswers, setIntakeAnswers] = useState<{ q: string; a: string }[]>([])
  const [viewerIsProvider, setViewerIsProvider] = useState(false)
  const [otherIsFan, setOtherIsFan] = useState(false)

  // Presence privacy (Phase 6): when the viewer hides their own
  // last active, the header shows nobody's, so the stamp poll
  // below does not even run.
  const showLastActive = useShowLastActivePref()

  // Keep the other person's last-active stamp fresh while the
  // thread is open, so "Active now" lands without a reload.
  useEffect(() => {
    if (!other?.id || !showLastActive) return
    const otherId = other.id
    let stopped = false
    const supabase = createClient()
    const t = setInterval(async () => {
      const { data } = await supabase
        .from('profiles')
        .select('last_seen_at')
        .eq('id', otherId)
        .single()
      if (!stopped && data) {
        setOther((prev) =>
          prev && prev.id === otherId
            ? { ...prev, last_seen_at: (data as { last_seen_at?: string | null }).last_seen_at ?? null }
            : prev,
        )
      }
    }, 45_000)
    return () => { stopped = true; clearInterval(t) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [other?.id, showLastActive])
  const [showIntake, setShowIntake] = useState(false)
  const [active, setActive] = useState(false)
  const [loading, setLoading] = useState(true)
  const [sending, setSending] = useState(false)
  const [input, setInput] = useState('')
  const [showTemplates, setShowTemplates] = useState(false)
  const [showPpv, setShowPpv] = useState(false)
  const [disappearing, setDisappearing] = useState(false)
  const [ppvPrice, setPpvPrice] = useState('100')
  const [ppvPreview, setPpvPreview] = useState<string | null>(null)
  const [ppvViewOnce, setPpvViewOnce] = useState(false)
  const [templateTab, setTemplateTab] = useState(0)
  const bottomRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  // WhatsApp-style composer: the typing pill grows with the text
  // up to a cap, then scrolls inside itself.
  useEffect(() => {
    const ta = inputRef.current
    if (!ta) return
    ta.style.height = 'auto'
    ta.style.height = `${Math.min(ta.scrollHeight, 120)}px`
  }, [input])

  // Media privacy (migration 044): who has viewed shared media.
  const [mediaViews, setMediaViews] = useState<{ message_id: string; viewer_id: string }[]>([])
  // The media gallery: every openable photo in the thread, in
  // order, with the position currently on screen. viewerMsg is
  // derived from these two, so the screenshot guard and the
  // overlay both key off whatever is actually being looked at.
  const [viewerItems, setViewerItems] = useState<Msg[]>([])
  const [viewerIndex, setViewerIndex] = useState(0)
  const viewerMsg = viewerItems[viewerIndex] ?? null
  const closeViewer = () => {
    setViewerItems([])
    setViewerIndex(0)
  }
  const [screenshotNotice, setScreenshotNotice] = useState(false)

  // Private chat media (migration 052): signed URLs resolved for
  // messages whose media_url is a chat-media storage path, keyed
  // by message id. Locked media the viewer has not unlocked never
  // appears here: the server refuses to mint one.
  const [signedUrls, setSignedUrls] = useState<Record<string, string>>({})
  const [uploading, setUploading] = useState(false)
  const [sendingMedia, setSendingMedia] = useState(false)
  const [ppvPath, setPpvPath] = useState<string | null>(null)
  const mediaFileRef = useRef<HTMLInputElement>(null)
  const ppvFileRef = useRef<HTMLInputElement>(null)
  const ppvFileTypeRef = useRef('')
  const uploadUrlRef = useRef<string | null>(null)
  // Bottom sheets for templates and locked media: the app-wide
  // sheet pattern (drag handle, pull to dismiss), never boxed
  // cards floating over the thread.
  const templatesSheet = useSheetDrag(() => setShowTemplates(false))
  const ppvSheet = useSheetDrag(() => setShowPpv(false))

  // WhatsApp mechanics (migration 089): reactions, the message
  // actions sheet, reply target, edit target, typing, voice notes.
  const [reactions, setReactions] = useState<Record<string, ReactionRow[]>>({})
  const [actionsFor, setActionsFor] = useState<Msg | null>(null)
  const [actionsReactOpen, setActionsReactOpen] = useState(false)
  const actionsSheet = useSheetDrag(() => { setActionsFor(null); setActionsReactOpen(false) })
  const [replyTarget, setReplyTarget] = useState<Msg | null>(null)
  const [editTarget, setEditTarget] = useState<Msg | null>(null)
  const [showEmoji, setShowEmoji] = useState(false)
  const [peerTyping, setPeerTyping] = useState(false)
  const [highlightId, setHighlightId] = useState<string | null>(null)
  // Phase 6 thread tools: the first message that was unread
  // when the thread opened (captured before the mark-read
  // write below), the media and links sheet, and in-thread
  // search over the loaded messages.
  const [firstUnreadId, setFirstUnreadId] = useState<string | null>(null)
  const [unreadPill, setUnreadPill] = useState(false)
  const [showMediaSheet, setShowMediaSheet] = useState(false)
  const [mediaTab, setMediaTab] = useState<'media' | 'links'>('media')
  const mediaSheet = useSheetDrag(() => setShowMediaSheet(false))
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchPos, setSearchPos] = useState(0)
  const [searchBusy, setSearchBusy] = useState(false)
  const msgsRef = useRef<Msg[]>([])
  msgsRef.current = msgs
  const flushingRef = useRef(false)
  const [recording, setRecording] = useState(false)
  const [recordSecs, setRecordSecs] = useState(0)
  const typingChannelRef = useRef<{ send: (args: Record<string, unknown>) => void } | null>(null)
  const lastTypingSentRef = useRef(0)
  const peerTypingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const recordChunksRef = useRef<Blob[]>([])
  const recordTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const recordCancelledRef = useRef(false)
  const recordStartedAtRef = useRef(0)
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const suppressClickUntilRef = useRef(0)
  const swipeRef = useRef<Record<string, { x: number; y: number; dx: number }>>({})

  // Record that I viewed their media. Best effort: the primary key
  // makes repeats harmless, and duplicate errors are ignored.
  const recordMediaView = async (msg: Msg) => {
    if (!me || msg.sender_id === me || !msg.media_url) return
    setMediaViews((prev) =>
      prev.some((v) => v.message_id === msg.id && v.viewer_id === me)
        ? prev
        : [...prev, { message_id: msg.id, viewer_id: me }]
    )
    try {
      await createClient()
        .from('media_views')
        .insert({ message_id: msg.id, viewer_id: me })
    } catch {
      // Duplicate or offline: the local state already reflects the view.
    }
  }

  // Opening media in the viewer counts as the view (this is also the
  // single allowed open for view-once media).
  const openMediaViewer = (msg: Msg) => {
    void recordMediaView(msg)
    // Opening the viewer is the sanctioned view for view-once
    // media, including a paid message the viewer just unlocked:
    // the signed URL endpoint may mint for this open.
    noteMediaUnlocked(msg.id)
    // The gallery is every photo in this conversation that is
    // open to me, in thread order, so swiping moves through the
    // conversation's media the way WhatsApp does. Locked items
    // are excluded outright (the server mints them no URL in
    // any case), regular videos stay inline in the thread, and
    // view-once items I have already opened are gone for good.
    const items = msgs.filter((m) => {
      if (!m.media_url) return false
      const mineM = m.sender_id === me
      const openM = mineM || (m.unlocked_by ?? []).includes(me ?? '') || (m.ppv_price_coins ?? 0) <= 0
      if (!openM) return false
      if (
        !mineM &&
        m.view_once &&
        mediaViews.some((v) => v.message_id === m.id && v.viewer_id === me)
      ) {
        return false
      }
      return m.view_once ? true : m.media_type !== 'video'
    })
    // The tapped item opened from a bubble that judged it open,
    // so it belongs in the gallery even if the list filter and
    // the bubble disagree for a moment (a just-recorded unlock).
    const withMsg = items.some((m) => m.id === msg.id)
      ? items
      : [...items, msg].sort((a, b) => a.created_at.localeCompare(b.created_at))
    setViewerItems(withMsg)
    setViewerIndex(Math.max(0, withMsg.findIndex((m) => m.id === msg.id)))
  }

  // Moving inside the gallery. Landing on an item is its view:
  // the view is recorded, and the signed URL endpoint may mint
  // for it. Leaving a view-once item that is not mine consumes
  // it: it drops out of the gallery, exactly as it drops out of
  // the thread once opened.
  const handleViewerIndex = (next: number) => {
    const target = viewerItems[next]
    if (!target) return
    void recordMediaView(target)
    noteMediaUnlocked(target.id)
    const current = viewerItems[viewerIndex]
    if (current && current.id !== target.id && current.view_once && current.sender_id !== me) {
      const remaining = viewerItems.filter((m) => m.id !== current.id)
      setViewerItems(remaining)
      setViewerIndex(Math.max(0, remaining.findIndex((m) => m.id === target.id)))
      return
    }
    setViewerIndex(next)
  }

  // Screenshot deterrent while the viewer is open: a PrintScreen
  // keypress or the window losing focus closes the viewer and leaves
  // a notice in the thread. This deters casual captures only; the
  // viewer footer says so honestly.
  useEffect(() => {
    if (!viewerMsg) return
    const flagAttempt = () => {
      closeViewer()
      setScreenshotNotice(true)
      setTimeout(() => setScreenshotNotice(false), 5000)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'PrintScreen') flagAttempt()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('blur', flagAttempt)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('blur', flagAttempt)
    }
  }, [viewerMsg])

  useEffect(() => {
    let live = true
    historySettledRef.current = false
    ;(async () => {
      const supabase = createClient()
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) { router.replace('/login'); return }
      if (live) setMe(user.id)

      const { data: conn } = await supabase
        .from('connections')
        .select('id, client_id, provider_id, status, fee_ngn, fee_state, dispute_deadline, intake_answers, service_type, proposed_rate_ngn, kind, meetup_id')
        .eq('id', connectionId)
        .single()
      if (!conn || (conn.client_id !== user.id && conn.provider_id !== user.id)) {
        router.replace('/messages'); return
      }
      if (live) {
        setActive(conn.status === 'active')
        setIsMeetupThread((conn as { kind?: string }).kind === 'meetup')
        const threadKind = (conn as { kind?: string }).kind
        setIsFanThread(threadKind === 'fan')
        if (threadKind === 'fan' && conn.client_id === user.id) {
          void fetch(`/api/fan-mute?provider_id=${encodeURIComponent(conn.provider_id)}`)
            .then((r) => (r.ok ? r.json() : null))
            .then((j) => {
              if (live && j) setFanMuted(!!j.muted)
            })
            .catch(() => {})
        }
        setMeetupId((conn as { meetup_id?: string | null }).meetup_id ?? null)
        setConnInfo({
          feeNgn: conn.fee_ngn ?? null,
          feeState: conn.fee_state ?? null,
          disputeDeadline: conn.dispute_deadline ?? null,
          serviceType: (conn as { service_type?: string | null }).service_type ?? null,
          offerNgn: (conn as { proposed_rate_ngn?: number | null }).proposed_rate_ngn ?? null,
        })
        setViewerIsProvider(conn.provider_id === user.id)
        const rawAnswers = (conn as { intake_answers?: unknown }).intake_answers
        setIntakeAnswers(
          Array.isArray(rawAnswers)
            ? rawAnswers
                .filter(
                  (x): x is { q: string; a: string } =>
                    !!x && typeof x === 'object' && typeof (x as { q?: unknown }).q === 'string' && typeof (x as { a?: unknown }).a === 'string'
                )
                .slice(0, 3)
            : []
        )
      }

      const otherId = conn.client_id === user.id ? conn.provider_id : conn.client_id

      // Fan badge: when the viewer is the provider, check whether the
      // client has an effective fan club subscription to her.
      if (conn.provider_id === user.id) {
        try {
          const res = await fetch(
            `/api/subscriptions/subscribers?provider_id=${encodeURIComponent(user.id)}`
          )
          if (res.ok) {
            const j = await res.json()
            if (live && Array.isArray(j.subscriberIds) && j.subscriberIds.includes(otherId)) {
              setOtherIsFan(true)
            }
          }
        } catch { /* badge is best effort */ }
      }
      const { data: prof } = await supabase
        .from('profiles')
        .select('display_name, avatar_url, role, last_seen_at')
        .eq('id', otherId)
        .single()
      if (live && prof) {
        setOther({
          id: otherId,
          display_name: prof.display_name,
          avatar_url: prof.avatar_url,
          // Meetups rebuild, Phase 0: no contact details are read
          // or shown in a thread any more. The other person's
          // WhatsApp number is never selected here.
          last_seen_at: (prof as { last_seen_at?: string | null }).last_seen_at ?? null,
          isProvider: prof.role === 'model',
        })
      }

      // Their published rating, so both sides see who they are dealing
      // with (the Bybit habit). RLS only returns published reviews.
      const { data: theirReviews } = await supabase
        .from('reviews')
        .select('rating')
        .eq('reviewee_id', otherId)
        .eq('status', 'published')
      if (live && theirReviews && theirReviews.length > 0) {
        const avg = theirReviews.reduce((s, r) => s + (r.rating ?? 0), 0) / theirReviews.length
        setOtherRating({ avg: Math.round(avg * 10) / 10, count: theirReviews.length })
      }

      // Newest 50 only: earlier history pages in on scroll to
      // top (loadEarlier), so a long thread never loads whole.
      const { data: history } = await supabase
        .from('messages')
        .select(MSG_COLS)
        .eq('connection_id', connectionId)
        .order('created_at', { ascending: false })
        .limit(50)
      if (live) setHasEarlier((history ?? []).length >= 50)
      const fresh = ((history ?? []) as Msg[])
        .slice()
        .reverse()
        .filter((m) => !m.expires_at || new Date(m.expires_at).getTime() > Date.now())
      // Phase 6: remember the first message that was unread on
      // arrival, before the mark-read write below clears it.
      // The thread renders the unread divider there, with a
      // jump pill while it sits off screen.
      const firstUnread = fresh.find((m) => m.sender_id !== user.id && !m.read_at)
      if (live && firstUnread) setFirstUnreadId(firstUnread.id)
      if (live) { setMsgs(fresh as Msg[]); setLoading(false) }
      // The msgs effect now scrolls to the bottom, smoothly,
      // so it takes a moment to land. Arm the settle timer:
      // only once it fires may the scroll handler page in
      // earlier history. Without this, the opening position
      // near the top reads as a scroll to top and a second
      // page loads on its own before the reader scrolls.
      if (live) {
        if (historySettledTimerRef.current) clearTimeout(historySettledTimerRef.current)
        historySettledTimerRef.current = setTimeout(() => {
          historySettledRef.current = true
          historySettledTimerRef.current = null
        }, 800)
      }

      // Media view state for this thread: drives my view-once blur
      // and the sender side Seen labels. RLS returns only rows I am
      // allowed to see (my own views, plus views of my media).
      // Resolve signed URLs for private chat media in one batch.
      // The server only mints for media I may actually view, so a
      // locked PPV message stays URL-less here by design.
      const privateIds = (fresh as Msg[])
        .filter((m) => isPrivateMediaPath(m.media_url))
        .map((m) => m.id)
      if (privateIds.length > 0) {
        const urls = await resolveMediaUrls(privateIds)
        if (live) setSignedUrls((prev) => ({ ...prev, ...urls }))
      }

      const mediaIds = (fresh as Msg[]).filter((m) => m.media_url).map((m) => m.id)
      if (mediaIds.length > 0) {
        const { data: views } = await supabase
          .from('media_views')
          .select('message_id, viewer_id')
          .in('message_id', mediaIds)
        if (live && views) {
          setMediaViews(views as { message_id: string; viewer_id: string }[])
        }
      }
      // Mark their messages as read (best effort; read_at drives
      // unread badges), and stamp delivery in the same write: the
      // thread being open means the messages both landed and were
      // seen, so their sender's ticks can go straight to read.
      const nowIso = new Date().toISOString()
      supabase
        .from('messages')
        .update({ read_at: nowIso, delivered_at: nowIso })
        .eq('connection_id', connectionId)
        .neq('sender_id', user.id)
        .is('read_at', null)
        .then(() => {})
      supabase
        .from('messages')
        .update({ delivered_at: nowIso })
        .eq('connection_id', connectionId)
        .neq('sender_id', user.id)
        .is('delivered_at', null)
        .then(() => {})

      // Reactions for the whole thread, grouped by message.
      const { data: reactionRows } = await supabase
        .from('message_reactions')
        .select('message_id, user_id, emoji')
        .eq('connection_id', connectionId)
      if (live && reactionRows) {
        const grouped: Record<string, ReactionRow[]> = {}
        for (const r of reactionRows as ReactionRow[]) {
          ;(grouped[r.message_id] ??= []).push(r)
        }
        setReactions(grouped)
      }

      // Realtime: new messages in this thread, plus read flips so
      // the sender's Seen lands live.
      const channel = supabase
        .channel(`thread-${connectionId}`)
        .on(
          'postgres_changes',
          { event: 'INSERT', schema: 'public', table: 'messages', filter: `connection_id=eq.${connectionId}` },
          (payload) => {
            const m = payload.new as Msg
            if (m.expires_at && new Date(m.expires_at).getTime() <= Date.now()) return
            // Private media paths never travel through realtime to
            // the other side: the receiving component resolves its
            // own signed URL from the id alone, and the server
            // refuses when the media is locked and unpaid.
            if (isPrivateMediaPath(m.media_url) && m.sender_id !== user.id) m.media_url = null
            if (m.sender_id !== user.id) {
              // The thread is open on my screen: this message is
              // read the moment it lands. Mark it (policy 085 lets
              // a party update read_at on messages sent to them)
              // so the badges agree with what I am looking at.
              m.read_at = new Date().toISOString()
              m.delivered_at = m.read_at
              supabase
                .from('messages')
                .update({ read_at: m.read_at, delivered_at: m.delivered_at })
                .eq('id', m.id)
                .is('read_at', null)
                .then(() => {})
            }
            if (live)
              setMsgs((prev) => {
                if (prev.some((x) => x.id === m.id)) return prev
                // Phase 6: my own send can beat its response
                // back here. When the row carries the client_id
                // of a pending outbox bubble, the bubble becomes
                // the row in place instead of gaining a twin.
                const cid = (m as Msg).client_id
                if (cid) {
                  const idx = prev.findIndex((x) => x._pending && x.client_id === cid)
                  if (idx >= 0) {
                    const next = [...prev]
                    next[idx] = m
                    return next
                  }
                }
                return [...prev, m]
              })
          }
        )
        .on(
          'postgres_changes',
          { event: 'UPDATE', schema: 'public', table: 'messages', filter: `connection_id=eq.${connectionId}` },
          (payload) => {
            const m = payload.new as Msg
            if (live) {
              setMsgs((prev) =>
                prev.map((x) =>
                  x.id === m.id
                    ? {
                        ...x,
                        body: m.body ?? x.body,
                        media_url: m.media_url ?? x.media_url,
                        waveform: m.waveform ?? x.waveform,
                        read_at: m.read_at ?? x.read_at,
                        delivered_at: m.delivered_at ?? x.delivered_at,
                        edited_at: m.edited_at ?? x.edited_at,
                        deleted_at: m.deleted_at ?? x.deleted_at,
                        unlocked_by: m.unlocked_by ?? x.unlocked_by,
                      }
                    : x,
                ),
              )
            }
          }
        )
        .on('broadcast', { event: 'typing' }, (payload) => {
          const from = (payload as { payload?: { user?: string } })?.payload?.user
          if (!from || from === user.id || !live) return
          setPeerTyping(true)
          if (peerTypingTimerRef.current) clearTimeout(peerTypingTimerRef.current)
          peerTypingTimerRef.current = setTimeout(() => setPeerTyping(false), 3200)
        })
        .subscribe()
      typingChannelRef.current = channel as unknown as { send: (args: Record<string, unknown>) => void }
      return () => { supabase.removeChannel(channel) }
    })()
    return () => {
      live = false
      if (historySettledTimerRef.current) {
        clearTimeout(historySettledTimerRef.current)
        historySettledTimerRef.current = null
      }
    }
  }, [connectionId, router])

  // Reactions: refetch the thread's set (small at this scale) and
  // keep it live off its own realtime channel.
  const refreshReactions = async () => {
    const { data } = await createClient()
      .from('message_reactions')
      .select('message_id, user_id, emoji')
      .eq('connection_id', connectionId)
    if (data) {
      const grouped: Record<string, ReactionRow[]> = {}
      for (const r of data as ReactionRow[]) {
        ;(grouped[r.message_id] ??= []).push(r)
      }
      setReactions(grouped)
    }
  }
  const refreshReactionsRef = useRef(refreshReactions)
  refreshReactionsRef.current = refreshReactions

  useEffect(() => {
    const supabase = createClient()
    const ch = supabase
      .channel(`reactions-${connectionId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'message_reactions', filter: `connection_id=eq.${connectionId}` },
        () => { void refreshReactionsRef.current() },
      )
      .subscribe()
    return () => { supabase.removeChannel(ch) }
  }, [connectionId])

  // Resolve signed URLs for private media that arrived after the
  // first load (realtime inserts, voice notes included).
  const resolvingRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    const missing = msgs
      .filter((m) => isPrivateMediaPath(m.media_url) && !signedUrls[m.id] && !resolvingRef.current.has(m.id))
      .map((m) => m.id)
    if (missing.length === 0) return
    missing.forEach((id) => resolvingRef.current.add(id))
    void resolveMediaUrls(missing).then((urls) => {
      if (Object.keys(urls).length > 0) setSignedUrls((prev) => ({ ...prev, ...urls }))
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [msgs])

  // Re-signing (owner decision, 2026-12-06): chat media URLs are
  // signed at 600 seconds, so a URL minted when the thread opened
  // dies while a long thread stays open. Two refresh paths keep
  // media alive without any polling: a media element that fails
  // to load calls resignMedia, and a media bubble that scrolls
  // back into view with a stale URL (older than the resolver's
  // 8 minute freshness window) is re-signed on the spot.
  const resignMedia = (id: string) => {
    void resolveMediaUrls([id], true).then((urls) => {
      const u = urls[id]
      if (u) setSignedUrls((prev) => (prev[id] === u ? prev : { ...prev, [id]: u }))
    })
  }
  const resignMediaRef = useRef(resignMedia)
  resignMediaRef.current = resignMedia

  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return
    const seen = new Map<string, Element>()
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          const id = (entry.target as HTMLElement).dataset.msgId
          if (!id) continue
          const m = msgsRef.current.find((x) => x.id === id)
          if (m && isPrivateMediaPath(m.media_url) && mediaUrlStale(id)) {
            resignMediaRef.current(id)
          }
        }
      },
      { rootMargin: '200px' },
    )
    const mo = new MutationObserver(() => {
      document.querySelectorAll('[data-msg-id]').forEach((el) => {
        const id = (el as HTMLElement).dataset.msgId
        if (id && !seen.has(id)) {
          seen.set(id, el)
          io.observe(el)
        }
      })
    })
    mo.observe(document.body, { childList: true, subtree: true })
    document.querySelectorAll('[data-msg-id]').forEach((el) => {
      const id = (el as HTMLElement).dataset.msgId
      if (id && !seen.has(id)) {
        seen.set(id, el)
        io.observe(el)
      }
    })
    return () => {
      io.disconnect()
      mo.disconnect()
    }
  }, [])

  const jumpToMessage = (id: string | null | undefined) => {
    if (!id) return
    const el = document.querySelector(`[data-msg-id="${id}"]`)
    if (!el) {
      showToast('That message is further up the thread.')
      return
    }
    el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    setHighlightId(id)
    setTimeout(() => setHighlightId((cur) => (cur === id ? null : cur)), 1500)
  }

  /**
   * Load the next page of earlier history: 50 messages older
   * than the oldest one on screen (keyset on created_at),
   * prepended with the scroll position kept, so reading up a
   * long thread never jumps. Signed URLs for the new batch
   * resolve through the same effect new messages use.
   */
  const loadEarlier = async () => {
    if (loadingEarlierRef.current || !hasEarlier || msgs.length === 0) return
    loadingEarlierRef.current = true
    setLoadingEarlier(true)
    const supabase = createClient()
    const oldest = msgs[0]
    const { data } = await supabase
      .from('messages')
      .select(MSG_COLS)
      .eq('connection_id', connectionId)
      .lt('created_at', oldest.created_at)
      .order('created_at', { ascending: false })
      .limit(50)
    const rows = (data ?? []) as Msg[]
    if (rows.length < 50) setHasEarlier(false)
    const batch = rows
      .slice()
      .reverse()
      .filter((m) => !m.expires_at || new Date(m.expires_at).getTime() > Date.now())
    if (batch.length > 0) {
      const mediaIds = batch.filter((m) => m.media_url).map((m) => m.id)
      if (mediaIds.length > 0) {
        const { data: views } = await supabase
          .from('media_views')
          .select('message_id, viewer_id')
          .in('message_id', mediaIds)
        if (views) {
          setMediaViews((prev) => {
            const merged = [...prev]
            for (const v of views as { message_id: string; viewer_id: string }[]) {
              if (!merged.some((x) => x.message_id === v.message_id && x.viewer_id === v.viewer_id)) {
                merged.push(v)
              }
            }
            return merged
          })
        }
      }
      const el = scrollRef.current
      const prevHeight = el?.scrollHeight ?? 0
      suppressScrollRef.current = true
      setMsgs((prev) => {
        const known = new Set(prev.map((x) => x.id))
        return [...batch.filter((m) => !known.has(m.id)), ...prev]
      })
      requestAnimationFrame(() => {
        const el2 = scrollRef.current
        if (el2) el2.scrollTop += el2.scrollHeight - prevHeight
        // The in-flight flag stays up until the restored
        // position is in place, so the scroll event this
        // assignment fires cannot start another load. The
        // restored position is in any case the reader's old
        // offset plus a full page of height, far past the
        // scroll handler's near-top gate.
        loadingEarlierRef.current = false
        setLoadingEarlier(false)
      })
      return
    }
    loadingEarlierRef.current = false
    setLoadingEarlier(false)
  }

  const loadEarlierRef = useRef(loadEarlier)
  loadEarlierRef.current = loadEarlier

  /**
   * Report a single message from a meetup thread: the existing
   * report flow, carrying the meetup and the message id in the
   * details so the admin queue can pull the exact message.
   */
  const reportMessage = async (reason: string) => {
    if (!reportMsgFor || !other?.id) return
    const target = reportMsgFor
    setReportMsgFor(null)
    try {
      const res = await fetch('/api/reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider_id: other.id,
          reason,
          details: `Reported message in a meetup chat. Message id: ${target.id}`,
          ...(meetupId ? { meetup_id: meetupId } : {}),
        }),
      })
      showToast(res.ok ? MEETUP_COPY.reportReceived : MEETUP_COPY.failed)
    } catch {
      showToast(MEETUP_COPY.failed)
    }
  }

  const reactTo = async (msg: Msg, emoji: string) => {
    if (!me) return
    const mine = (reactions[msg.id] ?? []).find((r) => r.user_id === me)
    // Optimistic: the badge moves before the network answers.
    setReactions((prev) => {
      const list = (prev[msg.id] ?? []).filter((r) => r.user_id !== me)
      if (!mine || mine.emoji !== emoji) list.push({ message_id: msg.id, user_id: me, emoji })
      return { ...prev, [msg.id]: list }
    })
    const supabase = createClient()
    if (mine && mine.emoji === emoji) {
      await supabase.from('message_reactions').delete().eq('message_id', msg.id).eq('user_id', me)
    } else {
      await supabase
        .from('message_reactions')
        .upsert(
          { message_id: msg.id, connection_id: connectionId, user_id: me, emoji },
          { onConflict: 'message_id,user_id' },
        )
    }
  }

  const deleteForEveryone = async (msg: Msg) => {
    setActionsFor(null)
    const stamp = new Date().toISOString()
    setMsgs((prev) => prev.map((x) => (x.id === msg.id ? { ...x, deleted_at: stamp } : x)))
    const { error } = await createClient()
      .from('messages')
      .update({ deleted_at: stamp })
      .eq('id', msg.id)
      .eq('sender_id', me ?? '')
    if (error) {
      setMsgs((prev) => prev.map((x) => (x.id === msg.id ? { ...x, deleted_at: null } : x)))
      showToast('Could not delete that message. Please try again.')
    }
  }

  const startEdit = (msg: Msg) => {
    setActionsFor(null)
    setReplyTarget(null)
    setEditTarget(msg)
    setInput(msg.body)
    setTimeout(() => inputRef.current?.focus(), 60)
  }

  useEffect(() => {
    // Prepending an earlier page must not yank the reader to
    // the bottom: loadEarlier restores the scroll position
    // itself and sets this flag for the render it causes.
    if (suppressScrollRef.current) {
      suppressScrollRef.current = false
      return
    }
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [msgs])

  // Photos and videos grow their bubbles when they finish
  // loading, after the scroll above has already run, which
  // left the newest bubble's tail clipped under the composer.
  // While the reader is at (or near) the bottom, re-pin on
  // every media load.
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const onLoad = (e: Event) => {
      const t = e.target as HTMLElement | null
      if (!t || (t.tagName !== 'IMG' && t.tagName !== 'VIDEO')) return
      const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 180
      if (nearBottom) bottomRef.current?.scrollIntoView()
    }
    el.addEventListener('load', onLoad, true)
    return () => el.removeEventListener('load', onLoad, true)
  }, [])

  /**
   * Every thread sends through POST /api/chat/send: the server
   * checks membership, the writable rule, the rate limit and
   * the contact and solicitation scans before writing, the
   * database refuses direct inserts into meetup threads, and
   * the push goes from the server with fixed copy. The route
   * answers with the stored row, or with the plain sentence
   * that stopped the message.
   */
  const sendViaServer = async (
    payload: Record<string, unknown>,
  ): Promise<{ row: Msg | null; error: string | null; status: number }> => {
    try {
      const res = await fetch('/api/chat/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ connectionId, ...payload }),
      })
      const j = (await res.json()) as { message?: Msg; error?: string }
      if (!res.ok) return { row: null, error: j.error ?? MEETUP_COPY.failed, status: res.status }
      return { row: j.message ?? null, error: null, status: res.status }
    } catch {
      // Status 0 marks a network failure (offline, DNS, the
      // request never landed): the outbox keeps those and
      // retries. A server refusal (any real status) is final:
      // its sentence is the answer.
      return { row: null, error: MEETUP_COPY.failed, status: 0 }
    }
  }

  /**
   * Ask the server to prepare a just-uploaded voice note
   * (Phase 6): webm and ogg become AAC m4a every phone can
   * play, and the real waveform peaks come back. Best effort:
   * a failure returns null and the note sends as recorded.
   */
  const finalizeVoice = async (
    path: string,
    durationSeconds: number | null,
  ): Promise<{ path: string; waveform: number[]; durationSeconds: number } | null> => {
    try {
      const res = await fetch('/api/chat/voice-finalize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          path,
          ...(durationSeconds ? { durationSeconds } : {}),
        }),
      })
      if (!res.ok) return null
      const j = (await res.json()) as {
        path?: string
        waveform?: number[]
        durationSeconds?: number
      }
      if (!j.path) return null
      return {
        path: j.path,
        waveform: j.waveform ?? [],
        durationSeconds: j.durationSeconds ?? durationSeconds ?? 0,
      }
    } catch {
      return null
    }
  }

  /**
   * Deliver one outbox entry (Phase 6): upload its blob if it
   * has not landed yet (voice notes detour through finalize
   * for the transcode and waveform), then send through
   * /api/chat/send with the entry's client_id, so the server
   * dedupes a retry that secretly landed. Meetup threads take
   * this same path, so their sends and flushes always pass the
   * server scan, never a direct insert.
   *
   * Outcomes: 'sent' swaps the bubble for the stored row and
   * drops the entry; 'offline' (network failure anywhere)
   * leaves the entry queued and marks the bubble "Not sent,
   * tap to retry"; 'refused' (the server answered no) drops
   * the entry and the bubble and toasts the server's sentence,
   * exactly as a refused send behaved before the outbox.
   */
  const deliverEntry = async (entryIn: OutboxEntry): Promise<'sent' | 'refused' | 'offline'> => {
    let entry = entryIn
    const tempId = `temp-${entry.clientId}`
    setMsgs((prev) =>
      prev.map((x) => (x.id === tempId ? { ...x, _pending: true, _failed: false } : x)),
    )
    const markFailed = () =>
      setMsgs((prev) =>
        prev.map((x) => (x.id === tempId ? { ...x, _pending: false, _failed: true } : x)),
      )
    try {
      let mediaUrl = entry.uploadedPath ?? null
      let waveform = entry.waveform ?? null
      let durationSeconds = entry.durationSeconds ?? null
      let previewUrl: string | null = null
      if (entry.kind === 'voice' && !mediaUrl) {
        if (!entry.blob) return 'refused'
        const mime = entry.blobType || entry.blob.type || 'audio/webm'
        const ext = mime.includes('mp4') ? 'm4a' : mime.includes('ogg') ? 'ogg' : 'webm'
        const up = await uploadChatBlob(entry.blob, ext, mime)
        mediaUrl = up.path
        previewUrl = up.previewUrl
        const fin = await finalizeVoice(up.path, durationSeconds)
        if (fin) {
          mediaUrl = fin.path
          waveform = fin.waveform
          durationSeconds = fin.durationSeconds || durationSeconds
        }
        entry = { ...entry, uploadedPath: mediaUrl, waveform }
        await outboxPut(entry)
      } else if (entry.kind === 'media' && !mediaUrl) {
        if (!entry.blob) return 'refused'
        const file =
          entry.blob instanceof File
            ? entry.blob
            : new File([entry.blob], entry.fileName ?? 'media', { type: entry.blob.type })
        const up = await uploadChatMedia(file)
        mediaUrl = up.path
        previewUrl = up.previewUrl
        entry = { ...entry, uploadedPath: mediaUrl }
        await outboxPut(entry)
      }
      const via = await sendViaServer({
        body: entry.body,
        clientId: entry.clientId,
        ...(mediaUrl
          ? {
              mediaUrl,
              mediaType:
                entry.kind === 'voice' ? 'audio' : entry.kind === 'media' ? entry.mediaType ?? undefined : undefined,
              ...(durationSeconds ? { mediaDurationSeconds: durationSeconds } : {}),
            }
          : {}),
        ...(waveform && waveform.length > 0 ? { waveform } : {}),
        ...(entry.replyToId
          ? { replyToId: entry.replyToId, replySnapshot: entry.replySnapshot ?? undefined }
          : {}),
        ...(entry.expiresAt ? { expiresAt: entry.expiresAt } : {}),
      })
      if (via.row) {
        const m = via.row as Msg
        if (previewUrl) setSignedUrls((prev) => ({ ...prev, [m.id]: previewUrl }))
        setMsgs((prev) => {
          const without = prev.filter((x) => x.id !== tempId)
          return without.some((x) => x.id === m.id) ? without : [...without, m]
        })
        await outboxRemove(entry.clientId)
        return 'sent'
      }
      if (via.status === 0) {
        markFailed()
        return 'offline'
      }
      await outboxRemove(entry.clientId)
      setMsgs((prev) => prev.filter((x) => x.id !== tempId))
      showToast(via.error ?? 'That message did not send. Please try again.')
      return 'refused'
    } catch {
      markFailed()
      return 'offline'
    }
  }
  const deliverEntryRef = useRef(deliverEntry)
  deliverEntryRef.current = deliverEntry

  /** Flush this thread's outbox, oldest first, stopping at the
   * first entry the network will not carry. */
  const flushOutbox = async () => {
    if (flushingRef.current) return
    flushingRef.current = true
    try {
      const entries = await outboxList(connectionId)
      for (const entry of entries) {
        const r = await deliverEntryRef.current(entry)
        if (r === 'offline') break
      }
    } finally {
      flushingRef.current = false
    }
  }
  const flushOutboxRef = useRef(flushOutbox)
  flushOutboxRef.current = flushOutbox

  /** Tap to retry on a "Not sent" bubble: redeliver its outbox
   * entry. If the entry is gone (the in-memory fallback lost
   * it on a reload), a text bubble rebuilds its entry from the
   * bubble itself; the client_id is unchanged either way, so
   * the server still dedupes. */
  const retryFailed = async (m: Msg) => {
    const cid = m._clientId ?? m.client_id ?? undefined
    if (!cid || m._pending) return
    const entries = await outboxList(connectionId)
    const entry = entries.find((e) => e.clientId === cid)
    if (entry) {
      await deliverEntry(entry)
      return
    }
    if (!m.media_url) {
      const rebuilt: OutboxEntry = {
        clientId: cid,
        connectionId,
        kind: 'text',
        body: m.body,
        replyToId: m.reply_to_id ?? null,
        replySnapshot: m.reply_snapshot ?? null,
        expiresAt: m.expires_at ?? null,
        createdAt: Date.now(),
      }
      await outboxPut(rebuilt)
      await deliverEntry(rebuilt)
    }
  }

  // Restore this thread's queued bubbles on open, then flush:
  // on the online event, on a 10 second timer, and whenever
  // the app returns to the foreground (the brief's three
  // triggers), plus once on mount.
  const restoredOutboxRef = useRef(false)
  useEffect(() => {
    if (!me || restoredOutboxRef.current) return
    restoredOutboxRef.current = true
    let cancelled = false
    void (async () => {
      const entries = await outboxList(connectionId)
      if (cancelled || entries.length === 0) return
      const previews: Record<string, string> = {}
      for (const e of entries) {
        if (e.blob) {
          try {
            previews[`temp-${e.clientId}`] = URL.createObjectURL(e.blob)
          } catch {
            /* preview is decoration */
          }
        }
      }
      if (Object.keys(previews).length > 0) {
        setSignedUrls((prev) => ({ ...prev, ...previews }))
      }
      const temps: Msg[] = entries.map((e) => ({
        id: `temp-${e.clientId}`,
        sender_id: me,
        body: e.body,
        created_at: new Date(e.createdAt).toISOString(),
        media_url: previews[`temp-${e.clientId}`] ?? null,
        media_type: e.kind === 'voice' ? 'audio' : e.kind === 'media' ? e.mediaType ?? null : null,
        media_duration_seconds: e.durationSeconds ?? null,
        reply_to_id: e.replyToId ?? null,
        reply_snapshot: e.replySnapshot ?? null,
        expires_at: e.expiresAt ?? null,
        client_id: e.clientId,
        _pending: false,
        _failed: true,
        _clientId: e.clientId,
      }))
      setMsgs((prev) => {
        const add = temps.filter(
          (t) => !prev.some((x) => x.id === t.id || (!!t.client_id && x.client_id === t.client_id)),
        )
        if (add.length === 0) return prev
        return [...prev, ...add].sort((a, b) => a.created_at.localeCompare(b.created_at))
      })
      void flushOutboxRef.current()
    })()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me, connectionId])

  useEffect(() => {
    const kick = () => {
      void flushOutboxRef.current()
    }
    const onVis = () => {
      if (document.visibilityState === 'visible') kick()
    }
    window.addEventListener('online', kick)
    document.addEventListener('visibilitychange', onVis)
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') kick()
    }, 10_000)
    return () => {
      window.removeEventListener('online', kick)
      document.removeEventListener('visibilitychange', onVis)
      clearInterval(t)
    }
  }, [])

  const send = async (body: string) => {
    const text = body.trim()
    if (!text || !me || sending || !active) return

    // Edit mode: the composer is holding an existing message.
    // Every edit goes through POST /api/chat/edit: the server
    // checks ownership, the 15 minute window, the thread
    // writable rule and the scans before it writes, and
    // migration 112 removed the direct client update grant, so
    // there is no other way for an edit to land.
    if (editTarget) {
      const target = editTarget
      const previousBody = target.body
      setSending(true)
      setMsgs((prev) =>
        prev.map((x) => (x.id === target.id ? { ...x, body: text.slice(0, 1000), edited_at: new Date().toISOString() } : x)),
      )
      try {
        const res = await fetch('/api/chat/edit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ messageId: target.id, body: text.slice(0, 1000) }),
        })
        const j = (await res.json()) as { message?: Msg; error?: string }
        if (!res.ok) {
          setMsgs((prev) => prev.map((x) => (x.id === target.id ? { ...x, body: previousBody } : x)))
          showToast(j.error ?? MEETUP_COPY.failed)
        } else {
          if (j.message) {
            const saved = j.message
            setMsgs((prev) => prev.map((x) => (x.id === target.id ? { ...x, ...saved } : x)))
          }
          setEditTarget(null)
          setInput('')
        }
      } catch {
        setMsgs((prev) => prev.map((x) => (x.id === target.id ? { ...x, body: previousBody } : x)))
        showToast(MEETUP_COPY.failed)
      }
      setSending(false)
      return
    }

    setSending(true)
    // WhatsApp feel with the Phase 6 outbox: the composer
    // mints a client_id, the entry queues first, and the
    // bubble appears at once with a clock tick. deliverEntry
    // swaps in the stored row on success; on a network failure
    // the bubble stays as "Not sent, tap to retry" and the
    // outbox flushes it later; on a server refusal the bubble
    // goes away and the server's sentence toasts, as before.
    const quote = replyTarget
    const clientId = newClientId()
    const entry: OutboxEntry = {
      clientId,
      connectionId,
      kind: 'text',
      body: text.slice(0, 1000),
      replyToId: quote?.id ?? null,
      replySnapshot: quote ? snapshotOf(quote) : null,
      expiresAt:
        !isMeetupThread && disappearing
          ? new Date(Date.now() + 24 * 3600 * 1000).toISOString()
          : null,
      createdAt: Date.now(),
    }
    await outboxPut(entry)
    const temp: Msg = {
      id: `temp-${clientId}`,
      sender_id: me,
      body: entry.body,
      created_at: new Date().toISOString(),
      reply_to_id: entry.replyToId ?? null,
      reply_snapshot: entry.replySnapshot ?? null,
      expires_at: entry.expiresAt ?? null,
      client_id: clientId,
      _pending: true,
      _clientId: clientId,
    }
    setMsgs((prev) => [...prev, temp])
    setInput('')
    setReplyTarget(null)
    setShowTemplates(false)
    const outcome = await deliverEntry(entry)
    if (outcome === 'refused') {
      // The server's sentence already toasted inside
      // deliverEntry; give the words back, as a refused send
      // always has.
      setInput(text)
      if (quote) setReplyTarget(quote)
    }
    setSending(false)
  }

  // Voice notes: record in the composer, upload the blob into the
  // same private bucket as photos, insert as media_type 'audio'.
  const startRecording = async () => {
    if (!active || recording) return
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      // Phase 6 mime order: mp4 first, so iPhones record AAC
      // in an m4a-shaped file every phone can play. webm stays
      // as the later fallback for browsers without mp4, and the
      // server transcodes those at finalize time.
      const mime = ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm;codecs=opus', 'audio/webm']
        .find((t) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(t)) ?? ''
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined)
      recordChunksRef.current = []
      recordCancelledRef.current = false
      rec.ondataavailable = (e) => { if (e.data.size > 0) recordChunksRef.current.push(e.data) }
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop())
        if (recordTimerRef.current) clearInterval(recordTimerRef.current)
        setRecording(false)
        const secs = Math.max(1, Math.round((Date.now() - recordStartedAtRef.current) / 1000))
        if (recordCancelledRef.current) return
        const type = rec.mimeType || 'audio/webm'
        const blob = new Blob(recordChunksRef.current, { type })
        void sendVoiceNote(blob, type, secs)
      }
      recorderRef.current = rec
      recordStartedAtRef.current = Date.now()
      setRecordSecs(0)
      setRecording(true)
      recordTimerRef.current = setInterval(() => {
        setRecordSecs(Math.floor((Date.now() - recordStartedAtRef.current) / 1000))
      }, 500)
      rec.start(250)
    } catch {
      showToast('Microphone access was blocked. Allow the microphone to send a voice note.')
    }
  }

  const stopRecording = (cancel: boolean) => {
    recordCancelledRef.current = cancel
    recorderRef.current?.stop()
  }

  const sendVoiceNote = async (blob: Blob, mimeType: string, secs: number) => {
    if (!me || !active) return
    // Phase 6: a voice note is an outbox entry like a text.
    // The bubble appears at once with the local recording as
    // its preview; deliverEntry uploads it, runs it through
    // /api/chat/voice-finalize (transcode to m4a plus the real
    // waveform), and sends it with its client_id. Offline, the
    // blob waits in the outbox (under the 5 MB cap) and the
    // bubble reads "Not sent, tap to retry".
    const quote = replyTarget
    const clientId = newClientId()
    const previewUrl = URL.createObjectURL(blob)
    const entry: OutboxEntry = {
      clientId,
      connectionId,
      kind: 'voice',
      body: 'Voice note',
      replyToId: quote?.id ?? null,
      replySnapshot: quote ? snapshotOf(quote) : null,
      expiresAt:
        !isMeetupThread && disappearing
          ? new Date(Date.now() + 24 * 3600 * 1000).toISOString()
          : null,
      blob,
      blobType: mimeType,
      mediaType: 'audio',
      durationSeconds: secs,
      createdAt: Date.now(),
    }
    await outboxPut(entry)
    const tempId = `temp-${clientId}`
    const temp: Msg = {
      id: tempId,
      sender_id: me,
      body: 'Voice note',
      created_at: new Date().toISOString(),
      media_url: previewUrl,
      media_type: 'audio',
      media_duration_seconds: secs,
      reply_to_id: entry.replyToId ?? null,
      reply_snapshot: entry.replySnapshot ?? null,
      expires_at: entry.expiresAt ?? null,
      client_id: clientId,
      _pending: true,
      _clientId: clientId,
    }
    setSignedUrls((prev) => ({ ...prev, [tempId]: previewUrl }))
    setMsgs((prev) => [...prev, temp])
    setReplyTarget(null)
    await deliverEntry(entry)
  }

  const broadcastTyping = () => {
    const now = Date.now()
    if (now - lastTypingSentRef.current < 2500) return
    lastTypingSentRef.current = now
    try {
      typingChannelRef.current?.send({ type: 'broadcast', event: 'typing', payload: { user: me } })
    } catch {
      /* typing is decoration; never let it break sending */
    }
  }

  // Send a free photo or video: upload to the private bucket,
  // then insert the message with the storage path.
  const uploadAndSendMedia = async (file: File) => {
    if (!me || uploading || !active) return
    if (file.size > 50 * 1024 * 1024) {
      showToast('That file is too large. Please keep media under 50MB.')
      return
    }
    // Phase 6: a file under the 5 MB outbox cap queues like a
    // text, bubble first, so a dropped connection keeps the
    // photo instead of losing it. Bigger files keep the direct
    // path below: they were never promised a queue.
    if (file.size <= OUTBOX_BLOB_LIMIT) {
      const isVideo = file.type.startsWith('video/')
      const clientId = newClientId()
      const previewUrl = URL.createObjectURL(file)
      const entry: OutboxEntry = {
        clientId,
        connectionId,
        kind: 'media',
        body: isVideo ? 'Video' : 'Photo',
        expiresAt:
          !isMeetupThread && disappearing
            ? new Date(Date.now() + 24 * 3600 * 1000).toISOString()
            : null,
        blob: file,
        blobType: file.type,
        fileName: file.name,
        mediaType: isVideo ? 'video' : 'image',
        createdAt: Date.now(),
      }
      await outboxPut(entry)
      const tempId = `temp-${clientId}`
      const temp: Msg = {
        id: tempId,
        sender_id: me,
        body: entry.body,
        created_at: new Date().toISOString(),
        media_url: previewUrl,
        media_type: entry.mediaType ?? null,
        expires_at: entry.expiresAt ?? null,
        client_id: clientId,
        _pending: true,
        _clientId: clientId,
      }
      setSignedUrls((prev) => ({ ...prev, [tempId]: previewUrl }))
      setMsgs((prev) => [...prev, temp])
      await deliverEntry(entry)
      return
    }
    setUploading(true)
    try {
      const { path, previewUrl } = await uploadChatMedia(file)
      const via = await sendViaServer({
        body: file.type.startsWith('video/') ? 'Video' : 'Photo',
        mediaUrl: path,
        mediaType: file.type.startsWith('video/') ? 'video' : 'image',
        ...(!isMeetupThread && disappearing
          ? { expiresAt: new Date(Date.now() + 24 * 3600 * 1000).toISOString() }
          : {}),
      })
      const row = via.row
      if (via.error) showToast(via.error)
      if (row) {
        const m = row as Msg
        // Own upload: show it at once with the local preview URL
        // instead of waiting for a resolution round trip. The
        // server-minted signed URL takes over on the next resolve.
        setSignedUrls((prev) => ({ ...prev, [m.id]: previewUrl }))
        setMsgs((prev) => (prev.some((x) => x.id === m.id) ? prev : [...prev, m]))
      }
    } catch {
      showToast('Upload failed. Please try again.')
    }
    setUploading(false)
  }

  // Upload a file as the PPV attachment: it lands in the private
  // bucket and the panel holds its path until Send locked.
  const uploadPpvFile = async (file: File) => {
    if (!me || uploading) return
    if (file.size > 50 * 1024 * 1024) {
      showToast('That file is too large. Please keep media under 50MB.')
      return
    }
    setUploading(true)
    try {
      const { path, previewUrl } = await uploadChatMedia(file)
      ppvFileTypeRef.current = file.type
      uploadUrlRef.current = previewUrl
      setPpvPreview(previewUrl)
      setPpvPath(path)
    } catch {
      showToast('Upload failed. Please try again.')
    }
    setUploading(false)
  }

  // Send the locked message with the uploaded private file. There
  // is deliberately no paste-a-URL path: locked media lives in the
  // private bucket, so nothing about it can leak or hotlink.
  const sendPpv = async () => {
    // Locked media is never part of a meetup chat.
    if (isMeetupThread) {
      showToast(MEETUP_COPY.lockedNotAllowed)
      setShowPpv(false)
      return
    }
    const price = parseInt(ppvPrice, 10)
    if (!price || price <= 0 || !me || sendingMedia) return
    const path = ppvPath
    if (!path) return
    setSendingMedia(true)
    const isVideo = ppvFileTypeRef.current.startsWith('video/') || /\.(mp4|webm|mov)$/i.test(path)
    // Locked sends go through the server route like every other
    // send: the price rides as ppvPriceCoins and the route
    // refuses it outright in a meetup thread.
    const via = await sendViaServer({
      body: 'Locked media',
      mediaUrl: path,
      mediaType: isVideo ? 'video' : 'image',
      ppvPriceCoins: price,
      viewOnce: ppvViewOnce,
    })
    const row = via.row
    setSendingMedia(false)
    if (via.error) showToast(via.error)
    if (row) {
      const m = row as Msg
      if (uploadUrlRef.current) {
        const upUrl = uploadUrlRef.current
        setSignedUrls((prev) => ({ ...prev, [m.id]: upUrl }))
      }
      setMsgs((prev) => (prev.some((x) => x.id === m.id) ? prev : [...prev, m]))
      uploadUrlRef.current = null
      setPpvPreview(null)
      setPpvViewOnce(false)
      setPpvPath(null)
      setShowPpv(false)
    }
  }

  const templates = CHAT_TEMPLATES
  // Provider quick replies belong to whoever is THIS connection's
  // provider, decided by the connection row, never by the other
  // person's account role.
  const quickReplies = viewerIsProvider ? PROVIDER_QUICK_REPLIES : null

  // Under the name: when they were last active, WhatsApp style.
  // Falls back to the connection state until their first stamp.
  const lastActiveLabel = other?.last_seen_at ? formatLastActive(other.last_seen_at) : null
  // Live layer: the presence websocket knows the moment the
  // counterpart is in the app, ahead of any stamp. "Active
  // now" from here is exact; the stamp is for when they left.
  // Presence privacy (Phase 6): the gated read answers false
  // for everyone while the viewer hides their own last active,
  // and the stamp line hides too, so the header shows no
  // presence at all in that state.
  const peerOnline = useIsOnlineGated(other?.id ?? null)
  const presenceLabel = !showLastActive ? null : peerOnline ? 'Active now' : lastActiveLabel

  // In-thread search (Phase 6): matches over the messages
  // loaded on this device, oldest first so next and previous
  // walk the thread in reading order. When nothing loaded
  // matches, the search widens by paging earlier history in
  // (the meetup rule is untouched: this searches only what
  // this member's own thread already holds on screen, and the
  // cross-thread search lives server-side in chat_search).
  const searchMatches = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!searchOpen || q.length < 2) return [] as Msg[]
    return msgs.filter((m) => !m.deleted_at && !!m.body && m.body.toLowerCase().includes(q))
  }, [searchOpen, searchQuery, msgs])

  const jumpToSearchMatch = (list: Msg[], pos: number) => {
    if (list.length === 0) return
    const clamped = ((pos % list.length) + list.length) % list.length
    setSearchPos(clamped)
    jumpToMessage(list[clamped].id)
  }

  const runSearch = async () => {
    if (searchBusy) return
    const q = searchQuery.trim().toLowerCase()
    if (q.length < 2) return
    const hit = (list: Msg[]) =>
      list.filter((m) => !m.deleted_at && !!m.body && m.body.toLowerCase().includes(q))
    if (hit(msgsRef.current).length > 0) {
      const list = hit(msgsRef.current)
      jumpToSearchMatch(list, list.length - 1)
      return
    }
    setSearchBusy(true)
    try {
      let guard = 0
      while (guard++ < 6) {
        const before = msgsRef.current.length
        await loadEarlierRef.current()
        if (msgsRef.current.length === before) break
        if (hit(msgsRef.current).length > 0) break
      }
      const list = hit(msgsRef.current)
      if (list.length > 0) jumpToSearchMatch(list, list.length - 1)
    } finally {
      setSearchBusy(false)
    }
  }

  // The media tab (Phase 6): every photo and video in this
  // thread that is open to me, and every link pasted into it.
  // Links render as plain text in the sheet, never as anchors:
  // nothing in that tab can be tapped through anywhere.
  const mediaItems = msgs.filter(
    (m) =>
      !!m.media_url &&
      (m.media_type === 'image' || m.media_type === 'video') &&
      !m.deleted_at &&
      (m.sender_id === me || (m.ppv_price_coins ?? 0) <= 0 || (m.unlocked_by ?? []).includes(me ?? '')),
  )
  const linkItems = useMemo(() => {
    const re = /(https?:\/\/[^\s]+|www\.[^\s]+)/g
    const out: { id: string; url: string; sender_id: string; created_at: string }[] = []
    for (const m of msgs) {
      if (m.deleted_at || !m.body) continue
      const found = m.body.match(re)
      if (!found) continue
      found.forEach((u, i) => {
        out.push({
          id: `${m.id}-${i}`,
          url: u.replace(/[).,]+$/, ''),
          sender_id: m.sender_id,
          created_at: m.created_at,
        })
      })
    }
    return out
  }, [msgs])

  // The unread divider's jump pill: visible only while the
  // divider itself is off screen.
  useEffect(() => {
    if (!firstUnreadId) {
      setUnreadPill(false)
      return
    }
    const el = document.querySelector('[data-unread-anchor]')
    if (!el) return
    const obs = new IntersectionObserver(
      (entries) => setUnreadPill(!entries[0].isIntersecting),
      { root: scrollRef.current ?? undefined },
    )
    obs.observe(el)
    return () => obs.disconnect()
  }, [firstUnreadId, msgs.length])

  return (
    // Full screen on mobile, WhatsApp style: the thread covers
    // the whole viewport edge to edge, so no shell background
    // band sits under the composer. Desktop keeps the in-shell
    // column it has always had.
    <div className="fixed inset-0 z-[70] flex h-[100dvh] flex-col bg-[#efe7db] lg:relative lg:inset-auto lg:z-auto lg:-mx-6 lg:-my-8 lg:h-full lg:min-h-0">
      {/* Header */}
      <div
        className="flex shrink-0 items-center gap-3 border-b border-neutral-100 bg-white px-4 py-3"
        style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }}
      >
        <Tooltip label="Back" side="bottom" align="start">
          <button onClick={() => router.back()} aria-label="Back" className="-ml-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-full hover:bg-cream">
            <ArrowLeft className="h-5 w-5 text-charcoal" />
          </button>
        </Tooltip>
        {other?.avatar_url ? (
          <img src={other.avatar_url} alt="" className="h-10 w-10 rounded-full object-cover" />
        ) : (
          <div className="flex h-10 w-10 items-center justify-center rounded-full bg-cream font-display text-neutral-400">
            {(other?.display_name?.[0] ?? '?').toUpperCase()}
          </div>
        )}
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-charcoal">
            {other?.display_name ?? 'Member'}
            {otherIsFan && <FanBadge className="ml-1.5" />}
          </p>
          <p className={`text-xs ${!loading && (peerTyping || presenceLabel === 'Active now' || (!presenceLabel && active)) ? 'text-emerald-600' : 'text-neutral-400'}`}>
            {loading
              ? 'Loading…'
              : peerTyping
                ? 'typing…'
                : presenceLabel ?? (active ? 'Connection active' : 'Connection not active')}
            {otherRating && (
              <span className="text-neutral-500"> · ★ {otherRating.avg} ({otherRating.count} review{otherRating.count === 1 ? '' : 's'})</span>
            )}
          </p>
        </div>
        <Tooltip label={CHAT_COPY.searchInChatPlaceholder} side="bottom" align="end">
          <button
            onClick={() => {
              setSearchOpen((v) => !v)
              setSearchQuery('')
              setSearchPos(0)
            }}
            aria-label={CHAT_COPY.searchInChatPlaceholder}
            className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full hover:bg-cream ${searchOpen ? 'bg-cream text-primary' : 'text-charcoal'}`}
          >
            <Search className="h-5 w-5" />
          </button>
        </Tooltip>
        <Tooltip label={CHAT_COPY.mediaTabTitle} side="bottom" align="end">
          <button
            onClick={() => setShowMediaSheet(true)}
            aria-label={CHAT_COPY.mediaTabTitle}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-charcoal hover:bg-cream"
          >
            <ImageIcon className="h-5 w-5" />
          </button>
        </Tooltip>
        {!isMeetupThread && other && !viewerIsProvider && (
          <Tooltip label={POST_COPY.tipTitle} side="bottom" align="end">
            <button
              onClick={() => setTipOpen(true)}
              aria-label={POST_COPY.tipTitle}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[#AC244D] hover:bg-cream"
            >
              <Gift className="h-5 w-5" />
            </button>
          </Tooltip>
        )}
      </div>

      {/* In-thread search (Phase 6): searches the messages
          loaded in this thread, paging earlier history in when
          nothing loaded matches. Next and previous walk the
          matches with the same jump and highlight a reply tap
          uses. */}
      {searchOpen && (
        <div className="flex shrink-0 items-center gap-2 border-b border-neutral-100 bg-white px-3 py-2">
          <div className="flex min-w-0 flex-1 items-center gap-2 rounded-full bg-cream px-3 py-2">
            <Search className="h-4 w-4 shrink-0 text-neutral-400" />
            <input
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value)
                setSearchPos(0)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  void runSearch()
                }
              }}
              placeholder={CHAT_COPY.searchInChatPlaceholder}
              className="min-w-0 flex-1 bg-transparent text-base text-charcoal outline-none placeholder:text-neutral-400 md:text-sm"
            />
            {searchQuery.trim().length >= 2 && (
              <span className="shrink-0 text-sm text-neutral-500">
                {searchBusy
                  ? 'Searching…'
                  : searchMatches.length > 0
                    ? `${Math.min(searchPos + 1, searchMatches.length)} of ${searchMatches.length}`
                    : CHAT_COPY.searchNoMatches}
              </span>
            )}
          </div>
          <button
            type="button"
            aria-label="Previous match"
            disabled={searchMatches.length === 0}
            onClick={() => jumpToSearchMatch(searchMatches, searchPos - 1)}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full hover:bg-cream disabled:opacity-40"
          >
            <ChevronUp className="h-5 w-5 text-charcoal" />
          </button>
          <button
            type="button"
            aria-label="Next match"
            disabled={searchMatches.length === 0}
            onClick={() => jumpToSearchMatch(searchMatches, searchPos + 1)}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full hover:bg-cream disabled:opacity-40"
          >
            <ChevronDown className="h-5 w-5 text-charcoal" />
          </button>
          <button
            type="button"
            aria-label="Close search"
            onClick={() => {
              setSearchOpen(false)
              setSearchQuery('')
            }}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full hover:bg-cream"
          >
            <X className="h-5 w-5 text-charcoal" />
          </button>
        </div>
      )}

      {/* Fan threads (Phase 4 mass messages): the member can mute
          her fan messages; a muted Companion's sends land quietly
          and never push. */}
      {isFanThread && !viewerIsProvider && other && (
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-neutral-100 bg-cream/60 px-4 py-2">
          <span className="text-sm font-medium text-charcoal">
            {fanMuted ? POST_COPY.massMutedNote : `Fan messages from ${other.display_name ?? 'her'}`}
          </span>
          <button
            onClick={async () => {
              const next = !fanMuted
              setFanMuted(next)
              try {
                await fetch('/api/fan-mute', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ provider_id: other.id, muted: next }),
                })
              } catch {
                setFanMuted(!next)
              }
            }}
            className="shrink-0 rounded-full bg-white px-3 py-1.5 text-sm font-semibold text-neutral-700 shadow-sm active:scale-95"
          >
            {fanMuted ? 'Unmute' : 'Mute'}
          </button>
        </div>
      )}
      {tipOpen && other && (
        <TipSheet
          to={other.id}
          toName={other.display_name ?? 'her'}
          threadId={connectionId}
          onClose={() => setTipOpen(false)}
        />
      )}

      {/* Meetup threads are masked chats: no contact details,
          everything stays inside Intima until the two meet. */}
      {isMeetupThread && (
        <div className="flex shrink-0 items-center gap-1.5 border-b border-neutral-100 bg-cream/60 px-4 py-2">
          <span className="text-sm font-semibold text-charcoal">{MEETUP_COPY.maskedChat}</span>
          <HelpTip text={MEETUP_COPY.maskedChatExplainer} />
        </div>
      )}

      {/* Fee protection + double-blind reviews: legacy threads
          only. A meetup thread holds no money, ever. */}
      {active && connInfo && !isMeetupThread && (
        <ConnectionCare
          connectionId={connectionId}
          feeState={connInfo.feeState}
          disputeDeadline={connInfo.disputeDeadline}
          feeNgn={connInfo.feeNgn}
          otherName={other?.display_name ?? 'them'}
          viewerIsClient={!viewerIsProvider}
        />
      )}

      {/* What they want, plus screening answers: providers only, so
          she can see the intent and screen before chatting */}
      {viewerIsProvider && !isMeetupThread && (intakeAnswers.length > 0 || serviceTypeLabel(connInfo?.serviceType) !== null || connInfo?.offerNgn != null) && (
        <div className="mx-auto flex w-full max-w-3xl shrink-0 flex-col items-center px-3 pt-2">
          <button
            onClick={() => setShowIntake((v) => !v)}
            className="flex w-fit max-w-full items-center gap-2 rounded-lg bg-white/90 px-2.5 py-1.5 shadow-sm"
            aria-expanded={showIntake}
          >
            <span className="text-xs font-semibold text-charcoal">
              {intakeAnswers.length > 0 ? 'Their answers' : 'Their request'}
            </span>
            <span className="text-xs font-semibold text-primary">{showIntake ? 'Hide' : 'View'}</span>
          </button>
          {showIntake && (
            <div className="mt-1.5 w-full space-y-2.5 rounded-2xl bg-white px-4 py-3 shadow-sm">
              {(serviceTypeLabel(connInfo?.serviceType) !== null || connInfo?.offerNgn != null) && (
                <div className="rounded-xl bg-primary/5 px-3 py-2.5">
                  <p className="text-sm text-charcoal">
                    {serviceTypeLabel(connInfo?.serviceType) !== null && (
                      <>Wants: <strong>{serviceTypeLabel(connInfo?.serviceType)}</strong></>
                    )}
                    {connInfo?.offerNgn != null && (
                      <>
                        {serviceTypeLabel(connInfo?.serviceType) !== null ? ' · ' : ''}
                        Offer: <strong>{formatCompactPrice(connInfo.offerNgn)}</strong>
                      </>
                    )}
                  </p>
                </div>
              )}
              {intakeAnswers.map((item, i) => (
                <div key={i} className="rounded-xl bg-cream/70 px-3 py-2.5">
                  <p className="text-xs font-semibold text-neutral-500">{item.q}</p>
                  <p className="mt-0.5 text-sm leading-relaxed text-charcoal">{item.a}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Messages: WhatsApp layout. Warm beige ground, white
          bubbles in, burgundy bubbles out, day pills between
          days, time inside the bubble. */}
      <div
        ref={scrollRef}
        onScroll={(e) => {
          // Gated until the opening scroll to the bottom has
          // settled (see historySettledRef): before that, the
          // container still sits near the top and would page
          // in earlier history on its own. The Load earlier
          // messages button calls loadEarlier directly and is
          // never gated.
          if (!historySettledRef.current) return
          if (e.currentTarget.scrollTop < 90) void loadEarlier()
        }}
        className="flex-1 overflow-y-auto px-3 py-3"
      >
        {loading ? (
          <div data-page-loader className="flex h-full items-center justify-center">
            <IntimaLoader size="lg" />
          </div>
        ) : msgs.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center">
            <p className="font-display text-lg font-semibold text-charcoal">Say hello</p>
            <p className="mt-1 max-w-xs text-sm text-neutral-500">
              Pick a template below to start the conversation. Keep it respectful.
            </p>
          </div>
        ) : (
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-1.5">
            {hasEarlier && (
              <div className="flex justify-center pb-1">
                <button
                  type="button"
                  onClick={() => void loadEarlier()}
                  disabled={loadingEarlier}
                  className="rounded-full bg-white/90 px-4 py-2 text-sm font-semibold text-charcoal shadow-sm disabled:opacity-50"
                >
                  {loadingEarlier ? 'Loading…' : 'Load earlier messages'}
                </button>
              </div>
            )}
            {msgs.map((m, i) => {
              const mine = m.sender_id === me
              const showDay = i === 0 || dayKey(msgs[i - 1].created_at) !== dayKey(m.created_at)
              const isDeleted = !!m.deleted_at
              // Read state is read_at (policy 085 made marking
              // possible at last); media views still count for
              // legacy rows that predate receipts.
              const seen =
                mine &&
                (!!m.read_at ||
                  (!!m.media_url &&
                    mediaViews.some((v) => v.message_id === m.id && v.viewer_id !== me)))
              const tickState = m._pending || m._failed
                ? 'sending'
                : seen
                  ? 'read'
                  : m.delivered_at
                    ? 'delivered'
                    : 'sent'
              const mediaOnly =
                !!m.media_url &&
                m.media_type !== 'audio' &&
                (!m.body.trim() ||
                  m.body === 'Locked media' ||
                  m.body === 'Photo' ||
                  m.body === 'Video')
              const msgReactions = reactions[m.id] ?? []
              const reactionCounts = Object.values(
                msgReactions.reduce<Record<string, { emoji: string; count: number; mine: boolean }>>((acc, r) => {
                  const cur = acc[r.emoji] ?? { emoji: r.emoji, count: 0, mine: false }
                  cur.count += 1
                  if (r.user_id === me) cur.mine = true
                  acc[r.emoji] = cur
                  return acc
                }, {}),
              )
              const original = m.reply_to_id ? msgs.find((x) => x.id === m.reply_to_id) : undefined
              const quoteLabel = isDeleted
                ? null
                : m.reply_to_id || m.reply_snapshot
                  ? original
                    ? original.deleted_at
                      ? 'Original message deleted'
                      : quoteSnippet(original)
                    : m.reply_snapshot
                      ? quoteSnippet(m.reply_snapshot)
                      : 'Message'
                  : null
              const quoteSenderId = original?.sender_id ?? m.reply_snapshot?.sender_id
              return (
                <div key={m.id} data-msg-id={m.id} className="relative">
                  {showDay && (
                    <div className="flex justify-center py-1.5">
                      <span className="rounded-lg bg-white/90 px-2.5 py-1 text-[11px] font-medium text-neutral-500 shadow-sm">
                        {dayLabel(m.created_at)}
                      </span>
                    </div>
                  )}
                  {m.id === firstUnreadId && (
                    <div
                      data-unread-anchor
                      role="separator"
                      aria-label={CHAT_COPY.unreadDivider}
                      className="flex items-center gap-2 py-1.5"
                    >
                      <span className="h-px flex-1 bg-primary/30" />
                      <span className="rounded-full bg-white px-2.5 py-1 text-[11px] font-semibold text-primary shadow-sm">
                        {CHAT_COPY.unreadDivider}
                      </span>
                      <span className="h-px flex-1 bg-primary/30" />
                    </div>
                  )}
                  <span
                    data-swipe-badge
                    aria-hidden
                    className="pointer-events-none absolute left-0.5 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full bg-white text-primary opacity-0 shadow"
                  >
                    <ReplyArrow className="h-4 w-4" />
                  </span>
                  <div
                    className={`flex ${mine ? 'justify-end' : 'justify-start'} ${reactionCounts.length > 0 ? 'pb-2.5' : ''}`}
                    style={{ touchAction: 'pan-y' }}
                    onPointerDown={(e) => {
                      swipeRef.current[m.id] = { x: e.clientX, y: e.clientY, dx: 0 }
                      if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current)
                      if (!isDeleted && !m._pending && !m._failed) {
                        longPressTimerRef.current = setTimeout(() => {
                          suppressClickUntilRef.current = Date.now() + 600
                          setActionsFor(m)
                        }, 480)
                      }
                    }}
                    onPointerMove={(e) => {
                      const st = swipeRef.current[m.id]
                      if (!st) return
                      const dx = e.clientX - st.x
                      const dy = e.clientY - st.y
                      if (Math.abs(dx) > 10 || Math.abs(dy) > 10) {
                        if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current)
                      }
                      if (dx > 0 && Math.abs(dx) > Math.abs(dy) * 1.4) {
                        st.dx = Math.min(dx, 64)
                        e.currentTarget.style.transform = `translateX(${st.dx}px)`
                        const badge = e.currentTarget.parentElement?.querySelector('[data-swipe-badge]') as HTMLElement | null
                        if (badge) badge.style.opacity = String(Math.min(1, st.dx / 52))
                      }
                    }}
                    onPointerUp={(e) => {
                      const st = swipeRef.current[m.id]
                      delete swipeRef.current[m.id]
                      if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current)
                      e.currentTarget.style.transform = ''
                      const badge = e.currentTarget.parentElement?.querySelector('[data-swipe-badge]') as HTMLElement | null
                      if (badge) badge.style.opacity = '0'
                      if (st && st.dx > 52 && !isDeleted && !m._pending && !m._failed) {
                        setReplyTarget(m)
                        setEditTarget(null)
                        setTimeout(() => inputRef.current?.focus(), 60)
                      }
                    }}
                    onPointerCancel={(e) => {
                      delete swipeRef.current[m.id]
                      if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current)
                      e.currentTarget.style.transform = ''
                    }}
                    onClickCapture={(e) => {
                      if (Date.now() < suppressClickUntilRef.current) {
                        e.preventDefault()
                        e.stopPropagation()
                      }
                    }}
                  >
                    <div
                      className={
                        isDeleted
                          ? `max-w-[82%] rounded-xl px-3 py-2 text-[15px] italic shadow-sm ${
                              mine ? 'rounded-tr-sm bg-primary/50 text-white/85' : 'rounded-tl-sm bg-white/80 text-neutral-400'
                            }`
                          : mediaOnly
                            ? `relative w-[78%] max-w-[290px] overflow-hidden rounded-xl p-[3px] shadow-sm ${
                                mine ? 'rounded-tr-sm bg-primary text-white' : 'rounded-tl-sm bg-white text-charcoal'
                              } ${highlightId === m.id ? 'ring-2 ring-gold' : ''}`
                            : `relative max-w-[82%] rounded-xl px-2.5 pb-1.5 pt-2 text-[15px] leading-relaxed shadow-sm ${
                                mine
                                  ? 'rounded-tr-sm bg-primary text-white'
                                  : 'rounded-tl-sm bg-white text-charcoal'
                              } ${highlightId === m.id ? 'ring-2 ring-gold' : ''}`
                      }
                    >
                      {isDeleted ? (
                        <p className="px-1">This message was deleted</p>
                      ) : (
                        <>
                          {quoteLabel !== null && (
                            <button
                              type="button"
                              onClick={() => jumpToMessage(m.reply_to_id)}
                              className={`mb-1.5 block w-full rounded-lg border-l-4 border-gold px-2 py-1.5 text-left ${
                                mine ? 'bg-black/15' : 'bg-black/[0.04]'
                              }`}
                            >
                              <span className={`block text-xs font-bold ${mine ? 'text-gold' : 'text-primary'}`}>
                                {quoteSenderId === me ? 'You' : (other?.display_name ?? 'Them')}
                              </span>
                              <span className={`block truncate text-sm ${mine ? 'text-white/80' : 'text-neutral-500'}`}>
                                {quoteLabel}
                              </span>
                            </button>
                          )}
                          {!mediaOnly && m.body.trim() && m.body !== 'Locked media' && m.media_type !== 'audio' ? (
                            <p className="whitespace-pre-wrap px-1">{m.body}</p>
                          ) : null}
                          {m.media_url && m.media_type === 'audio' ? (
                            <VoiceNote
                              src={signedUrls[m.id]}
                              durationSeconds={m.media_duration_seconds}
                              mine={mine}
                              played={!!m.read_at}
                              waveform={m.waveform}
                              onResign={() => resignMedia(m.id)}
                              onTranscodeRetry={async () => {
                                // The stored file would not
                                // play on this device: ask the
                                // server to convert it, then let
                                // the signed URL resolve again
                                // against the new path.
                                try {
                                  const res = await fetch('/api/chat/voice-finalize', {
                                    method: 'POST',
                                    headers: { 'Content-Type': 'application/json' },
                                    body: JSON.stringify({ messageId: m.id }),
                                  })
                                  if (!res.ok) return false
                                  const j = (await res.json()) as {
                                    path?: string
                                    waveform?: number[]
                                  }
                                  if (j.path) {
                                    setMsgs((prev) =>
                                      prev.map((x) =>
                                        x.id === m.id
                                          ? { ...x, media_url: j.path, waveform: j.waveform ?? x.waveform }
                                          : x,
                                      ),
                                    )
                                    setSignedUrls((prev) => {
                                      const next = { ...prev }
                                      delete next[m.id]
                                      return next
                                    })
                                  }
                                  return true
                                } catch {
                                  return false
                                }
                              }}
                              onPlayed={() => {
                                if (mine || m.read_at) return
                                const stamp = new Date().toISOString()
                                setMsgs((prev) => prev.map((x) => (x.id === m.id ? { ...x, read_at: stamp, delivered_at: stamp } : x)))
                                void createClient()
                                  .from('messages')
                                  .update({ read_at: stamp, delivered_at: stamp })
                                  .eq('id', m.id)
                                  .is('read_at', null)
                                  .then(() => {})
                              }}
                            />
                          ) : m.media_url ? (
                            <div className={mediaOnly ? '' : 'mt-2'}>
                              <PpvMedia
                                msg={m}
                                me={me}
                                hasViewed={mediaViews.some((v) => v.message_id === m.id && v.viewer_id === me)}
                                onOpen={openMediaViewer}
                                onViewed={recordMediaView}
                                onResign={resignMedia}
                                signedUrl={signedUrls[m.id]}
                              />
                            </div>
                          ) : null}
                        </>
                      )}
                      <p className={`flex items-center justify-end gap-1 text-right text-[11px] leading-none ${mediaOnly && !isDeleted ? 'px-1.5 pb-1 pt-1' : 'mt-0.5 px-1'} ${mine ? 'text-white/70' : 'text-neutral-400'}`}>
                        {!isDeleted && m.edited_at && <span className="italic">Edited</span>}
                        <span>{fmtTime(m.created_at)}</span>
                        {mine && <Ticks state={tickState} onColor />}
                      </p>
                      {reactionCounts.length > 0 && !isDeleted && (
                        <div className={`absolute -bottom-2.5 ${mine ? 'right-2' : 'left-2'} z-10 flex gap-1`}>
                          {reactionCounts.map((r) => (
                            <button
                              key={r.emoji}
                              type="button"
                              onClick={() => void reactTo(m, r.emoji)}
                              className={`flex items-center gap-0.5 rounded-full bg-white px-1.5 py-0.5 text-xs shadow ring-1 ${
                                r.mine ? 'ring-gold' : 'ring-black/5'
                              }`}
                            >
                              <span>{r.emoji}</span>
                              {r.count > 1 && <span className="text-[11px] font-bold text-neutral-500">{r.count}</span>}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                  {mine && m._failed && !m._pending && (
                    <div className="flex justify-end pr-1 pt-1">
                      <button
                        type="button"
                        onClick={() => void retryFailed(m)}
                        className="flex items-center gap-1.5 text-sm font-semibold text-red-600 [touch-action:manipulation]"
                      >
                        <Clock className="h-4 w-4" />
                        {CHAT_COPY.notSent}
                      </button>
                    </div>
                  )}
                </div>
              )
            })}
            <div ref={bottomRef} />
          </div>
        )}
      </div>

      {/* Jump to unread (Phase 6): shows only while the unread
          divider sits off screen. */}
      {unreadPill && firstUnreadId && (
        <div className="flex shrink-0 justify-center pb-1">
          <button
            type="button"
            onClick={() => jumpToMessage(firstUnreadId)}
            className="rounded-full bg-charcoal px-4 py-2 text-sm font-semibold text-white shadow-md [touch-action:manipulation]"
          >
            {CHAT_COPY.jumpToUnread}
          </button>
        </div>
      )}

      {screenshotNotice && (
        <div className="shrink-0 border-t border-amber-100 bg-amber-50 px-4 py-2 text-center text-sm font-medium text-amber-700">
          Screenshot attempt detected. Shared media is private between you two.
        </div>
      )}

      {/* Templates sheet (Lagos Life style phrases): a bottom
          sheet like every other sheet in the app, not a boxed card
          over the thread. Tapping a phrase sends it and the sheet
          closes (send() handles that). */}
      {showTemplates && active && (
        <div className="fixed inset-0 z-[60]">
          <div className="absolute inset-0 bg-black/50" onPointerDown={() => setShowTemplates(false)} />
          <div
            ref={templatesSheet.sheetRef}
            className="absolute inset-x-0 bottom-0 flex max-h-[72%] flex-col rounded-t-3xl bg-white shadow-2xl"
            style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div {...templatesSheet.handleProps} className="shrink-0 cursor-grab touch-none px-4 pb-1 pt-2.5 active:cursor-grabbing">
              <div className="mx-auto h-1.5 w-11 rounded-full bg-neutral-300" />
              <div className="mt-2.5 flex items-center justify-between">
                <p className="font-display text-base font-semibold text-charcoal">Templates</p>
                <button
                  type="button"
                  aria-label="Close templates"
                  onClick={() => setShowTemplates(false)}
                  className="flex h-9 w-9 items-center justify-center rounded-full bg-cream text-neutral-500"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="flex shrink-0 gap-2 overflow-x-auto px-4 pb-2 pt-1">
              {templates.map((g, i) => (
                <button
                  key={g.id}
                  onClick={() => setTemplateTab(i)}
                  className={`flex min-h-[40px] shrink-0 items-center rounded-full px-4 py-1.5 text-xs font-semibold ${
                    templateTab === i ? 'bg-charcoal text-white' : 'bg-cream text-neutral-600'
                  }`}
                >
                  {g.label}
                </button>
              ))}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
              <div className="divide-y divide-neutral-100">
                {templates[templateTab].phrases.map((p) => (
                  <button
                    key={p}
                    onClick={() => send(p)}
                    disabled={sending}
                    className="flex min-h-[52px] w-full items-center px-3 py-2.5 text-left text-[15px] text-charcoal transition-colors active:bg-cream disabled:opacity-50"
                  >
                    {p}
                  </button>
                ))}
              </div>
              {quickReplies && (
                <>
                  <p className="px-3 pb-1 pt-4 text-xs font-semibold uppercase tracking-wide text-neutral-400">
                    Quick replies
                  </p>
                  <div className="divide-y divide-neutral-100">
                    {quickReplies.map((p) => (
                      <button
                        key={p}
                        onClick={() => send(p)}
                        disabled={sending}
                        className="flex min-h-[52px] w-full items-center px-3 py-2.5 text-left text-[15px] text-charcoal transition-colors active:bg-cream disabled:opacity-50"
                      >
                        {p}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Locked media sheet: the app-standard bottom sheet.
          Pick, preview, price, send. Files live in the private
          bucket only, so there is no paste-a-URL path. */}
      {showPpv && active && (
        <div className="fixed inset-0 z-[60]">
          <div className="absolute inset-0 bg-black/50" onPointerDown={() => setShowPpv(false)} />
          <div
            ref={ppvSheet.sheetRef}
            className="absolute inset-x-0 bottom-0 flex max-h-[80%] flex-col overflow-y-auto rounded-t-3xl bg-white shadow-2xl"
            style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom))' }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div {...ppvSheet.handleProps} className="shrink-0 cursor-grab touch-none px-4 pb-1 pt-2.5 active:cursor-grabbing">
              <div className="mx-auto h-1.5 w-11 rounded-full bg-neutral-300" />
              <div className="mt-2.5 flex items-center justify-between">
                <p className="flex items-center gap-1.5 font-display text-base font-semibold text-charcoal">
                  Send locked media
                  <HelpTip text="Locked media stays hidden until the other person pays your price in coins, once. Mark it view once and it can only be opened a single time before it disappears." />
                </p>
                <button
                  type="button"
                  aria-label="Close locked media"
                  onClick={() => setShowPpv(false)}
                  className="flex h-9 w-9 items-center justify-center rounded-full bg-cream text-neutral-500"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="flex flex-col gap-3 px-4 pt-2">
              {ppvPath ? (
                <div>
                  {ppvPreview && ppvFileTypeRef.current.startsWith('video/') ? (
                    <video src={ppvPreview} className="h-44 w-full rounded-2xl object-cover" muted playsInline />
                  ) : ppvPreview ? (
                    <img src={ppvPreview} alt="" className="h-44 w-full rounded-2xl object-cover" draggable={false} />
                  ) : (
                    <div className="flex h-44 w-full items-center justify-center rounded-2xl bg-cream text-sm font-medium text-neutral-500">
                      {ppvPath.split('/').pop()}
                    </div>
                  )}
                  <div className="mt-2 flex items-center justify-between gap-2">
                    <span className="min-w-0 flex-1 truncate text-xs text-neutral-500">{ppvPath.split('/').pop()}</span>
                    <button
                      onClick={() => {
                        setPpvPath(null)
                        setPpvPreview(null)
                        uploadUrlRef.current = null
                      }}
                      className="shrink-0 text-sm font-semibold text-primary"
                    >
                      Remove
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  onClick={() => ppvFileRef.current?.click()}
                  disabled={uploading}
                  className="flex min-h-[104px] w-full flex-col items-center justify-center gap-1.5 rounded-2xl bg-cream text-charcoal disabled:opacity-50"
                >
                  <ImageIcon className="h-6 w-6 text-neutral-500" />
                  <span className="text-sm font-semibold">{uploading ? 'Uploading…' : 'Choose a photo or video'}</span>
                  <span className="px-6 text-center text-[11px] leading-snug text-neutral-500">
                    It stays private until the other person unlocks it
                  </span>
                </button>
              )}
              <div className="flex items-center gap-3">
                <div className="w-32 shrink-0">
                  <label className="text-[11px] font-semibold uppercase tracking-wide text-neutral-400" htmlFor="ppv-price">
                    Price in coins
                  </label>
                  <input
                    id="ppv-price"
                    value={ppvPrice}
                    onChange={(e) => setPpvPrice(e.target.value.replace(/[^0-9]/g, ''))}
                    placeholder="100"
                    inputMode="numeric"
                    className="mt-1 w-full rounded-xl bg-cream px-3 py-2.5 text-base text-charcoal outline-none focus:ring-2 focus:ring-gold/60 md:text-sm"
                  />
                </div>
                <p className="pt-4 text-xs leading-snug text-neutral-500">
                  {Number(ppvPrice) > 0
                    ? <>Unlock price: <span className="font-semibold text-charcoal"><CoinPrice coins={Number(ppvPrice)} twinClassName="ml-1 text-neutral-400" /></span></>
                    : 'Set the price the other person pays to open it.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPpvViewOnce((v) => !v)}
                aria-pressed={ppvViewOnce}
                className="flex min-h-[48px] items-center justify-between gap-3 py-1 text-left"
              >
                <span>
                  <span className="block text-sm font-semibold text-charcoal">View once</span>
                  <span className="block text-xs text-neutral-500">It disappears after the other person opens it once</span>
                </span>
                <span className={`flex h-7 w-12 shrink-0 items-center rounded-full px-1 transition-colors ${ppvViewOnce ? 'justify-end bg-primary' : 'justify-start bg-neutral-200'}`}>
                  <span className="h-5 w-5 rounded-full bg-white shadow" />
                </span>
              </button>
              <button
                onClick={sendPpv}
                disabled={sendingMedia || uploading || !ppvPath}
                className="min-h-[50px] w-full rounded-full bg-gold px-4 py-3 text-sm font-bold text-charcoal disabled:opacity-50"
              >
                {sendingMedia ? 'Sending…' : 'Send locked'}
              </button>
              <p className="text-center text-[11px] leading-snug text-neutral-500">
                Members pay coins to view. You keep your share automatically.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Media and links sheet (Phase 6): everything shared in
          this thread in one place. Photos and videos open in
          the same media viewer the bubbles use. Links render
          as plain text only, never as tappable anchors. */}
      {showMediaSheet && (
        <div className="fixed inset-0 z-[60]">
          <div className="absolute inset-0 bg-black/50" onPointerDown={() => setShowMediaSheet(false)} />
          <div
            ref={mediaSheet.sheetRef}
            className="absolute inset-x-0 bottom-0 flex max-h-[78%] flex-col rounded-t-3xl bg-white shadow-2xl"
            style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div {...mediaSheet.handleProps} className="shrink-0 cursor-grab touch-none px-4 pb-1 pt-2.5 active:cursor-grabbing">
              <div className="mx-auto h-1.5 w-11 rounded-full bg-neutral-300" />
              <div className="mt-2.5 flex items-center justify-between">
                <p className="flex items-center gap-1.5 font-display text-base font-semibold text-charcoal">
                  {CHAT_COPY.mediaTabTitle}
                  <HelpTip text={CHAT_COPY.mediaTabHelp} />
                </p>
                <button
                  type="button"
                  aria-label="Close media and links"
                  onClick={() => setShowMediaSheet(false)}
                  className="flex h-9 w-9 items-center justify-center rounded-full bg-cream text-neutral-500"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="flex shrink-0 gap-2 px-4 pb-2 pt-1">
              <button
                type="button"
                onClick={() => setMediaTab('media')}
                className={`flex min-h-[40px] items-center rounded-full px-4 py-1.5 text-sm font-semibold ${
                  mediaTab === 'media' ? 'bg-charcoal text-white' : 'bg-cream text-neutral-600'
                }`}
              >
                {CHAT_COPY.mediaTabMedia}
              </button>
              <button
                type="button"
                onClick={() => setMediaTab('links')}
                className={`flex min-h-[40px] items-center rounded-full px-4 py-1.5 text-sm font-semibold ${
                  mediaTab === 'links' ? 'bg-charcoal text-white' : 'bg-cream text-neutral-600'
                }`}
              >
                {CHAT_COPY.mediaTabLinks}
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-3">
              {mediaTab === 'media' ? (
                mediaItems.length === 0 ? (
                  <p className="py-8 text-center text-sm text-neutral-500">{CHAT_COPY.mediaTabEmpty}</p>
                ) : (
                  <div className="grid grid-cols-3 gap-1.5">
                    {mediaItems.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => {
                          setShowMediaSheet(false)
                          openMediaViewer(m)
                        }}
                        className="relative aspect-square overflow-hidden rounded-xl bg-cream [touch-action:manipulation]"
                        aria-label={m.media_type === 'video' ? 'Open video' : 'Open photo'}
                      >
                        {signedUrls[m.id] ? (
                          m.media_type === 'video' ? (
                            <video src={signedUrls[m.id]} onError={() => resignMedia(m.id)} className="h-full w-full object-cover" muted playsInline preload="metadata" />
                          ) : (
                            <img src={signedUrls[m.id]} alt="" onError={() => resignMedia(m.id)} className="h-full w-full object-cover" draggable={false} />
                          )
                        ) : (
                          <span className="flex h-full w-full items-center justify-center">
                            <ImageIcon className="h-6 w-6 text-neutral-400" />
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                )
              ) : linkItems.length === 0 ? (
                <p className="py-8 text-center text-sm text-neutral-500">{CHAT_COPY.linksTabEmpty}</p>
              ) : (
                <div className="flex flex-col divide-y divide-neutral-100">
                  {linkItems.map((l) => (
                    <div key={l.id} className="flex items-start gap-2.5 py-3">
                      <LinkIcon className="mt-0.5 h-4 w-4 shrink-0 text-neutral-400" />
                      <div className="min-w-0 flex-1">
                        {/* Plain text on purpose: a link in
                            this tab is shown, never linked. */}
                        <p className="select-all break-all text-sm leading-snug text-charcoal">{l.url}</p>
                        <p className="mt-0.5 text-[11px] text-neutral-400">
                          {l.sender_id === me ? 'You' : (other?.display_name ?? 'Them')} · {fmtTime(l.created_at)}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Hidden pickers for the attach button and the PPV panel */}
      <input
        ref={mediaFileRef}
        type="file"
        accept="image/*,video/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (f) void uploadAndSendMedia(f)
        }}
      />
      <input
        ref={ppvFileRef}
        type="file"
        accept="image/*,video/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (f) void uploadPpvFile(f)
        }}
      />

      {/* Composer: the WhatsApp bar. One white typing pill with
          the actions inside it, and a round send button beside
          it, floating on the chat background. WhatsApp mechanics
          on top: emoji panel, quote preview, edit banner, and a
          mic button that becomes the send button once you type. */}
      <div className="shrink-0 px-3 pb-3 pt-1">
        {!loading && !active && (
          <p className="mx-auto mb-2 w-fit max-w-full rounded-full bg-amber-100 px-3.5 py-1.5 text-center text-sm font-medium text-amber-800">
            This connection is not active. Chat unlocks after payment.
          </p>
        )}
        {showEmoji && active && !recording && (
          <div className="mx-auto mb-2 w-full max-w-3xl">
            <EmojiPicker
              onPick={(g) => {
                setInput((prev) => (prev + g).slice(0, 1000))
                broadcastTyping()
                inputRef.current?.focus()
              }}
            />
          </div>
        )}
        {editTarget && (
          <div className="mx-auto mb-2 flex w-full max-w-3xl items-center gap-2 rounded-2xl bg-white px-3 py-2 shadow-sm ring-1 ring-black/[0.04]">
            <Edit className="h-4 w-4 shrink-0 text-primary" />
            <div className="min-w-0 flex-1">
              <p className="text-xs font-bold text-primary">Editing message</p>
              <p className="truncate text-sm text-neutral-500">{editTarget.body}</p>
            </div>
            <button
              type="button"
              aria-label="Cancel editing"
              onClick={() => { setEditTarget(null); setInput('') }}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-cream text-neutral-500"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
        {replyTarget && !editTarget && (
          <div className="mx-auto mb-2 flex w-full max-w-3xl items-center gap-2 rounded-2xl border-l-4 border-gold bg-white px-3 py-2 shadow-sm ring-1 ring-black/[0.04]">
            <div className="min-w-0 flex-1">
              <p className="text-xs font-bold text-primary">
                {replyTarget.sender_id === me ? 'You' : (other?.display_name ?? 'Them')}
              </p>
              <p className="truncate text-sm text-neutral-500">
                {replyTarget.deleted_at ? 'Original message deleted' : quoteSnippet(replyTarget)}
              </p>
            </div>
            <button
              type="button"
              aria-label="Cancel reply"
              onClick={() => setReplyTarget(null)}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-cream text-neutral-500"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
        {recording ? (
          <div className="mx-auto flex w-full max-w-3xl items-center gap-3 rounded-[26px] bg-white px-4 py-2 shadow-sm ring-1 ring-black/[0.04]">
            <span className="h-3 w-3 shrink-0 animate-pulse rounded-full bg-red-500" />
            <span className="text-sm font-semibold tabular-nums text-charcoal">
              {Math.floor(recordSecs / 60)}:{String(recordSecs % 60).padStart(2, '0')}
            </span>
            <span className="min-w-0 flex-1 truncate text-sm text-neutral-500">Recording a voice note…</span>
            <button
              type="button"
              onClick={() => stopRecording(true)}
              aria-label="Cancel recording"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-red-50 text-red-500"
            >
              <Trash2 className="h-5 w-5" />
            </button>
            <button
              type="button"
              onClick={() => stopRecording(false)}
              aria-label="Send voice note"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-primary text-white shadow-md"
            >
              <Send className="h-5 w-5" />
            </button>
          </div>
        ) : (
          <div className="mx-auto flex w-full max-w-3xl items-end gap-2">
            <div className="flex min-w-0 flex-1 items-end rounded-[26px] bg-white px-1 py-1 shadow-sm ring-1 ring-black/[0.04]">
              <button
                onClick={() => setShowEmoji((v) => !v)}
                disabled={!active}
                aria-label="Emoji"
                className={`flex h-10 w-10 shrink-0 items-center justify-center self-end rounded-full transition-colors ${
                  showEmoji ? 'bg-gold/20' : 'hover:bg-cream'
                } disabled:opacity-40`}
              >
                <Smile className="h-5 w-5 text-neutral-500" />
              </button>
              <button
                onClick={() => setShowTemplates((v) => !v)}
                disabled={!active}
                aria-label="Message templates"
                className={`flex h-10 w-10 shrink-0 items-center justify-center self-end rounded-full transition-colors ${
                  showTemplates ? 'bg-gold/20' : 'hover:bg-cream'
                } disabled:opacity-40`}
              >
                <Sparkles className="h-5 w-5 text-gold" />
              </button>
              <textarea
                ref={inputRef}
                value={input}
                onChange={(e) => {
                  setInput(e.target.value)
                  if (e.target.value.trim()) broadcastTyping()
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault()
                    void send(input)
                  }
                }}
                placeholder={active ? 'Message' : 'Chat locked'}
                disabled={!active || sending}
                maxLength={1000}
                rows={1}
                className="max-h-[120px] min-w-0 flex-1 resize-none bg-transparent px-1.5 py-2.5 text-base leading-snug text-charcoal outline-none placeholder:text-neutral-400 disabled:opacity-50 md:text-sm"
              />
              {!isMeetupThread && (
                <button
                  onClick={() => setDisappearing((v) => !v)}
                  aria-label="Disappearing messages"
                  title="Disappearing messages (24h)"
                  className={`flex h-10 w-10 shrink-0 items-center justify-center self-end rounded-full transition-colors ${disappearing ? 'bg-primary/15' : 'hover:bg-cream'} disabled:opacity-40`}
                >
                  <Timer className={`h-[18px] w-[18px] ${disappearing ? 'text-primary' : 'text-neutral-500'}`} />
                </button>
              )}
              <button
                onClick={() => mediaFileRef.current?.click()}
                disabled={!active || uploading}
                aria-label="Attach a photo or video"
                className="flex h-10 w-10 shrink-0 items-center justify-center self-end rounded-full transition-colors hover:bg-cream disabled:opacity-40"
              >
                <ImageIcon className="h-5 w-5 text-neutral-500" />
              </button>
              {viewerIsProvider && active && !isMeetupThread && (
                <button
                  onClick={() => setShowPpv((v) => !v)}
                  aria-label="Send locked media"
                  className={`flex h-10 w-10 shrink-0 items-center justify-center self-end rounded-full transition-colors ${showPpv ? 'bg-gold/25' : 'hover:bg-gold/10'}`}
                >
                  <Lock className="h-[18px] w-[18px] text-gold" />
                </button>
              )}
            </div>
            {input.trim() || editTarget ? (
              <button
                onClick={() => send(input)}
                disabled={!active || sending || !input.trim()}
                aria-label={editTarget ? 'Save edit' : 'Send'}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-primary text-white shadow-md transition-opacity disabled:opacity-40"
              >
                <Send className="h-5 w-5" />
              </button>
            ) : (
              <button
                onClick={() => void startRecording()}
                disabled={!active || uploading}
                aria-label="Record a voice note"
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-primary text-white shadow-md transition-opacity disabled:opacity-40"
              >
                <Mic className="h-5 w-5" />
              </button>
            )}
          </div>
        )}
        {disappearing && active && !isMeetupThread && (
          <p className="mt-1.5 text-center text-[11px] font-medium text-neutral-500">
            Disappearing messages on: what you send vanishes after 24 hours
          </p>
        )}
      </div>

      {/* Message actions: long-press a bubble. The WhatsApp set:
          react with the shortlist or any emoji, reply, copy, edit
          inside 15 minutes, delete for everyone inside 48 hours. */}
      {actionsFor && (
        <div className="fixed inset-0 z-[60]">
          <div
            className="absolute inset-0 bg-black/50"
            onPointerDown={() => { setActionsFor(null); setActionsReactOpen(false) }}
          />
          <div
            ref={actionsSheet.sheetRef}
            className="absolute inset-x-0 bottom-0 flex max-h-[85%] flex-col rounded-t-3xl bg-white shadow-2xl"
            style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div {...actionsSheet.handleProps} className="shrink-0 cursor-grab touch-none px-4 pb-1 pt-2.5 active:cursor-grabbing">
              <div className="mx-auto h-1.5 w-11 rounded-full bg-neutral-300" />
            </div>
            {actionsReactOpen ? (
              <div className="px-3 pb-2">
                <EmojiPicker
                  autoFocusSearch
                  onPick={(g) => {
                    void reactTo(actionsFor, g)
                    setActionsFor(null)
                    setActionsReactOpen(false)
                  }}
                />
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between px-4 pb-1 pt-1">
                  <div className="flex gap-1">
                    {REACTION_EMOJIS.map((g) => {
                      const mineEmoji = (reactions[actionsFor.id] ?? []).find((r) => r.user_id === me)?.emoji
                      return (
                        <button
                          key={g}
                          type="button"
                          aria-label={`React with ${g}`}
                          onClick={() => {
                            void reactTo(actionsFor, g)
                            setActionsFor(null)
                          }}
                          className={`flex h-11 w-11 items-center justify-center rounded-full text-[25px] leading-none transition-transform active:scale-90 ${
                            mineEmoji === g ? 'bg-gold/25 ring-1 ring-gold' : 'hover:bg-cream'
                          }`}
                        >
                          {g}
                        </button>
                      )
                    })}
                  </div>
                  <button
                    type="button"
                    aria-label="React with any emoji"
                    onClick={() => setActionsReactOpen(true)}
                    className="flex h-11 w-11 items-center justify-center rounded-full bg-cream"
                  >
                    <Smile className="h-5 w-5 text-neutral-500" />
                  </button>
                </div>
                <div className="divide-y divide-neutral-100 px-2 pb-2">
                  <button
                    type="button"
                    onClick={() => {
                      setReplyTarget(actionsFor)
                      setEditTarget(null)
                      setActionsFor(null)
                      setTimeout(() => inputRef.current?.focus(), 60)
                    }}
                    className="flex min-h-[52px] w-full items-center gap-3 px-3 py-2.5 text-left text-[15px] text-charcoal transition-colors active:bg-cream"
                  >
                    <ReplyArrow className="h-5 w-5 text-neutral-500" /> Reply
                  </button>
                  {actionsFor.body.trim() &&
                    !['Photo', 'Video', 'Voice note', 'Locked media'].includes(actionsFor.body.trim()) && (
                      <button
                        type="button"
                        onClick={() => {
                          const text = actionsFor.body
                          setActionsFor(null)
                          void navigator.clipboard
                            ?.writeText(text)
                            .then(() => showToast('Copied'))
                            .catch(() => showToast('Could not copy'))
                        }}
                        className="flex min-h-[52px] w-full items-center gap-3 px-3 py-2.5 text-left text-[15px] text-charcoal transition-colors active:bg-cream"
                      >
                        <Copy className="h-5 w-5 text-neutral-500" /> Copy
                      </button>
                    )}
                  {actionsFor.sender_id === me &&
                    !actionsFor.media_type &&
                    !(actionsFor.ppv_price_coins ?? 0) &&
                    Date.now() - new Date(actionsFor.created_at).getTime() < 15 * 60_000 && (
                      <button
                        type="button"
                        onClick={() => startEdit(actionsFor)}
                        className="flex min-h-[52px] w-full items-center gap-3 px-3 py-2.5 text-left text-[15px] text-charcoal transition-colors active:bg-cream"
                      >
                        <Edit className="h-5 w-5 text-neutral-500" /> Edit
                      </button>
                    )}
                  {actionsFor.sender_id === me &&
                    Date.now() - new Date(actionsFor.created_at).getTime() < 48 * 3600_000 && (
                      <button
                        type="button"
                        onClick={() => void deleteForEveryone(actionsFor)}
                        className="flex min-h-[52px] w-full items-center gap-3 px-3 py-2.5 text-left text-[15px] font-medium text-red-600 transition-colors active:bg-red-50"
                      >
                        <Trash2 className="h-5 w-5" /> Delete for everyone
                      </button>
                    )}
                  {isMeetupThread && actionsFor.sender_id !== me && (
                    <button
                      type="button"
                      onClick={() => {
                        setReportMsgFor(actionsFor)
                        setActionsFor(null)
                      }}
                      className="flex min-h-[52px] w-full items-center gap-3 px-3 py-2.5 text-left text-[15px] font-medium text-red-600 transition-colors active:bg-red-50"
                    >
                      <Flag className="h-5 w-5" /> Report this message
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Report this message (meetup threads): the meetups hub
          report sheet, carrying the meetup and the message id. */}
      {reportMsgFor && (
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
                  onClick={() => void reportMessage(reason)}
                  className="rounded-xl bg-white px-4 py-3 text-left text-sm font-medium text-charcoal ring-1 ring-black/[0.06] transition-all active:scale-[0.99]"
                >
                  {reason}
                </button>
              ))}
              <button
                onClick={() => setReportMsgFor(null)}
                className="mt-1 rounded-xl px-4 py-3 text-sm font-semibold text-neutral-500"
              >
                Never mind
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Media viewer overlay: the one place shared media opens big.
          PrintScreen or a window blur closes it (see effect above).
          Private media renders through the signed URL overlay, so
          the raw value on the message is never a usable address. */}
      {viewerMsg && viewerMsg.media_url && (
        <MediaGalleryOverlay
          items={viewerItems}
          index={viewerIndex}
          onIndex={handleViewerIndex}
          onClose={closeViewer}
        />
      )}
    </div>
  )
}

/** Locked media in chat: unlock with coins via the server. */
function PpvMedia({
  msg,
  me,
  hasViewed,
  signedUrl,
  onOpen,
  onViewed,
  onResign,
}: {
  msg: Msg
  me: string | null
  hasViewed: boolean
  signedUrl?: string | null
  onOpen: (msg: Msg) => void
  onViewed: (msg: Msg) => void
  onResign?: (id: string) => void
}) {
  const [busy, setBusy] = useState(false)
  const [unlocked, setUnlocked] = useState(false)
  const [retry, setRetry] = useState(0)
  const price = msg.ppv_price_coins ?? 0
  const isMine = msg.sender_id === me
  const isOpen = isMine || unlocked || (msg.unlocked_by ?? []).includes(me ?? '') || price <= 0

  // Resolve the display URL only once the media is open to me. A
  // locked message is never even asked about, so nothing usable
  // exists in the payload, the DOM, or this component's state.
  // The thread may already hold a signed URL (batch resolve on
  // load, or the upload-time URL for my own sends); the hook
  // covers realtime arrivals and post-unlock retries.
  const { url: resolved, resign } = useMediaUrlWithResign(msg.id, isOpen ? msg.media_url : null, retry)
  const url = signedUrl ?? resolved

  // A load error usually means the signed URL expired (600
  // second TTL): re-sign locally and ask the thread to refresh
  // its copy too, so the media swaps to a live URL in place.
  const handleMediaError = () => {
    resign()
    onResign?.(msg.id)
  }

  async function unlock() {
    if (busy) return
    setBusy(true)
    const res = await fetch('/api/chat/ppv/unlock', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messageId: msg.id }),
    })
    setBusy(false)
    if (res.ok) {
      setUnlocked(true)
      // The unlock is recorded server-side now, so the signed URL
      // endpoint may mint for this message: note it locally (the
      // viewer exemption below needs it too) and re-resolve.
      noteMediaUnlocked(msg.id)
      setRetry((n) => n + 1)
      // Unlocking is the view for paid media: record it for the
      // sender. View-once media opens in the viewer instead, so the
      // single allowed open is a real look, not just the unlock.
      if (msg.view_once) {
        onOpen(msg)
      } else {
        onViewed(msg)
      }
    } else if (res.status === 402) {
      showToast(`Not enough coins. You need ${coinsWithNgn(price)}. Top up from Coins.`)
    } else {
      showToast('Could not unlock. Please try again.')
    }
  }

  if (!isOpen) {
    return (
      <button
        onClick={unlock}
        disabled={busy}
        className="relative block h-44 w-full overflow-hidden rounded-xl bg-neutral-800 text-left"
      >
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-black/60 backdrop-blur-md">
          <span className="text-sm font-semibold text-white">Locked {msg.media_type === 'video' ? 'video' : 'photo'}</span>
          <span className="rounded-full bg-gold px-3 py-1 text-xs font-bold text-charcoal">
            {busy ? (
              'Unlocking…'
            ) : (
              <>
                Unlock ·{' '}
                <CoinPrice
                  coins={price}
                  className="text-xs font-bold text-charcoal"
                  twinClassName="ml-1 text-[11px] font-semibold text-charcoal/60"
                />
              </>
            )}
          </span>
          <span className="px-6 text-center text-[11px] leading-snug text-white/75">
            {msg.view_once ? 'Pay once to unlock. View once media disappears after you open it.' : 'Pay once to unlock, and it stays open for you.'}
          </span>
        </div>
      </button>
    )
  }

  // View-once, already opened by me: gone for good. No media
  // element at all, so there is nothing left to reopen or scrape.
  // The sender keeps her normal view of her own media below.
  if (!isMine && msg.view_once && hasViewed) {
    return (
      <div className="relative flex h-44 w-full items-center justify-center overflow-hidden rounded-xl bg-neutral-800 px-4 text-center">
        <span className="text-xs font-semibold text-white">
          Already viewed. View once media can only be opened once.
        </span>
      </div>
    )
  }

  // View-once, not opened yet: a deliberate tap is the one open, so
  // loading the thread never burns it. Legacy public media keeps
  // its blurred backdrop; private media shows a plain card, since
  // no URL for it exists on this device until it is opened.
  if (!isMine && msg.view_once && !hasViewed) {
    const legacy = typeof msg.media_url === 'string' && msg.media_url.startsWith('http')
    return (
      <button
        onClick={() => onOpen(msg)}
        className="relative block h-44 w-full overflow-hidden rounded-xl bg-neutral-800 text-left"
      >
        {legacy &&
          (msg.media_type === 'video' ? (
            <video src={msg.media_url!} className="h-full w-full object-cover blur-xl" muted playsInline />
          ) : (
            <img src={msg.media_url!} alt="" className="h-full w-full object-cover blur-xl" draggable={false} />
          ))}
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-black/45">
          <span className="text-sm font-semibold text-white">View once</span>
          <span className="rounded-full bg-white/90 px-3 py-1 text-xs font-bold text-charcoal">
            Tap to open
          </span>
        </div>
      </button>
    )
  }

  if (!url) {
    return (
      <div className="flex h-44 w-full items-center justify-center rounded-xl bg-neutral-800">
        <span className="text-xs font-medium text-white/60">Loading media…</span>
      </div>
    )
  }

  if (msg.media_type === 'video') {
    return (
      <video
        src={url}
        controls
        onPlay={() => onViewed(msg)}
        onError={handleMediaError}
        className="max-h-72 w-full rounded-xl object-cover"
      />
    )
  }
  return (
    <img
      src={url}
      alt=""
      onClick={() => onOpen(msg)}
      onError={handleMediaError}
      className="max-h-72 w-full cursor-pointer rounded-xl object-cover"
      draggable={false}
    />
  )
}
