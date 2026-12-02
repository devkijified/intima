'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { LocalVideoTrack, LocalAudioTrack, createLocalAudioTrack } from 'livekit-client'
import { createClient } from '@/lib/supabase/client'
import { GiftMenuEditor } from '@/components/live/GiftMenuEditor'
import { CoinPrice } from '@/components/live/CoinPrice'
import { getSetting } from '@/lib/settings/platformSettings'
import { setHandoffTracks } from '@/lib/live/mediaHandoff'
import { Video, AlertCircle, Lock, Unlock, MicOff, Crown, CheckCircle, XCircle, Ticket } from '@/lib/icons'
import { HelpTip } from '@/components/ui/Tooltip'

type MediaDeviceKind = 'camera' | 'microphone'

// Tag a media failure with the device that caused it, so the
// message can name the actual problem instead of "camera or
// microphone" (which left the companion guessing which one).
function withDevice(err: unknown, device: MediaDeviceKind): unknown {
  if (err && typeof err === 'object') {
    ;(err as { device?: MediaDeviceKind }).device = device
  }
  return err
}

// Media failures also go to the error log with the browser's exact
// error name: when a companion reports "it still blocks", the real
// reason from her phone is on record instead of a guess.
function logMediaFail(where: string, err: unknown) {
  const e = err as { name?: string; message?: string; device?: string } | null
  void fetch('/api/logs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: `studio media fail (${where}): device=${e?.device ?? '?'} name=${e?.name ?? 'unknown'} msg=${e?.message ?? ''} ua=${typeof navigator !== 'undefined' ? navigator.userAgent : ''}`,
      route: '/models/live',
    }),
  }).catch(() => {})
}

// Camera and microphone failures reach the page as raw browser
// DOMExceptions ("The request is not allowed by the user agent or
// the platform in the current context..."). Those sentences are
// never shown to a companion: map them to plain instructions that
// name the device that actually failed.
function friendlyMediaError(err: unknown, deviceArg?: MediaDeviceKind): string {
  const name = (err as { name?: string } | null)?.name ?? ''
  const msg = err instanceof Error ? err.message : ''
  const text = `${name} ${msg}`
  const device: MediaDeviceKind =
    deviceArg ?? (err as { device?: MediaDeviceKind } | null)?.device ?? 'camera'
  if (/NotAllowedError|user agent|denied permission|permission denied/i.test(text)) {
    return device === 'microphone'
      ? 'Your microphone is blocked. If you are on a phone or WhatsApp call, end the call and try again. Otherwise allow microphone access for this site in your browser settings.'
      : 'Your camera is blocked. Allow camera access for this site in your browser settings, then try again. If another app is using your camera, close it first.'
  }
  if (/NotFoundError|OverconstrainedError|DevicesNotFound/i.test(text)) {
    return device === 'microphone'
      ? 'No microphone was found on this device.'
      : 'No camera was found on this device.'
  }
  if (/NotReadableError|TrackStartError/i.test(text)) {
    return device === 'microphone'
      ? 'Your microphone is busy. If you are on a phone or WhatsApp call, end the call and try again.'
      : 'Your camera is busy in another app. Close that app and try again.'
  }
  if (/SecurityError/i.test(text)) {
    return 'Camera and microphone access needs a secure connection. Open Intima from its usual address and try again.'
  }
  return device === 'microphone'
    ? 'The microphone could not start. Check it and try again.'
    : 'The camera could not start. Check it and try again.'
}

function humanStartError(err: unknown): string {
  const name = (err as { name?: string } | null)?.name ?? ''
  const raw = err instanceof Error ? err.message : ''
  if (
    err instanceof DOMException ||
    /NotAllowedError|NotFoundError|NotReadableError|OverconstrainedError|SecurityError/.test(name) ||
    /user agent|denied permission|getUserMedia/i.test(raw)
  ) {
    return friendlyMediaError(err)
  }
  if (raw === 'Not logged in') return 'Your session has expired. Sign in again, then go live.'
  if (/connect|websocket|signal/i.test(raw) && raw.length > 60) {
    return 'Could not connect to the streaming server. Check your internet connection and try again.'
  }
  return raw || 'Something went wrong starting your stream. Please try again.'
}

type Phase = 'setup' | 'publishing'
type AccessMode = 'public' | 'ticket' | 'fans'

interface PremiumCheck {
  key: string
  label: string
  passed: boolean
  current: string
  target: string
}

