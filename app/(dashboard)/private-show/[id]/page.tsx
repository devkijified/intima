'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useParams, useRouter } from 'next/navigation'
import {
  Room,
  RoomEvent,
  Track,
  type LocalTrack,
  type RemoteParticipant,
  type RemoteTrack,
} from 'livekit-client'
import { createClient } from '@/lib/supabase/client'
import {
  ReconnectLoop,
  soundRemembered,
  useLiveRoom,
} from '@/lib/live/useLiveRoom'
import { CoinPrice } from '@/components/live/CoinPrice'
import { COIN_PACKAGES } from '@/lib/coins/packages'
import { LIVE_COPY } from '@/lib/live/copy'
import {
  Flag,
  Mic,
  MicOff,
  PhoneOff,
  Send,
  Video,
  VideoOff,
  Volume2,
  X,
} from '@/lib/icons'

/**
 * The private show room (Phase 4 wave 2, pack item 4.1): a
 * two-person LiveKit room (ps-<id>) with per-minute coin
 * billing. The page never computes a charge: a heartbeat to
 * /api/private-show every 15 seconds settles whole minutes on
 * the server and returns the running totals, and the top bar
 * renders only what the server said. Chat rides the same
 * route (scanned and broadcast server side; show tokens cannot
 * publish data). Closing the tab fires a best-effort end, but
 * the real mechanism is the server's 40 second heartbeat
 * staleness rule, which ends the show from the other side.
 */

interface ShowState {
  id: string
  hostId: string
  clientId: string
  hostName: string
  clientName: string
  hostAvatar: string | null
  clientAvatar: string | null
  rateCoins: number
  status: string
  minutesBilled: number
  coinsCharged: number
  hostCoins: number
  startedAt: string | null
  endedAt: string | null
  endReason: string | null
  createdAt: string
  balance?: number
  secondsLeft?: number
  lowBalance?: boolean
}

interface BillState {
  minutesBilled: number
  coinsCharged: number
  hostCoins: number
  balance: number
  secondsLeft: number
  lowBalance: boolean
}

interface ChatMsg {
  id: string
  senderId: string
  fromName: string
  body: string
  mine: boolean
}

type Phase = 'loading' | 'waiting' | 'live' | 'ended' | 'error'

const REPORT_REASONS = [
  'Under 18',
  'No consent',
  'Harassment',
  'Contact or solicitation',
  'Violence or self-harm',
  'Spam',
  'Other',
]

function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

async function postShow(payload: Record<string, unknown>): Promise<Response> {
  return fetch('/api/private-show', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(payload),
  })
}