export default function GoLivePage() {
  const [title, setTitle] = useState('')
  const [access, setAccess] = useState<AccessMode>('public')
  // Ticketed Room settings: the price is in coins, bounded by
  // platform_settings (ticket_min_coins / ticket_max_coins, read
  // below through the shared settings helper; the defaults match
  // the server when the settings are absent).
  const [ticketCoins, setTicketCoins] = useState('50')
  const [ticketMin, setTicketMin] = useState(10)
  const [ticketMax, setTicketMax] = useState(100000)
  const [fansFree, setFansFree] = useState(true)
  const [teaserUrl, setTeaserUrl] = useState('')
  const [premium, setPremium] = useState<{ eligible: boolean; checks: PremiumCheck[] } | null>(null)
  const [showPremiumChecks, setShowPremiumChecks] = useState(false)
  const [phase, setPhase] = useState<Phase>('setup')
  const [error, setError] = useState<string | null>(null)
  const [schedWhen, setSchedWhen] = useState('')
  const [scheduling, setScheduling] = useState(false)
  const [schedMsg, setSchedMsg] = useState('')
  // Private shows (Phase 4 wave 2): her standing rate card.
  // Bounds come from platform_settings through the shared
  // helper (private_show_min_rate / private_show_max_rate);
  // the route enforces the same numbers server side.
  const [psEnabled, setPsEnabled] = useState(false)
  const [psRate, setPsRate] = useState('')
  const [psMin, setPsMin] = useState(10)
  const [psMax, setPsMax] = useState(5000)
  const [psSaving, setPsSaving] = useState(false)
  const [psMsg, setPsMsg] = useState('')

  // Pre-live preview: the camera starts on the setup screen, from a
  // direct tap, so the companion sees herself before anything is
  // streaming. The studio never publishes: on Go live the preview
  // tracks are handed to the room page (lib/live/mediaHandoff),
  // which is the one screen she presents from. If the preview was
  // never started, nothing is handed off and the room asks for the
  // camera inside its own tap.
  const [previewOn, setPreviewOn] = useState(false)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [micWarning, setMicWarning] = useState<string | null>(null)
  const [facing, setFacing] = useState<'user' | 'environment'>('user')
  const previewVideoEl = useRef<HTMLVideoElement>(null)
  const previewStream = useRef<MediaStream | null>(null)

  const router = useRouter()
  // Set the moment the preview tracks are handed to the room: from
  // then on the room owns them, and this page must not stop them
  // on its way out.
  const handedOffRef = useRef(false)

  // Cleanup on unmount: stop the preview, unless its tracks were
  // handed off to the room (stopping them would kill her stream).
  useEffect(() => {
    return () => {
      if (!handedOffRef.current) {
        previewStream.current?.getTracks().forEach((t) => t.stop())
      }
    }
  }, [])

  // Premium (fans only) is earned, not given: load her checklist so
  // the Premium option knows whether it is open or locked, and what
  // is left if it is locked. Same evaluator the server enforces with.
  useEffect(() => {
    fetch('/api/live/premium-status')
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (j && Array.isArray(j.checks)) setPremium(j)
      })
      .catch(() => {})
  }, [])

  // Ticket price bounds, so the input can say the allowed range
  // and stop her outside it before the server has to.
  useEffect(() => {
    let cancelled = false
    Promise.all([
      getSetting('ticket_min_coins', 10),
      getSetting('ticket_max_coins', 100000),
    ])
      .then(([min, max]) => {
        if (cancelled) return
        if (typeof min === 'number') setTicketMin(min)
        if (typeof max === 'number') setTicketMax(max)
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [])

  // Private show standing: her current switch and rate, plus
  // the platform bounds the input must stay inside.
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const supabase = createClient()
      const { data: { user } } = await supabase.auth.getUser()
      if (!user || cancelled) return
      const { data } = await supabase
        .from('profiles')
        .select('private_shows_enabled, private_show_rate_coins')
        .eq('id', user.id)
        .maybeSingle()
      if (cancelled || !data) return
      const p = data as {
        private_shows_enabled?: boolean | null
        private_show_rate_coins?: number | null
      }
      setPsEnabled(p.private_shows_enabled === true)
      if (p.private_show_rate_coins) setPsRate(String(p.private_show_rate_coins))
    })()
    Promise.all([
      getSetting('private_show_min_rate', 10),
      getSetting('private_show_max_rate', 5000),
    ])
      .then(([min, max]) => {
        if (cancelled) return
        if (typeof min === 'number') setPsMin(min)
        if (typeof max === 'number') setPsMax(max)
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [])

  const savePrivateShows = async () => {
    if (psSaving) return
    setPsSaving(true)
    setPsMsg('')
    try {
      const rate = Math.round(parseInt(psRate || '0', 10)) || 0
      if (psEnabled && (rate < psMin || rate > psMax)) {
        throw new Error(`Set a rate between ${psMin.toLocaleString()} and ${psMax.toLocaleString()} coins per minute.`)
      }
      const res = await fetch('/api/private-show', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'rate',
          enabled: psEnabled,
          rateCoins: rate > 0 ? rate : undefined,
        }),
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(j.error || 'Could not save')
      setPsMsg(
        psEnabled
          ? 'Saved. Viewers can now book a private show with you.'
          : 'Saved. Private shows are off.'
      )
    } catch (err: unknown) {
      setPsMsg(err instanceof Error ? err.message : 'Could not save')
    } finally {
      setPsSaving(false)
    }
  }

  const choosePremium = async () => {
    if (premium?.eligible) {
      setAccess('fans')
      setShowPremiumChecks(false)
      return
    }
    setShowPremiumChecks(true)
    if (!premium) {
      try {
        const r = await fetch('/api/live/premium-status')
        if (r.ok) setPremium(await r.json())
      } catch { /* the checklist panel explains the wait */ }
    }
  }

  const startPreview = async () => {
    setPreviewError(null)
    setMicWarning(null)
    if (!navigator.mediaDevices?.getUserMedia) {
      setPreviewError('Camera access needs a secure connection. Open Intima from its usual address and try again.')
      return
    }
    // Camera and microphone are asked for SEPARATELY. As one bundle,
    // a blocked microphone (an active phone call is the usual
    // cause on iPhone) killed the camera too, and the error could
    // not even say which device had failed.
    // Called directly from the tap: iOS Safari ties the permission
    // to the gesture, so nothing may be awaited first.
    let videoStream: MediaStream
    try {
      videoStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: facing },
      })
    } catch (err) {
      logMediaFail('preview-camera', withDevice(err, 'camera'))
      setPreviewError(friendlyMediaError(err, 'camera'))
      return
    }
    const tracks = [...videoStream.getVideoTracks()]
    try {
      const audioStream = await navigator.mediaDevices.getUserMedia({ audio: true })
      tracks.push(...audioStream.getAudioTracks())
    } catch (err) {
      logMediaFail('preview-mic', withDevice(err, 'microphone'))
      setMicWarning('Your microphone is blocked, so there is no sound. If you are on a phone or WhatsApp call, end it and turn the camera on again. You can still go live, but viewers will not hear you until the microphone works.')
    }
    const stream = new MediaStream(tracks)
    previewStream.current = stream
    setPreviewOn(true)
    if (previewVideoEl.current) {
      previewVideoEl.current.srcObject = stream
      void previewVideoEl.current.play().catch(() => {})
    }
  }

  const stopPreview = () => {
    previewStream.current?.getTracks().forEach((t) => t.stop())
    previewStream.current = null
    if (previewVideoEl.current) previewVideoEl.current.srcObject = null
    setPreviewOn(false)
  }

  const flipPreview = async () => {
    const next = facing === 'user' ? 'environment' : 'user'
    setFacing(next)
    const stream = previewStream.current
    if (!stream) return
    try {
      const fresh = await navigator.mediaDevices.getUserMedia({ video: { facingMode: next } })
      const newTrack = fresh.getVideoTracks()[0]
      const old = stream.getVideoTracks()[0]
      if (old) {
        stream.removeTrack(old)
        old.stop()
      }
      if (newTrack) stream.addTrack(newTrack)
      if (previewVideoEl.current) {
        previewVideoEl.current.srcObject = stream
        void previewVideoEl.current.play().catch(() => {})
      }
    } catch (err) {
      logMediaFail('preview-flip', withDevice(err, 'camera'))
      setPreviewError(friendlyMediaError(err, 'camera'))
    }
  }

  // Handoff tracks: wrap the running preview tracks for the room
  // page to publish. Null when the preview was never started: the
  // room then asks for the camera inside its own tap, so no fresh
  // camera ask ever happens here. The microphone is best-effort:
  // a preview that ran without one gets one retry now (whatever
  // blocked it may have cleared), and a still-blocked mic hands
  // off as null, so she presents on camera alone with the room's
  // microphone notice instead of not going live at all.
  const acquireHandoffTracks = async (): Promise<{ cam: LocalVideoTrack; mic: LocalAudioTrack | null } | null> => {
    const stream = previewStream.current
    const v = stream?.getVideoTracks()[0]
    if (!stream || !v || v.readyState !== 'live') return null
    const a = stream.getAudioTracks()[0]
    let mic: LocalAudioTrack | null = null
    if (a && a.readyState === 'live') {
      mic = new LocalAudioTrack(a)
    } else {
      try {
        mic = await createLocalAudioTrack()
      } catch (err) {
        logMediaFail('golive-mic-retry', withDevice(err, 'microphone'))
        mic = null
      }
    }
    return { cam: new LocalVideoTrack(v), mic }
  }

  const handleGoLive = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    // Validate the ticket price before anything else starts.
    const ticket = access === 'ticket' ? Math.round(parseInt(ticketCoins || '0', 10)) || 0 : 0
    if (access === 'ticket' && (ticket < ticketMin || ticket > ticketMax)) {
      setError(`Ticket price must be between ${ticketMin.toLocaleString()} and ${ticketMax.toLocaleString()} coins.`)
      return
    }
    setPhase('publishing')
    // Wrap the preview tracks for handoff FIRST, before any await:
    // the microphone retry inside still rides this tap, which iOS
    // Safari requires. When the preview is off there is nothing to
    // wrap and the promise resolves null at once.
    const handoffPromise = acquireHandoffTracks()
    handoffPromise.catch(() => { /* observed for real at the await below */ })
    const supabase = createClient()
    // Set once this attempt has created (or flipped live) a
    // session row, so a failure can put the row right instead of
    // leaving a ghost LIVE listing behind.
    let startedSessionId: string | null = null
    let startedWasResumed = false
    try {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) throw new Error('Not logged in')
      const { data: profile } = await supabase
        .from('profiles').select('role, display_name').eq('id', user.id).maybeSingle()
      if (!['model', 'admin', 'super_admin'].includes(profile?.role ?? '')) throw new Error('Only companions can go live')

      let priceNgn = 0

      // A scheduled session can be picked up with ?session=<id>: flip it
      // live through the go-live route (which sends the live_started
      // fanout) and publish into its pre-generated room instead of
      // creating a second session.
      const resumeId = new URLSearchParams(window.location.search).get('session')
      let session: { id: string }
      let resumed = false
      if (resumeId) {
        const { data: existing } = await supabase
          .from('live_sessions')
          .select('id, status, price_ngn, access_mode')
          .eq('id', resumeId)
          .eq('provider_id', user.id)
          .maybeSingle()
        if (!existing) throw new Error('Scheduled stream not found')
        if (existing.status === 'scheduled') {
          const gl = await fetch('/api/live/go-live', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sessionId: existing.id }),
          })
          if (!gl.ok) {
            const j = await gl.json().catch(() => ({}))
            throw new Error(j.error || 'Could not go live')
          }
        } else if (existing.status !== 'live') {
          throw new Error('This stream has ended')
        }
        priceNgn = existing.price_ngn ?? 0
        session = existing
        resumed = true
        // End any other live session of mine, but not this one.
        await supabase.from('live_sessions')
          .update({ status: 'ended', ended_at: new Date().toISOString() })
          .eq('provider_id', user.id).eq('status', 'live').neq('id', existing.id)
      } else {
        // Create the session through the start route: it ends any
        // prior live session, sets the room name, and judges the
        // access mode server-side (a fans stream needs the Premium
        // bar cleared, which only the server can enforce).
        const startRes = await fetch('/api/live/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: title.trim() || 'Live now',
            accessMode: access,
            ticketCoins: ticket,
            fansFree,
            teaserUrl: teaserUrl.trim() || undefined,
          }),
        })
        if (!startRes.ok) {
          const j = await startRes.json().catch(() => ({}))
          throw new Error(j.error || 'Could not start stream')
        }
        const startJson = await startRes.json()
        session = startJson.session
      }
      startedSessionId = session.id
      startedWasResumed = resumed

      // Notify past clients (best-effort, via the push+notification primitive).
      // Skipped for a resumed scheduled session: /api/live/go-live already
      // sent the live_started fanout when it flipped the status.
      try {
        if (!resumed) {
        const { data: clients } = await supabase.from('connections')
          .select('client_id').eq('provider_id', user.id).eq('status', 'active')
        const ids = [...new Set((clients ?? []).map((c: { client_id: string }) => c.client_id))]
        if (ids.length > 0) {
          await fetch('/api/push/notify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              user_ids: ids,
              type: 'live_started',
              title: (profile?.display_name ?? 'A companion') + ' is live',
              body: access === 'fans'
                ? 'Fans only: join her fan club to watch'
                : access === 'ticket' ? 'Join with a ' + ticket.toLocaleString() + ' coin ticket'
                : priceNgn > 0 ? 'Join for ₦' + priceNgn.toLocaleString() : 'Join free now',
              link: '/live/' + session.id,
            }),
          })
        }
        }
      } catch { /* best-effort */ }

      // Hand the preview tracks to the room and go present from
      // there: the room page is the one room for host and viewers,
      // so chat, hearts and gifts are on the same screen she
      // streams to. No handoff when the preview never ran; the
      // room asks for the camera inside its own tap instead.
      const handoff = await handoffPromise
      if (handoff) {
        setHandoffTracks(handoff)
        handedOffRef.current = true
      }
      router.replace(`/live/${session.id}?host=1`)
    } catch (err: unknown) {
      logMediaFail('golive', err)
      setError(humanStartError(err))
      setPhase('setup')
      // A stream that never reached the room must not stay listed as
      // LIVE (a blocked start used to leave exactly that ghost
      // behind). A fresh session is ended; a resumed scheduled
      // one goes back to scheduled for its real time.
      if (startedSessionId) {
        try {
          if (startedWasResumed) {
            await supabase.from('live_sessions')
              .update({ status: 'scheduled' })
              .eq('id', startedSessionId).eq('status', 'live')
          } else {
            await supabase.from('live_sessions')
              .update({ status: 'ended', ended_at: new Date().toISOString() })
              .eq('id', startedSessionId).eq('status', 'live')
          }
        } catch { /* best-effort; the row can still be ended by hand */ }
      }
      // The preview is left exactly as it was, so she can fix the
      // problem and tap Go live again. One exception: a microphone
      // the handoff retry created fresh (not one of the preview's
      // own tracks) is stopped, so no silent mic is left running
      // with nothing to show for it.
      if (!handedOffRef.current) {
        const handoff = await handoffPromise.catch(() => null)
        if (
          handoff?.mic &&
          previewStream.current &&
          !previewStream.current.getAudioTracks().includes(handoff.mic.mediaStreamTrack)
        ) {
          handoff.mic.stop()
        }
      }
    }
  }

  // Schedule this stream for later instead of going live now.
  const handleSchedule = async () => {
    if (!schedWhen || scheduling) return
    setScheduling(true)
    setSchedMsg('')
    setError(null)
    try {
      const ticket = access === 'ticket' ? Math.round(parseInt(ticketCoins || '0', 10)) || 0 : 0
      if (access === 'ticket' && (ticket < ticketMin || ticket > ticketMax)) {
        throw new Error(`Ticket price must be between ${ticketMin.toLocaleString()} and ${ticketMax.toLocaleString()} coins.`)
      }
      const res = await fetch('/api/live/schedule', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: title.trim() || 'Live',
          scheduledFor: new Date(schedWhen).toISOString(),
          isPublic: access === 'public',
          accessMode: access,
          ticketCoins: ticket,
          fansFree,
          teaserUrl: teaserUrl.trim() || undefined,
        }),
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(j.error || 'Could not schedule')
      setSchedMsg('Scheduled. Find it under Upcoming on the live page, then tap Go live at the time.')
      setSchedWhen('')
    } catch (err: unknown) {
      setSchedMsg(err instanceof Error ? err.message : 'Could not schedule')
    } finally {
      setScheduling(false)
    }
  }

  return (
      <div className="live-theme -mx-4 -my-8 min-h-full bg-live-void px-4 py-8 pb-28 sm:-mx-6 md:pb-10">
        <div className="live-glass mx-auto max-w-xl rounded-3xl p-6 shadow-2xl">
          <h1 className="flex items-center gap-2 font-display text-2xl font-semibold text-white">
            <Video className="h-6 w-6 text-primary" /> Go Live
          </h1>
          <p className="mt-1 text-sm text-white/60">
            Stream to your audience TikTok-style. You decide who gets in: everyone, ticket buyers, or your fans. Viewers can send you gifts.
          </p>

          {/* Pre-live preview: check the picture before anyone sees
              it. Nothing streams from here; publishing starts only
              at Go live now, reusing these same tracks. */}
          <div className="relative mt-6 h-80 w-full overflow-hidden rounded-2xl bg-neutral-900 ring-1 ring-white/10">
            <video ref={previewVideoEl} autoPlay playsInline muted className="h-full w-full object-cover" />
            {!previewOn && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-gradient-to-t from-black/60 via-transparent to-black/30 p-6 text-center">
                <button type="button" onClick={startPreview}
                  className="flex min-h-[48px] items-center gap-2 rounded-full bg-primary px-6 py-3 text-sm font-bold text-white shadow-lg shadow-primary/30 transition-transform active:scale-[0.98]">
                  <Video className="h-4 w-4" /> Turn on camera
                </button>
                <p className="max-w-xs text-sm leading-relaxed text-white/70">
                  Check your picture and sound first. This is only a preview: nothing streams until you tap Go live now.
                </p>
              </div>
            )}
            {previewOn && (
              <>
                <span className="absolute left-3 top-3 rounded-full bg-black/50 px-2.5 py-1 text-[11px] font-semibold text-white backdrop-blur">
                  Preview only
                </span>
                <div className="absolute bottom-3 right-3 flex gap-2">
                  <button type="button" onClick={flipPreview}
                    className="flex min-h-[44px] items-center rounded-full bg-black/50 px-4 py-2 text-sm font-bold text-white backdrop-blur transition-transform active:scale-[0.98]">
                    Flip
                  </button>
                  <button type="button" onClick={stopPreview}
                    className="flex min-h-[44px] items-center rounded-full bg-black/50 px-4 py-2 text-sm font-bold text-white backdrop-blur transition-transform active:scale-[0.98]">
                    Turn off
                  </button>
                </div>
              </>
            )}
          </div>
          {previewError && (
            <div className="mt-3 flex items-start gap-3 rounded-2xl border border-red-500/30 bg-red-500/10 p-4">
              <AlertCircle className="mt-0.5 h-5 w-5 flex-shrink-0 text-red-400" />
              <p className="text-sm text-red-300">{previewError}</p>
            </div>
          )}
          {micWarning && previewOn && (
            <div className="mt-3 flex items-start gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4">
              <MicOff className="mt-0.5 h-5 w-5 flex-shrink-0 text-amber-400" />
              <p className="text-sm text-amber-200">{micWarning}</p>
            </div>
          )}

          <form onSubmit={handleGoLive} className="mt-6 space-y-5">
            <div>
              <label className="mb-1 block text-sm font-medium text-white">Stream title</label>
              <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Evening chat"
                maxLength={80} className="w-full rounded-2xl border border-white/10 bg-white/5 px-4 py-3 text-base text-white placeholder:text-white/35 outline-none focus:border-primary md:text-sm" />
            </div>
            <div>
              <label className="mb-2 block text-sm font-medium text-white">Access</label>
              <div className="grid grid-cols-3 gap-2">
                <button type="button" onClick={() => { setAccess('public'); setShowPremiumChecks(false) }}
                  className={'flex flex-col items-center justify-center gap-1 rounded-2xl border px-2 py-3 text-sm font-semibold ' + (access === 'public' ? 'border-primary bg-primary/20 text-white' : 'border-white/10 text-white/60')}>
                  <span className="flex items-center gap-1.5"><Unlock className="h-4 w-4" /> Open Live</span>
                  <span className="text-[11px] font-normal leading-tight text-white/40">Free for everyone</span>
                </button>
                <button type="button" onClick={() => { setAccess('ticket'); setShowPremiumChecks(false) }}
                  className={'flex flex-col items-center justify-center gap-1 rounded-2xl border px-2 py-3 text-sm font-semibold ' + (access === 'ticket' ? 'border-gold bg-gold/15 text-gold' : 'border-white/10 text-white/60')}>
                  <span className="flex items-center gap-1.5"><Ticket className="h-4 w-4" /> Ticketed Room</span>
                  <span className="text-[11px] font-normal leading-tight text-white/40">One coin ticket</span>
                </button>
                <button type="button" onClick={choosePremium}
                  className={'flex flex-col items-center justify-center gap-1 rounded-2xl border px-2 py-3 text-sm font-semibold ' + (access === 'fans' ? 'border-white/40 bg-white/10 text-white' : 'border-white/10 text-white/60')}>
                  <span className="flex items-center gap-1.5">
                    <Crown className="h-4 w-4" /> Fans Lounge
                    {premium && !premium.eligible && <Lock className="h-3 w-3 text-white/40" />}
                  </span>
                  <span className={'text-[11px] font-normal leading-tight ' + (access === 'fans' ? 'text-white/60' : 'text-white/40')}>Fans only</span>
                </button>
              </div>
              {access === 'fans' && (
                <p className="mt-2 text-sm text-white/45">
                  Only your fan club subscribers can enter. Everyone else sees the show listed with a Fans Only badge and a join prompt.
                </p>
              )}
              {showPremiumChecks && premium && !premium.eligible && (
                <div className="mt-3 rounded-2xl border border-white/10 p-4">
                  <p className="flex items-center gap-2 text-sm font-semibold text-white">
                    <Crown className="h-4 w-4 text-gold" aria-hidden /> Premium is earned, not given
                    <HelpTip text="The Fans Lounge unlocks fans only streams. Each line below is a standing mark: a verified ID, an account old enough, real hours streamed live, a clean record with no upheld reports, and a fan club price set. When every line passes, the Fans Lounge opens on its own." />
                  </p>
                  <p className="mt-0.5 text-sm text-white/60">
                    Fans only shows are a reward for a proven track record. Here is where you stand:
                  </p>
                  <ul className="mt-3 space-y-2.5">
                    {premium.checks.map((c) => (
                      <li key={c.key} className="flex items-start gap-2 text-sm">
                        {c.passed
                          ? <CheckCircle className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                          : <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />}
                        <span className="flex-1 text-white/85">
                          {c.label}
                          <span className="block text-[11px] text-white/40">
                            {c.passed ? c.current : `${c.current} · needs ${c.target}`}
                          </span>
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {showPremiumChecks && !premium && (
                <p className="mt-3 text-sm text-white/45">Checking your Premium status...</p>
              )}
            </div>
            {access === 'ticket' && (
              <div className="space-y-4">
                <div>
                  <label className="mb-1 flex items-center gap-1 text-sm font-medium text-white">
                    Ticket price (coins)
                    <HelpTip text="Each viewer pays this many coins once to enter this live. You receive half of every ticket; the rest is the platform share. The ticket covers this live only." />
                  </label>
                  <input type="number" min={ticketMin} max={ticketMax} step={10} value={ticketCoins} onChange={(e) => setTicketCoins(e.target.value)}
                    placeholder="e.g. 50" className="w-full rounded-2xl border border-white/10 bg-white/5 px-4 py-3 text-base text-white placeholder:text-white/35 outline-none focus:border-primary md:text-sm" />
                  <p className="mt-1.5 flex flex-wrap items-center gap-x-2 text-sm text-white/45">
                    <span>One ticket costs</span>
                    <CoinPrice coins={Math.max(0, parseInt(ticketCoins || '0', 10)) || 0} className="text-sm font-semibold text-white" />
                    <span>· between {ticketMin.toLocaleString()} and {ticketMax.toLocaleString()} coins</span>
                  </p>
                </div>
                <div>
                  <label className="flex cursor-pointer items-center justify-between gap-3">
                    <span className="text-sm font-medium text-white">Fan club members enter free</span>
                    <button type="button" role="switch" aria-checked={fansFree} onClick={() => setFansFree((v) => !v)}
                      className={'relative h-7 w-12 shrink-0 rounded-full transition-colors ' + (fansFree ? 'bg-primary' : 'bg-white/15')}>
                      <span className={'absolute top-0.5 h-6 w-6 rounded-full bg-white transition-all ' + (fansFree ? 'left-[22px]' : 'left-0.5')} />
                    </button>
                  </label>
                  <p className="mt-1 text-sm text-white/45">
                    {fansFree
                      ? 'Your fan club members walk in without a ticket. Their subscription already covers them.'
                      : 'Fan club members buy a ticket like everyone else.'}
                  </p>
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-white">Teaser poster link (optional)</label>
                  <input type="url" value={teaserUrl} onChange={(e) => setTeaserUrl(e.target.value)}
                    placeholder="https://..." className="w-full rounded-2xl border border-white/10 bg-white/5 px-4 py-3 text-base text-white placeholder:text-white/35 outline-none focus:border-primary md:text-sm" />
                  <p className="mt-1 text-sm text-white/45">Shown blurred behind the ticket gate, so viewers see a hint of the room before they buy.</p>
                </div>
              </div>
            )}
            {error && (
              <div className="flex items-start gap-3 rounded-2xl border border-red-500/30 bg-red-500/10 p-4">
                <AlertCircle className="mt-0.5 h-5 w-5 flex-shrink-0 text-red-400" />
                <p className="text-sm text-red-300">{error}</p>
              </div>
            )}
            <button type="submit" disabled={phase === 'publishing'}
              className="flex min-h-[52px] w-full items-center justify-center gap-2 rounded-full bg-primary py-3 text-[15px] font-bold text-white shadow-live-glow transition-all hover:bg-primary-dark active:scale-[0.99] disabled:opacity-50">
              <span className="h-2 w-2 animate-pulse rounded-full bg-white" />
              {phase === 'publishing' ? 'Going live...' : 'Go live now'}
            </button>
            <div className="rounded-2xl border border-white/10 p-4">
              <label className="flex items-center gap-1 text-sm font-medium text-white">
                Schedule for later
                <HelpTip text="Announce the stream now and it appears under Upcoming on the live page. When the time comes, open this console and go live as usual. Your followers get a notification the moment you start." />
              </label>
              <p className="mt-0.5 text-sm text-white/45">
                Same title, access, and ticket as above, but announced in Upcoming instead of starting now.
              </p>
              <input type="datetime-local" value={schedWhen} onChange={(e) => setSchedWhen(e.target.value)}
                className="mt-2 w-full rounded-2xl border border-white/10 bg-white/5 px-4 py-3 text-sm text-white outline-none [color-scheme:dark] focus:border-primary" />
              <button type="button" onClick={handleSchedule} disabled={!schedWhen || scheduling}
                className="mt-3 flex min-h-[44px] w-full items-center justify-center rounded-full bg-white/10 py-2.5 text-sm font-bold text-white disabled:opacity-40">
                {scheduling ? 'Scheduling...' : 'Schedule stream'}
              </button>
              {schedMsg && <p className="mt-2 text-center text-sm text-white/55">{schedMsg}</p>}
            </div>
            <p className="text-center text-sm text-white/45">
              {previewOn
                ? 'Your camera is already on from the preview, so you land in the live room ready to present.'
                : 'You present from the live room, the same screen your viewers watch. Turn on the preview above to check your picture first, or go live and turn the camera on there.'}
            </p>
          </form>
        </div>

        {/* Private shows rate card: a standing setting, not part
            of going live. The switch and rate are saved through
            /api/private-show, which checks her verified standing
            and the platform bounds again server side. */}
        <div className="live-glass mx-auto mt-6 max-w-xl rounded-3xl p-6 shadow-2xl">
          <h2 className="flex items-center gap-2 font-display text-xl font-semibold text-white">
            <Video className="h-5 w-5 text-primary" /> Private shows
            <HelpTip text="Viewers pay per minute in coins. You receive half of every minute. Either of you can end the show at any time." />
          </h2>
          <p className="mt-1 text-sm text-white/60">
            One to one video shows, booked from your live room. The viewer pays
            per minute from their coins, and the first minute is charged when
            you accept.
          </p>
          <label className="mt-5 flex cursor-pointer items-center justify-between gap-3">
            <span className="text-sm font-medium text-white">Offer private shows</span>
            <button type="button" role="switch" aria-checked={psEnabled} onClick={() => setPsEnabled((v) => !v)}
              className={'relative h-7 w-12 shrink-0 rounded-full transition-colors ' + (psEnabled ? 'bg-primary' : 'bg-white/15')}>
              <span className={'absolute top-0.5 h-6 w-6 rounded-full bg-white transition-all ' + (psEnabled ? 'left-[22px]' : 'left-0.5')} />
            </button>
          </label>
          <p className="mt-1 text-sm text-white/45">
            {psEnabled
              ? 'Viewers see a Private show button in your live room and can send you a request.'
              : 'Private shows are off. Viewers cannot book one with you.'}
          </p>
          <div className="mt-4">
            <label className="mb-1 block text-sm font-medium text-white">Your rate (coins per minute)</label>
            <input type="number" min={psMin} max={psMax} step={10} value={psRate} onChange={(e) => setPsRate(e.target.value)}
              placeholder="e.g. 100" className="w-full rounded-2xl border border-white/10 bg-white/5 px-4 py-3 text-base text-white placeholder:text-white/35 outline-none focus:border-primary md:text-sm" />
            <p className="mt-1.5 flex flex-wrap items-center gap-x-2 text-sm text-white/45">
              <span>One minute costs</span>
              <CoinPrice coins={Math.max(0, parseInt(psRate || '0', 10)) || 0} className="text-sm font-semibold text-white" />
              <span>· between {psMin.toLocaleString()} and {psMax.toLocaleString()} coins</span>
            </p>
          </div>
          <button type="button" onClick={savePrivateShows} disabled={psSaving}
            className="mt-4 flex min-h-[48px] w-full items-center justify-center rounded-full bg-white/10 py-3 text-sm font-bold text-white disabled:opacity-40">
            {psSaving ? 'Saving...' : 'Save private show settings'}
          </button>
          {psMsg && <p className="mt-2 text-center text-sm text-white/55">{psMsg}</p>}
        </div>
        <GiftMenuEditor />
      </div>
  )
}