export default function PrivateShowPage() {
  const params = useParams()
  const router = useRouter()
  const showId = String(params?.id ?? '')

  const [phase, setPhase] = useState<Phase>('loading')
  const [errorText, setErrorText] = useState<string | null>(null)
  const [show, setShow] = useState<ShowState | null>(null)
  const [myId, setMyId] = useState<string | null>(null)
  const [bill, setBill] = useState<BillState | null>(null)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [messages, setMessages] = useState<ChatMsg[]>([])
  const [chatText, setChatText] = useState('')
  const [chatError, setChatError] = useState<string | null>(null)
  const [micOn, setMicOn] = useState(true)
  const [camOn, setCamOn] = useState(true)
  const [remotePresent, setRemotePresent] = useState(false)
  const [endArmed, setEndArmed] = useState(false)
  const [reportOpen, setReportOpen] = useState(false)
  const [reportReason, setReportReason] = useState<string | null>(null)
  const [reported, setReported] = useState(false)
  const [topupOpen, setTopupOpen] = useState(false)
  const [buying, setBuying] = useState<string | null>(null)
  const [buyNote, setBuyNote] = useState<string | null>(null)
  const [connDropped, setConnDropped] = useState(false)

  const { audioBoxRef, audioBlocked, attachAudio, detachAudio, unlockAudio } =
    useLiveRoom()

  const billRef = useRef<BillState | null>(null)
  const applyBill = useCallback((b: BillState) => {
    billRef.current = b
    setBill(b)
  }, [])
  const roomRef = useRef<Room | null>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const localVideoRef = useRef<HTMLVideoElement>(null)
  const localTrackRef = useRef<LocalTrack | null>(null)
  const leavingRef = useRef(false)
  const endedRef = useRef(false)
  const seenMsgRef = useRef(new Set<string>())
  const reconnectRef = useRef<ReconnectLoop | null>(null)
  const chatScrollRef = useRef<HTMLDivElement>(null)
  const showRef = useRef<ShowState | null>(null)
  showRef.current = show

  const isHost = !!show && !!myId && show.hostId === myId
  const otherName = show ? (isHost ? show.clientName : show.hostName) : 'Companion'
  const otherAvatar = show ? (isHost ? show.clientAvatar : show.hostAvatar) : null

  /* ------------------------- show state ------------------------- */

  const fetchShow = useCallback(async (): Promise<ShowState | null> => {
    try {
      const res = await fetch(`/api/private-show?showId=${showId}`, {
        credentials: 'include',
      })
      if (!res.ok) return null
      const j = (await res.json()) as { show?: ShowState }
      return j.show ?? null
    } catch {
      return null
    }
  }, [showId])

  const finishToEndScreen = useCallback(async () => {
    if (endedRef.current) return
    endedRef.current = true
    leavingRef.current = true
    reconnectRef.current?.stop()
    const room = roomRef.current
    roomRef.current = null
    if (room) {
      try {
        await room.disconnect()
      } catch {
        /* already gone */
      }
    }
    const final = await fetchShow()
    if (final) {
      setShow(final)
    } else if (billRef.current) {
      // The end screen must never show boot-time totals: fall
      // back to the last heartbeat's numbers.
      const b = billRef.current
      setShow((prev) =>
        prev
          ? {
              ...prev,
              status: 'ended',
              minutesBilled: b.minutesBilled,
              coinsCharged: b.coinsCharged,
              hostCoins: b.hostCoins,
            }
          : prev
      )
    }
    setPhase('ended')
  }, [fetchShow])

  /* --------------------------- chat ----------------------------- */

  const appendMessage = useCallback((m: ChatMsg) => {
    if (seenMsgRef.current.has(m.id)) return
    seenMsgRef.current.add(m.id)
    setMessages((prev) => [...prev.slice(-60), m])
  }, [])

  const loadChatHistory = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/private-show?view=chat&showId=${showId}`,
        { credentials: 'include' }
      )
      if (!res.ok) return
      const j = (await res.json()) as {
        messages?: {
          id: string
          senderId: string
          fromName: string
          body: string
          mine: boolean
        }[]
      }
      for (const m of j.messages ?? []) appendMessage(m)
    } catch {
      /* history is a nicety; live packets still flow */
    }
  }, [showId, appendMessage])

  const sendChat = async () => {
    const text = chatText.trim()
    if (!text || !show) return
    setChatText('')
    setChatError(null)
    try {
      const res = await postShow({ action: 'chat', showId, body: text })
      const j = (await res.json().catch(() => ({}))) as {
        error?: string
        message?: { id: string; senderId: string; fromName: string; body: string }
      }
      if (!res.ok) {
        setChatError(j.error || 'That message could not be sent.')
        setChatText(text)
        return
      }
      if (j.message) {
        appendMessage({ ...j.message, mine: true })
      }
    } catch {
      setChatError('That message could not be sent.')
      setChatText(text)
    }
  }

  /* ------------------------- connection -------------------------- */

  const attachLocalPreview = useCallback((track: LocalTrack) => {
    if (track.kind !== Track.Kind.Video) return
    localTrackRef.current = track
    const el = localVideoRef.current
    if (el) track.attach(el)
  }, [])

  const connect = useCallback(async (): Promise<boolean> => {
    const current = showRef.current
    if (!current || current.status !== 'active') return false
    try {
      const res = await postShow({ action: 'token', showId })
      const j = (await res.json().catch(() => ({}))) as {
        token?: string
        url?: string
        error?: string
      }
      if (!res.ok || !j.token || !j.url) return false

      const old = roomRef.current
      if (old) {
        try {
          await old.disconnect()
        } catch {
          /* replaced below */
        }
      }
      const room = new Room({ adaptiveStream: true, dynacast: true })
      roomRef.current = room

      room.on(RoomEvent.TrackSubscribed, (track: RemoteTrack, _pub, participant: RemoteParticipant) => {
        if (track.kind === Track.Kind.Video) {
          const box = stageRef.current
          if (box) {
            box.innerHTML = ''
            box.appendChild(track.attach())
          }
          setRemotePresent(true)
        } else if (track.kind === Track.Kind.Audio) {
          attachAudio(track)
        }
      })
      room.on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => {
        if (track.kind === Track.Kind.Audio) detachAudio(track)
        if (track.kind === Track.Kind.Video) {
          try {
            track.detach()
          } catch {
            /* already gone */
          }
          setRemotePresent(room.remoteParticipants.size > 0)
        }
      })
      room.on(RoomEvent.ParticipantDisconnected, () => {
        if (room.remoteParticipants.size === 0) setRemotePresent(false)
      })
      room.on(RoomEvent.LocalTrackPublished, (pub) => {
        if (pub.track) attachLocalPreview(pub.track)
      })
      room.on(RoomEvent.DataReceived, (payload: Uint8Array, participant?: RemoteParticipant) => {
        // Show packets are authored by the server and arrive
        // with no participant; anything else is not ours.
        if (participant) return
        try {
          const parsed = JSON.parse(new TextDecoder().decode(payload)) as {
            topic?: string
            type?: string
            id?: string
            senderId?: string
            fromName?: string
            body?: string
          }
          if (parsed.topic === 'chat' && parsed.id && parsed.body) {
            appendMessage({
              id: parsed.id,
              senderId: parsed.senderId ?? '',
              fromName: parsed.fromName ?? 'Someone',
              body: parsed.body,
              mine: parsed.senderId === myId,
            })
          } else if (parsed.topic === 'system' && parsed.type === 'ended') {
            void finishToEndScreen()
          }
        } catch {
          /* not a packet we understand */
        }
      })
      room.on(RoomEvent.AudioPlaybackStatusChanged, () => {
        // useLiveRoom owns the blocked flag through unlockAudio;
        // a direct read keeps the pill honest mid-show.
        if (!room.canPlaybackAudio) void unlockAudio(room)
      })
      room.on(RoomEvent.Disconnected, () => {
        if (leavingRef.current || endedRef.current) return
        if (roomRef.current !== room) return
        setConnDropped(true)
        reconnectRef.current?.start()
      })

      await room.connect(j.url, j.token)
      try {
        await room.localParticipant.setCameraEnabled(true)
        await room.localParticipant.setMicrophoneEnabled(true)
      } catch {
        setErrorText(
          'Your camera or microphone is blocked. Allow both for this site in your browser settings, then reconnect.'
        )
      }
      const camPub = room.localParticipant.videoTrackPublications
        .values()
        .next().value
      if (camPub?.track) attachLocalPreview(camPub.track)
      if (soundRemembered()) void unlockAudio(room)
      setConnDropped(false)
      return true
    } catch {
      return false
    }
  }, [showId, attachAudio, detachAudio, unlockAudio, attachLocalPreview, appendMessage, finishToEndScreen, myId])

  // Reconnect ladder: re-mint and reconnect on the shared
  // backoff; giving up leaves the manual button on screen.
  useEffect(() => {
    reconnectRef.current = new ReconnectLoop(
      async () => {
        const ok = await connect()
        return ok
      },
      () => setConnDropped(true)
    )
    return () => reconnectRef.current?.stop()
  }, [connect])

  /* ---------------------------- boot ----------------------------- */

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const supabase = createClient()
      const {
        data: { user },
      } = await supabase.auth.getUser()
      if (!user) {
        setErrorText('Sign in to open this show.')
        setPhase('error')
        return
      }
      if (cancelled) return
      setMyId(user.id)
      const s = await fetchShow()
      if (cancelled) return
      if (!s) {
        setErrorText('This show could not be found.')
        setPhase('error')
        return
      }
      setShow(s)
      if (s.status === 'active') {
        applyBill({
          minutesBilled: s.minutesBilled,
          coinsCharged: s.coinsCharged,
          hostCoins: s.hostCoins,
          balance: s.balance ?? 0,
          secondsLeft: s.secondsLeft ?? 0,
          lowBalance: s.lowBalance ?? false,
        })
        setPhase('live')
      } else if (s.status === 'pending') {
        setPhase('waiting')
      } else {
        endedRef.current = true
        setPhase('ended')
      }
    })()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showId])

  // Waiting room: poll until the host accepts (or the request
  // dies), then join the live phase.
  useEffect(() => {
    if (phase !== 'waiting') return
    const t = window.setInterval(async () => {
      const s = await fetchShow()
      if (!s) return
      setShow(s)
      if (s.status === 'active') {
        applyBill({
          minutesBilled: s.minutesBilled,
          coinsCharged: s.coinsCharged,
          hostCoins: s.hostCoins,
          balance: s.balance ?? 0,
          secondsLeft: s.secondsLeft ?? 0,
          lowBalance: s.lowBalance ?? false,
        })
        setPhase('live')
      } else if (s.status !== 'pending') {
        endedRef.current = true
        setPhase('ended')
      }
    }, 3000)
    return () => window.clearInterval(t)
  }, [phase, fetchShow])

  // Connect once the show is live; load chat behind it.
  useEffect(() => {
    if (phase !== 'live') return
    let cancelled = false
    ;(async () => {
      const ok = await connect()
      if (!ok && !cancelled) setConnDropped(true)
      if (!cancelled) void loadChatHistory()
    })()
    return () => {
      cancelled = true
    }
    // connect identity changes with myId; the boot sets myId
    // before the live phase, so this runs once for the show.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase === 'live'])

  // Disconnect on unmount, deliberately.
  useEffect(() => {
    return () => {
      leavingRef.current = true
      reconnectRef.current?.stop()
      const room = roomRef.current
      roomRef.current = null
      if (room) void room.disconnect()
    }
  }, [])

  /* -------------------------- heartbeat --------------------------- */
  // The server settles minutes and watches the other side's
  // heartbeat; this loop is the show's billing clock. It starts
  // the moment the show is active, before media connects, so
  // the staleness clock is honest from the first second.
  useEffect(() => {
    if (!show || show.status !== 'active') return
    let stopped = false
    const beat = async () => {
      try {
        const res = await postShow({ action: 'heartbeat', showId })
        if (!res.ok || stopped) return
        const j = (await res.json()) as {
          status: string
          minutesBilled: number
          coinsCharged: number
          hostCoins: number
          balance: number
          secondsLeft: number
          lowBalance: boolean
          endReason: string | null
        }
        if (stopped) return
        if (j.status !== 'active') {
          void finishToEndScreen()
          return
        }
        applyBill({
          minutesBilled: j.minutesBilled,
          coinsCharged: j.coinsCharged,
          hostCoins: j.hostCoins,
          balance: j.balance,
          secondsLeft: j.secondsLeft,
          lowBalance: j.lowBalance,
        })
      } catch {
        /* the next beat retries */
      }
    }
    void beat()
    const t = window.setInterval(() => void beat(), 15000)
    return () => {
      stopped = true
      window.clearInterval(t)
    }
  }, [show?.status, showId, finishToEndScreen]) // eslint-disable-line react-hooks/exhaustive-deps

  // Elapsed clock for the top bar (display only; charges come
  // from the heartbeat, never from this timer).
  useEffect(() => {
    if (phase !== 'live') return
    const t = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(t)
  }, [phase])

  // Chat follows the newest message.
  useEffect(() => {
    const el = chatScrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [messages])

  // Best-effort end when the tab dies; the heartbeat staleness
  // rule is the mechanism that always works.
  useEffect(() => {
    const handler = () => {
      if (endedRef.current) return
      const payload = JSON.stringify({ action: 'end', showId })
      try {
        navigator.sendBeacon(
          '/api/private-show',
          new Blob([payload], { type: 'application/json' })
        )
      } catch {
        /* best effort only */
      }
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [showId])

  /* --------------------------- actions ---------------------------- */

  const toggleMic = async () => {
    const room = roomRef.current
    if (!room) return
    const next = !micOn
    setMicOn(next)
    try {
      await room.localParticipant.setMicrophoneEnabled(next)
    } catch {
      /* the button state still reflects the ask */
    }
  }

  const toggleCam = async () => {
    const room = roomRef.current
    if (!room) return
    const next = !camOn
    setCamOn(next)
    try {
      await room.localParticipant.setCameraEnabled(next)
      if (next) {
        const camPub = room.localParticipant.videoTrackPublications
          .values()
          .next().value
        if (camPub?.track) attachLocalPreview(camPub.track)
      }
    } catch {
      /* as above */
    }
  }

  const endShow = async () => {
    if (!endArmed) {
      setEndArmed(true)
      window.setTimeout(() => setEndArmed(false), 3000)
      return
    }
    try {
      await postShow({ action: 'end', showId })
    } catch {
      /* the end screen reads the server state either way */
    }
    void finishToEndScreen()
  }

  const submitReport = async () => {
    if (!reportReason) return
    try {
      const res = await postShow({
        action: 'report',
        showId,
        reason: reportReason,
      })
      if (res.ok) setReported(true)
    } catch {
      /* the show still ends below */
    }
    setReportOpen(false)
    void finishToEndScreen()
  }

  const buyPackage = async (packageId: string) => {
    if (buying) return
    setBuying(packageId)
    setBuyNote(null)
    // Pre-open inside the tap, the GiftPanel discipline: after
    // an await the browser drops the gesture allowance.
    const win = typeof window !== 'undefined' ? window.open('', '_blank') : null
    try {
      const res = await fetch('/api/coins/buy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ packageId }),
      })
      const data = (await res.json().catch(() => ({}))) as {
        authorizationUrl?: string
        error?: string
      }
      if (!res.ok || !data.authorizationUrl) {
        throw new Error(data.error || 'Could not start checkout')
      }
      if (win) {
        win.location.href = data.authorizationUrl
        setBuyNote('Finish your payment in the new tab. Your balance updates here on its own.')
      } else {
        window.location.href = data.authorizationUrl
      }
    } catch (e) {
      if (win) win.close()
      setBuyNote(e instanceof Error ? e.message : 'Could not start checkout')
    } finally {
      setBuying(null)
    }
  }

  /* ---------------------------- render ---------------------------- */

  if (phase === 'loading') {
    return (
      <div className="live-theme fixed inset-0 z-[70] flex items-center justify-center bg-live-void px-6">
        <p className="text-sm text-white/60">Opening your private show...</p>
      </div>
    )
  }

  if (phase === 'error') {
    return (
      <div className="live-theme fixed inset-0 z-[70] flex items-center justify-center bg-live-void px-6">
        <div className="w-full max-w-sm rounded-3xl border border-white/10 bg-live-surface p-6 text-center">
          <p className="text-sm leading-relaxed text-white/75">
            {errorText ?? LIVE_COPY.genericFailure}
          </p>
          <button
            onClick={() => router.push('/live')}
            className="mt-4 min-h-[44px] w-full rounded-full bg-primary py-2.5 text-sm font-bold text-white"
          >
            Back to live
          </button>
        </div>
      </div>
    )
  }

  if (phase === 'waiting') {
    return (
      <div className="live-theme fixed inset-0 z-[70] flex items-center justify-center bg-live-void px-6">
        <div className="w-full max-w-sm rounded-3xl border border-white/10 bg-live-surface p-6 text-center">
          <p className="font-display text-base font-bold text-white">Waiting for {otherName}</p>
          <p className="mt-2 text-sm leading-relaxed text-white/60">
            Your show starts the moment {otherName} accepts. Nothing is charged
            until then.
          </p>
          <button
            onClick={() => router.back()}
            className="mt-4 min-h-[44px] w-full rounded-full bg-white/10 py-2.5 text-sm font-semibold text-white"
          >
            Back
          </button>
        </div>
      </div>
    )
  }

  if (phase === 'ended' || !show) {
    const reason = show?.endReason
    const headline =
      reason === 'balance'
        ? isHost
          ? 'The show ended because the viewer ran out of coins.'
          : 'The show ended because your coins ran out.'
        : reason === 'left'
          ? `${otherName} left, so the show ended.`
          : reason === 'report'
            ? reported
              ? LIVE_COPY.reportReceived
              : 'This show was ended after a report. Our team will review it.'
            : reason === 'cancelled'
              ? 'The request was cancelled before the show started.'
              : 'Show ended.'
    return (
      <div className="live-theme fixed inset-0 z-[70] flex items-center justify-center bg-live-void px-6">
        <div className="w-full max-w-sm rounded-3xl border border-white/10 bg-live-surface p-6 text-center">
          <p className="font-display text-lg font-bold text-white">{headline}</p>
          {show && show.minutesBilled > 0 && (
            <div className="mt-4 space-y-1.5 rounded-2xl bg-white/5 px-4 py-3 text-sm text-white/75 ring-1 ring-white/10">
              <p>
                {show.minutesBilled} {show.minutesBilled === 1 ? 'minute' : 'minutes'} together
              </p>
              <p className="flex items-baseline justify-center gap-2">
                <span>Total</span>
                <CoinPrice coins={show.coinsCharged} className="font-bold text-white" />
              </p>
              {isHost && (
                <p className="flex items-baseline justify-center gap-2">
                  <span>You received</span>
                  <CoinPrice coins={show.hostCoins} className="font-bold text-champagne" />
                </p>
              )}
            </div>
          )}
          <button
            onClick={() => router.push(isHost ? '/models/live' : '/live')}
            className="mt-5 min-h-[44px] w-full rounded-full bg-primary py-2.5 text-sm font-bold text-white"
          >
            Back
          </button>
        </div>
      </div>
    )
  }

  const elapsed = show.startedAt
    ? Math.max(0, (nowMs - new Date(show.startedAt).getTime()) / 1000)
    : 0

  return (
    <div className="live-theme fixed inset-0 z-[70] overflow-hidden bg-live-void text-white">
      {/* Remote stage */}
      <div ref={stageRef} className="absolute inset-0 [&>video]:h-full [&>video]:w-full [&>video]:object-cover" />
      {!remotePresent && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-live-void px-6 text-center">
          {otherAvatar ? (
            <img src={otherAvatar} alt={otherName} className="h-20 w-20 rounded-full object-cover" draggable={false} />
          ) : (
            <span className="flex h-20 w-20 items-center justify-center rounded-full bg-primary text-2xl font-bold text-white">
              {otherName[0]?.toUpperCase() ?? 'C'}
            </span>
          )}
          <p className="text-sm text-white/65">
            {connDropped
              ? 'The connection dropped. Reconnecting now.'
              : `Waiting for ${otherName} to appear...`}
          </p>
          {connDropped && (
            <button
              onClick={() => {
                reconnectRef.current?.stop()
                void connect().then((ok) => {
                  if (ok) setConnDropped(false)
                })
              }}
              className="min-h-[44px] rounded-full bg-white/10 px-5 py-2.5 text-sm font-semibold text-white"
            >
              Reconnect now
            </button>
          )}
        </div>
      )}

      {/* Hidden home for remote audio elements. */}
      <div ref={audioBoxRef} className="hidden" />

      {/* Own preview */}
      <div className="absolute right-3 top-24 h-36 w-24 overflow-hidden rounded-2xl bg-black/50 ring-1 ring-white/25">
        <video ref={localVideoRef} autoPlay playsInline muted className="h-full w-full object-cover" />
        {!camOn && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/70">
            <VideoOff className="h-5 w-5 text-white/60" />
          </div>
        )}
      </div>

      {/* Top bar: who, the clock, the running cost, the balance. */}
      <div className="absolute inset-x-0 top-0 bg-gradient-to-b from-black/70 to-transparent px-4 pb-6 pt-[max(0.75rem,env(safe-area-inset-top))]">
        <div className="flex items-center gap-3">
          <div className="flex min-w-0 items-center gap-2 rounded-full bg-black/45 py-1 pl-1 pr-3 backdrop-blur">
            {otherAvatar ? (
              <img src={otherAvatar} alt={otherName} className="h-7 w-7 rounded-full object-cover" draggable={false} />
            ) : (
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-primary text-[11px] font-bold text-white">
                {otherName[0]?.toUpperCase() ?? 'C'}
              </span>
            )}
            <span className="max-w-[110px] truncate text-sm font-semibold">{otherName}</span>
            <span className="rounded-full bg-red-600 px-2 py-0.5 text-[11px] font-bold">PRIVATE</span>
          </div>
          <div className="ml-auto flex items-center gap-2">
            <div className="rounded-full bg-black/45 px-3 py-1.5 text-right backdrop-blur">
              <p className="text-sm font-bold leading-none tabular-nums">{formatClock(elapsed)}</p>
              <p className="mt-0.5 text-[11px] leading-none text-white/55">
                {bill ? (
                  <>
                    <CoinPrice coins={bill.coinsCharged} className="text-[11px]" twinClassName="ml-1 text-white/50" />{' '}
                    so far
                  </>
                ) : (
                  'Starting...'
                )}
              </p>
            </div>
            {!isHost && bill && (
              <div className="rounded-full bg-black/45 px-3 py-1.5 text-right backdrop-blur">
                <p className="text-sm font-bold leading-none tabular-nums">
                  <CoinPrice coins={bill.balance} twinClassName="ml-1 text-white/50" />
                </p>
                <p className="mt-0.5 text-[11px] leading-none text-white/55">your balance</p>
              </div>
            )}
          </div>
        </div>
        {bill?.lowBalance && (
          <div className="mt-2 flex items-center gap-2 rounded-2xl bg-amber-500/20 px-3 py-2 ring-1 ring-amber-400/40 backdrop-blur">
            <p className="flex-1 text-[11px] leading-snug text-amber-100">
              {isHost
                ? "The viewer's coins are running low. The show ends when they run out."
                : 'Your coins are running low. The show ends when they run out.'}
            </p>
            {!isHost && (
              <button
                onClick={() => setTopupOpen(true)}
                className="min-h-[36px] shrink-0 rounded-full bg-amber-400 px-3 py-1.5 text-[11px] font-bold text-black"
              >
                Top up
              </button>
            )}
          </div>
        )}
        {errorText && <p className="mt-2 text-[11px] text-red-300">{errorText}</p>}
      </div>

      {/* Sound unlock pill, the room page's discipline. */}
      {audioBlocked && (
        <button
          onClick={() => {
            const room = roomRef.current
            if (room) void unlockAudio(room)
          }}
          className="absolute left-1/2 top-1/3 flex min-h-[44px] -translate-x-1/2 items-center gap-2 rounded-full bg-primary px-5 py-2.5 text-sm font-bold text-white shadow-live-glow"
        >
          <Volume2 className="h-4 w-4" /> {LIVE_COPY.tapToHear}
        </button>
      )}

      {/* Chat: floating lines over the stage, input in the bar. */}
      <div className="absolute inset-x-0 bottom-24 px-4">
        <div ref={chatScrollRef} className="max-h-44 space-y-1.5 overflow-y-auto pr-10">
          {messages.slice(-8).map((m) => (
            <p key={m.id} className="max-w-[85%] rounded-2xl bg-black/45 px-3 py-1.5 text-sm leading-snug text-white/90 backdrop-blur">
              <span className="font-bold text-champagne">{m.mine ? 'You' : m.fromName}: </span>
              {m.body}
            </p>
          ))}
        </div>
        {chatError && <p className="mt-1.5 text-[11px] text-red-300">{chatError}</p>}
      </div>

      {/* Bottom bar: chat, mic, camera, report, end. */}
      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 to-transparent px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-6">
        <div className="flex items-end gap-2">
          <div className="flex min-h-[48px] flex-1 items-center gap-2 rounded-full bg-black/50 px-4 ring-1 ring-white/15 backdrop-blur">
            <input
              value={chatText}
              onChange={(e) => setChatText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void sendChat()
              }}
              placeholder="Say something nice"
              maxLength={500}
              className="min-w-0 flex-1 bg-transparent text-base text-white placeholder:text-white/40 outline-none md:text-sm"
            />
            <button
              onClick={() => void sendChat()}
              aria-label="Send message"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary text-white active:scale-95"
            >
              <Send className="h-4 w-4" />
            </button>
          </div>
          <button
            onClick={() => void toggleMic()}
            aria-label={micOn ? 'Mute microphone' : 'Unmute microphone'}
            className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full backdrop-blur active:scale-95 ${micOn ? 'bg-white/15 text-white' : 'bg-red-600 text-white'}`}
          >
            {micOn ? <Mic className="h-5 w-5" /> : <MicOff className="h-5 w-5" />}
          </button>
          <button
            onClick={() => void toggleCam()}
            aria-label={camOn ? 'Turn camera off' : 'Turn camera on'}
            className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full backdrop-blur active:scale-95 ${camOn ? 'bg-white/15 text-white' : 'bg-red-600 text-white'}`}
          >
            {camOn ? <Video className="h-5 w-5" /> : <VideoOff className="h-5 w-5" />}
          </button>
          <button
            onClick={() => setReportOpen(true)}
            aria-label="Report"
            className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-white/15 text-white backdrop-blur active:scale-95"
          >
            <Flag className="h-5 w-5" />
          </button>
          <button
            onClick={() => void endShow()}
            className={`flex min-h-[48px] shrink-0 items-center gap-1.5 rounded-full px-4 py-3 text-sm font-bold text-white active:scale-95 ${endArmed ? 'bg-red-700' : 'bg-red-600'}`}
          >
            <PhoneOff className="h-4 w-4" />
            {endArmed ? 'Tap again to end' : 'End'}
          </button>
        </div>
        <p className="mt-2 text-center text-[11px] text-white/45">
          <CoinPrice coins={show.rateCoins} className="text-white/60" twinClassName="ml-1 text-white/40" /> per minute
        </p>
      </div>

      {/* Report sheet */}
      {reportOpen && (
        <div className="absolute inset-0 z-40 flex items-end justify-center bg-black/60" onClick={() => setReportOpen(false)}>
          <div
            className="w-full max-w-md rounded-t-3xl border-t border-white/10 bg-live-surface p-5 pb-[max(2rem,env(safe-area-inset-bottom))]"
            onClick={(e) => e.stopPropagation()}
          >
            <p className="text-sm font-bold text-white">Report this show</p>
            <p className="mt-2 text-sm leading-relaxed text-white/65">
              Reporting ends the show now and tells our team. Pick what happened.
            </p>
            <div className="mt-4 space-y-2">
              {REPORT_REASONS.map((r) => (
                <button
                  key={r}
                  onClick={() => setReportReason(r)}
                  className={`flex min-h-[44px] w-full items-center rounded-2xl px-4 py-2.5 text-left text-sm font-semibold ${
                    reportReason === r
                      ? 'bg-primary text-white'
                      : 'bg-white/10 text-white'
                  }`}
                >
                  {r}
                </button>
              ))}
            </div>
            <button
              onClick={() => void submitReport()}
              disabled={!reportReason}
              className="mt-4 flex min-h-[48px] w-full items-center justify-center rounded-full bg-red-600 px-4 py-3 text-sm font-bold text-white disabled:opacity-50"
            >
              Report and end the show
            </button>
            <button onClick={() => setReportOpen(false)} className="min-h-[44px] w-full py-2 text-sm text-white/55">
              Not now
            </button>
          </div>
        </div>
      )}

      {/* Top-up sheet: the same coin packages and checkout the
          gift panel uses, so the show never pauses for a trip
          to the wallet. */}
      {topupOpen && (
        <div className="absolute inset-0 z-40 flex items-end justify-center bg-black/60" onClick={() => setTopupOpen(false)}>
          <div
            className="w-full max-w-md rounded-t-3xl border-t border-white/10 bg-live-surface p-5 pb-[max(2rem,env(safe-area-inset-bottom))]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between">
              <p className="text-sm font-bold text-white">Add coins</p>
              <button
                onClick={() => setTopupOpen(false)}
                aria-label="Close top up"
                className="flex h-9 w-9 items-center justify-center rounded-full bg-white/10 text-white active:scale-95"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-4 grid grid-cols-2 gap-2">
              {COIN_PACKAGES.map((p) => (
                <button
                  key={p.id}
                  onClick={() => void buyPackage(p.id)}
                  disabled={buying !== null}
                  className="rounded-2xl bg-white/10 px-4 py-3 text-left disabled:opacity-50"
                >
                  <span className="block text-sm font-bold text-white">
                    {p.coins.toLocaleString()} coins
                  </span>
                  <span className="mt-0.5 block text-[11px] text-white/50">
                    {p.label} · ₦{p.priceNgn.toLocaleString()}
                  </span>
                  <span className="mt-1 block text-[11px] font-semibold text-champagne">
                    {buying === p.id ? 'Opening checkout...' : 'Buy'}
                  </span>
                </button>
              ))}
            </div>
            {buyNote && <p className="mt-3 text-sm text-white/65">{buyNote}</p>}
          </div>
        </div>
      )}
    </div>
  )
}
