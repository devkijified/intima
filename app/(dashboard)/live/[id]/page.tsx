'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { GiftLeaderboard } from '@/components/live/GiftLeaderboard'
import { TopBar } from '@/components/live/room/TopBar'
import { CompanionSheet } from '@/components/live/room/CompanionSheet'
import { AudienceSheet, type AudienceTab } from '@/components/live/room/AudienceSheet'
import { ChatFeed, ChatFeedRow } from '@/components/live/room/ChatFeed'
import { BottomBar } from '@/components/live/room/BottomBar'
import {
  StageVideo,
  type StageAudioGuest,
  type StageCell,
  type StageLayoutMode,
} from '@/components/live/room/StageVideo'
import { useFollow } from '@/components/live/room/useFollow'
import { EndedScreen } from '@/components/live/room/EndedScreen'
import { LiveAlertsBanner } from '@/components/live/LiveAlertsBanner'
import { TicketGate } from '@/components/live/room/TicketGate'
import { AgeConfirmSheet } from '@/components/live/room/AgeConfirmSheet'
import { ConsentSheet } from '@/components/live/room/ConsentSheet'
import { PrivateShowSheet } from '@/components/live/room/PrivateShowSheet'
import { LivePager } from '@/components/live/feed/LivePager'
import { setPagerLocked } from '@/lib/live/pagerBus'
import { useSheetDrag } from '@/lib/hooks/useSheetDrag'
import { isPreviewIdentity, countRealIdentities } from '@/lib/live/preview'
import { AWAY_GRACE_SECONDS, pronounsForGender, formatCountdown } from '@/lib/live/hostAway'
import { Tooltip, HelpTip } from '@/components/ui/Tooltip'
import { useDock } from '@/components/dock/FloatingDock'
import { GiftFxLayer, type GiftFxHandle } from '@/components/live/GiftFx'
import { GiftPanel, type GiftSendOptions, type GiftSendResult } from '@/components/live/GiftPanel'
import { FanClubSheet } from '@/components/live/room/FanClubSheet'
import { FanClubPrompt } from '@/components/live/room/FanClubPrompt'
import { GoalBar } from '@/components/live/room/GoalBar'
import type { LiveGoal } from '@/lib/live/goal'
import type { GoalPreset } from '@/lib/live/hostSettings'
import { MatchBar } from '@/components/live/room/MatchBar'
import type { LiveMatchState } from '@/lib/live/match'
import GiftObjectIcon from '@/components/live/GiftObjectIcon'
import { CoinPrice } from '@/components/live/CoinPrice'
import type { GiftCatalogItem } from '@/components/live/giftTypes'
import { useParams, useRouter } from 'next/navigation'
import Link from 'next/link'
import { Room, RoomEvent, Track, RemoteTrack, RemoteParticipant, VideoQuality, VideoPresets, ConnectionQuality, DisconnectReason, createLocalVideoTrack, createLocalAudioTrack, LocalVideoTrack, type LocalAudioTrack, type RemoteTrackPublication, type TrackPublishOptions, type TrackPublication, type Participant } from 'livekit-client'
import { createClient } from '@/lib/supabase/client'
import { scanForLeaks, leakWarning } from '@/lib/moderation/contactCheck'
import { LIVE_COPY } from '@/lib/live/copy'
import { GOLD_PERK_LEVEL, type ClubEmote } from '@/lib/live/emotes'
import { useGiftSounds } from '@/lib/live/giftSound'
import {
  createGlowProcessor,
  webglGlowSupported,
  type GlowProcessor,
} from '@/lib/live/glowShader'
import { useLiveRoom, ReconnectLoop, noteStageGesture, soundRemembered, stageGestureSeen } from '@/lib/live/useLiveRoom'
import { HostDock } from '@/components/live/room/HostDock'
import { HelpSheet } from '@/components/safety/HelpSheet'
import { ModSheet } from '@/components/live/room/ModSheet'
import {
  MOD_PERM_KEYS,
  MOD_PERM_LABELS,
  normalizeModPerms,
  type ModPerm,
  type ModPerms,
} from '@/lib/live/modPerms'
import { useLowBatteryWarning, useScreenAwake } from '@/components/live/room/useHostPresentation'
import { takeHandoffTracks } from '@/lib/live/mediaHandoff'
import { ChevronUp, Crown, Eye, Flag, Gift, Heart, Radio, Send, Settings, ShareForward, ShieldAlert, X,
  PictureInPicture2, Smartphone, Smile, Mic, MicOff, Video, Volume2 } from '@/lib/icons'
import EmojiPicker from '@/components/chat/EmojiPicker'
import { formatCompactCount, ngnForCoins } from '@/lib/utils/helpers'

/* ---------------------------------- types --------------------------------- */

// Same simulcast ladder the host console publishes: full capture on
// top, 360p and 180p layers under it, so a co-host publishing from
// this page is adaptive for viewers in exactly the same way.
// Phase 2 (item 2.4) makes the top layer explicit: 540p capture
// capped at 1,200 kbps and 30 fps, and degradation that protects
// the frame rate first, so a weak uplink drops sharpness before
// it drops motion. H264 is preferred where the browser offers it,
// since iOS decodes it in hardware.
const HOST_PREFERS_H264 = (() => {
  try {
    if (typeof RTCRtpSender === 'undefined') return false
    const caps = RTCRtpSender.getCapabilities?.('video')
    return !!caps?.codecs?.some((c) => c.mimeType.toLowerCase() === 'video/h264')
  } catch {
    return false
  }
})()
const CAMERA_PUBLISH_OPTIONS: TrackPublishOptions = {
  simulcast: true,
  videoSimulcastLayers: [VideoPresets.h180, VideoPresets.h360],
  videoEncoding: { maxBitrate: 1_200_000, maxFramerate: 30 },
  degradationPreference: 'maintain-framerate',
  ...(HOST_PREFERS_H264 ? { videoCodec: 'h264' as const } : {}),
}

// Viewer quality picker. 'auto' leaves adaptive stream in charge of
// the stage video; the manual picks cap the highest layer the server
// may send for the host's stage track.
type QualityChoice = 'auto' | 'high' | 'medium' | 'low'
const QUALITY_OPTIONS: { value: QualityChoice; label: string }[] = [
  { value: 'auto', label: 'Auto' },
  { value: 'high', label: 'High' },
  { value: 'medium', label: 'Medium' },
  { value: 'low', label: 'Low' },
]
const QUALITY_STORAGE_KEY = 'intima_live_quality'
const SAVE_DATA_STORAGE_KEY = 'intima_live_save_data'

// Chat modes (live_sessions.chat_mode, migration 092), with the
// plain-language line the host reads beside each one. The chat
// send route enforces the mode; staff (host, co-host, moderators)
// can always write.
type ChatMode = 'all' | 'followers' | 'fans' | 'off'
const CHAT_MODES: { value: ChatMode; label: string; help: string }[] = [
  { value: 'all', label: 'Everyone', help: 'Anyone watching can comment.' },
  {
    value: 'followers',
    label: 'Followers',
    help: 'Only your followers can comment.',
  },
  { value: 'fans', label: 'Fans only', help: 'Only fan club members can comment.' },
  {
    value: 'off',
    label: 'Off',
    help: 'Comments are closed. Only you and your moderators can write.',
  },
]

// Guest policy (live_sessions.guest_policy, migration 095): which
// guests this room takes. Voice guests are viewers the host accepts
// onto the stage by microphone; camera guests are verified
// Companions only. The guests route enforces the same ladder.
type GuestPolicy = 'off' | 'audio' | 'video'
const GUEST_POLICY_OPTIONS: { value: GuestPolicy; label: string; help: string }[] = [
  { value: 'off', label: 'Off', help: 'Nobody can ask to join your stage.' },
  {
    value: 'audio',
    label: 'Audio',
    help: 'Viewers can ask to join with their voice. You approve each one.',
  },
  {
    value: 'video',
    label: 'Video',
    help: 'Viewers can ask with voice, and verified Companions can ask to join on camera. You approve each one.',
  },
]

// Report reasons (POST /api/live/report): the seven the trust
// team triages by, in the plain words a viewer reads. The route
// maps each value to the stored live_reports reason; the grave
// ones (under_18, no_consent) hold the live at once under the
// migration 092 trigger, and any reason holds it at 3 distinct
// reporters inside 5 minutes.
const REPORT_REASONS: { value: string; label: string }[] = [
  { value: 'under_18', label: 'Under 18' },
  { value: 'no_consent', label: 'No consent' },
  { value: 'harassment', label: 'Harassment' },
  { value: 'contact', label: 'Contact or solicitation' },
  { value: 'violence', label: 'Violence or self-harm' },
  { value: 'spam', label: 'Spam' },
  { value: 'other', label: 'Other' },
]

/** One guest request row, as the guests route shapes it. */
interface GuestEntry {
  id: string
  userId: string
  kind: string
  source: string
  status: string
  name: string
  avatar: string | null
}

interface Stream {
  id: string
  provider_id: string
  title: string
  price_ngn: number
  ticket_coins: number
  fans_free: boolean
  teaser_url: string | null
  access_mode: string
  status: string
  pinned_text: string | null
  pinned_message: { id: string; name: string; text: string } | null
  slow_mode_seconds: number
  blocked_words: string[]
  provider: {
    display_name: string
    avatar_url: string | null
    gender: string | null
    private_shows_enabled?: boolean | null
    private_show_rate_coins?: number | null
  } | null
}

/** One answerable private show request, from GET
 * /api/private-show?view=incoming, with the moment this client
 * received it so the answer window can count down locally. */
interface IncomingPrivateShow {
  id: string
  clientId: string
  clientName: string
  clientAvatar: string | null
  rateCoins: number
  createdAt: string
  secondsLeft: number
  receivedAt: number
}

type GiftItem = GiftCatalogItem

interface ChatMsg {
  id: string
  name: string
  body: string
  mine: boolean
  senderId?: string
  level?: number
  /** VIP gift tier 1..5 from the chat packet (display only). */
  vipTier?: number
  /** Appointed moderator of the host, from the chat packet. */
  mod?: boolean
  gift?: boolean
}

interface FloatingHeart {
  id: number
  x: number
}

const CHAT_TOPIC = 'chat'
const LIKE_TOPIC = 'likes'
const GIFT_TOPIC = 'gift'
const CHAT_MAX = 60

function uid(): string {
  return Math.random().toString(36).slice(2) + Date.now().toString(36)
}

/* --------------------------------- component ------------------------------- */

/**
 * The page: viewers get the room wrapped in the LivePager (the
 * TikTok swipe between rooms, Phase 1.1); the host presenting
 * from the studio (?host=1) gets the bare room, because she
 * never swipes away from her own stage. Whether a viewer is
 * looking at her own room is judged inside the pager from the
 * feed, which idles its gesture there.
 */
export default function StreamRoomPage() {
  const params = useParams()
  const initialId = params.id as string
  const [wantsHost] = useState(
    () =>
      typeof window !== 'undefined' &&
      new URLSearchParams(window.location.search).get('host') === '1'
  )
  if (wantsHost) return <LiveRoomView sessionId={initialId} />
  return (
    <LivePager
      initialSessionId={initialId}
      renderRoom={(sid) => <LiveRoomView key={sid} sessionId={sid} />}
    />
  )
}

function LiveRoomView({ sessionId }: { sessionId?: string }) {
  const params = useParams()
  const router = useRouter()
  const dock = useDock()
  const supabase = createClient()
  const id = sessionId ?? (params.id as string)

  // The full room takes over from the floating dock: if this session
  // is docked, undock it (the dock's own connection closes).
  useEffect(() => {
    dock.clearLiveSession(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  // Return from an in-panel coin top-up: the gift panel stashes the
  // session and the selected gift before checkout redirects away.
  // Landing back in this room reopens the panel on the same gift.
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem('intima_gift_return')
      if (!raw) return
      const stash = JSON.parse(raw) as { sessionId?: string; giftId?: string | null; purpose?: string }
      if (stash.sessionId === id) {
        sessionStorage.removeItem('intima_gift_return')
        // A ticket top-up return is not a gift return: the boot
        // lands on the ticket gate again with the new balance, so
        // there is no panel to reopen here.
        if (stash.purpose === 'ticket') return
        setGiftReturnId(stash.giftId ?? null)
        setGiftPanelView('gifts')
        setGiftOpen(true)
      }
    } catch {
      /* storage unavailable */
    }
  }, [id])

  const [phase, setPhase] = useState<'loading' | 'live' | 'ended' | 'unauthorized' | 'ticket' | 'fansonly' | 'age' | 'elsewhere' | 'hostelsewhere' | 'notice'>('loading')
  const [noticeText, setNoticeText] = useState('')
  const [stream, setStream] = useState<Stream | null>(null)

  const videoRef = useRef<HTMLVideoElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const [pipActive, setPipActive] = useState(false)
  const [pipSupported] = useState(
    () => typeof document !== 'undefined' && 'pictureInPictureEnabled' in document
  )
  const roomRef = useRef<Room | null>(null)
  // Sound, reconnect and host-presenting machinery (lib/live/useLiveRoom).
  const { audioBoxRef, audioBlocked, setAudioBlocked, attachAudio, detachAudio, unlockAudio } = useLiveRoom()
  const myIdRef = useRef<string | null>(null)
  // Which connection this page currently holds: the retry loop
  // re-mints with the same role, and never runs for a co-host
  // connection (that path re-publishes on its own terms).
  const myRoleRef = useRef<'viewer' | 'host' | 'cohost'>('viewer')
  // True once leaving is deliberate (unmount, takeover, End): a
  // disconnect that follows is not a drop and must not retry.
  const leavingRef = useRef(false)
  const reconnectLoopRef = useRef<ReconnectLoop | null>(null)
  const performReconnectRef = useRef<(() => Promise<boolean>) | null>(null)
  const [reconnecting, setReconnecting] = useState(false)
  const [weakConn, setWeakConn] = useState(false)
  const [connFailed, setConnFailed] = useState(false)
  const [connErrorFlash, setConnErrorFlash] = useState(false)
  // A short plain confirmation line (for example after a "Not
  // interested" tap), shown as a pill and gone in a few seconds.
  const [noticeFlash, setNoticeFlash] = useState<string | null>(null)
  const noticeTimerRef = useRef<number | null>(null)
  const flashNotice = useCallback((text: string) => {
    setNoticeFlash(text)
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current)
    noticeTimerRef.current = window.setTimeout(() => setNoticeFlash(null), 4000)
  }, [])
  const connErrorTimerRef = useRef<number | null>(null)
  // Host presenting from this page: her published tracks, and the
  // states her dock and notices render from.
  const hostCamRef = useRef<LocalVideoTrack | null>(null)
  const hostMicRef = useRef<LocalAudioTrack | null>(null)
  const hostFacingRef = useRef<'user' | 'environment'>('user')
  const [needsCamera, setNeedsCamera] = useState(false)
  const [hostCamBusy, setHostCamBusy] = useState(false)
  const [hostMuted, setHostMuted] = useState(false)
  const [hostMicBlocked, setHostMicBlocked] = useState(false)
  const [endingStream, setEndingStream] = useState(false)
  // True when this screen is the presenting host (boot decides,
  // from the ?host=1 link plus the session owner). Drives the
  // screen-awake and battery helpers, which are host-only.
  const [presenting, setPresenting] = useState(false)
  // Soft glow lighting: the camera feeds a WebGL canvas (Phase
  // 2, item 2.6: a fragment shader pass, brightness, contrast,
  // warmth and optional skin softening; never any reshaping),
  // and the canvas stream is what gets published. The raw track
  // keeps running unpublished underneath, so turning glow off is
  // instant and flipping the camera turns glow off cleanly first.
  const [glowOn, setGlowOn] = useState(false)
  // The gate is WebGL plus captureStream now: the old 2D canvas
  // filter test hid the control on iOS, where WebGL works fine.
  const [glowSupported] = useState(
    () => typeof document !== 'undefined' && webglGlowSupported()
  )
  // Skin softening, 0 to 60 percent on the slider, 0 to 0.6 in
  // the shader. A blur mix only; shapes never change.
  const [glowSoften, setGlowSoften] = useState(0)
  const glowSoftenRef = useRef(0)
  const glowProcessorRef = useRef<GlowProcessor | null>(null)
  const glowCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const glowVideoRef = useRef<HTMLVideoElement | null>(null)
  const glowRafRef = useRef(0)
  const glowTrackRef = useRef<LocalVideoTrack | null>(null)
  const lastTapRef = useRef(0)
  const heartIdRef = useRef(0)

  const [viewerCount, setViewerCount] = useState(1)
  const [messages, setMessages] = useState<ChatMsg[]>([])
  const [draft, setDraft] = useState('')
  const [showLiveEmoji, setShowLiveEmoji] = useState(false)
  const [likes, setLikes] = useState(0)
  const [hearts, setHearts] = useState<FloatingHeart[]>([])
  // Double-tap bursts: one big heart that pops at the exact
  // point the finger landed. The float lane above is the room's
  // ambient feedback; the burst is the tapper's own.
  const [bursts, setBursts] = useState<{ id: number; x: number; y: number; tilt: number }[]>([])
  const burstIdRef = useRef(0)
  const [myName, setMyName] = useState('Guest')

  const [giftOpen, setGiftOpen] = useState(false)
  // How the gift panel should open: on the gifts, or straight on
  // the coin packages when a tap could not afford the gift (the
  // TikTok answer to an empty balance is the recharge sheet, not
  // a dead tap). barGiftId remembers which gift asked for it, so
  // the panel lands back on that gift after a top-up.
  const [giftPanelView, setGiftPanelView] = useState<'gifts' | 'packages'>('gifts')
  const [barGiftId, setBarGiftId] = useState<string | null>(null)
  const openGiftPanel = useCallback((view: 'gifts' | 'packages', giftId: string | null = null) => {
    setGiftPanelView(view)
    setBarGiftId(giftId)
    setGiftOpen(true)
  }, [])
  const [catalog, setCatalog] = useState<GiftItem[]>([])
  const [balance, setBalance] = useState<number | null>(null)
  const [sendingGift, setSendingGift] = useState<string | null>(null)

  // Gift FX engine (components/live/GiftFx.tsx): the server gift
  // packets push events into it; it owns all tier queues and rendering.
  const fxRef = useRef<GiftFxHandle>(null)
  // The full catalog (retired gifts included) for resolving gift
  // packets, and the set of gift transactions already animated, so
  // a packet heard on two connections animates once.
  const fullCatalogRef = useRef<GiftItem[]>([])
  const seenGiftFxRef = useRef<Set<string>>(new Set())
  const [hostGiftMenu, setHostGiftMenu] = useState<Record<string, string>>({})
  const [giftReturnId, setGiftReturnId] = useState<string | null>(null)
  const [blockedIds, setBlockedIds] = useState<Set<string>>(new Set())
  const blockedRef = useRef<Set<string>>(new Set())
  const [modTarget, setModTarget] = useState<ChatMsg | null>(null)
  // Whether the person in the moderation sheet is already one of
  // the host's moderators (drives the sheet's toggle label).
  const [modTargetIsMod, setModTargetIsMod] = useState(false)
  const [myId, setMyId] = useState<string | null>(null)

  // One watching screen per account: if this account is already
  // watching this live on another device or tab, this screen shows
  // a notice instead of a second stream, with a takeover button.
  // Presence on a per-room channel arbitrates. The client id is per
  // tab (sessionStorage), so the floating dock in the same tab
  // never fights this page.
  const [viewGate, setViewGate] = useState<'checking' | 'ok' | 'blocked' | 'displaced'>('checking')
  const viewGateRef = useRef<'checking' | 'ok' | 'blocked' | 'displaced'>('checking')
  const [bootNonce, setBootNonce] = useState(0)
  const viewChannelRef = useRef<ReturnType<typeof supabase.channel> | null>(null)
  const watchingNowRef = useRef(false)
  const clientIdRef = useRef('')
  if (!clientIdRef.current) {
    try {
      clientIdRef.current = sessionStorage.getItem('intima_view_client') ?? ''
    } catch {
      /* storage unavailable */
    }
    if (!clientIdRef.current) {
      clientIdRef.current = Math.random().toString(36).slice(2) + Date.now().toString(36)
      try {
        sessionStorage.setItem('intima_view_client', clientIdRef.current)
      } catch {
        /* storage unavailable */
      }
    }
  }
  const gateResolveRef = useRef<((v: 'ok' | 'blocked') => void) | null>(null)
  const gatePromiseRef = useRef<Promise<'ok' | 'blocked'> | null>(null)
  if (!gatePromiseRef.current) {
    gatePromiseRef.current = new Promise<'ok' | 'blocked'>((res) => {
      gateResolveRef.current = res
    })
  }
  const [hostId, setHostId] = useState<string | null>(null)
  const [fanIds, setFanIds] = useState<Set<string>>(new Set())
  const hostIdRef = useRef<string | null>(null)
  // Phase 3 club state: members' club levels (gold perks),
  // the club's approved emotes, its badge colour, and whether
  // this viewer may use emotes.
  const [fanLevels, setFanLevels] = useState<Record<string, number>>({})
  const fanLevelsRef = useRef<Record<string, number>>({})
  const [clubEmotes, setClubEmotes] = useState<ClubEmote[]>([])
  const [clubBadgeColor, setClubBadgeColor] = useState<string | null>(null)
  const [canUseEmotes, setCanUseEmotes] = useState(false)

  // Live depth: server-gated chat, pins, moderation, matches, co-hosts.
  const [deletedIds, setDeletedIds] = useState<Set<string>>(new Set())
  const deletedRef = useRef<Set<string>>(new Set())
  const [pinnedText, setPinnedText] = useState<string | null>(null)
  // A pinned viewer comment (Phase 2, item 2.3): { id, name,
  // text } on the session row, set through the moderate route by
  // the host or a moderator with the pin permission.
  const [pinnedMessage, setPinnedMessage] = useState<{
    id: string
    name: string
    text: string
  } | null>(null)
  const [pinnedMsgSeen, setPinnedMsgSeen] = useState<string | null>(null)
  const [isModerator, setIsModerator] = useState(false)
  // My own moderator permissions with this host (null while I am
  // not one): the moderation sheet shows only what they allow.
  const [myModPerms, setMyModPerms] = useState<ModPerms | null>(null)
  const [panelOpen, setPanelOpen] = useState(false)
  // Phase 1 shell: the companion sheet behind the host chip, the
  // viewer's More sheet (report, quality, sound), a dismissed pin
  // the viewer can hide, and the viewer-side sound mute, which
  // only ever touches the parked remote audio elements.
  const [companionOpen, setCompanionOpen] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [fanClubOpen, setFanClubOpen] = useState(false)
  const [fanPromptOpen, setFanPromptOpen] = useState(false)
  // The one-time consent sheet (Phase 4.2): the boot reads the
  // caller's standing from /api/live/age once the token mints,
  // and an unconsented member gets the sheet over the room
  // until she acknowledges the house rules. Once per account.
  const [consentPending, setConsentPending] = useState(false)
  // Private shows (Phase 4 wave 2): the viewer's offer sheet,
  // and, for the host, the newest answerable request, polled
  // from /api/private-show while she presents with private
  // shows enabled. Accepting routes her to the show room; her
  // public live stays open behind her.
  const [psSheetOpen, setPsSheetOpen] = useState(false)
  const [incomingPs, setIncomingPs] = useState<IncomingPrivateShow | null>(null)
  const [psBusy, setPsBusy] = useState(false)
  const [psNow, setPsNow] = useState(() => Date.now())
  // The session's live goal (Phase 2, item 2.2): created and
  // cancelled through /api/live/goal, announced on the 'goal'
  // topic, advanced by the money function and echoed back in
  // every gift packet. Null while no goal runs.
  const [goal, setGoal] = useState<LiveGoal | null>(null)
  const goalRef = useRef<LiveGoal | null>(null)
  goalRef.current = goal
  const goalReloadRef = useRef<() => void>(() => {})
  // Host goal form (controls panel, goal section).
  const [goalMode, setGoalMode] = useState<'gift' | 'coins'>('gift')
  const [goalGiftId, setGoalGiftId] = useState('')
  const [goalQty, setGoalQty] = useState('20')
  const [goalCoins, setGoalCoins] = useState('500')
  const [goalReward, setGoalReward] = useState('')
  const [goalBusy, setGoalBusy] = useState(false)
  // Her saved goal presets (Live Center, migration 103): one tap
  // in the goal section fills this form from a preset.
  const [goalPresets, setGoalPresets] = useState<GoalPreset[]>([])

  const applyGoalPreset = useCallback((p: GoalPreset) => {
    if (p.giftId) {
      setGoalMode('gift')
      setGoalGiftId(p.giftId)
      if (p.targetQty) setGoalQty(String(p.targetQty))
    } else {
      setGoalMode('coins')
      if (p.targetCoins) setGoalCoins(String(p.targetCoins))
    }
    setGoalReward(p.rewardText ?? '')
  }, [])

  // Load (or reload) the session's goal from the goal route.
  // Runs once the room is live; the packet handlers call it
  // again when a gift packet reports a goal this client has
  // not seen yet (the packet carries progress, not the reward
  // line, so the full row comes from here).
  const reloadGoal = useCallback(async () => {
    try {
      const res = await fetch(`/api/live/goal?sessionId=${encodeURIComponent(id)}`)
      if (!res.ok) return
      const j = (await res.json()) as { goal?: LiveGoal | null }
      setGoal(j.goal ?? null)
    } catch {
      /* goal display is best effort */
    }
  }, [id])
  goalReloadRef.current = () => {
    void reloadGoal()
  }
  useEffect(() => {
    if (phase === 'live') void reloadGoal()
  }, [phase, reloadGoal])

  // Her goal presets ride along with the goal load: the settings
  // route answers the caller's own record, so a viewer simply
  // gets no presets and the picker never renders for them.
  useEffect(() => {
    if (phase !== 'live') return
    let stopped = false
    ;(async () => {
      try {
        const res = await fetch('/api/live/host-settings')
        if (!res.ok) return
        const j = (await res.json()) as {
          settings?: { goalPresets?: GoalPreset[] }
        }
        if (!stopped && Array.isArray(j.settings?.goalPresets)) {
          setGoalPresets(j.settings.goalPresets)
        }
      } catch {
        /* presets are a shortcut, never a blocker */
      }
    })()
    return () => { stopped = true }
  }, [phase])

  // Private show requests for the presenting host: one profile
  // read decides whether polling runs at all (only with private
  // shows enabled), then the incoming view is polled every 5
  // seconds and the newest answerable request surfaces as an
  // alert sheet. The push notification is the other doorbell;
  // this poll is what makes the sheet appear while she is live.
  useEffect(() => {
    if (phase !== 'live') return
    if (!myIdRef.current || myIdRef.current !== hostIdRef.current) return
    let stopped = false
    let timer: number | null = null
    ;(async () => {
      const { data } = await supabase
        .from('profiles')
        .select('private_shows_enabled')
        .eq('id', myIdRef.current)
        .maybeSingle()
      if (stopped) return
      if (!(data as { private_shows_enabled?: boolean } | null)?.private_shows_enabled) return
      const poll = async () => {
        try {
          const res = await fetch('/api/private-show?view=incoming', {
            credentials: 'include',
          })
          if (!res.ok || stopped) return
          const j = (await res.json()) as {
            requests?: Omit<IncomingPrivateShow, 'receivedAt'>[]
          }
          if (stopped) return
          const first = (j.requests ?? [])[0]
          setIncomingPs(first ? { ...first, receivedAt: Date.now() } : null)
        } catch {
          /* the next poll retries */
        }
      }
      void poll()
      timer = window.setInterval(() => void poll(), 5000)
    })()
    return () => {
      stopped = true
      if (timer) window.clearInterval(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, id])

  // The answer window counts down locally between polls, and
  // the alert clears itself when the window runs out (the
  // server expires the request on the same clock).
  useEffect(() => {
    if (!incomingPs) return
    const t = window.setInterval(() => {
      setPsNow(Date.now())
      if (Date.now() - incomingPs.receivedAt >= incomingPs.secondsLeft * 1000) {
        setIncomingPs(null)
      }
    }, 1000)
    return () => window.clearInterval(t)
  }, [incomingPs])

  // Answer a private show request. Accepting routes the host
  // to the show room (her public live stays open; the away
  // state covers this room while she is in the show). A failed
  // accept (the viewer's balance moved, the window closed)
  // simply clears the alert: the viewer's side reads the
  // outcome from the show state.
  const respondPrivateShow = useCallback(
    async (accept: boolean) => {
      if (!incomingPs || psBusy) return
      setPsBusy(true)
      try {
        const res = await fetch('/api/private-show', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({
            action: 'respond',
            showId: incomingPs.id,
            accept,
          }),
        })
        if (accept && res.ok) {
          const showId = incomingPs.id
          setIncomingPs(null)
          router.push(`/private-show/${showId}`)
          return
        }
        setIncomingPs(null)
      } catch {
        setIncomingPs(null)
      } finally {
        setPsBusy(false)
      }
    },
    [incomingPs, psBusy, router]
  )
  // Reporting runs through POST /api/live/report (reason sheet
  // below): the route checks the reporter belongs in the room,
  // stores the reason, and the confirmation the sheet shows is
  // the route's own received sentence.
  const [reportOpen, setReportOpen] = useState(false)
  const [reportBusy, setReportBusy] = useState<string | null>(null)
  const [reportSent, setReportSent] = useState(false)
  const [reportError, setReportError] = useState('')
  // Safety hold (migration 092): the trust team's pause. Set
  // from the boot read, the realtime session update, and the
  // 'system' safetyhold packet; cleared by safetyresume when an
  // admin resumes the live. Viewers get the full-stage cover;
  // the host gets a banner and keeps presenting behind it.
  const [safetyHold, setSafetyHold] = useState(false)
  const [pinSeen, setPinSeen] = useState<string | null>(null)
  const [soundMuted, setSoundMuted] = useState(false)
  const soundMutedRef = useRef(false)
  const { following, followerCount, toggleFollow } = useFollow(hostId, myId)
  const applySoundMute = useCallback(() => {
    const box = audioBoxRef.current
    if (!box) return
    box.querySelectorAll('audio, video').forEach((el) => {
      ;(el as HTMLMediaElement).muted = soundMutedRef.current
    })
  }, [audioBoxRef])
  const toggleSoundMute = useCallback(() => {
    soundMutedRef.current = !soundMutedRef.current
    setSoundMuted(soundMutedRef.current)
    applySoundMute()
  }, [applySoundMute])
  const submitReport = useCallback(
    async (reason: string) => {
      if (reportBusy) return
      setReportBusy(reason)
      setReportError('')
      try {
        const res = await fetch('/api/live/report', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId: id, reason }),
        })
        const j = (await res.json().catch(() => ({}))) as { error?: string }
        if (!res.ok) throw new Error(j.error ?? LIVE_COPY.genericFailure)
        setReportSent(true)
      } catch (e) {
        setReportError(e instanceof Error ? e.message : LIVE_COPY.genericFailure)
      } finally {
        setReportBusy(null)
      }
    },
    [id, reportBusy]
  )
  const openReport = useCallback(() => {
    setReportSent(false)
    setReportError('')
    setReportBusy(null)
    setReportOpen(true)
  }, [])
  // Host presentation helpers: keep her screen awake while she
  // presents, and warn her about a low battery before it can
  // end the show.
  useScreenAwake(presenting && phase === 'live')
  const { showLowBattery, dismissLowBattery } = useLowBatteryWarning(
    presenting && phase === 'live'
  )
  const [pinDraft, setPinDraft] = useState('')
  const [pinEditing, setPinEditing] = useState(false)
  const [chatMode, setChatMode] = useState<ChatMode>('all')
  // A controls-panel section to scroll to when the panel opens
  // from a host dock door (guests, match, moderators).
  const [panelFocus, setPanelFocus] = useState<string | null>(null)
  const [slowSel, setSlowSel] = useState(0)
  const [blockedDraft, setBlockedDraft] = useState('')
  const [modUsername, setModUsername] = useState('')
  // The host's appointed moderators with their permission sets,
  // for the panel list and its toggles (live_moderators rows).
  const [panelMods, setPanelMods] = useState<
    { userId: string; name: string; perms: ModPerms }[]
  >([])
  const [cohostUsername, setCohostUsername] = useState('')
  const [panelMsg, setPanelMsg] = useState('')
  // Live Match (Phase 3 wave 3, replacing PK): the room's match
  // state from /api/live/match, announced on the 'match' topic
  // and scored inside send_live_gift (the scores ride the gift
  // packets). No polling lives here anymore: the MatchBar keeps
  // a 15 second safety read while a match is open.
  const [match, setMatch] = useState<LiveMatchState | null>(null)
  const matchRef = useRef<LiveMatchState | null>(null)
  matchRef.current = match
  const loadMatchRef = useRef<() => void>(() => {})
  const matchPacketRef = useRef<
    (p: {
      type?: string
      matchId?: string
      fromName?: string
      durationMinutes?: number
      sessionId?: string
      hostName?: string
      message?: string
    }) => void
  >(() => {})
  // A decline (or similar) line for the inviter, shown in the
  // match slot until it fades.
  const [matchNotice, setMatchNotice] = useState('')
  // An incoming invite heard on the 'match' topic while hosting
  // my own room (the inviter room's copy arrives through state).
  const [matchInvite, setMatchInvite] = useState<{
    matchId: string
    fromName: string
    durationMinutes: number
    sessionId: string
  } | null>(null)
  const [matchInviteDismissed, setMatchInviteDismissed] = useState<string | null>(null)
  const [matchBusy, setMatchBusy] = useState(false)
  // Where an ended room's viewers should go next (the redirect
  // packet), handed to the end screen.
  const [matchRedirect, setMatchRedirect] = useState<{
    sessionId: string
    hostName: string
  } | null>(null)
  // Panel match form: Companions live now, the pick, the length.
  const [matchOptions, setMatchOptions] = useState<
    { userId: string; sessionId: string; name: string; avatar: string | null; title: string }[]
  >([])
  const [matchPick, setMatchPick] = useState('')
  const [matchMinutes, setMatchMinutes] = useState(5)
  // The match side a viewer last tapped on the bar or a stage
  // tile: the gift panel opens with its Send to chips there.
  const [giftSidePick, setGiftSidePick] = useState<string | null>(null)
  const [railStreams, setRailStreams] = useState<
    { id: string; title: string; name: string; avatar: string | null }[]
  >([])
  const railChatRef = useRef<HTMLDivElement>(null)
  const railStickRef = useRef(true)
  const [cohostInvite, setCohostInvite] = useState<'invited' | 'accepted' | null>(null)
  const [cohostBusy, setCohostBusy] = useState(false)
  const tilesRef = useRef<HTMLDivElement>(null)

  // Guests (Phase 3 wave 2): the room's guest policy, my own
  // request standing, the host-side request and stage lists, and
  // my live state while I am on stage as a guest. Guests publish
  // through a permission grant on this same connection, so the
  // guest tracks are plain local tracks held in refs.
  const [guestPolicy, setGuestPolicy] = useState<GuestPolicy>('off')
  const [myGuestRequest, setMyGuestRequest] = useState<GuestEntry | null>(null)
  const [inviteViaGuests, setInviteViaGuests] = useState(false)
  const [guestSheetOpen, setGuestSheetOpen] = useState(false)
  const [guestBusy, setGuestBusy] = useState(false)
  const [guestPending, setGuestPending] = useState<GuestEntry[]>([])
  const [guestAccepted, setGuestAccepted] = useState<GuestEntry[]>([])
  const [mutedGuestIds, setMutedGuestIds] = useState<Set<string>>(new Set())
  const [myCanVideo, setMyCanVideo] = useState(false)
  const [amGuest, setAmGuest] = useState(false)
  const [guestMicMuted, setGuestMicMuted] = useState(false)
  const guestMicRef = useRef<LocalAudioTrack | null>(null)
  const guestCamRef = useRef<LocalVideoTrack | null>(null)
  const restoredGuestRef = useRef(false)
  const loadGuestsRef = useRef<() => void>(() => {})
  const guestGrantRef = useRef<(room: Room) => void>(() => {})
  const guestPacketRef = useRef<(p: {
    type?: string
    userId?: string
    policy?: string
    request?: GuestEntry | null
    muted?: boolean
  }) => void>(() => {})

  // Stage layout (Phase 3 wave 2): who is publishing video (the
  // host first), who is an audio-only guest, who is speaking, and
  // whose microphone is muted. StageVideo turns the video count
  // into the full, solo, split or grid layout; the page attaches
  // each cell's camera track through onCellVideo.
  const [stageCells, setStageCells] = useState<
    { identity: string; isHost: boolean; isSelf: boolean }[]
  >([])
  const [audioGuestIds, setAudioGuestIds] = useState<string[]>([])
  const [speakingIds, setSpeakingIds] = useState<Set<string>>(new Set())
  const [stageMutedIds, setStageMutedIds] = useState<Set<string>>(new Set())
  const stageLayoutRef = useRef<StageLayoutMode>('full')
  const cellElsRef = useRef(new Map<string, HTMLVideoElement>())
  const cellTrackRef = useRef(new Map<string, Track>())

  // Viewer video quality: persisted per device, applied to the host's
  // main-stage publication whenever it is (re)subscribed.
  const [qualityChoice, setQualityChoice] = useState<QualityChoice>(() => {
    if (typeof window === 'undefined') return 'auto'
    try {
      const v = window.localStorage.getItem(QUALITY_STORAGE_KEY)
      return v === 'high' || v === 'medium' || v === 'low' ? v : 'auto'
    } catch {
      return 'auto'
    }
  })
  const qualityChoiceRef = useRef<QualityChoice>(qualityChoice)
  const hostVideoPubRef = useRef<RemoteTrackPublication | null>(null)
  // Gift sounds (Phase 2, item 2.5): shared with the gift panel's
  // switch through lib/live/giftSound; off by default.
  const [giftSoundsOn, setGiftSoundsOn] = useGiftSounds()
  // Host presence for the TikTok-style away state: 'away' when the
  // host has left the room (stream row still live), 'camoff' when she
  // is present but her camera is off, null while she is on stage.
  const [hostAway, setHostAway] = useState<'away' | 'camoff' | null>(null)

  // Host-away countdown (stepped-away only): the server stamps
  // away_since on the session, every viewer counts the grace
  // down from that one stamp, and when it runs out the /end
  // action closes the live for everyone. The camera-off state
  // has no countdown: the host is still in the room.
  const [awayEndsAt, setAwayEndsAt] = useState<number | null>(null)
  const [, setAwayTick] = useState(0)
  const awayEndCalledRef = useRef(false)
  const awayActiveRef = useRef(false)

  useEffect(() => {
    if (hostAway === null && awayActiveRef.current) {
      awayActiveRef.current = false
      setAwayEndsAt(null)
      void fetch('/api/live/away', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: id, action: 'clear' }),
      }).catch(() => {})
    }
    if (hostAway !== 'away') return
    awayActiveRef.current = true
    awayEndCalledRef.current = false
    let stopped = false
    const call = async (action: string) => {
      try {
        const r = await fetch('/api/live/away', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId: id, action }),
        })
        return r.ok ? await r.json() : null
      } catch { return null }
    }
    const applyStamp = (j: { awaySince?: string | null } | null) => {
      if (!stopped && j?.awaySince) {
        setAwayEndsAt(new Date(j.awaySince).getTime() + AWAY_GRACE_SECONDS * 1000)
      }
    }
    void call('start').then(applyStamp)
    const poll = setInterval(() => { void call('state').then(applyStamp) }, 15000)
    const tick = setInterval(() => { if (!stopped) setAwayTick((t) => t + 1) }, 1000)
    return () => { stopped = true; clearInterval(poll); clearInterval(tick) }
  }, [hostAway, id])

  useEffect(() => {
    if (hostAway !== 'away' || !awayEndsAt || awayEndCalledRef.current) return
    if (Date.now() < awayEndsAt) return
    awayEndCalledRef.current = true
    void fetch('/api/live/away', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: id, action: 'end' }),
    }).catch(() => { /* the stamp stays; the next resync retries */ })
  })

  // Host self-preview: her published camera attaches to the stage
  // video element once the live tree renders (during boot the
  // element does not exist yet). Viewers never take this path:
  // hostCamRef is only set when presenting from this page.
  useEffect(() => {
    if (phase === 'live' && videoRef.current && hostCamRef.current) {
      hostCamRef.current.attach(videoRef.current)
    }
  }, [phase])

  // Layout transitions (Phase 3 wave 2): in the full layout the
  // host's camera track belongs on the main stage element; in
  // the split and grid layouts it belongs in her layout cell, so
  // detach it from the stage element (the cell attaches it) and
  // put it back when the stage returns to one publisher.
  useEffect(() => {
    const room = roomRef.current
    const stageEl = videoRef.current
    if (!room || !stageEl) return
    const host = hostIdRef.current
    if (!host) return
    let track: Track | undefined
    if (host === room.localParticipant.identity) {
      room.localParticipant.videoTrackPublications.forEach((pub) => {
        if (pub.source === Track.Source.Camera && pub.track) track = pub.track
      })
    } else {
      room.remoteParticipants.get(host)?.videoTrackPublications.forEach((pub) => {
        if (pub.source === Track.Source.Camera && pub.track) {
          track = pub.track as RemoteTrack
        }
      })
    }
    if (!track) return
    const mode: StageLayoutMode =
      stageCells.length === 0
        ? 'full'
        : stageCells.length === 1
          ? stageCells[0].isHost
            ? 'full'
            : 'solo'
          : stageCells.length === 2
            ? 'split'
            : 'grid'
    if (mode === 'full') track.attach(stageEl)
    else track.detach(stageEl)
  }, [stageCells])

  // Audience sheet (top gifters + watching now) and TikTok-style join
  // chips: the room announces arrivals instead of silently counting.
  const [audienceOpen, setAudienceOpen] = useState(false)
  const [audienceTab, setAudienceTab] = useState<AudienceTab>('gifters')
  const [audience, setAudience] = useState<{ id: string; name: string; avatar: string | null }[]>([])
  const [joins, setJoins] = useState<{ key: string; name: string; avatar: string | null; gold: boolean; tier?: number }[]>([])
  /** Accepted co-hosts currently publishing, for the gift
   * panel's "Send to" chips (synced with the audience). */
  const [cohosts, setCohosts] = useState<Array<{ id: string; name: string }>>([])
  const { sheetRef: audienceSheetRef, handleProps: audienceHandleProps } = useSheetDrag(() => setAudienceOpen(false))
  const profileCacheRef = useRef(new Map<string, { name: string; avatar: string | null }>())
  const profileFor = useCallback(
    async (uid: string) => {
      const hit = profileCacheRef.current.get(uid)
      if (hit) return hit
      const { data } = await supabase
        .from('profiles')
        .select('display_name, avatar_url')
        .eq('id', uid)
        .maybeSingle()
      const entry = {
        name: (data as { display_name?: string } | null)?.display_name ?? 'Someone',
        avatar: (data as { avatar_url?: string | null } | null)?.avatar_url ?? null,
      }
      profileCacheRef.current.set(uid, entry)
      return entry
    },
    [supabase]
  )
  const syncAudience = useCallback(
    async (room: Room) => {
      const host = hostIdRef.current
      const me = room.localParticipant?.identity
      const ids = [...new Set([host, me, ...room.remoteParticipants.keys()].filter((x): x is string => !!x && !isPreviewIdentity(x)))]
      const list = await Promise.all(ids.map(async (uid) => ({ id: uid, ...(await profileFor(uid)) })))
      setAudience(list)
      // Co-hosts are the remote publishers who are not the host:
      // only host and co-host tokens could publish before guests,
      // so a publishing remote participant was an accepted
      // co-host by construction. Guests changed that: an audio
      // guest can publish too but cannot receive gifts, so the
      // chips now require the camera source in the grant (an
      // empty source list means every source is allowed).
      const nameById = new Map(list.map((x) => [x.id, x.name]))
      const pubs: Array<{ id: string; name: string }> = []
      room.remoteParticipants.forEach((p) => {
        if (p.identity === host || isPreviewIdentity(p.identity)) return
        const perms = (
          p as {
            permissions?: { canPublish?: boolean; canPublishSources?: number[] }
          }
        ).permissions
        if (!perms?.canPublish) return
        const sources = perms.canPublishSources ?? []
        const canCamera =
          sources.length === 0 ||
          sources.includes(Track.sourceToProto(Track.Source.Camera))
        if (canCamera) {
          pubs.push({ id: p.identity, name: nameById.get(p.identity) ?? 'Co-host' })
        }
      })
      setCohosts(pubs)
    },
    [profileFor]
  )
  const pushJoin = useCallback(
    async (uid: string) => {
      const me = roomRef.current?.localParticipant?.identity
      if (!uid || uid === me) return
      if (isPreviewIdentity(uid)) return // still at the shop window, not in the room
      const p = await profileFor(uid)
      let gold = uid === hostIdRef.current
      let tier: number | undefined
      if (!gold) {
        const { data: st } = await supabase
          .from('gifter_stats')
          .select('level')
          .eq('user_id', uid)
          .maybeSingle()
        tier = ((st as { level?: number } | null)?.level ?? 1)
        gold = tier >= 4
      }
      // Club level 5 perk (Phase 3): a high-level club member's
      // join chip is gold too, beside the VIP ladder's own gold.
      if (!gold && (fanLevelsRef.current[uid] ?? 0) >= GOLD_PERK_LEVEL) {
        gold = true
      }
      const key = `${uid}-${Date.now()}`
      setJoins((prev) => [...prev.slice(-2), { key, name: p.name, avatar: p.avatar, gold, tier }])
      window.setTimeout(() => setJoins((prev) => prev.filter((j) => j.key !== key)), 3000)
    },
    [profileFor, supabase]
  )

  /* ------------------------------ helpers --------------------------------- */

  const pushMessage = useCallback((m: ChatMsg) => {
    // Dedupe by id: a comment must land exactly once, even if a data
    // packet or realtime row is delivered twice.
    setMessages((prev) => (prev.some((p) => p.id === m.id) ? prev : [...prev.slice(-CHAT_MAX + 1), m]))
  }, [])

  // Stage publishers (Phase 3 wave 2): rebuild who is on stage
  // from the room itself. Video publishers become layout cells
  // (host first, then me, then everyone else); remote publishers
  // with a microphone but no camera become the audio-guest row.
  // Called from every track and participant event, so the layout
  // always matches the room.
  const syncStagePublishers = useCallback((room: Room) => {
    const host = hostIdRef.current
    const me = room.localParticipant.identity
    const cells: { identity: string; isHost: boolean; isSelf: boolean }[] = []
    const seen = new Set<string>()
    const muted = new Set<string>()
    const consider = (
      identity: string,
      pubs: Iterable<TrackPublication>
    ) => {
      let hasCam = false
      for (const pub of pubs) {
        if (pub.source === Track.Source.Camera && pub.track) hasCam = true
        if (pub.source === Track.Source.Microphone && pub.isMuted) muted.add(identity)
      }
      if (hasCam && !seen.has(identity)) {
        seen.add(identity)
        cells.push({ identity, isHost: identity === host, isSelf: identity === me })
      }
    }
    const remotes = [...room.remoteParticipants.values()].filter(
      (p) => !isPreviewIdentity(p.identity)
    )
    const hostRemote = remotes.find((p) => p.identity === host)
    if (hostRemote) consider(hostRemote.identity, hostRemote.trackPublications.values())
    consider(me, room.localParticipant.trackPublications.values())
    remotes.forEach((p) => {
      if (p.identity !== host) consider(p.identity, p.trackPublications.values())
    })
    const audio: string[] = []
    remotes.forEach((p) => {
      if (p.identity === host || seen.has(p.identity)) return
      let hasAudio = false
      p.trackPublications.forEach((pub) => {
        if (pub.source === Track.Source.Microphone && pub.track) hasAudio = true
      })
      if (hasAudio) audio.push(p.identity)
    })
    setStageCells((prev) =>
      prev.length === cells.length &&
      prev.every((c, i) => c.identity === cells[i].identity)
        ? prev
        : cells
    )
    setAudioGuestIds((prev) =>
      prev.length === audio.length && prev.every((x, i) => x === audio[i]) ? prev : audio
    )
    setStageMutedIds((prev) =>
      prev.size === muted.size && [...muted].every((x) => prev.has(x)) ? prev : muted
    )
    stageLayoutRef.current =
      cells.length === 0
        ? 'full'
        : cells.length === 1
          ? cells[0].isHost
            ? 'full'
            : 'solo'
          : cells.length === 2
            ? 'split'
            : 'grid'
  }, [])

  // Attach one participant's current camera track to their layout
  // cell (and detach whatever the cell showed before). Cells call
  // this through onCellVideo when they mount; track events call
  // it again when a track is replaced.
  const paintCell = useCallback((identity: string) => {
    const el = cellElsRef.current.get(identity)
    const room = roomRef.current
    if (!el || !room) return
    let track: Track | undefined
    if (identity === room.localParticipant.identity) {
      room.localParticipant.videoTrackPublications.forEach((pub) => {
        if (pub.source === Track.Source.Camera && pub.track) track = pub.track
      })
    } else {
      room.remoteParticipants.get(identity)?.videoTrackPublications.forEach((pub) => {
        if (pub.source === Track.Source.Camera && pub.track) {
          track = pub.track as RemoteTrack
        }
      })
    }
    const prev = cellTrackRef.current.get(identity)
    if (prev && prev !== track) {
      prev.detach(el)
      cellTrackRef.current.delete(identity)
    }
    if (track) {
      track.attach(el)
      cellTrackRef.current.set(identity, track)
    }
  }, [])
  const paintCellRef = useRef(paintCell)
  paintCellRef.current = paintCell

  const onCellVideo = useCallback(
    (identity: string, el: HTMLVideoElement | null) => {
      if (el) {
        cellElsRef.current.set(identity, el)
        paintCell(identity)
        return
      }
      const prevEl = cellElsRef.current.get(identity)
      const prevTrack = cellTrackRef.current.get(identity)
      if (prevEl && prevTrack) prevTrack.detach(prevEl)
      cellElsRef.current.delete(identity)
      cellTrackRef.current.delete(identity)
    },
    [paintCell]
  )

  // Video routing for multiple publishers: the host track fills
  // the main stage while the layout is 'full'; in the split and
  // grid layouts every publisher, the host included, renders in
  // a layout cell and paintCell does the attaching.
  const attachRemoteVideo = useCallback((track: RemoteTrack, identity?: string) => {
    if (track.kind !== Track.Kind.Video) return
    if (!identity || identity === hostIdRef.current) {
      if (stageLayoutRef.current === 'full' && videoRef.current) {
        track.attach(videoRef.current)
      }
      return
    }
    paintCellRef.current(identity)
  }, [])

  // Quality application. In livekit-client v2.23 a manual quality on
  // RemoteTrackPublication is a cap, not a replacement for adaptive
  // stream: the server request takes the smaller of the adaptive
  // stream dimensions and the capped layer, so Auto and a manual pick
  // compose instead of fighting. The SDK offers no way to clear a cap
  // once set, so Auto restores by capping at the top layer (HIGH),
  // which lets adaptive stream govern everything below it exactly as
  // it does for a never-touched publication.
  const applyQuality = useCallback((pub: RemoteTrackPublication | null) => {
    if (!pub) return
    const choice = qualityChoiceRef.current
    const target =
      choice === 'low' ? VideoQuality.LOW : choice === 'medium' ? VideoQuality.MEDIUM : VideoQuality.HIGH
    try {
      pub.setVideoQuality(target)
    } catch {
      /* publication not subscribed yet; the subscribe path re-applies */
    }
  }, [])

  // Remember the host's stage publication (same host test as
  // attachRemoteVideo) and (re)apply the viewer's quality choice.
  const noteHostVideoPub = useCallback(
    (track: RemoteTrack, pub: RemoteTrackPublication, identity?: string) => {
      if (track.kind !== Track.Kind.Video) return
      if (!identity || identity === hostIdRef.current) {
        hostVideoPubRef.current = pub
        applyQuality(pub)
      }
    },
    [applyQuality]
  )

  const chooseQuality = useCallback(
    (choice: QualityChoice) => {
      setQualityChoice(choice)
      qualityChoiceRef.current = choice
      try {
        window.localStorage.setItem(QUALITY_STORAGE_KEY, choice)
      } catch {
        /* storage unavailable; the choice still applies to this room */
      }
      applyQuality(hostVideoPubRef.current)
    },
    [applyQuality]
  )

  // Save data (Phase 2, item 2.4): audio only plus the poster,
  // remembered per device. While it is on, every remote video
  // publication is unsubscribed (the sound keeps flowing) and
  // the stage shows the poster instead of the video. It is
  // suggested, never switched on by itself, when this screen's
  // connection stays poor for 10 seconds or the device asks the
  // browser to save data (navigator.connection.saveData).
  const [saveData, setSaveData] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false
    try {
      return window.localStorage.getItem(SAVE_DATA_STORAGE_KEY) === '1'
    } catch {
      return false
    }
  })
  const saveDataRef = useRef(saveData)
  const [saveDataSuggest, setSaveDataSuggest] = useState(false)
  const poorSinceRef = useRef<number | null>(null)

  const applySaveDataToRoom = useCallback((on: boolean) => {
    const room = roomRef.current
    if (!room) return
    room.remoteParticipants.forEach((p) => {
      p.videoTrackPublications.forEach((pub) => {
        try {
          pub.setSubscribed(!on)
        } catch {
          /* a publication mid-teardown needs no state */
        }
      })
    })
  }, [])

  const chooseSaveData = useCallback(
    (on: boolean) => {
      setSaveData(on)
      saveDataRef.current = on
      try {
        window.localStorage.setItem(SAVE_DATA_STORAGE_KEY, on ? '1' : '0')
      } catch {
        /* storage unavailable; the choice still applies to this room */
      }
      if (on) setSaveDataSuggest(false)
      applySaveDataToRoom(on)
      if (!on) applyQuality(hostVideoPubRef.current)
    },
    [applyQuality, applySaveDataToRoom]
  )

  // The device-level hint: a browser that already asks sites to
  // save data gets the suggestion on arrival. Suggestion only.
  useEffect(() => {
    if (saveDataRef.current) return
    try {
      const conn = (
        navigator as Navigator & { connection?: { saveData?: boolean } }
      ).connection
      if (conn?.saveData === true) setSaveDataSuggest(true)
    } catch {
      /* no connection API; the poor-quality path can still suggest */
    }
    // Runs once on mount by design.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Shared chat packet handler for the viewer connection and for a
  // co-host publisher connection. Message ids travel in the packet so
  // server-recorded deletions can match them on every client.
  const handleDataPacket = useCallback(
    (payload: Uint8Array, participant?: RemoteParticipant) => {
      try {
        const parsed = JSON.parse(new TextDecoder().decode(payload)) as {
          topic?: string
          name?: string
          body?: string
          id?: string
          level?: number
          n?: number
          uid?: string
          avatar?: string | null
          tier?: number
          fan?: boolean
          mod?: boolean
          total?: number
          delta?: number
          type?: string
          text?: string
          userId?: string
          policy?: string
          muted?: boolean
          request?: GuestEntry | null
          matchId?: string
          durationMinutes?: number
          sessionId?: string
          hostName?: string
          message?: string
          match?: { id?: string; scoreA?: number; scoreB?: number; endsAt?: string | null } | null
          giftId?: string
          qty?: number
          coins?: number
          combo?: string | null
          fromId?: string
          fromName?: string
          fromTier?: string | null
          anon?: boolean
          to?: string
          goal?:
            | LiveGoal
            | {
                id?: string
                gift_id?: string | null
                progress_coins?: number
                progress_qty?: number
                target_coins?: number | null
                target_qty?: number | null
                status?: string
              }
            | null
        }
        // Server-authoritative topics: chat, gift, likes, goal and
        // match packets are authored by the server and arrive with
        // no participant. The same topic carrying a participant is
        // a client forgery (viewer tokens cannot publish data at
        // all now, so this is belt and braces) and is dropped. The
        // one client-authored topic left is the host's own pin.
        const serverOnlyTopics: (string | undefined)[] = [CHAT_TOPIC, GIFT_TOPIC, LIKE_TOPIC, 'goal', 'match', 'guest', 'system']
        if (participant && serverOnlyTopics.includes(parsed.topic)) return
        if (participant && parsed.topic === 'pin' && participant.identity !== hostIdRef.current) return
        if (parsed.topic === 'system') {
          // Room-level notices from the server: the safety hold
          // landing and an admin resuming the live. The 'ended'
          // type needs no branch here; the room deletion that
          // follows it drives the ended phase on its own.
          if (parsed.type === 'safetyhold') setSafetyHold(true)
          else if (parsed.type === 'safetyresume') setSafetyHold(false)
          return
        }
        if (parsed.topic === 'guest') {
          // Guest announcements from the guests route: policy
          // changes, requests, accepts, declines, removals and
          // stage mutes. The handler lives below with the guest
          // actions; the ref keeps this parser free of ordering.
          guestPacketRef.current({
            type: parsed.type,
            userId: parsed.userId,
            policy: parsed.policy,
            request: parsed.request ?? null,
            muted: parsed.muted,
          })
          return
        }
        if (parsed.topic === 'match') {
          // Match announcements from the match route: invites
          // (heard in the invitee's own room), starts, ends,
          // declines, and the redirect that sends an ended
          // room's viewers to the match. The handler lives
          // below with the match actions; the ref keeps this
          // parser free of ordering.
          matchPacketRef.current({
            type: parsed.type,
            matchId: parsed.matchId,
            fromName: parsed.fromName,
            durationMinutes: parsed.durationMinutes,
            sessionId: parsed.sessionId,
            hostName: parsed.hostName,
            message: parsed.message,
          })
          return
        }
        if (parsed.topic === 'goal') {
          // Goal announcements from the goal route: the full
          // goal on a create, null on a cancel. Progress between
          // announcements rides the gift packets below.
          setGoal((parsed.goal as LiveGoal | null) ?? null)
          return
        }
        if (parsed.topic === 'pin') {
          if (typeof parsed.text === 'string') setPinnedText(parsed.text || null)
          return
        }
        if (parsed.topic === GIFT_TOPIC) {
          // Gift packets are server-authored only: LiveKit delivers
          // data sent through the server API with no participant, so
          // a gift packet carrying a participant is a client forgery
          // and is dropped. The money already moved inside
          // send_live_gift; this packet only drives the animation
          // and the witness line.
          if (participant) return
          const gift = fullCatalogRef.current.find((g) => g.id === parsed.giftId)
          if (!gift) return
          // The route already masks an anonymous patron's name in
          // the packet ("A Patron"); the anon flag is the belt and
          // braces for packets minted before the masking landed.
          const senderName = parsed.anon ? 'A Patron' : (parsed.fromName ?? 'Someone')
          const totalCoins = typeof parsed.coins === 'number' ? parsed.coins : gift.coin_cost
          const qty = typeof parsed.qty === 'number' && parsed.qty > 1 ? Math.floor(parsed.qty) : 1
          if (parsed.id && !seenGiftFxRef.current.has(parsed.id)) {
            seenGiftFxRef.current.add(parsed.id)
            fxRef.current?.push({
              id: parsed.id,
              giftId: gift.id,
              name: gift.name,
              emoji: gift.emoji,
              animTier: gift.anim_tier ?? 'float',
              coinCost: totalCoins,
              senderId: parsed.fromId ?? '',
              senderName,
              comboId: parsed.combo ?? null,
              count: qty,
            })
          }
          pushMessage({
            id: `gift-${parsed.id ?? uid()}`,
            name: senderName,
            body: `sent ${gift.name}${qty > 1 ? ` ×${qty}` : ''} · ${totalCoins.toLocaleString()} coins (${ngnForCoins(totalCoins)})`,
            mine: !!parsed.fromId && parsed.fromId === myIdRef.current,
            senderId: parsed.fromId,
            gift: true,
          })
          // Goal progress rides the gift packet: send_live_gift
          // returns the goal it just advanced (progress fields
          // only; the reward line travels on the 'goal' topic
          // and the goal route). Merge into the bar's goal, or
          // fetch the full goal when this client has not seen
          // this one yet.
          const pg = parsed.goal
          if (
            pg &&
            typeof pg === 'object' &&
            'progress_coins' in pg &&
            typeof pg.id === 'string'
          ) {
            const cur = goalRef.current
            if (cur && cur.id === pg.id) {
              setGoal({
                ...cur,
                progressCoins: pg.progress_coins ?? cur.progressCoins,
                progressQty: pg.progress_qty ?? cur.progressQty,
                status: pg.status === 'done' ? 'done' : cur.status,
              })
            } else {
              goalReloadRef.current()
            }
          }
          // Match scores ride the gift packet the same way:
          // send_live_gift returns the scores it just wrote, so
          // the bar moves with the gift that scored. A packet
          // naming a match this client has not loaded yet asks
          // for the full state instead.
          const pm = parsed.match
          if (pm && typeof pm.id === 'string') {
            const cur = matchRef.current
            if (cur && cur.id === pm.id) {
              setMatch({
                ...cur,
                scoreA: typeof pm.scoreA === 'number' ? pm.scoreA : cur.scoreA,
                scoreB: typeof pm.scoreB === 'number' ? pm.scoreB : cur.scoreB,
                endsAt: pm.endsAt ?? cur.endsAt,
              })
            } else if (!cur) {
              loadMatchRef.current()
            }
          }
          return
        }
        if (parsed.topic === LIKE_TOPIC) {
          // Server packets carry the authoritative total (and the
          // delta that produced it); render the total, never a
          // locally incremented guess. Older packets with only a
          // delta still land.
          if (typeof parsed.total === 'number') {
            const total = parsed.total
            setLikes((l) => Math.max(l, total))
          } else {
            const n = Math.min(Math.max(Math.floor(parsed.delta ?? parsed.n ?? 1), 1), 20)
            setLikes((l) => l + n)
          }
          addHearts(1)
          return
        }
        if (parsed.topic === CHAT_TOPIC && parsed.body) {
          const sid = parsed.uid ?? participant?.identity
          if (sid && blockedRef.current.has(sid)) return
          const mid = parsed.id ?? uid()
          if (deletedRef.current.has(mid)) return
          pushMessage({
            id: mid,
            name: parsed.name ?? 'Guest',
            body: parsed.body.slice(0, 200),
            mine: false,
            senderId: sid,
            level: typeof parsed.level === 'number' ? parsed.level : undefined,
            vipTier: typeof parsed.tier === 'number' ? parsed.tier : undefined,
            mod: parsed.mod === true ? true : undefined,
          })
        }
      } catch {
        /* ignore malformed data packets */
      }
    },
    [pushMessage]
  )

  const addHearts = useCallback((n: number) => {
    const fresh: FloatingHeart[] = Array.from({ length: n }, () => ({
      id: ++heartIdRef.current,
      x: 8 + Math.random() * 72,
    }))
    setHearts((prev) => [...prev, ...fresh].slice(-24))
    window.setTimeout(() => {
      setHearts((prev) => prev.filter((h) => !fresh.some((f) => f.id === h.id)))
    }, 1400)
  }, [])

  // Likes are shared with the whole room through the server: own
  // taps float hearts locally at once and batch into one
  // /api/live/like call every 2 seconds (at most 15 taps per
  // call, the same window the server's token bucket allows). The
  // route bumps the recorded total and the server coalesces the
  // room broadcast to at most one per second; the count every
  // screen shows is that total, never a local guess. A throttled
  // batch keeps its taps and folds them into the next batch.
  const likePendingRef = useRef(0)
  const likeTimerRef = useRef<number | null>(null)
  const flushLikes = useCallback(() => {
    likeTimerRef.current = null
    const pending = likePendingRef.current
    if (pending <= 0) return
    const n = Math.min(pending, 15)
    likePendingRef.current = pending - n
    if (likePendingRef.current > 0) {
      likeTimerRef.current = window.setTimeout(flushLikes, 2000)
    }
    void (async () => {
      try {
        const res = await fetch('/api/live/like', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId: id, n }),
        })
        if (res.ok) {
          const j = (await res.json().catch(() => ({}))) as { total?: number | null; throttled?: boolean }
          if (j.throttled) {
            likePendingRef.current += n
            if (likeTimerRef.current === null) {
              likeTimerRef.current = window.setTimeout(flushLikes, 2000)
            }
            return
          }
          if (typeof j.total === 'number') {
            const total = j.total
            setLikes((l) => Math.max(l, total))
          }
        }
      } catch {
        /* a lost like batch is not worth an error */
      }
    })()
  }, [id])
  const tapLike = useCallback(
    (n: number) => {
      addHearts(n)
      likePendingRef.current += n
      if (likeTimerRef.current === null) {
        likeTimerRef.current = window.setTimeout(flushLikes, 2000)
      }
    },
    [addHearts, flushLikes]
  )

  // Tap-and-hold on a heart button: hearts keep spawning while
  // held (one tapLike every 150ms, so holds feed the same
  // once-per-second flush as taps; there is no second like path).
  const likeHoldRef = useRef<number | null>(null)
  const stopLikeHold = useCallback(() => {
    if (likeHoldRef.current !== null) {
      window.clearInterval(likeHoldRef.current)
      likeHoldRef.current = null
    }
  }, [])
  const startLikeHold = useCallback(() => {
    stopLikeHold()
    likeHoldRef.current = window.setInterval(() => tapLike(1), 150)
  }, [stopLikeHold, tapLike])
  useEffect(() => stopLikeHold, [stopLikeHold])
  const likeHoldProps = {
    onPointerDown: startLikeHold,
    onPointerUp: stopLikeHold,
    onPointerLeave: stopLikeHold,
    onPointerCancel: stopLikeHold,
    onContextMenu: (e: React.SyntheticEvent) => e.preventDefault(),
  }

  // Discovery rail (desktop): other rooms live right now, refreshed
  // every 30 seconds so the rail never points at a dead stream.
  useEffect(() => {
    let live = true
    const load = async () => {
      const { data } = await supabase
        .from('live_sessions')
        .select('id, title, provider_id')
        .eq('status', 'live')
        .neq('id', id)
        .order('created_at', { ascending: false })
        .limit(12)
      if (!live || !data) return
      const rows = data as { id: string; title: string; provider_id: string }[]
      const names = new Map<string, { name: string; avatar: string | null }>()
      if (rows.length > 0) {
        const { data: profs } = await supabase
          .from('profiles')
          .select('id, display_name, avatar_url')
          .in('id', rows.map((r) => r.provider_id))
        ;(profs ?? []).forEach((p: { id: string; display_name: string | null; avatar_url: string | null }) =>
          names.set(p.id, { name: p.display_name ?? 'Companion', avatar: p.avatar_url ?? null })
        )
      }
      if (live) {
        setRailStreams(
          rows.map((r) => ({
            id: r.id,
            title: r.title,
            name: names.get(r.provider_id)?.name ?? 'Companion',
            avatar: names.get(r.provider_id)?.avatar ?? null,
          }))
        )
      }
    }
    load()
    const t = window.setInterval(load, 30000)
    return () => {
      live = false
      window.clearInterval(t)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  // Pager lock: the swipe between rooms belongs to the
  // LivePager now (components/live/feed/LivePager). The room's
  // part is only to say when the gesture must stand down: while
  // the room is not fully live on stage, and while any sheet,
  // panel, invite or modal is open over it. Reported on the
  // pager bus (lib/live/pagerBus); with no pager mounted (the
  // host's own entry) the report simply has no listener.
  const pagerLocked =
    phase !== 'live' ||
    giftOpen ||
    panelOpen ||
    modTarget !== null ||
    cohostInvite !== null ||
    audienceOpen ||
    companionOpen ||
    moreOpen ||
    reportOpen ||
    guestSheetOpen ||
    psSheetOpen ||
    incomingPs !== null ||
    fanClubOpen ||
    fanPromptOpen ||
    consentPending ||
    showLiveEmoji ||
    (matchInvite !== null && matchInviteDismissed !== matchInvite.matchId)
  useEffect(() => {
    setPagerLocked(pagerLocked)
  }, [pagerLocked])

  // Rail chat follows new comments while the reader is near the
  // bottom, and stays put when they have scrolled up to read.
  useEffect(() => {
    const el = railChatRef.current
    if (el && railStickRef.current) el.scrollTop = el.scrollHeight
  }, [messages])

  // Presence arbitration for the one-screen rule. Declared before
  // the connect effect so it runs first; it resolves the gate
  // promise the connect boot waits on.
  useEffect(() => {
    let alive = true
    let channel: ReturnType<typeof supabase.channel> | null = null
    const decide = (v: 'ok' | 'blocked') => {
      viewGateRef.current = v
      setViewGate(v)
      gateResolveRef.current?.(v)
    }
    ;(async () => {
      const {
        data: { user },
      } = await supabase.auth.getUser()
      if (!alive || !user) {
        decide('ok')
        return
      }
      const ch = supabase.channel(`viewing:${id}`, { config: { presence: { key: user.id } } })
      channel = ch
      viewChannelRef.current = ch
      let decided = false
      const decideOnce = () => {
        if (decided) return
        decided = true
        const metas = (ch.presenceState()[user.id] ?? []) as unknown as {
          client_id?: string
          watching?: boolean
        }[]
        const otherWatching = metas.some((m) => m.client_id !== clientIdRef.current && m.watching)
        if (otherWatching) {
          decide('blocked')
        } else {
          void ch.track({ client_id: clientIdRef.current, watching: true })
          decide('ok')
        }
      }
      ch.on('presence', { event: 'sync' }, decideOnce)
      ch.on('broadcast', { event: 'takeover' }, ({ payload }) => {
        const from = (payload as { from?: string } | null)?.from
        if (from && from !== clientIdRef.current && watchingNowRef.current) {
          watchingNowRef.current = false
          leavingRef.current = true
          reconnectLoopRef.current?.stop()
          roomRef.current?.disconnect()
          roomRef.current = null
          void ch.track({ client_id: clientIdRef.current, watching: false })
          viewGateRef.current = 'displaced'
          setViewGate('displaced')
          setPhase('elsewhere')
        }
      })
      ch.subscribe()
      // Fail open: a Realtime hiccup must never lock a viewer out.
      window.setTimeout(decideOnce, 6000)
    })()
    return () => {
      alive = false
      if (channel) void supabase.removeChannel(channel)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  const takeOverViewing = useCallback(() => {
    const ch = viewChannelRef.current
    if (ch) {
      void ch.track({ client_id: clientIdRef.current, watching: true })
      void ch.send({ type: 'broadcast', event: 'takeover', payload: { from: clientIdRef.current } })
    }
    viewGateRef.current = 'ok'
    setViewGate('ok')
    setPhase('loading')
    setBootNonce((n) => n + 1)
  }, [])

  /* --------------------- room events, reconnect, host --------------------- */

  // One retry ladder per page, built lazily: the attempt itself
  // is performReconnect (via ref, so the loop never captures a
  // stale closure), and giving up swaps the reconnecting banner
  // for the tappable could-not-reconnect one.
  const ensureReconnectLoop = useCallback((): ReconnectLoop => {
    if (!reconnectLoopRef.current) {
      reconnectLoopRef.current = new ReconnectLoop(
        () => (performReconnectRef.current ? performReconnectRef.current() : Promise.resolve(false)),
        () => {
          setReconnecting(false)
          setConnFailed(true)
        }
      )
    }
    return reconnectLoopRef.current
  }, [])

  const restartReconnect = useCallback(() => {
    setConnFailed(false)
    setReconnecting(true)
    ensureReconnectLoop().restart()
  }, [ensureReconnectLoop])

  // Every handler a room connection needs, wired the same way for
  // the first connect, a reconnect, and the co-host swap: track
  // routing (stage, tiles, audio), the away state, data packets,
  // sound state, connection health, and the drop retry.
  const wireRoomEvents = useCallback(
    (room: Room) => {
      const updateViewers = () => {
        setViewerCount(countRealIdentities(room.remoteParticipants.keys()) + 1)
        void syncAudience(room)
      }
      const selfIsHost = () => !!myIdRef.current && myIdRef.current === hostIdRef.current

      room.on(RoomEvent.TrackSubscribed, (track: RemoteTrack, pub: RemoteTrackPublication, participant: RemoteParticipant) => {
        // Save data (item 2.4): a video track that lands while
        // save data is on is unsubscribed again at once, so the
        // room stays audio only plus the poster. The publication
        // is still noted, so turning save data off restores the
        // picture with the viewer's quality choice intact.
        if (saveDataRef.current && track.kind === Track.Kind.Video) {
          noteHostVideoPub(track, pub, participant?.identity)
          try {
            pub.setSubscribed(false)
          } catch {
            /* already gone */
          }
          return
        }
        attachRemoteVideo(track, participant?.identity)
        noteHostVideoPub(track, pub, participant?.identity)
        if (track.kind === Track.Kind.Audio) {
          attachAudio(track)
          // A track that arrives while the viewer has muted the
          // companion's sound starts muted too.
          if (soundMutedRef.current) applySoundMute()
        }
        if (participant && participant.identity === hostIdRef.current && track.kind === Track.Kind.Video) {
          setHostAway(null)
        }
        if (participant) paintCellRef.current(participant.identity)
        syncStagePublishers(room)
      })
      room.on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack, _pub: unknown, participant: RemoteParticipant) => {
        if (track.kind === Track.Kind.Audio) detachAudio(track)
        if (participant && participant.identity !== hostIdRef.current) {
          paintCellRef.current(participant.identity)
        } else if (!selfIsHost()) {
          hostVideoPubRef.current = null
          setHostAway(room.remoteParticipants.has(hostIdRef.current ?? '') ? 'camoff' : 'away')
        }
        syncStagePublishers(room)
      })
      room.on(RoomEvent.TrackMuted, (pub: TrackPublication, participant: Participant) => {
        if (participant.identity === hostIdRef.current && pub.kind === Track.Kind.Video) {
          setHostAway((a) => (a === 'away' ? a : 'camoff'))
        }
        syncStagePublishers(room)
      })
      room.on(RoomEvent.TrackUnmuted, (pub: TrackPublication, participant: Participant) => {
        if (participant.identity === hostIdRef.current && pub.kind === Track.Kind.Video) {
          setHostAway(null)
        }
        syncStagePublishers(room)
      })
      room.on(RoomEvent.ParticipantConnected, (participant: RemoteParticipant) => {
        updateViewers()
        // Save data (item 2.4): a participant who joins while it
        // is on never gets a video subscription in the first
        // place; their audio still flows.
        if (saveDataRef.current && participant) {
          participant.videoTrackPublications.forEach((pub) => {
            try {
              pub.setSubscribed(false)
            } catch {
              /* already gone */
            }
          })
        }
        if (participant && participant.identity === hostIdRef.current) setHostAway(null)
        if (participant) void pushJoin(participant.identity)
        syncStagePublishers(room)
      })
      room.on(RoomEvent.ParticipantDisconnected, (participant: RemoteParticipant) => {
        updateViewers()
        if (participant && participant.identity === hostIdRef.current && !selfIsHost()) {
          setHostAway('away')
        }
        syncStagePublishers(room)
      })
      // My own publishes and unpublishes (host presenting, a
      // co-host swap, a guest grant) reshape the stage too.
      room.on(RoomEvent.LocalTrackPublished, () => {
        paintCellRef.current(room.localParticipant.identity)
        syncStagePublishers(room)
      })
      room.on(RoomEvent.LocalTrackUnpublished, () => {
        paintCellRef.current(room.localParticipant.identity)
        syncStagePublishers(room)
      })
      // Speaking rings for the audio-guest row and the cells.
      room.on(RoomEvent.ActiveSpeakersChanged, (speakers: Participant[]) => {
        setSpeakingIds(new Set(speakers.map((s) => s.identity)))
      })
      // A guest grant or revocation lands here: the server flipped
      // my permissions on THIS connection. The handler (defined
      // with the guest actions below) publishes or unpublishes my
      // microphone and camera to match. Remote participants'
      // permission changes reshape the audience and gift chips.
      room.on(RoomEvent.ParticipantPermissionsChanged, (_prev: unknown, participant: Participant) => {
        if (participant === room.localParticipant) {
          guestGrantRef.current(room)
        }
        void syncAudience(room)
        syncStagePublishers(room)
      })
      room.on(RoomEvent.DataReceived, handleDataPacket)

      // Sound state: the browser may hold audio until a gesture.
      // This event carries the truth either way, so the Tap to
      // hear pill shows exactly while playback is blocked.
      room.on(RoomEvent.AudioPlaybackStatusChanged, () => {
        setAudioBlocked(!room.canPlaybackAudio)
      })
      room.on(RoomEvent.Reconnecting, () => {
        if (roomRef.current !== room) return
        setReconnecting(true)
      })
      room.on(RoomEvent.Reconnected, () => {
        if (roomRef.current !== room) return
        setReconnecting(false)
        setWeakConn(false)
      })
      room.on(RoomEvent.ConnectionQualityChanged, (quality: ConnectionQuality, participant: Participant) => {
        if (roomRef.current !== room) return
        if (participant !== room.localParticipant) return
        if (quality === ConnectionQuality.Poor || quality === ConnectionQuality.Lost) {
          setWeakConn(true)
          // Save data suggestion (item 2.4): poor for a full 10
          // seconds suggests it. It is never switched on alone.
          if (poorSinceRef.current === null) {
            poorSinceRef.current = Date.now()
          } else if (
            Date.now() - poorSinceRef.current >= 10_000 &&
            !saveDataRef.current
          ) {
            setSaveDataSuggest(true)
          }
        } else if (quality === ConnectionQuality.Excellent || quality === ConnectionQuality.Good) {
          setWeakConn(false)
          poorSinceRef.current = null
        }
      })
      room.on(RoomEvent.MediaDevicesError, () => {
        if (roomRef.current !== room) return
        setConnErrorFlash(true)
        if (connErrorTimerRef.current) window.clearTimeout(connErrorTimerRef.current)
        connErrorTimerRef.current = window.setTimeout(() => setConnErrorFlash(false), 4000)
      })
      room.on(RoomEvent.Disconnected, (reason?: DisconnectReason) => {
        // Stale rooms (a swap or a reboot already replaced this
        // one) and deliberate leaves are not drops.
        if (roomRef.current !== room) return
        if (leavingRef.current) return
        if (reason === DisconnectReason.ROOM_DELETED || reason === DisconnectReason.PARTICIPANT_REMOVED) {
          setPhase('ended')
          return
        }
        // The retry loop belongs to the main viewer and host
        // connections; a co-host connection is left to the
        // LiveKit client's own reconnect for this wave.
        if (myRoleRef.current === 'cohost') return
        setReconnecting(true)
        ensureReconnectLoop().start()
      })
    },
    [attachRemoteVideo, noteHostVideoPub, syncStagePublishers, syncAudience, pushJoin, handleDataPacket, attachAudio, detachAudio, setAudioBlocked, ensureReconnectLoop, applySoundMute]
  )

  // Attach everything already published when a connection lands:
  // host stage, co-host tiles, and the audio that makes it heard.
  const sweepRemoteTracks = useCallback(
    (room: Room) => {
      room.remoteParticipants.forEach((p) => {
        p.trackPublications.forEach((pub) => {
          if (pub.track) {
            // Save data remembered on (item 2.4): video stays
            // unsubscribed from the first frame; audio attaches.
            if (saveDataRef.current && pub.track.kind === Track.Kind.Video) {
              noteHostVideoPub(pub.track as RemoteTrack, pub as RemoteTrackPublication, p.identity)
              try {
                ;(pub as RemoteTrackPublication).setSubscribed(false)
              } catch {
                /* already gone */
              }
              return
            }
            attachRemoteVideo(pub.track as RemoteTrack, p.identity)
            noteHostVideoPub(pub.track as RemoteTrack, pub as RemoteTrackPublication, p.identity)
            if (pub.track.kind === Track.Kind.Audio) attachAudio(pub.track as RemoteTrack)
          }
        })
      })
      syncStagePublishers(room)
    },
    [attachRemoteVideo, noteHostVideoPub, attachAudio, syncStagePublishers]
  )

  // Presenting, first connect: publish the tracks the studio
  // handed off. No handoff (the preview never ran) leaves the
  // pinned Turn on camera button to ask inside its own tap.
  const publishHostTracks = useCallback(async (room: Room, sessionId: string) => {
    const handoff = takeHandoffTracks()
    if (!handoff) {
      setNeedsCamera(true)
      return
    }
    // The studio wraps raw preview tracks by hand, so their
    // source is still Unknown (createLocalTracks is what normally
    // stamps Camera and Microphone). The host token only allows
    // publishing those two sources, so an unstamped track is
    // refused with "insufficient permissions to publish". Stamp
    // the sources here, before the first publish; the reconnect
    // re-publish reuses these same track objects and inherits it.
    handoff.cam.source = Track.Source.Camera
    if (handoff.mic) handoff.mic.source = Track.Source.Microphone
    hostCamRef.current = handoff.cam
    hostMicRef.current = handoff.mic
    hostFacingRef.current =
      handoff.cam.mediaStreamTrack.getSettings().facingMode === 'environment' ? 'environment' : 'user'
    try {
      await room.localParticipant.publishTrack(handoff.cam, CAMERA_PUBLISH_OPTIONS)
      if (handoff.mic) await room.localParticipant.publishTrack(handoff.mic)
    } catch {
      hostCamRef.current = null
      hostMicRef.current = null
      setNeedsCamera(true)
      return
    }
    setNeedsCamera(false)
    setHostMicBlocked(!handoff.mic)
    setHostMuted(false)
    if (videoRef.current) handoff.cam.attach(videoRef.current)
    // A (re)connecting host clears any away countdown a previous
    // drop started: the stamp lives on the session.
    void fetch('/api/live/away', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, action: 'clear' }),
    }).catch(() => {})
  }, [])

  // Presenting, reconnect: the published tracks died with the old
  // room. Re-publish them when their media is still live; when the
  // drop killed the camera itself, hand the choice back to the
  // Turn on camera button instead of publishing a dead track.
  const republishHost = useCallback(async (room: Room, sessionId: string) => {
    const cam = hostCamRef.current
    if (!cam) return
    // Glow never survives a reconnect: the processed track was
    // published to the room that died. Tear the pipeline down
    // and let the raw camera below carry the new room.
    if (glowTrackRef.current) {
      teardownGlowPipeline()
      setGlowOn(false)
    }
    if (cam.mediaStreamTrack.readyState !== 'live') {
      hostCamRef.current = null
      hostMicRef.current = null
      setNeedsCamera(true)
      return
    }
    const mic = hostMicRef.current
    try {
      await room.localParticipant.publishTrack(cam, CAMERA_PUBLISH_OPTIONS)
      if (mic && mic.mediaStreamTrack.readyState === 'live') {
        await room.localParticipant.publishTrack(mic)
      }
    } catch {
      setNeedsCamera(true)
      return
    }
    if (videoRef.current) cam.attach(videoRef.current)
    void fetch('/api/live/away', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, action: 'clear' }),
    }).catch(() => {})
  }, [])

  // One reconnect attempt for the retry loop: re-mint the token
  // with the same role this page connected with, connect a fresh
  // room, re-attach the room, and (for the host) re-publish.
  const performReconnect = useCallback(async (): Promise<boolean> => {
    if (leavingRef.current) return false
    const role = myRoleRef.current
    if (role === 'cohost') return false
    let tokenRes: Response
    try {
      tokenRes = await fetch('/api/live/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: id, role }),
      })
    } catch {
      return false
    }
    if (!tokenRes.ok) return false
    const { token, url } = (await tokenRes.json()) as { token: string; url: string }
    const room = new Room({ adaptiveStream: true, dynacast: true })
    wireRoomEvents(room)
    roomRef.current = room
    try {
      await room.connect(url, token)
    } catch {
      if (roomRef.current === room) roomRef.current = null
      return false
    }
    if (leavingRef.current) {
      room.disconnect()
      if (roomRef.current === room) roomRef.current = null
      return false
    }
    sweepRemoteTracks(room)
    setViewerCount(countRealIdentities(room.remoteParticipants.keys()) + 1)
    void syncAudience(room)
    if (role === 'host') {
      await republishHost(room, id)
    } else {
      // A guest's permission grant died with the old connection;
      // re-reading my standing re-grants it on this one when my
      // accepted request still stands (the guests restore path).
      restoredGuestRef.current = false
      loadGuestsRef.current()
      // The host may have left while this screen was away.
      const hostP = room.remoteParticipants.get(hostIdRef.current ?? '')
      if (!hostP) setHostAway('away')
      else {
        const vids = [...hostP.videoTrackPublications.values()]
        if (vids.length === 0 || vids.every((v) => !v.track || v.isMuted)) setHostAway('camoff')
        else setHostAway(null)
      }
    }
    if (soundRemembered() || stageGestureSeen()) void unlockAudio(room)
    setReconnecting(false)
    setConnFailed(false)
    return true
  }, [id, wireRoomEvents, sweepRemoteTracks, syncAudience, republishHost, unlockAudio])
  performReconnectRef.current = performReconnect

  /* ------------------------------ connect --------------------------------- */

  useEffect(() => {
    let cancelled = false

    async function boot() {
      // A fresh boot is a fresh start: an earlier decision to
      // leave (unmount, takeover, End) no longer applies, and no
      // retry ladder from a previous room may still be running.
      leavingRef.current = false
      reconnectLoopRef.current?.stop()
      setConnFailed(false)
      setReconnecting(false)
      // 1. Load stream + session user.
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) {
        router.replace('/login')
        return
      }
      setMyId(user.id)
      myIdRef.current = user.id
      setMyName(
        (user.user_metadata?.display_name as string | undefined) ??
          user.email?.split('@')[0] ??
          'Guest'
      )

      const { data: session } = await supabase
        .from('live_sessions')
        .select('id, provider_id, title, price_ngn, ticket_coins, fans_free, teaser_url, access_mode, status, pinned_text, pinned_message, slow_mode_seconds, blocked_words, like_count, chat_mode, guest_policy, safety_hold')
        .eq('id', id)
        .maybeSingle()
      if (cancelled) return

      if (!session || session.status !== 'live') {
        setPhase('ended')
        return
      }
      setHostId(session.provider_id)
      hostIdRef.current = session.provider_id
      // Presenting from this page takes the host path only when
      // the URL asks for it (?host=1, set by the studio) AND the
      // signed-in user is the session's host. Anyone else landing
      // on that link simply watches, like any other viewer.
      const wantsHost = new URLSearchParams(window.location.search).get('host') === '1'
      const amHost = wantsHost && user.id === session.provider_id
      myRoleRef.current = amHost ? 'host' : 'viewer'
      setPresenting(amHost)
      setPinnedText(session.pinned_text ?? null)
      setPinnedMessage(
        (session as { pinned_message?: { id: string; name: string; text: string } | null })
          .pinned_message ?? null
      )
      setLikes(Number(session.like_count ?? 0) || 0)
      setPinDraft(session.pinned_text ?? '')
      setSlowSel(session.slow_mode_seconds ?? 0)
      setChatMode((session.chat_mode as ChatMode | null) ?? 'all')
      setGuestPolicy(
        ((session as { guest_policy?: string | null }).guest_policy as GuestPolicy | null) ??
          'off'
      )
      setSafetyHold(
        (session as { safety_hold?: boolean | null }).safety_hold === true
      )
      setBlockedDraft((session.blocked_words ?? []).join(', '))

      const { data: mods } = await supabase
        .from('stream_moderation')
        .select('user_id')
        .eq('session_id', id)
      if (mods && mods.length > 0) {
        const set = new Set<string>(mods.map((r: any) => r.user_id))
        blockedRef.current = set
        setBlockedIds(set)
      }

      // Am I an appointed moderator or an invited co-host here?
      // Moderators are appointed per host (live_moderators), so
      // the row follows me across all of her sessions, and its
      // perms shape what the moderation sheet offers me.
      const [{ data: myMod }, { data: myCohost }] = await Promise.all([
        supabase
          .from('live_moderators')
          .select('id, perms')
          .eq('host_id', session.provider_id)
          .eq('user_id', user.id)
          .maybeSingle(),
        supabase
          .from('live_cohosts')
          .select('status')
          .eq('session_id', id)
          .eq('cohost_id', user.id)
          .maybeSingle(),
      ])
      if (!cancelled) {
        if (myMod) {
          setIsModerator(true)
          setMyModPerms(
            normalizeModPerms((myMod as { perms?: unknown }).perms)
          )
        }
        if (myCohost?.status === 'invited') setCohostInvite('invited')
        else if (myCohost?.status === 'accepted') setCohostInvite('accepted')
      }

      // My own standing for the guest sheet: only a verified
      // Companion may ask to join with video (the guests route
      // checks the same rule server-side).
      const { data: myProf } = await supabase
        .from('profiles')
        .select('role, is_verified, verification_status')
        .eq('id', user.id)
        .maybeSingle()
      if (!cancelled && myProf) {
        const mp = myProf as {
          role: string | null
          is_verified: boolean | null
          verification_status: string | null
        }
        setMyCanVideo(
          (mp.role === 'model' || mp.role === 'admin' || mp.role === 'super_admin') &&
            (mp.is_verified === true || mp.verification_status === 'verified')
        )
      }

      const { data: prof } = await supabase
        .from('profiles')
        .select('display_name, avatar_url, gift_menu, gender, private_shows_enabled, private_show_rate_coins')
        .eq('id', session.provider_id)
        .maybeSingle()
      if (cancelled) return
      setStream({ ...session, provider: prof })
      const menu = (prof as { gift_menu?: unknown } | null)?.gift_menu
      if (menu && typeof menu === 'object' && !Array.isArray(menu)) {
        setHostGiftMenu(menu as Record<string, string>)
      }

      // One-screen rule: if this account is already watching this
      // live on another screen, stop here and show the notice.
      if (viewGateRef.current === 'checking') {
        await gatePromiseRef.current
        if (cancelled) return
      }
      if (viewGateRef.current === 'blocked') {
        // One screen per account. For the host there is no
        // takeover: the first stream is never evicted, she ends
        // it there or closes that screen and presents from here.
        setPhase(amHost ? 'hostelsewhere' : 'elsewhere')
        return
      }

      // 2. Mint the token (the host token when presenting).
      let tokenRes: Response
      try {
        tokenRes = await fetch('/api/live/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId: id, role: amHost ? 'host' : 'viewer' }),
        })
      } catch {
        if (!cancelled) setPhase('ended')
        return
      }
      if (cancelled) return

      if (tokenRes.status === 401) {
        router.replace('/login')
        return
      }
      if (tokenRes.status === 404) {
        setPhase('ended')
        return
      }
      if (tokenRes.status === 402) {
        // The only 402 left in live is the ticket gate: this room
        // takes a coin ticket and the viewer does not hold one yet
        // (and is not a fan entering free). The gate sells it and
        // its success callback re-runs this boot, which re-mints
        // the token and walks the viewer in without a reload.
        const j = await tokenRes.json().catch(() => ({}))
        if (j.error === 'ticket_required' && (session.ticket_coins ?? 0) > 0) {
          setPhase('ticket')
          return
        }
        setPhase('ended')
        return
      }
      if (tokenRes.status === 403) {
        const j = await tokenRes.json().catch(() => ({}))
        if (j.error === 'age_required') {
          // Age assurance (Phase 4.2): the viewer has not
          // confirmed 18 or over server side yet. The sheet
          // collects the declaration and its success re-runs
          // this boot, so the room opens without a reload.
          setPhase('age')
          return
        }
        if (j.error === 'fans_only') {
          setPhase('fansonly')
          return
        }
        if (j.error === LIVE_COPY.banned) {
          setNoticeText(LIVE_COPY.banned)
          setPhase('notice')
          return
        }
        setPhase('ended')
        return
      }
      if (!tokenRes.ok) {
        setPhase('ended')
        return
      }
      const { token, url } = (await tokenRes.json()) as { token: string; url: string; room: string }

      // Consent standing (Phase 4.2): a member who has never
      // acknowledged the house rules gets the one-time consent
      // sheet over the room once it is live. Hosts included:
      // presenting is not an exemption. Best effort: a failed
      // read never blocks joining, the sheet simply waits for
      // the next entry.
      try {
        const aRes = await fetch('/api/live/age')
        if (aRes.ok) {
          const aj = (await aRes.json()) as { consented?: boolean }
          if (!cancelled && aj.consented === false) setConsentPending(true)
        }
      } catch {
        /* consent read is best effort */
      }

      // Chat history: the last 30 recorded messages, so a late
      // joiner lands in a conversation instead of an empty room.
      // Best effort: a history failure never blocks joining.
      try {
        const hRes = await fetch(`/api/live/chat/history?sessionId=${encodeURIComponent(id)}`)
        if (hRes.ok) {
          const hj = (await hRes.json()) as {
            messages?: { id: string; uid: string; name?: string; body?: string; level?: number; tier?: number; mod?: boolean }[]
          }
          if (!cancelled && Array.isArray(hj.messages)) {
            const seeded: ChatMsg[] = hj.messages.map((m) => ({
              id: m.id,
              name: m.name ?? 'Guest',
              body: String(m.body ?? '').slice(0, 200),
              mine: m.uid === user.id,
              senderId: m.uid,
              level: typeof m.level === 'number' ? m.level : undefined,
              vipTier: typeof m.tier === 'number' ? m.tier : undefined,
              mod: m.mod === true ? true : undefined,
            }))
            setMessages((prev) => {
              const seen = new Set(prev.map((p) => p.id))
              return [...seeded.filter((s) => !seen.has(s.id)), ...prev].slice(-CHAT_MAX)
            })
          }
        }
      } catch {
        /* history is best effort */
      }

      // 3. Connect to the LiveKit room.
      const room = new Room({ adaptiveStream: true, dynacast: true })
      roomRef.current = room
      wireRoomEvents(room)

      try {
        await room.connect(url, token)
      } catch {
        if (!cancelled) setPhase('ended')
        return
      }
      if (cancelled) {
        room.disconnect()
        return
      }

      // Attach any already-published tracks (host stage, co-host tiles).
      sweepRemoteTracks(room)
      setViewerCount(countRealIdentities(room.remoteParticipants.keys()) + 1)
      void syncAudience(room)
      // Initial away state: the stream row is live but the host may
      // not be in the room (app closed, connection dropped). The
      // host herself never sees an away state for her own room.
      if (!amHost) {
        const hostP = room.remoteParticipants.get(session.provider_id)
        if (!hostP) setHostAway('away')
        else {
          const vids = [...hostP.videoTrackPublications.values()]
          if (vids.length === 0 || vids.every((v) => !v.track || v.isMuted)) setHostAway('camoff')
        }
      }
      // Presenting: publish the tracks the studio handed off, or
      // leave the pinned Turn on camera button to ask in its tap.
      if (amHost) {
        await publishHostTracks(room, id)
        if (cancelled) {
          room.disconnect()
          return
        }
      }
      watchingNowRef.current = true
      setPhase('live')
      // Sound: a remembered unlock or a gesture already made on
      // the stage starts audio right away; the pill covers any
      // refusal the browser still makes.
      if (soundRemembered() || stageGestureSeen()) {
        void unlockAudio(room)
      }

      // 4. Gift catalog + coin balance (independent of the room).
      // The full catalog loads (retired gifts included) so realtime
      // events for historical gifts still resolve; the panel and the
      // gift bar only ever see active rows.
      const [{ data: gifts }, { data: bal }] = await Promise.all([
        supabase
          .from('gift_catalog')
          .select('id, name, emoji, coin_cost, tier, anim_tier, is_active, available_from, available_until')
          .order('sort_order', { ascending: true }),
        supabase.from('coin_balances').select('balance').eq('user_id', user.id).maybeSingle(),
      ])
      if (!cancelled) {
        fullCatalogRef.current = (gifts ?? []) as GiftItem[]
        // Catalogue windows (Phase 3, item 3.8): the panel only
        // shows gifts inside their window; a gift with a window
        // set carries the Limited mark. The full list stays in
        // the ref so events for out-of-window gifts still resolve.
        const nowMs = Date.now()
        setCatalog(
          ((gifts ?? []) as GiftItem[])
            .filter((g) => g.is_active !== false)
            .filter((g) => {
              const from = g.available_from ? new Date(g.available_from).getTime() : null
              const until = g.available_until ? new Date(g.available_until).getTime() : null
              return (from === null || from <= nowMs) && (until === null || until > nowMs)
            })
            .map((g) => ({
              ...g,
              limited: Boolean(g.available_from || g.available_until),
            }))
        )
        setBalance(bal?.balance ?? 0)
      }

      // 5. Gift events arrive as server-sent data packets on the
      // LiveKit channel (topic 'gift', handled in handleDataPacket):
      // the money moves inside send_live_gift and the route
      // broadcasts after it commits, so there is no per-viewer
      // gift_transactions subscription or profile lookup any more.
      if (cancelled) {
        room.disconnect()
        return
      }

      // 6. Realtime chat deletions + live session settings (pin, slow
      // mode). Deletions are recorded server-side by /api/live/moderate
      // because data packets cannot be recalled.
      const delChannel = supabase
        .channel(`chat-depth-${id}`)
        .on(
          'postgres_changes',
          { event: 'INSERT', schema: 'public', table: 'live_chat_deletions', filter: `session_id=eq.${id}` },
          (payload) => {
            const mid = (payload.new as { message_id?: string }).message_id
            if (!mid) return
            const next = new Set(deletedRef.current)
            next.add(mid)
            deletedRef.current = next
            setDeletedIds(next)
          }
        )
        .on(
          'postgres_changes',
          { event: 'UPDATE', schema: 'public', table: 'live_sessions', filter: `id=eq.${id}` },
          (payload) => {
            const row = payload.new as {
              pinned_text?: string | null
              pinned_message?: { id: string; name: string; text: string } | null
              slow_mode_seconds?: number
              blocked_words?: string[]
              guest_policy?: string
              safety_hold?: boolean
            }
            if ('pinned_text' in row) setPinnedText(row.pinned_text ?? null)
            if ('pinned_message' in row) setPinnedMessage(row.pinned_message ?? null)
            if (typeof row.slow_mode_seconds === 'number') setSlowSel(row.slow_mode_seconds)
            if (Array.isArray(row.blocked_words)) setBlockedDraft(row.blocked_words.join(', '))
            if (
              row.guest_policy === 'off' ||
              row.guest_policy === 'audio' ||
              row.guest_policy === 'video'
            ) {
              setGuestPolicy(row.guest_policy)
            }
            // The hold and its lifting both land on the session
            // row, so this update is the cover's safety net when
            // a system packet was missed.
            if (typeof row.safety_hold === 'boolean') setSafetyHold(row.safety_hold)
          }
        )
        .subscribe()

      return () => {
        supabase.removeChannel(delChannel)
      }
    }

    let cleanupRealtime: (() => void) | undefined
    boot().then((c) => {
      cleanupRealtime = c
    })

    return () => {
      cancelled = true
      leavingRef.current = true
      reconnectLoopRef.current?.stop()
      cleanupRealtime?.()
      roomRef.current?.disconnect()
      roomRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, bootNonce])

  // Fan club members of this host, fetched once when the host is
  // known. Chat sender identity is the LiveKit participant identity,
  // which is the user id (see handleDataPacket and sendChat).
  useEffect(() => {
    if (!hostId) return
    let live = true
    ;(async () => {
      try {
        const res = await fetch(
          `/api/subscriptions/subscribers?provider_id=${encodeURIComponent(hostId)}`
        )
        if (!res.ok) return
        const j = await res.json()
        if (live && Array.isArray(j.subscriberIds)) {
          setFanIds(new Set(j.subscriberIds as string[]))
        }
        if (live && j.fanLevels && typeof j.fanLevels === 'object') {
          fanLevelsRef.current = j.fanLevels as Record<string, number>
          setFanLevels(j.fanLevels as Record<string, number>)
        }
      } catch {
        /* badges are best effort */
      }
    })()
    return () => {
      live = false
    }
  }, [hostId])

  // Club emotes and badge colour for this room's club (Phase 3),
  // fetched with the same host-known trigger. Approved emotes
  // only ever come back for chat; the viewer's own standing
  // decides whether the images render or the locked chips show.
  useEffect(() => {
    if (!hostId) return
    let live = true
    ;(async () => {
      try {
        const res = await fetch(
          `/api/clubs/emotes?hostId=${encodeURIComponent(hostId)}`
        )
        if (!res.ok) return
        const j = await res.json()
        if (!live) return
        if (Array.isArray(j.emotes)) setClubEmotes(j.emotes as ClubEmote[])
        setClubBadgeColor((j.club?.badgeColor as string | null) ?? null)
        setCanUseEmotes(Boolean(j.viewer?.canUse))
      } catch {
        /* emotes are best effort */
      }
    })()
    return () => {
      live = false
    }
  }, [hostId])

  /* -------------------------------- actions -------------------------------- */

  const [chatBlocked, setChatBlocked] = useState('')
  const showChatError = useCallback((msg: string) => {
    setChatBlocked(msg)
    window.setTimeout(() => setChatBlocked(''), 5000)
  }, [])

  /* ------------------------- guests (Phase 3 wave 2) ---------------------- */

  // One POST to the guests route; throws with the route's own
  // sentence so callers can show it as-is.
  const guestPost = useCallback(
    async (payload: Record<string, unknown>) => {
      const res = await fetch('/api/live/guests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: id, ...payload }),
      })
      const j = (await res.json().catch(() => ({}))) as {
        error?: string
        request?: GuestEntry
        policy?: GuestPolicy
      }
      if (!res.ok) throw new Error(j.error || 'Guest action failed')
      return j
    },
    [id]
  )

  // Refresh the guest picture from the route: the policy, my own
  // standing, and (for the host and moderators with the guests
  // perm) the pending and accepted lists. Also the restore path:
  // after a reload my accepted row still stands server-side, so
  // ask the route to re-grant publishing on this new connection.
  const loadGuests = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/live/guests?sessionId=${encodeURIComponent(id)}`
      )
      if (!res.ok) return
      const j = (await res.json()) as {
        policy?: string
        mine?: GuestEntry | null
        pending?: GuestEntry[]
        accepted?: GuestEntry[]
      }
      if (j.policy === 'off' || j.policy === 'audio' || j.policy === 'video') {
        setGuestPolicy(j.policy)
      }
      if (j.mine !== undefined) {
        setMyGuestRequest(j.mine)
        if (j.mine && j.mine.source === 'invite' && j.mine.status === 'pending') {
          setInviteViaGuests(true)
          setCohostInvite('invited')
        }
        if (
          j.mine &&
          j.mine.status === 'accepted' &&
          !restoredGuestRef.current &&
          myRoleRef.current === 'viewer'
        ) {
          restoredGuestRef.current = true
          void guestPost({ action: 'restore' }).catch(() => {})
        }
      }
      if (Array.isArray(j.pending)) setGuestPending(j.pending)
      if (Array.isArray(j.accepted)) setGuestAccepted(j.accepted)
    } catch {
      /* guest state is best effort; packets keep it fresh */
    }
  }, [id, guestPost])
  loadGuestsRef.current = () => {
    void loadGuests()
  }

  useEffect(() => {
    if (phase === 'live') void loadGuests()
  }, [phase, loadGuests])

  useEffect(() => {
    if (panelOpen) void loadGuests()
  }, [panelOpen, loadGuests])

  // Guest packets (server-authored, topic 'guest'): keep the
  // policy, my standing, and the host's lists live without any
  // polling.
  const handleGuestPacket = useCallback(
    (p: {
      type?: string
      userId?: string
      policy?: string
      request?: GuestEntry | null
      muted?: boolean
    }) => {
      const me = myIdRef.current
      if (
        p.type === 'policy' &&
        (p.policy === 'off' || p.policy === 'audio' || p.policy === 'video')
      ) {
        setGuestPolicy(p.policy)
        return
      }
      if (p.type === 'request') {
        if (
          p.userId === me &&
          p.request &&
          p.request.source === 'invite' &&
          p.request.status === 'pending'
        ) {
          setInviteViaGuests(true)
          setCohostInvite('invited')
        }
        loadGuestsRef.current()
        return
      }
      if (p.type === 'accepted') {
        if (p.userId === me && p.request) setMyGuestRequest(p.request)
        loadGuestsRef.current()
        return
      }
      if (p.type === 'declined') {
        if (p.userId === me) {
          if (p.request) setMyGuestRequest(p.request)
          setCohostInvite(null)
          setInviteViaGuests(false)
          showChatError('The host did not accept your request to join.')
        }
        loadGuestsRef.current()
        return
      }
      if (p.type === 'removed') {
        if (p.userId === me) {
          setMyGuestRequest(null)
          setAmGuest(false)
        }
        if (p.userId) {
          const gone = p.userId
          setMutedGuestIds((prev) => {
            if (!prev.has(gone)) return prev
            const next = new Set(prev)
            next.delete(gone)
            return next
          })
        }
        loadGuestsRef.current()
        return
      }
      if (p.type === 'muted' && p.userId) {
        const target = p.userId
        setMutedGuestIds((prev) => {
          const next = new Set(prev)
          if (p.muted) next.add(target)
          else next.delete(target)
          return next
        })
      }
    },
    [showChatError]
  )
  guestPacketRef.current = handleGuestPacket

  // The grant handler: LiveKit fires ParticipantPermissionsChanged
  // on my participant when the server flips my permissions. Match
  // my local tracks to the grant: publish the microphone (and the
  // camera when the grant includes it) on THIS connection, and
  // unpublish cleanly the moment the grant is revoked. Hosts and
  // old-flow co-hosts publish through their own paths and skip.
  const handleGuestGrant = useCallback(
    async (room: Room) => {
      if (myRoleRef.current !== 'viewer') return
      const lp = room.localParticipant
      const perms = lp.permissions as
        | { canPublish?: boolean; canPublishSources?: number[] }
        | undefined
      const sources = perms?.canPublishSources ?? []
      const canMic =
        !!perms?.canPublish &&
        (sources.length === 0 ||
          sources.includes(Track.sourceToProto(Track.Source.Microphone)))
      const canCam =
        !!perms?.canPublish &&
        (sources.length === 0 ||
          sources.includes(Track.sourceToProto(Track.Source.Camera)))
      if (!canCam && guestCamRef.current) {
        const t = guestCamRef.current
        guestCamRef.current = null
        try {
          await lp.unpublishTrack(t, true)
        } catch {
          /* already unpublished */
        }
      }
      if (!canMic && guestMicRef.current) {
        const t = guestMicRef.current
        guestMicRef.current = null
        setGuestMicMuted(false)
        try {
          await lp.unpublishTrack(t, true)
        } catch {
          /* already unpublished */
        }
      }
      if (!perms?.canPublish) {
        setAmGuest(false)
        syncStagePublishers(room)
        return
      }
      try {
        if (canMic && !guestMicRef.current) {
          const mic = await createLocalAudioTrack()
          guestMicRef.current = mic
          await lp.publishTrack(mic)
        }
        if (canCam && !guestCamRef.current) {
          const cam = await createLocalVideoTrack({ facingMode: 'user' })
          guestCamRef.current = cam
          await lp.publishTrack(cam, CAMERA_PUBLISH_OPTIONS)
        }
        setAmGuest(true)
      } catch {
        showChatError('Allow your microphone and camera to join as a guest.')
      }
      syncStagePublishers(room)
    },
    [showChatError, syncStagePublishers]
  )
  guestGrantRef.current = (room: Room) => {
    void handleGuestGrant(room)
  }

  // Leave the stage myself: unpublish locally at once, then tell
  // the route, which revokes the grant and ends my request row.
  const leaveGuest = useCallback(async () => {
    const room = roomRef.current
    if (room) {
      const lp = room.localParticipant
      if (guestCamRef.current) {
        const t = guestCamRef.current
        guestCamRef.current = null
        try {
          await lp.unpublishTrack(t, true)
        } catch {
          /* already unpublished */
        }
      }
      if (guestMicRef.current) {
        const t = guestMicRef.current
        guestMicRef.current = null
        try {
          await lp.unpublishTrack(t, true)
        } catch {
          /* already unpublished */
        }
      }
      syncStagePublishers(room)
    }
    setAmGuest(false)
    setGuestMicMuted(false)
    setMyGuestRequest(null)
    if (myIdRef.current) {
      try {
        await guestPost({ action: 'remove', userId: myIdRef.current })
      } catch {
        /* the local leave already landed; the row ends server-side too */
      }
    }
  }, [guestPost, syncStagePublishers])

  const toggleGuestMic = useCallback(async () => {
    const mic = guestMicRef.current
    if (!mic) return
    try {
      if (guestMicMuted) {
        await mic.unmute()
        setGuestMicMuted(false)
      } else {
        await mic.mute()
        setGuestMicMuted(true)
      }
    } catch {
      /* the stage state did not change */
    }
  }, [guestMicMuted])

  const requestGuest = useCallback(
    async (kind: 'audio' | 'video') => {
      if (guestBusy) return
      setGuestBusy(true)
      try {
        const j = await guestPost({ action: 'request', kind })
        if (j.request) setMyGuestRequest(j.request)
        setGuestSheetOpen(false)
      } catch (e) {
        showChatError(e instanceof Error ? e.message : 'Request failed.')
      } finally {
        setGuestBusy(false)
      }
    },
    [guestBusy, guestPost, showChatError]
  )

  // Host and moderator guest actions from the panel: run the
  // action, report through the panel message, refresh the lists.
  const guestAction = useCallback(
    async (payload: Record<string, unknown>, okMsg?: string) => {
      try {
        await guestPost(payload)
        if (okMsg) setPanelMsg(okMsg)
      } catch (e) {
        setPanelMsg(e instanceof Error ? e.message : 'Guest action failed')
      }
      void loadGuests()
    },
    [guestPost, loadGuests]
  )

  const setGuestPolicyAction = useCallback(
    async (next: GuestPolicy) => {
      setGuestPolicy(next)
      try {
        await guestPost({ action: 'set_policy', policy: next })
      } catch (e) {
        setPanelMsg(e instanceof Error ? e.message : 'Could not save guest setting')
        void loadGuests()
      }
    },
    [guestPost, loadGuests]
  )
  const sendChat = useCallback(async () => {
    const body = draft.trim()
    if (!body) return
    // Leak scan, first pass on the client: stream chat is public
    // to every viewer, so contact details are blocked here and
    // are never shared anywhere in the app.
    const scan = scanForLeaks(body)
    if (!scan.clean) {
      showChatError(`${leakWarning(scan.leaks)} Contact details are not allowed in live chat.`)
      return
    }
    // Server-authoritative send: POST /api/live/chat/send validates
    // (leak scan, blocked words, mute, chat mode, slow mode, rate
    // cap), records the message, and broadcasts it to the room
    // itself. The response carries the packet the room received,
    // so the sender renders exactly what everyone else sees. The
    // room also echoes the packet back to the sender, and
    // pushMessage dedupes by id, so it still lands exactly once.
    try {
      const res = await fetch('/api/live/chat/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: id, body: body.slice(0, 200) }),
      })
      const j = (await res.json().catch(() => ({}))) as {
        error?: string
        message?: { id: string; uid: string; name: string; body: string; level?: number; tier?: number; mod?: boolean }
      }
      if (!res.ok) {
        showChatError(j.error || 'Message could not be sent')
        return
      }
      setChatBlocked('')
      if (j.message) {
        pushMessage({
          id: j.message.id,
          name: j.message.name,
          body: j.message.body,
          mine: true,
          senderId: j.message.uid,
          level: typeof j.message.level === 'number' ? j.message.level : undefined,
          vipTier: typeof j.message.tier === 'number' ? j.message.tier : undefined,
          mod: j.message.mod === true ? true : undefined,
        })
      }
      setDraft('')
    } catch {
      showChatError('Message could not be sent. Check your connection and try again.')
    }
  }, [draft, id, pushMessage, showChatError])

  /* ------------------------- live depth actions -------------------------- */

  const callModerate = useCallback(
    async (payload: Record<string, unknown>) => {
      const res = await fetch('/api/live/moderate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: id, ...payload }),
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(j.error || 'Action failed')
      return j
    },
    [id]
  )

  // The host's moderator list for the controls panel: names and
  // permission sets from live_moderators, refreshed whenever the
  // panel opens and after an appoint or remove lands.
  const loadPanelMods = useCallback(async () => {
    if (!hostId) return
    const supabase = createClient()
    const { data: rows } = await supabase
      .from('live_moderators')
      .select('user_id, perms')
      .eq('host_id', hostId)
      .order('created_at', { ascending: true })
    const list = (rows ?? []) as { user_id: string; perms?: unknown }[]
    if (list.length === 0) {
      setPanelMods([])
      return
    }
    const { data: profs } = await supabase
      .from('profiles')
      .select('id, display_name, full_name, username')
      .in('id', list.map((r) => r.user_id))
    const nameById = new Map<string, string>(
      (
        (profs ?? []) as {
          id: string
          display_name: string | null
          full_name: string | null
          username: string | null
        }[]
      ).map((p) => [
        p.id,
        p.display_name || p.full_name || (p.username ? `@${p.username}` : 'Moderator'),
      ])
    )
    setPanelMods(
      list.map((r) => ({
        userId: r.user_id,
        name: nameById.get(r.user_id) ?? 'Moderator',
        perms: normalizeModPerms(r.perms),
      }))
    )
  }, [hostId])

  useEffect(() => {
    if (panelOpen && myId && hostId && myId === hostId) {
      void loadPanelMods()
    }
  }, [panelOpen, myId, hostId, loadPanelMods])

  // One permission toggle for one moderator: optimistic, and the
  // moderate route is the authority, so a refusal puts the
  // switch back and says why.
  const toggleModPerm = useCallback(
    async (mod: { userId: string; perms: ModPerms }, key: ModPerm) => {
      const next: ModPerms = { ...mod.perms, [key]: !mod.perms[key] }
      setPanelMods((prev) =>
        prev.map((m) => (m.userId === mod.userId ? { ...m, perms: next } : m))
      )
      try {
        await callModerate({
          action: 'set_mod_perms',
          targetUserId: mod.userId,
          perms: next,
        })
        setPanelMsg('Moderator permissions saved.')
      } catch (e) {
        setPanelMods((prev) =>
          prev.map((m) =>
            m.userId === mod.userId ? { ...m, perms: mod.perms } : m
          )
        )
        setPanelMsg(e instanceof Error ? e.message : 'Could not save permissions')
      }
    },
    [callModerate]
  )

  // Open the stream controls panel, optionally at one named
  // section: the host dock's Guests, Match and Mods doors land
  // on their section instead of the top of the panel.
  const openPanelAt = useCallback((sectionId: string | null) => {
    setPanelFocus(sectionId)
    setPanelOpen(true)
  }, [])

  useEffect(() => {
    if (!panelOpen || !panelFocus) return
    const t = window.setTimeout(() => {
      document.getElementById(panelFocus)?.scrollIntoView({ block: 'start' })
      setPanelFocus(null)
    }, 80)
    return () => window.clearTimeout(t)
  }, [panelOpen, panelFocus])

  // Host goal actions (panel goal section): create through the
  // goal route (it scans the reward line and enforces one
  // active goal), cancel the same way. The route announces the
  // change to the room; the local state updates here too so the
  // host's own bar reacts without waiting for her own packet.
  const submitGoal = useCallback(async () => {
    if (goalBusy) return
    setGoalBusy(true)
    try {
      const res = await fetch('/api/live/goal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: id,
          giftId: goalMode === 'gift' ? goalGiftId || catalog[0]?.id || null : null,
          targetQty: goalMode === 'gift' ? Number(goalQty) : null,
          targetCoins: goalMode === 'coins' ? Number(goalCoins) : null,
          rewardText: goalReward.trim() || null,
        }),
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(j.error || 'Could not set the goal')
      setGoal(j.goal as LiveGoal)
      setGoalReward('')
      setPanelMsg('Goal set. It shows under your name for everyone in the live.')
    } catch (e) {
      setPanelMsg(e instanceof Error ? e.message : 'Could not set the goal')
    } finally {
      setGoalBusy(false)
    }
  }, [goalBusy, id, goalMode, goalGiftId, goalQty, goalCoins, goalReward, catalog])

  const cancelGoal = useCallback(async () => {
    if (goalBusy) return
    setGoalBusy(true)
    try {
      const res = await fetch(
        `/api/live/goal?sessionId=${encodeURIComponent(id)}`,
        { method: 'DELETE' }
      )
      const j = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(j.error || 'Could not cancel the goal')
      setGoal(null)
      setPanelMsg('Goal cancelled.')
    } catch (e) {
      setPanelMsg(e instanceof Error ? e.message : 'Could not cancel the goal')
    } finally {
      setGoalBusy(false)
    }
  }, [goalBusy, id])

  const applyChatMode = useCallback(
    async (mode: ChatMode) => {
      setChatMode(mode)
      try {
        await callModerate({ action: 'set_chat_mode', chatMode: mode })
        setPanelMsg(
          mode === 'off'
            ? 'Chat is off. Only you and your moderators can comment.'
            : 'Chat settings saved.'
        )
      } catch (e) {
        setPanelMsg(e instanceof Error ? e.message : 'Could not save chat settings')
      }
    },
    [callModerate]
  )

  /* --------------------- moderation sheet actions --------------------- */

  // Hide a sender everywhere on this screen at once: their
  // messages leave the feed and their id joins the blocked set
  // the packet handler already honours.
  const hideSenderLocally = useCallback((senderId: string) => {
    const set = new Set(blockedRef.current)
    set.add(senderId)
    blockedRef.current = set
    setBlockedIds(set)
    setMessages((prev) => prev.filter((x) => x.senderId !== senderId))
  }, [])

  const handleModDelete = useCallback(async () => {
    if (!modTarget) return
    // Deletion is recorded server-side; subscribed clients hide
    // this message id. Hide locally right away too.
    try {
      await callModerate({ action: 'delete_message', messageId: modTarget.id })
    } catch {
      /* local hide still applies */
    }
    const next = new Set(deletedRef.current)
    next.add(modTarget.id)
    deletedRef.current = next
    setDeletedIds(next)
    setModTarget(null)
  }, [callModerate, modTarget])

  const handleModMute = useCallback(async () => {
    const senderId = modTarget?.senderId
    if (!senderId) return
    try {
      await callModerate({ action: 'mute_viewer', targetUserId: senderId })
    } catch {
      /* fall through to the local hide */
    }
    hideSenderLocally(senderId)
    setModTarget(null)
  }, [callModerate, modTarget, hideSenderLocally])

  const handleModKick = useCallback(async () => {
    const senderId = modTarget?.senderId
    if (!senderId) return
    try {
      await callModerate({ action: 'kick', targetUserId: senderId })
    } catch {
      /* fall through to the local hide */
    }
    hideSenderLocally(senderId)
    setModTarget(null)
  }, [callModerate, modTarget, hideSenderLocally])

  const handleModBlock = useCallback(async () => {
    const senderId = modTarget?.senderId
    if (!senderId) return
    const supabase = createClient()
    await supabase.from('stream_moderation').insert({
      session_id: id,
      user_id: senderId,
      action: 'block',
    })
    hideSenderLocally(senderId)
    setModTarget(null)
  }, [id, modTarget, hideSenderLocally])

  const handleModBanAll = useCallback(async () => {
    const senderId = modTarget?.senderId
    if (!senderId) return
    try {
      await callModerate({ action: 'ban_all', targetUserId: senderId })
    } catch {
      /* fall through to the local hide */
    }
    hideSenderLocally(senderId)
    setModTarget(null)
  }, [callModerate, modTarget, hideSenderLocally])

  const handleModToggleModerator = useCallback(async () => {
    const senderId = modTarget?.senderId
    if (!senderId) return
    try {
      await callModerate({
        action: modTargetIsMod ? 'remove_mod' : 'appoint_mod',
        targetUserId: senderId,
      })
      setModTargetIsMod((v) => !v)
    } catch {
      /* the sheet closes either way; the panel reports errors */
    }
    setModTarget(null)
  }, [callModerate, modTarget, modTargetIsMod])

  // Pin this comment (Phase 2, item 2.3): the route reads the
  // line back from the chat log by id, so the pin always carries
  // the words that were actually sent. The session row update
  // rides realtime back to every screen, this one included.
  const handleModPinComment = useCallback(async () => {
    if (!modTarget) return
    try {
      await callModerate({ action: 'pin_message', messageId: modTarget.id })
    } catch {
      /* the sheet closes either way */
    }
    setModTarget(null)
  }, [callModerate, modTarget])

  const handleUnpinComment = useCallback(async () => {
    try {
      await callModerate({ action: 'unpin_message' })
      setPinnedMessage(null)
    } catch {
      /* realtime will settle it */
    }
  }, [callModerate])

  // The sheet's moderator toggle label needs the target's real
  // status, read fresh each time the sheet opens on someone.
  useEffect(() => {
    setModTargetIsMod(false)
    const senderId = modTarget?.senderId
    const amHost = !!myId && !!hostId && myId === hostId
    if (!senderId || !amHost) return
    let live = true
    ;(async () => {
      const { data } = await supabase
        .from('live_moderators')
        .select('id')
        .eq('host_id', hostId)
        .eq('user_id', senderId)
        .maybeSingle()
      if (live) setModTargetIsMod(!!data)
    })()
    return () => {
      live = false
    }
  }, [modTarget, myId, hostId, id, supabase])

  /* --------------------------- host presenting --------------------------- */

  /* --------------------------- soft glow --------------------------- */

  // Stop the canvas pipeline and drop its track object. This
  // never touches publications: callers unpublish first where a
  // room is involved, or the room is already gone (reconnect,
  // end), in which case the publication died with it.
  const teardownGlowPipeline = useCallback(() => {
    if (glowRafRef.current) cancelAnimationFrame(glowRafRef.current)
    glowRafRef.current = 0
    if (glowProcessorRef.current) {
      try {
        glowProcessorRef.current.dispose()
      } catch {
        /* already disposed */
      }
      glowProcessorRef.current = null
    }
    const processed = glowTrackRef.current
    if (processed) {
      try {
        processed.stop()
      } catch {
        /* already stopped */
      }
      glowTrackRef.current = null
    }
    const video = glowVideoRef.current
    if (video) {
      video.pause()
      video.srcObject = null
      glowVideoRef.current = null
    }
    glowCanvasRef.current = null
  }, [])

  const disableGlow = useCallback(async () => {
    const room = roomRef.current
    const raw = hostCamRef.current
    const processed = glowTrackRef.current
    teardownGlowPipeline()
    setGlowOn(false)
    if (room && processed) {
      try {
        await room.localParticipant.unpublishTrack(processed)
      } catch {
        /* not published on this room */
      }
    }
    if (room && raw && raw.mediaStreamTrack.readyState === 'live') {
      try {
        await room.localParticipant.publishTrack(raw, CAMERA_PUBLISH_OPTIONS)
      } catch {
        /* already published */
      }
      if (videoRef.current) raw.attach(videoRef.current)
    }
  }, [teardownGlowPipeline])

  const enableGlow = useCallback(async () => {
    const room = roomRef.current
    const raw = hostCamRef.current
    if (!room || room.state !== 'connected' || !raw || raw.mediaStreamTrack.readyState !== 'live') {
      showChatError('Soft glow is not available on this phone')
      return
    }
    try {
      const settings = raw.mediaStreamTrack.getSettings()
      const width = settings.width ?? 640
      const height = settings.height ?? 480
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      if (typeof canvas.captureStream !== 'function') {
        throw new Error('canvas capture unavailable')
      }
      // The WebGL shader pass (lib/live/glowShader): brightness,
      // contrast, warmth, and the softening mix. No WebGL, no
      // glow: the control is already hidden on such phones, and
      // this throw lands in the same plain fallback below.
      const processor = createGlowProcessor(canvas)
      if (!processor) throw new Error('webgl unavailable')
      processor.setSoften(glowSoftenRef.current)
      glowProcessorRef.current = processor
      const video = document.createElement('video')
      video.muted = true
      video.playsInline = true
      video.srcObject = new MediaStream([raw.mediaStreamTrack])
      await video.play()
      // Draw at the publish rate (about 30 frames a second):
      // faster draws only burn battery on frames nobody sees.
      let lastDraw = 0
      const draw = (now: number) => {
        if (now - lastDraw >= 33) {
          lastDraw = now
          processor.setSoften(glowSoftenRef.current)
          processor.draw(video)
        }
        glowRafRef.current = requestAnimationFrame(draw)
      }
      glowRafRef.current = requestAnimationFrame(draw)
      const stream = canvas.captureStream(30)
      const canvasTrack = stream.getVideoTracks()[0]
      if (!canvasTrack) throw new Error('no canvas track')
      const processed = new LocalVideoTrack(canvasTrack)
      // The canvas track is the camera for every rule that cares:
      // stamp the source before publishing, like the handoff
      // tracks in publishHostTracks.
      processed.source = Track.Source.Camera
      glowCanvasRef.current = canvas
      glowVideoRef.current = video
      glowTrackRef.current = processed
      await room.localParticipant.unpublishTrack(raw)
      await room.localParticipant.publishTrack(processed, CAMERA_PUBLISH_OPTIONS)
      if (videoRef.current) processed.attach(videoRef.current)
      setGlowOn(true)
    } catch {
      teardownGlowPipeline()
      setGlowOn(false)
      // Whatever went wrong, viewers keep the plain camera.
      if (room.state === 'connected' && raw.mediaStreamTrack.readyState === 'live') {
        try {
          await room.localParticipant.publishTrack(raw, CAMERA_PUBLISH_OPTIONS)
        } catch {
          /* already published */
        }
        if (videoRef.current) raw.attach(videoRef.current)
      }
      showChatError('Soft glow is not available on this phone')
    }
  }, [showChatError, teardownGlowPipeline])

  const toggleGlow = useCallback(() => {
    if (glowOn) void disableGlow()
    else void enableGlow()
  }, [glowOn, disableGlow, enableGlow])

  // No handoff from the studio (the preview never ran): the
  // camera and microphone are created inside this tap, which is
  // what iOS Safari requires, and published straight away. A
  // blocked microphone presents silent, with the notice, instead
  // of not presenting at all.
  const hostTurnOnCamera = useCallback(async () => {
    const room = roomRef.current
    if (!room || room.state !== 'connected' || hostCamBusy) return
    setHostCamBusy(true)
    try {
      // A stale glow publication from a camera that died comes
      // down first; the fresh camera starts plain.
      if (glowTrackRef.current) {
        try {
          await room.localParticipant.unpublishTrack(glowTrackRef.current)
        } catch {
          /* not published on this room */
        }
        teardownGlowPipeline()
        setGlowOn(false)
      }
      const cam = await createLocalVideoTrack({ facingMode: 'user' })
      let mic: LocalAudioTrack | null = null
      try {
        mic = await createLocalAudioTrack()
      } catch {
        mic = null
      }
      await room.localParticipant.publishTrack(cam, CAMERA_PUBLISH_OPTIONS)
      if (mic) await room.localParticipant.publishTrack(mic)
      hostCamRef.current = cam
      hostMicRef.current = mic
      hostFacingRef.current = 'user'
      if (videoRef.current) cam.attach(videoRef.current)
      setNeedsCamera(false)
      setHostMicBlocked(!mic)
      setHostMuted(false)
      void fetch('/api/live/away', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: id, action: 'clear' }),
      }).catch(() => {})
    } catch {
      showChatError('Your camera could not start. Allow camera access for this site, then try again.')
    } finally {
      setHostCamBusy(false)
    }
  }, [hostCamBusy, id, showChatError, teardownGlowPipeline])

  const hostToggleMute = useCallback(async () => {
    const mic = hostMicRef.current
    if (!mic) return
    const next = !hostMuted
    try {
      if (next) await mic.mute()
      else await mic.unmute()
      setHostMuted(next)
    } catch {
      /* the button keeps the state the track actually has */
    }
  }, [hostMuted])

  // Went live without a microphone (it was blocked at start). One
  // tap asks again: if the blocker cleared (call ended, permission
  // fixed), the mic publishes into the running stream.
  const hostRetryMic = useCallback(async () => {
    const room = roomRef.current
    if (!room || room.state !== 'connected') return
    try {
      const mic = await createLocalAudioTrack()
      await room.localParticipant.publishTrack(mic)
      hostMicRef.current = mic
      setHostMicBlocked(false)
      setHostMuted(false)
    } catch {
      /* still blocked; the notice stays up */
    }
  }, [])

  const hostFlipCamera = useCallback(async () => {
    // Simplest reliable flip: restart the video track with the other facing mode.
    const room = roomRef.current
    const current = hostCamRef.current
    if (!room || !current) return
    // Glow does not survive a flip: the processed publication
    // comes down and the new camera starts plain. Rebinding the
    // canvas mid-flip risks publishing a frozen frame; a clean
    // off is the honest behaviour, and she can tap Glow again.
    if (glowTrackRef.current) {
      const processed = glowTrackRef.current
      teardownGlowPipeline()
      setGlowOn(false)
      try {
        await room.localParticipant.unpublishTrack(processed)
      } catch {
        /* not published on this room */
      }
    }
    const next = hostFacingRef.current === 'user' ? 'environment' : 'user'
    try {
      const fresh = await createLocalVideoTrack({ facingMode: next })
      await room.localParticipant.unpublishTrack(current)
      await room.localParticipant.publishTrack(fresh, CAMERA_PUBLISH_OPTIONS)
      current.stop()
      hostCamRef.current = fresh
      hostFacingRef.current = next
      if (videoRef.current) fresh.attach(videoRef.current)
    } catch {
      /* keep the current camera */
    }
  }, [])

  // End: POST /api/live/end flips the session row, sends the room
  // an ended packet, and deletes the LiveKit room (viewers land on
  // the ended screen from the ROOM_DELETED disconnect). One retry,
  // as before: an unchecked end used to leave ended streams
  // showing LIVE. Then the local room drops, the tracks stop, and
  // she lands on the ended summary.
  const hostEndStream = useCallback(async () => {
    if (endingStream) return
    setEndingStream(true)
    leavingRef.current = true
    reconnectLoopRef.current?.stop()
    const endOnServer = async () => {
      const res = await fetch('/api/live/end', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: id }),
      })
      if (!res.ok) throw new Error('end failed')
    }
    try {
      await endOnServer()
    } catch {
      await new Promise((r) => setTimeout(r, 1000))
      await endOnServer().catch(() => {
        /* retried above; leaving the room must never trap the host */
      })
    }
    teardownGlowPipeline()
    roomRef.current?.disconnect()
    roomRef.current = null
    hostCamRef.current?.stop()
    hostMicRef.current?.stop()
    router.push(`/models/live/ended?id=${id}`)
  }, [endingStream, id, router, teardownGlowPipeline])

  // One POST to the match route; throws with the route's own
  // sentence so callers can show it as-is.
  const matchPost = useCallback(
    async (payload: Record<string, unknown>) => {
      const res = await fetch('/api/live/match', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const j = (await res.json().catch(() => ({}))) as {
        error?: string
        match?: LiveMatchState | null
        sessionId?: string
      }
      if (!res.ok) throw new Error(j.error || 'Match action failed')
      return j
    },
    []
  )

  // Refresh the room's match from the route. Runs once the room
  // is live; packets and the MatchBar's safety read call it
  // again. The GET also finalizes a match whose clock ran out.
  const loadMatch = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/live/match?sessionId=${encodeURIComponent(id)}`
      )
      if (!res.ok) return
      const j = (await res.json()) as { match?: LiveMatchState | null }
      setMatch(j.match ?? null)
    } catch {
      /* match display is best effort; packets keep it fresh */
    }
  }, [id])
  loadMatchRef.current = () => {
    void loadMatch()
  }

  useEffect(() => {
    if (phase === 'live') void loadMatch()
  }, [phase, loadMatch])

  // Match packets (server-authored, topic 'match'): invites are
  // heard in the invitee's own room, everything else lands in
  // the inviter's room and simply asks for the fresh state.
  const handleMatchPacket = useCallback(
    (p: {
      type?: string
      matchId?: string
      fromName?: string
      durationMinutes?: number
      sessionId?: string
      hostName?: string
      message?: string
    }) => {
      if (p.type === 'invite') {
        // Only the host of THIS room can be the invitee: the
        // packet was published to her own room by name.
        if (p.matchId && myIdRef.current && myIdRef.current === hostIdRef.current) {
          setMatchInvite({
            matchId: p.matchId,
            fromName: p.fromName ?? 'A Companion',
            durationMinutes: p.durationMinutes ?? 5,
            sessionId: p.sessionId ?? '',
          })
        }
        return
      }
      if (p.type === 'redirect') {
        if (p.sessionId) {
          setMatchRedirect({
            sessionId: p.sessionId,
            hostName: p.hostName ?? 'Companion',
          })
        }
        return
      }
      if (p.type === 'declined') {
        setMatch(null)
        if (p.message) {
          setMatchNotice(p.message)
          window.setTimeout(() => setMatchNotice(''), 8000)
        }
        return
      }
      // invited, started, ended: reload the stored state.
      loadMatchRef.current()
    },
    []
  )
  matchPacketRef.current = handleMatchPacket

  // Answer an incoming invite. Accepting ends my own live (the
  // route does the teardown) and moves me to the inviter's
  // room, where the guests restore path puts me on stage; when
  // I was already watching that room, I simply stay and the
  // same restore runs here.
  const acceptMatch = useCallback(
    async (invite: { matchId: string; sessionId: string }) => {
      if (matchBusy) return
      setMatchBusy(true)
      try {
        const j = await matchPost({ action: 'accept', matchId: invite.matchId })
        setMatchInvite(null)
        setMatchInviteDismissed(invite.matchId)
        const target = j.sessionId ?? invite.sessionId
        if (target && target !== id) {
          router.push(`/live/${target}`)
        } else {
          void loadMatch()
          // Force the guests restore below to re-grant: this
          // mount may already have restored an older (audio)
          // guest row, and the match needs the video grant.
          restoredGuestRef.current = false
          loadGuestsRef.current()
        }
      } catch (e) {
        showChatError(e instanceof Error ? e.message : 'Could not accept the match.')
      } finally {
        setMatchBusy(false)
      }
    },
    [id, matchBusy, matchPost, loadMatch, router, showChatError]
  )

  const declineMatch = useCallback(
    async (invite: { matchId: string }) => {
      if (matchBusy) return
      setMatchBusy(true)
      try {
        await matchPost({ action: 'decline', matchId: invite.matchId })
      } catch {
        /* the invite closes either way */
      } finally {
        setMatchBusy(false)
      }
      setMatchInvite(null)
      setMatchInviteDismissed(invite.matchId)
      setMatch((cur) => (cur && cur.id === invite.matchId ? null : cur))
    },
    [matchBusy, matchPost]
  )

  const leaveMatch = useCallback(async () => {
    const cur = matchRef.current
    if (!cur || cur.status !== 'active' || matchBusy) return
    setMatchBusy(true)
    try {
      const j = await matchPost({ action: 'leave', matchId: cur.id })
      if (j.match) setMatch(j.match)
      else void loadMatch()
    } catch (e) {
      showChatError(e instanceof Error ? e.message : 'Could not leave the match.')
    } finally {
      setMatchBusy(false)
    }
  }, [matchBusy, matchPost, loadMatch, showChatError])

  // Load the invitable Companions (live now, verified, not in a
  // match) when the host opens the control panel.
  useEffect(() => {
    if (!panelOpen || !myId || myId !== hostId) return
    let live = true
    ;(async () => {
      try {
        const res = await fetch('/api/live/match?live=1')
        if (!res.ok) return
        const j = (await res.json()) as {
          companions?: {
            userId: string
            sessionId: string
            name: string
            avatar: string | null
            title: string
          }[]
        }
        if (live && Array.isArray(j.companions)) setMatchOptions(j.companions)
      } catch {
        /* the panel simply lists nobody */
      }
    })()
    return () => {
      live = false
    }
  }, [panelOpen, myId, hostId])

  // Co-host accept, two roads. An invite that arrived through
  // the guests system is answered on the guests route: the server
  // grants publishing on THIS connection, and the permission
  // handler publishes my camera and mic with no reconnect. An
  // older invite (live_cohosts only) keeps its original road:
  // respond, then reconnect with a publisher token.
  const acceptCohost = useCallback(async () => {
    if (cohostBusy) return
    const guestInvite =
      inviteViaGuests ||
      (myGuestRequest?.source === 'invite' && myGuestRequest?.status === 'pending')
    if (guestInvite) {
      setCohostBusy(true)
      try {
        await guestPost({ action: 'respond', accept: true })
        setCohostInvite('accepted')
      } catch (e) {
        showChatError(
          e instanceof Error ? e.message : 'Could not join as a co-host.'
        )
      } finally {
        setCohostBusy(false)
      }
      return
    }
    setCohostBusy(true)
    try {
      const res = await fetch('/api/live/cohost', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'respond', sessionId: id, accept: true }),
      })
      if (!res.ok) throw new Error('respond failed')
      setCohostInvite('accepted')

      const tokRes = await fetch('/api/live/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: id, role: 'publisher' }),
      })
      if (!tokRes.ok) throw new Error('token failed')
      const { token, url } = (await tokRes.json()) as { token: string; url: string }

      // The swap is deliberate: the viewer room's disconnect must
      // not read as a drop worth retrying, and the retry loop
      // never re-mints for a co-host connection.
      myRoleRef.current = 'cohost'
      leavingRef.current = true
      roomRef.current?.disconnect()

      const room = new Room({ adaptiveStream: true, dynacast: true })
      roomRef.current = room
      wireRoomEvents(room)
      await room.connect(url, token)
      leavingRef.current = false
      sweepRemoteTracks(room)
      setViewerCount(countRealIdentities(room.remoteParticipants.keys()) + 1)

      const cam = await createLocalVideoTrack({ facingMode: 'user' })
      const mic = await createLocalAudioTrack()
      await room.localParticipant.publishTrack(cam, CAMERA_PUBLISH_OPTIONS)
      await room.localParticipant.publishTrack(mic)
      // My own camera joins the stage layout like every other
      // publisher; LocalTrackPublished resyncs the cells.
      syncStagePublishers(room)
    } catch {
      showChatError('Co-host connect failed. You are still watching as a viewer.')
    } finally {
      setCohostBusy(false)
    }
  }, [id, cohostBusy, inviteViaGuests, myGuestRequest, guestPost, showChatError, wireRoomEvents, sweepRemoteTracks, syncStagePublishers])

  const declineCohost = useCallback(async () => {
    const guestInvite =
      inviteViaGuests ||
      (myGuestRequest?.source === 'invite' && myGuestRequest?.status === 'pending')
    if (guestInvite) {
      try {
        await guestPost({ action: 'respond', accept: false })
      } catch {
        /* best effort */
      }
      setCohostInvite(null)
      setInviteViaGuests(false)
      setMyGuestRequest(null)
      return
    }
    try {
      await fetch('/api/live/cohost', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'respond', sessionId: id, accept: false }),
      })
    } catch {
      /* best effort */
    }
    setCohostInvite(null)
  }, [id, inviteViaGuests, myGuestRequest, guestPost])

  const handleVideoTap = useCallback(
    (e: React.MouseEvent<HTMLVideoElement>) => {
      const now = Date.now()
      if (now - lastTapRef.current < 320) {
        tapLike(6)
        // Burst a heart at the tap point itself (percentages of
        // the stage, so it lands in the same place on any screen).
        const rect = e.currentTarget.getBoundingClientRect()
        if (rect.width > 0 && rect.height > 0) {
          const burstId = ++burstIdRef.current
          const burst = {
            id: burstId,
            x: Math.min(94, Math.max(6, ((e.clientX - rect.left) / rect.width) * 100)),
            y: Math.min(90, Math.max(8, ((e.clientY - rect.top) / rect.height) * 100)),
            tilt: Math.round(Math.random() * 24 - 12),
          }
          setBursts((prev) => [...prev.slice(-5), burst])
          window.setTimeout(() => {
            setBursts((prev) => prev.filter((b) => b.id !== burstId))
          }, 1000)
        }
      }
      lastTapRef.current = now
    },
    [tapLike]
  )

  // Gift sends run strictly one at a time through a FIFO queue:
  // the panel's bursts can land while an earlier send is still in
  // flight, and none of them may be dropped (a dropped burst is a
  // tap the combo counter already claimed) or run in parallel.
  // Each send carries its own idempotency key, so the server
  // charges each exactly once.
  interface QueuedGiftSend {
    gift: GiftItem
    opts: GiftSendOptions
    resolve: (r: GiftSendResult) => void
  }
  const giftQueueRef = useRef<QueuedGiftSend[]>([])
  const giftDrainingRef = useRef(false)

  const performGiftSend = useCallback(
    async (gift: GiftItem, opts: GiftSendOptions): Promise<GiftSendResult> => {
      try {
        const res = await fetch('/api/live/gift', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId: id,
            giftId: gift.id,
            qty: opts.qty,
            recipientId: opts.recipientId,
            // Only send the flag when the caller chose one: with
            // no flag the route falls back to the sender's saved
            // gift_anonymous preference.
            ...(opts.anonymous !== undefined ? { anonymous: opts.anonymous } : {}),
            idempotencyKey: opts.idempotencyKey,
          }),
        })
        if (res.status === 402) {
          return 'topup'
        }
        if (!res.ok) return 'fail'
        const data = (await res.json().catch(() => null)) as {
          newBalance?: number | null
          totalCoins?: number | null
        } | null
        if (data && typeof data.newBalance === 'number') {
          setBalance(data.newBalance)
        } else {
          const spent =
            data && typeof data.totalCoins === 'number'
              ? data.totalCoins
              : gift.coin_cost * opts.qty
          setBalance((b) => (b === null ? b : Math.max(0, b - spent)))
        }
        // The server gift packet echoes our own gift back as the animation.
        return 'ok'
      } catch {
        return 'fail'
      }
    },
    [id]
  )

  const drainGiftQueue = useCallback(async () => {
    if (giftDrainingRef.current) return
    giftDrainingRef.current = true
    try {
      let item = giftQueueRef.current.shift()
      while (item) {
        setSendingGift(item.gift.id)
        const result = await performGiftSend(item.gift, item.opts)
        item.resolve(result)
        item = giftQueueRef.current.shift()
      }
    } finally {
      giftDrainingRef.current = false
      setSendingGift(null)
    }
  }, [performGiftSend])
  const drainGiftQueueRef = useRef(drainGiftQueue)
  drainGiftQueueRef.current = drainGiftQueue

  const sendGiftTracked = useCallback(
    (gift: GiftItem, opts?: Partial<GiftSendOptions>): Promise<GiftSendResult> => {
      const full: GiftSendOptions = {
        qty: opts?.qty ?? 1,
        recipientId: opts?.recipientId ?? null,
        anonymous: opts?.anonymous,
        // One key per send (the panel generates it; other send
        // paths fall back to a fresh one here), so a retried or
        // replayed request charges once.
        idempotencyKey:
          opts?.idempotencyKey ??
          (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : uid()),
      }
      return new Promise<GiftSendResult>((resolve) => {
        giftQueueRef.current.push({ gift, opts: full, resolve })
        void drainGiftQueueRef.current()
      })
    },
    []
  )

  const sendGift = useCallback(
    async (gift: GiftItem) => {
      // The persistent gift bar sends directly. A tap the
      // balance cannot cover must not die quietly (owner hit
      // exactly this with 0 coins): open the recharge sheet,
      // the way TikTok answers an unaffordable gift.
      if (balance !== null && gift.coin_cost > balance) {
        openGiftPanel('packages', gift.id)
        return
      }
      const result = await sendGiftTracked(gift)
      if (result === 'topup') openGiftPanel('packages', gift.id)
    },
    [sendGiftTracked, balance, openGiftPanel]
  )

  // System chat line published on the sender's behalf only (combo
  // summaries): goes through the same server send path as a typed
  // message, so it is gated, recorded, and broadcast like one.
  const postChatLine = useCallback(
    async (body: string) => {
      try {
        const res = await fetch('/api/live/chat/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId: id, body: body.slice(0, 200) }),
        })
        if (!res.ok) return
        const j = (await res.json().catch(() => ({}))) as {
          message?: { id: string; uid: string; name: string; body: string; level?: number }
        }
        if (j.message) {
          pushMessage({
            id: j.message.id,
            name: j.message.name,
            body: j.message.body,
            mine: true,
            senderId: j.message.uid,
            level: typeof j.message.level === 'number' ? j.message.level : undefined,
          })
        }
      } catch {
        /* offline; the summary is a witness line, not critical */
      }
    },
    [id, pushMessage]
  )

  const handleComboSummary = useCallback(
    (gift: GiftItem, count: number) => {
      void postChatLine(`sent ${gift.name} ×${count}`)
    },
    [postChatLine]
  )

  // Balance re-read for the gift panel's in-room recharge: after a
  // top-up checkout completes in its tab, the panel polls this until
  // the balance moves, then returns to the gifts on its own.
  const refreshBalance = useCallback(async () => {
    if (!myId) return null
    const { data } = await supabase
      .from('coin_balances')
      .select('balance')
      .eq('user_id', myId)
      .maybeSingle()
    const b = (data as { balance?: number } | null)?.balance ?? null
    if (typeof b === 'number') setBalance(b)
    return b
  }, [myId, supabase])

  const stashGiftReturn = useCallback(
    (giftId: string | null) => {
      try {
        sessionStorage.setItem('intima_gift_return', JSON.stringify({ sessionId: id, giftId }))
      } catch {
        /* storage unavailable */
      }
    },
    [id]
  )

  const share = useCallback(async () => {
    const shareUrl = window.location.href
    const text = stream ? `${stream.provider?.display_name} is live on Intima` : 'Live on Intima'
    if (navigator.share) {
      try {
        await navigator.share({ title: text, url: shareUrl })
      } catch {
        /* dismissed */
      }
    } else {
      try {
        await navigator.clipboard.writeText(shareUrl)
      } catch {
        /* clipboard unavailable */
      }
    }
  }, [stream])

  // Picture-in-Picture: floating video when minimized, TikTok-style.
  const togglePip = async () => {
    const video = videoRef.current
    if (!video) return
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture()
      } else {
        await video.requestPictureInPicture()
      }
    } catch {
      /* PiP rejected (e.g. no user gesture yet) */
    }
  }

  useEffect(() => {
    const onEnter = () => setPipActive(true)
    const onLeave = () => setPipActive(false)
    const video = videoRef.current
    video?.addEventListener('enterpictureinpicture', onEnter)
    video?.addEventListener('leavepictureinpicture', onLeave)
    return () => {
      video?.removeEventListener('enterpictureinpicture', onEnter)
      video?.removeEventListener('leavepictureinpicture', onLeave)
    }
  }, [])

  // Auto-PiP when the tab hides (minimize / switch apps).
  useEffect(() => {
    const onHide = async () => {
      const video = videoRef.current
      if (
        document.hidden &&
        video &&
        pipSupported &&
        !document.pictureInPictureElement &&
        video.readyState >= 2
      ) {
        try {
          await video.requestPictureInPicture()
        } catch {
          /* needs a prior tap; the PiP button covers it */
        }
      }
    }
    document.addEventListener('visibilitychange', onHide)
    return () => document.removeEventListener('visibilitychange', onHide)
  }, [pipSupported])


  /* --------------------------------- phases -------------------------------- */

  if (phase === 'loading') {
    return (
      <div className="live-theme fixed inset-0 z-[70] flex items-center justify-center overflow-y-auto bg-live-void">
        <div className="text-center">
          <div className="mx-auto h-10 w-10 animate-spin rounded-full border-2 border-white/20 border-t-white" />
          <p className="mt-4 text-sm text-white/60">Joining stream…</p>
        </div>
      </div>
    )
  }

  if (phase === 'unauthorized') {
    return (
      <div className="live-theme fixed inset-0 z-[70] flex items-center justify-center overflow-y-auto bg-live-void px-6">
        <div className="text-center">
          <Radio className="mx-auto h-12 w-12 text-white/25" />
          <h1 className="mt-4 font-display text-2xl font-semibold text-white">Stream ended</h1>
          <p className="mt-2 text-sm text-white/60">This live session has ended.</p>
          <Link
            href="/live"
            className="mt-6 inline-flex min-h-[44px] items-center justify-center rounded-full bg-primary px-6 py-2.5 text-sm font-semibold text-white"
          >
            Back to live
          </Link>
        </div>
      </div>
    )
  }

  if (phase === 'ended') {
    // The host keeps the plain notice here: her own end flow
    // routes her to /models/live/ended, and this render is only
    // a landing if she arrives on an already ended room of hers.
    // Every viewer gets the full end screen (Phase 1.4).
    const endedIsMine = !!stream && !!myId && stream.provider_id === myId
    if (!endedIsMine) {
      return <EndedScreen sessionId={id} myId={myId} matchRedirect={matchRedirect} />
    }
    return (
      <div className="live-theme fixed inset-0 z-[70] flex items-center justify-center overflow-y-auto bg-live-void px-6">
        <div className="text-center">
          <Radio className="mx-auto h-12 w-12 text-white/25" />
          <h1 className="mt-4 font-display text-2xl font-semibold text-white">Stream ended</h1>
          <p className="mt-2 text-sm text-white/60">This live session has ended.</p>
          <Link
            href="/live"
            className="mt-6 inline-flex min-h-[44px] items-center justify-center rounded-full bg-primary px-6 py-2.5 text-sm font-semibold text-white"
          >
            Back to live
          </Link>
        </div>
      </div>
    )
  }

  if (phase === 'elsewhere') {
    return (
      <div className="live-theme fixed inset-0 z-[70] flex items-center justify-center overflow-y-auto bg-live-void px-6">
        <div className="w-full max-w-sm text-center">
          <Smartphone className="mx-auto h-12 w-12 text-white/25" />
          <h1 className="mt-4 font-display text-2xl font-semibold text-white">
            {viewGate === 'displaced' ? 'This live moved to another screen' : 'You are already watching this live'}
          </h1>
          <p className="mt-2 text-sm text-white/60">
            {viewGate === 'displaced'
              ? 'You opened this live somewhere else, so playback stopped here. You can bring it back to this screen.'
              : 'It is playing on another device or tab signed in with your account. Watching here will stop it there.'}
          </p>
          <button
            onClick={takeOverViewing}
            className="mt-6 w-full rounded-full bg-primary px-6 py-3 text-sm font-bold text-white active:scale-95"
          >
            Watch here instead
          </button>
          <Link href="/live" className="mt-4 inline-block text-sm font-medium text-white/60">
            Back to live
          </Link>
        </div>
      </div>
    )
  }

  if (phase === 'hostelsewhere') {
    return (
      <div className="live-theme fixed inset-0 z-[70] flex items-center justify-center overflow-y-auto bg-live-void px-6">
        <div className="w-full max-w-sm text-center">
          <Smartphone className="mx-auto h-12 w-12 text-white/25" />
          <h1 className="mt-4 font-display text-2xl font-semibold text-white">
            You are already live on another screen
          </h1>
          <p className="mt-2 text-sm text-white/60">
            End the live there, or close that screen, to present from here.
          </p>
          <Link
            href="/live"
            className="mt-6 inline-flex min-h-[44px] items-center justify-center rounded-full bg-primary px-6 py-2.5 text-sm font-semibold text-white"
          >
            Back to live
          </Link>
        </div>
      </div>
    )
  }

  if (phase === 'notice') {
    return (
      <div className="live-theme fixed inset-0 z-[70] flex items-center justify-center overflow-y-auto bg-live-void px-6">
        <div className="w-full max-w-sm text-center">
          <Radio className="mx-auto h-12 w-12 text-white/25" />
          <p className="mt-4 text-base font-semibold text-white">{noticeText}</p>
          <Link
            href="/live"
            className="mt-6 inline-flex min-h-[44px] items-center justify-center rounded-full bg-primary px-6 py-2.5 text-sm font-semibold text-white"
          >
            Back to live
          </Link>
        </div>
      </div>
    )
  }

  if (phase === 'ticket') {
    // Ticketed room, no ticket held: the gate sells the ticket in
    // coins and, on success, re-runs the boot (bootNonce) so the
    // token re-mints and the viewer enters without a reload. No
    // connection is requested anywhere in live any more.
    if (!stream) {
      return (
        <div className="live-theme fixed inset-0 z-[70] flex items-center justify-center bg-live-void">
          <div className="h-10 w-10 animate-spin rounded-full border-2 border-white/20 border-t-white" />
        </div>
      )
    }
    return (
      <TicketGate
        sessionId={id}
        title={stream.title}
        hostName={stream.provider?.display_name ?? 'Your Companion'}
        hostAvatar={stream.provider?.avatar_url ?? null}
        teaserUrl={stream.teaser_url}
        ticketCoins={stream.ticket_coins}
        onSuccess={() => {
          setPhase('loading')
          setBootNonce((n) => n + 1)
        }}
      />
    )
  }

  if (phase === 'fansonly') {
    return (
      <div className="live-theme fixed inset-0 z-[70] flex items-center justify-center overflow-y-auto bg-live-void px-6">
        {stream?.provider?.avatar_url && (
          <img
            src={stream.provider.avatar_url}
            alt=""
            className="absolute inset-0 h-full w-full object-cover opacity-30 blur-sm"
            draggable={false}
          />
        )}
        <div className="live-glass relative w-full max-w-sm rounded-3xl p-6 text-center">
          <Crown className="mx-auto h-10 w-10 text-champagne" />
          <h2 className="mt-3 font-display text-xl font-semibold text-white">Fans only</h2>
          <p className="mt-1 text-sm text-white/65">
            {stream?.provider?.display_name ?? 'This companion'} is holding this show for her fan club members.
          </p>
          <p className="mt-2 text-sm text-white/65">
            Join her fan club and you are in, for this show and every Premium show she runs.
          </p>
          {stream?.provider_id && (
            <Link
              href={`/companion/${stream.provider_id}`}
              className="mt-4 block w-full rounded-full bg-gold py-3 text-sm font-bold text-charcoal hover:bg-gold/90"
            >
              Join her fan club
            </Link>
          )}
          <Link href="/live" className="mt-4 inline-block text-sm font-medium text-champagne">
            Back to live
          </Link>
        </div>
      </div>
    )
  }

  if (phase === 'age') {
    // Age assurance (Phase 4.2): the token route refused with
    // age_required, so the viewer declares her date of birth
    // here; on success the boot re-runs and the room opens
    // without a reload.
    return (
      <AgeConfirmSheet
        onConfirmed={() => {
          setPhase('loading')
          setBootNonce((n) => n + 1)
        }}
      />
    )
  }

  /* ---------------------------------- live ---------------------------------- */

  const hostName = stream?.provider?.display_name ?? 'Host'
  // The away copy speaks about the host with THEIR pronouns,
  // from the gender on their profile. Unset means the copy
  // uses their name and no pronoun: never a guessed 'She'.
  const pro = pronounsForGender(stream?.provider?.gender)
  const awaySubj = pro ? pro.subject : hostName
  const isHostMe = !!myId && !!hostId && myId === hostId
  // Private shows (Phase 4 wave 2): the host's standing offer,
  // read off her profile with the boot. Null closes the doors
  // (no More row, no CompanionSheet button, no offer sheet).
  const hostPrivateShowRate =
    stream?.provider?.private_shows_enabled &&
    stream?.provider?.private_show_rate_coins
      ? stream.provider.private_show_rate_coins
      : null
  const psSecondsLeft = incomingPs
    ? Math.max(
        0,
        incomingPs.secondsLeft -
          Math.floor((psNow - incomingPs.receivedAt) / 1000)
      )
    : 0
  // A held room reads differently to the two sides of the
  // stage: viewers get the cover, the host gets a banner and
  // keeps her controls.
  const heldViewer = safetyHold && !isHostMe
  const canModerate = isHostMe || isModerator
  const canManageGuests = isHostMe || myModPerms?.guests === true

  // Stage layout views (Phase 3 wave 2): display names and
  // avatars resolve from the audience list (kept fresh by
  // syncAudience), falling back to the profile cache.
  const stageLayout: StageLayoutMode =
    stageCells.length === 0
      ? 'full'
      : stageCells.length === 1
        ? stageCells[0].isHost
          ? 'full'
          : 'solo'
        : stageCells.length === 2
          ? 'split'
          : 'grid'
  const displayFor = (uid: string): { name: string; avatar: string | null } => {
    const fromAudience = audience.find((a) => a.id === uid)
    if (fromAudience) return { name: fromAudience.name, avatar: fromAudience.avatar }
    const cached = profileCacheRef.current.get(uid)
    if (cached) return cached
    return {
      name: uid === hostId ? (stream?.provider?.display_name ?? 'Host') : 'Guest',
      avatar: null,
    }
  }
  const stageCellViews: StageCell[] = stageCells.map((c) => {
    const d = displayFor(c.identity)
    return {
      identity: c.identity,
      name: d.name,
      avatar: d.avatar,
      isSelf: c.isSelf,
      isHost: c.isHost,
      speaking: speakingIds.has(c.identity),
      micMuted: stageMutedIds.has(c.identity),
    }
  })
  const audioGuestViews: StageAudioGuest[] = audioGuestIds.map((uid) => {
    const d = displayFor(uid)
    return {
      identity: uid,
      name: d.name,
      avatar: d.avatar,
      speaking: speakingIds.has(uid),
    }
  })

  // The panel's guest lists, shared by the host's guests section
  // and the moderator variant (a moderator with the guests perm
  // manages requests and the stage, but not the policy).
  const guestListsJsx = (
    <>
      {guestPending.length > 0 && (
        <div className="mt-3 space-y-2">
          <p className="text-sm font-semibold text-white/70">Waiting to join</p>
          {guestPending.map((g) => (
            <div
              key={g.id}
              className="flex items-center gap-3 rounded-2xl bg-white/5 px-3 py-2.5 ring-1 ring-white/10"
            >
              {g.avatar ? (
                <img
                  src={g.avatar}
                  alt=""
                  className="h-10 w-10 shrink-0 rounded-full object-cover"
                />
              ) : (
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary text-sm font-bold text-white">
                  {g.name[0]?.toUpperCase() ?? 'G'}
                </span>
              )}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold text-white">
                  {g.name}
                </span>
                <span className="block text-sm text-white/50">
                  {g.kind === 'video' ? 'Camera' : 'Voice'}
                  {g.source === 'invite' ? ' · invited by you' : ''}
                </span>
              </span>
              <button
                onClick={() =>
                  void guestAction(
                    { action: 'accept', requestId: g.id },
                    `${g.name} is on your stage now.`
                  )
                }
                className="min-h-[44px] shrink-0 rounded-xl bg-primary px-3.5 py-2 text-sm font-bold text-white"
              >
                Accept
              </button>
              <button
                onClick={() =>
                  void guestAction({ action: 'decline', requestId: g.id })
                }
                className="min-h-[44px] shrink-0 rounded-xl bg-white/10 px-3.5 py-2 text-sm font-semibold text-white"
              >
                Decline
              </button>
            </div>
          ))}
        </div>
      )}
      {guestAccepted.length > 0 && (
        <div className="mt-3 space-y-2">
          <p className="text-sm font-semibold text-white/70">On stage now</p>
          {guestAccepted.map((g) => (
            <div
              key={g.id}
              className="flex items-center gap-3 rounded-2xl bg-white/5 px-3 py-2.5 ring-1 ring-white/10"
            >
              {g.avatar ? (
                <img
                  src={g.avatar}
                  alt=""
                  className="h-10 w-10 shrink-0 rounded-full object-cover"
                />
              ) : (
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary text-sm font-bold text-white">
                  {g.name[0]?.toUpperCase() ?? 'G'}
                </span>
              )}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold text-white">
                  {g.name}
                </span>
                <span className="block text-sm text-white/50">
                  {g.kind === 'video' ? 'Camera' : 'Voice'}
                </span>
              </span>
              <button
                onClick={() =>
                  void guestAction({
                    action: 'mute',
                    userId: g.userId,
                    muted: !mutedGuestIds.has(g.userId),
                  })
                }
                className="flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-xl bg-white/10 px-3 py-2 text-sm font-semibold text-white"
              >
                {mutedGuestIds.has(g.userId) ? (
                  <Mic className="h-4 w-4" />
                ) : (
                  <MicOff className="h-4 w-4" />
                )}
                {mutedGuestIds.has(g.userId) ? 'Unmute' : 'Mute'}
              </button>
              <button
                onClick={() =>
                  void guestAction(
                    { action: 'remove', userId: g.userId },
                    `${g.name} has left the stage.`
                  )
                }
                className="min-h-[44px] shrink-0 rounded-xl bg-red-600/85 px-3.5 py-2 text-sm font-bold text-white"
              >
                Remove
              </button>
            </div>
          ))}
        </div>
      )}
      {guestPending.length === 0 && guestAccepted.length === 0 && (
        <p className="mt-2 text-sm text-white/55">
          No guest requests right now. When a viewer asks to join, they appear here.
        </p>
      )}
    </>
  )
  const visibleMessages = messages.filter((m) => !deletedIds.has(m.id))
  // The invite sheet's subject: an invite heard by packet in my
  // own room, or this room's pending match naming me as the
  // invitee. Dismissal is per match, so a fresh invite reopens.
  const incomingInvite = (() => {
    if (matchInvite && matchInviteDismissed !== matchInvite.matchId) {
      return matchInvite
    }
    if (
      match &&
      match.status === 'pending' &&
      myId &&
      match.hostB.id === myId &&
      !isHostMe &&
      matchInviteDismissed !== match.id
    ) {
      return {
        matchId: match.id,
        fromName: match.hostA.name,
        durationMinutes: Math.max(1, Math.round(match.durationSeconds / 60)),
        sessionId: id,
      }
    }
    return null
  })()
  // The gift panel's Send to list: the publishing co-hosts, with
  // the match's invitee merged in while a match runs, so her
  // side is giftable even before her camera lands. (The room
  // host is the panel's own first chip, and nobody gifts
  // herself, so neither is merged.)
  const giftCohosts = (() => {
    if (!match || match.status !== 'active') return cohosts
    const invitee = match.hostB
    if (invitee.id === hostId || invitee.id === myId) return cohosts
    if (cohosts.some((c) => c.id === invitee.id)) return cohosts
    return [...cohosts, { id: invitee.id, name: invitee.name }]
  })()

  return (
    <div className="live-theme fixed inset-0 z-[70] flex w-full bg-live-void lg:relative lg:mx-auto lg:h-[calc(100dvh-5rem)] lg:max-w-none">
      {/* Discovery rail: other rooms live now (desktop theatre) */}
      <aside className="hidden w-[264px] shrink-0 flex-col border-r border-white/10 bg-live-void lg:flex">
        <p className="px-4 pb-2 pt-4 text-[11px] font-bold uppercase tracking-widest text-white/50">
          Live now
        </p>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
          {railStreams.length === 0 && (
            <p className="px-2 py-3 text-sm text-white/40">No other streams are live right now.</p>
          )}
          {railStreams.map((s) => (
            <Link
              key={s.id}
              href={`/live/${s.id}`}
              className="flex items-center gap-3 rounded-2xl px-2 py-2.5 transition-colors hover:bg-white/5"
            >
              {s.avatar ? (
                <img src={s.avatar} alt="" className="h-10 w-10 shrink-0 rounded-full object-cover" draggable={false} />
              ) : (
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary text-sm font-bold text-white">
                  {s.name[0]?.toUpperCase() ?? 'L'}
                </span>
              )}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold text-white">{s.name}</span>
                <span className="block truncate text-[11px] text-white/50">{s.title}</span>
              </span>
              <span className="shrink-0 rounded-md bg-red-600 px-1.5 py-0.5 text-[11px] font-bold tracking-wide text-white">
                LIVE
              </span>
            </Link>
          ))}
        </div>
      </aside>

      {/* Centre column: the stage, with the gift bar under it */}
      <div className="flex min-w-0 flex-1 flex-col">
      <StageVideo
        stageRef={stageRef}
        videoRef={videoRef}
        audioBoxRef={audioBoxRef}
        tilesRef={tilesRef}
        layout={stageLayout}
        cells={stageCellViews}
        audioGuests={audioGuestViews}
        onCellVideo={onCellVideo}
        onStagePointerDown={() => {
          // First touch on the stage is the gesture the browser
          // wants before sound: remember it and try to unlock
          // audio with it, so hearing the host takes no extra tap.
          noteStageGesture()
          const room = roomRef.current
          if (room) void unlockAudio(room)
        }}
        onVideoClick={handleVideoTap}
        away={
          hostAway && !isHostMe
            ? {
                avatarUrl: stream?.provider?.avatar_url ?? null,
                hostName,
                title:
                  hostAway === 'away'
                    ? `${hostName} stepped away`
                    : `${hostName} turned ${pro ? pro.possessiveMid : 'their'} camera off`,
                body:
                  hostAway === 'away'
                    ? `${awaySubj} will be back shortly. Hang tight, the stream is still live.`
                    : pro
                      ? `The stream is still live. ${pro.possessive} camera should be back any moment.`
                      : 'The stream is still live. The camera should be back any moment.',
                countdown:
                  hostAway === 'away' && awayEndsAt !== null
                    ? formatCountdown((awayEndsAt - Date.now()) / 1000)
                    : null,
                countdownNote: hostAway === 'away' ? `If ${hostName} is not back by then, this live ends.` : null,
                showDots: hostAway !== 'away',
              }
            : null
        }
      >

      <TopBar
        sessionId={id}
        hostId={hostId}
        myId={myId}
        hostName={hostName}
        hostAvatar={stream?.provider?.avatar_url ?? null}
        viewerCount={viewerCount}
        following={following}
        onToggleFollow={toggleFollow}
        onOpenCompanion={() => setCompanionOpen(true)}
        onOpenAudience={() => {
          setAudienceTab('gifters')
          setAudienceOpen(true)
        }}
        onOpenPanel={() => setPanelOpen(true)}
        goalSlot={
          goal ? (
            <GoalBar
              sessionId={id}
              goal={goal}
              isHost={isHostMe}
              onGoal={setGoal}
              onOpenGift={(giftId) => openGiftPanel('gifts', giftId)}
              onOpenGoalPanel={() => openPanelAt('panel-sec-goal')}
            />
          ) : null
        }
        pipButton={
          <>
            {!isHostMe && (
              <Tooltip label="Minimize player" side="bottom">
                <button
                  onClick={() => {
                    dock.showLive({
                      sessionId: id,
                      title: stream?.title ?? 'Live stream',
                      hostName,
                    })
                    router.push('/live')
                  }}
                  aria-label="Minimize player"
                  className="flex h-10 w-10 items-center justify-center rounded-full bg-black/50 text-white backdrop-blur-sm active:scale-95"
                >
                  <PictureInPicture2 className="h-4 w-4" />
                </button>
              </Tooltip>
            )}
            {isHostMe && pipSupported && (
              <Tooltip label={pipActive ? 'Exit picture in picture' : 'Picture in picture'} side="bottom">
                <button
                  onClick={togglePip}
                  aria-label={pipActive ? 'Exit picture in picture' : 'Picture in picture'}
                  className={`flex h-10 w-10 items-center justify-center rounded-full backdrop-blur-sm active:scale-95 ${
                    pipActive ? 'bg-primary text-white' : 'bg-black/50 text-white'
                  }`}
                >
                  <PictureInPicture2 className="h-4 w-4" />
                </button>
              </Tooltip>
            )}
          </>
        }
        matchSlot={
          match ? (
            <MatchBar
              sessionId={id}
              match={match}
              myId={myId}
              onMatch={setMatch}
              onPickSide={(userId) => {
                setGiftSidePick(userId)
                openGiftPanel('gifts')
              }}
              onLeave={() => void leaveMatch()}
              onAnswerInvite={() => {
                if (match) setMatchInviteDismissed(null)
              }}
            />
          ) : matchNotice ? (
            <div className="w-full max-w-md rounded-2xl bg-black/60 px-3 py-2 backdrop-blur-sm">
              <p className="text-sm font-semibold text-white">{matchNotice}</p>
            </div>
          ) : null
        }
        pinSlot={
          (pinnedText && pinSeen !== pinnedText) ||
          (pinnedMessage && pinnedMsgSeen !== pinnedMessage.id) ? (
            <>
              {pinnedText && pinSeen !== pinnedText ? (
                <div className="flex max-w-full items-center gap-1 rounded-full bg-gold/90 py-1.5 pl-3 pr-1.5">
                  <p className="truncate text-sm font-semibold text-charcoal">Pinned: {pinnedText}</p>
                  <button
                    onClick={() => setPinSeen(pinnedText)}
                    aria-label="Hide pinned message"
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-charcoal/15 text-charcoal active:scale-95"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              ) : null}
              {pinnedMessage && pinnedMsgSeen !== pinnedMessage.id ? (
                <div className="pointer-events-auto flex max-w-full items-start gap-2 rounded-2xl bg-black/70 px-3 py-2 backdrop-blur-sm">
                  <div className="min-w-0">
                    <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-gold">
                      {LIVE_COPY.pinnedByLabel}
                      <HelpTip text={LIVE_COPY.pinnedHint} />
                    </p>
                    <p className="text-sm leading-snug text-white">
                      <span className="font-semibold">{pinnedMessage.name}: </span>
                      {pinnedMessage.text}
                    </p>
                  </div>
                  {isHostMe || myModPerms?.pin === true ? (
                    <button
                      onClick={() => void handleUnpinComment()}
                      className="shrink-0 rounded-full bg-white/15 px-2.5 py-1 text-[11px] font-bold text-white active:scale-95"
                    >
                      {LIVE_COPY.unpin}
                    </button>
                  ) : (
                    <button
                      onClick={() => setPinnedMsgSeen(pinnedMessage.id)}
                      aria-label="Hide pinned comment"
                      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-white/15 text-white active:scale-95"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              ) : null}
            </>
          ) : null
        }
      />

      {/* Connection banner: one slim line at the top of the stage
          for the state of this screen's own connection. A failed
          reconnect is a button: tapping restarts the retry ladder. */}
      {(connFailed || reconnecting || connErrorFlash || weakConn) && (
        <div className="absolute inset-x-0 top-[calc(max(env(safe-area-inset-top),12px)+60px)] z-30 flex justify-center px-4">
          {connFailed ? (
            <button
              onClick={restartReconnect}
              className="flex min-h-[44px] items-center rounded-full bg-red-600 px-4 py-2 text-sm font-semibold text-white shadow-lg active:scale-95"
            >
              {LIVE_COPY.cannotReconnect}
            </button>
          ) : reconnecting ? (
            <span className="flex items-center gap-2 rounded-full bg-black/70 px-4 py-2 text-sm font-medium text-white backdrop-blur-sm">
              <span className="h-2 w-2 animate-pulse rounded-full bg-gold" />
              {LIVE_COPY.reconnecting}
            </span>
          ) : connErrorFlash ? (
            <span className="rounded-full bg-black/70 px-4 py-2 text-sm font-medium text-white backdrop-blur-sm">
              {LIVE_COPY.genericFailure}
            </span>
          ) : (
            <span className="rounded-full bg-black/60 px-3 py-1.5 text-sm font-medium text-white/85 backdrop-blur-sm">
              {isHostMe ? LIVE_COPY.hostWeakQuality : LIVE_COPY.weakConnection}
            </span>
          )}
        </div>
      )}

      {/* Plain confirmation pill (for example the "Not
          interested" acknowledgement), under the banner line. */}
      {noticeFlash && (
        <div className="absolute inset-x-0 top-[calc(max(env(safe-area-inset-top),12px)+164px)] z-30 flex justify-center px-4">
          <span className="rounded-full bg-black/70 px-4 py-2 text-sm font-medium text-white backdrop-blur-sm">
            {noticeFlash}
          </span>
        </div>
      )}

      {/* Save data suggestion (Phase 2, item 2.4): offered when
          the connection has been poor for 10 seconds or the
          device asks to save data. A suggestion only: nothing
          changes until the viewer taps Turn on. */}
      {saveDataSuggest && !saveData && !isHostMe && (
        <div className="absolute inset-x-3 top-[calc(max(env(safe-area-inset-top),12px)+216px)] z-30 mx-auto max-w-md rounded-2xl border border-white/10 bg-live-surface/95 p-3 shadow-xl backdrop-blur-sm">
          <p className="text-sm leading-relaxed text-white/80">{LIVE_COPY.saveDataSuggest}</p>
          <div className="mt-2 flex gap-2">
            <button
              onClick={() => chooseSaveData(true)}
              className="min-h-[44px] flex-1 rounded-full bg-primary py-2 text-sm font-bold text-white active:scale-95"
            >
              {LIVE_COPY.saveDataEnable}
            </button>
            <button
              onClick={() => setSaveDataSuggest(false)}
              className="min-h-[44px] rounded-full bg-white/10 px-4 py-2 text-sm font-semibold text-white active:scale-95"
            >
              {LIVE_COPY.saveDataDismiss}
            </button>
          </div>
        </div>
      )}

      {/* Live alerts on iPhone: a viewer in a browser tab cannot
          receive push at all, so the banner teaches the Home
          Screen step. It renders nothing where push can work,
          and never for the host. Sits below the connection
          banner's line so the two never overlap. */}
      {!isHostMe && (
        <div className="absolute inset-x-0 top-[calc(max(env(safe-area-inset-top),12px)+112px)] z-30 flex justify-center px-4">
          <LiveAlertsBanner variant="dark" />
        </div>
      )}

      {/* Tap to hear: shown only while the browser holds the
          room's sound. One tap starts audio and hides it. */}
      {audioBlocked && (
        <div className="absolute inset-x-0 top-36 z-30 flex justify-center px-4">
          <button
            onClick={() => {
              const room = roomRef.current
              if (room) void unlockAudio(room)
            }}
            className="flex min-h-[44px] items-center gap-2 rounded-full bg-primary px-5 py-2.5 text-sm font-bold text-white shadow-lg shadow-primary/40 active:scale-95"
          >
            <Volume2 className="h-4 w-4" />
            {LIVE_COPY.tapToHear}
          </button>
        </div>
      )}

      {/* Host, camera not started yet: she is live and in the
          room, and this tap is what asks for her camera. */}
      {isHostMe && needsCamera && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-black/60 px-8 text-center">
          <p className="max-w-[280px] text-sm leading-relaxed text-white/75">
            You are live. Turn your camera on to start presenting.
          </p>
          <button
            onClick={hostTurnOnCamera}
            disabled={hostCamBusy}
            className="mt-4 flex min-h-[48px] items-center gap-2 rounded-full bg-primary px-6 py-3 text-sm font-bold text-white shadow-lg active:scale-[0.98] disabled:opacity-50"
          >
            <Video className="h-4 w-4" />
            {hostCamBusy ? 'Turning on camera...' : 'Turn on camera'}
          </button>
        </div>
      )}

      {/* Host, microphone blocked notice: live on camera, no sound */}
      {isHostMe && hostMicBlocked && !needsCamera && (
        <div className="absolute left-3 top-[6.75rem] z-20 flex max-w-[calc(100%-1.5rem)] items-center gap-2 rounded-full bg-red-600/90 py-1.5 pl-3 pr-1.5 text-sm font-medium text-white backdrop-blur">
          <MicOff className="h-3.5 w-3.5 shrink-0" />
          <span>Microphone blocked: viewers cannot hear you</span>
          <button
            onClick={hostRetryMic}
            className="shrink-0 rounded-full bg-white px-2.5 py-1 font-bold text-red-700"
          >
            Try mic
          </button>
        </div>
      )}

      {/* Host dock: her tools and the End button, pinned above
          the chat bar (components/live/room/HostDock). */}
      {isHostMe && !needsCamera && (
        <HostDock
          micBlocked={hostMicBlocked}
          muted={hostMuted}
          onToggleMute={hostToggleMute}
          onFlip={hostFlipCamera}
          glowAvailable={glowSupported}
          glowOn={glowOn}
          onToggleGlow={toggleGlow}
          onOpenGoal={() => openPanelAt('panel-sec-goal')}
          onOpenGuests={() => openPanelAt('panel-sec-guests')}
          onOpenMatch={() => openPanelAt('panel-sec-match')}
          onOpenMods={() => openPanelAt('panel-sec-mods')}
          onOpenMore={() => openPanelAt(null)}
          ending={endingStream}
          onEnd={hostEndStream}
        />
      )}

      {/* Host battery warning: one dismissible line, only while
          the battery is low and unplugged. */}
      {isHostMe && showLowBattery && (
        <div className="absolute inset-x-0 top-[calc(max(env(safe-area-inset-top),12px)+108px)] z-20 flex justify-center px-4">
          <span className="flex items-center gap-2 rounded-full bg-black/70 py-1.5 pl-4 pr-1.5 text-sm font-medium text-white backdrop-blur-sm">
            Plug in to keep your live steady
            <button
              onClick={dismissLowBattery}
              aria-label="Dismiss battery warning"
              className="flex h-8 w-8 items-center justify-center rounded-full bg-white/15 text-white active:scale-95"
            >
              <X className="h-4 w-4" />
            </button>
          </span>
        </div>
      )}

      {/* Right rail: gift, like, share, more. Pinned to the stage
          edge, never in a scroll row, every target 44px or more.
          The host gets no rail: her dock carries her actions. */}
      {!isHostMe && (
        <div className="absolute bottom-28 right-3 z-20 flex flex-col items-center gap-3 lg:hidden">
          <Tooltip label="Send a gift">
            <button
              onClick={() => openGiftPanel('gifts')}
              aria-label="Send a gift"
              className="flex h-12 w-12 items-center justify-center rounded-full bg-primary text-white shadow-live-glow active:scale-95"
            >
              <Gift className="h-5 w-5" />
            </button>
          </Tooltip>
          <div className="flex flex-col items-center gap-1">
            <Tooltip label="Like (hold for more)">
              <button
                {...likeHoldProps}
                onClick={() => tapLike(4)}
                aria-label="Like"
                className="flex h-11 w-11 items-center justify-center rounded-full bg-black/50 text-white backdrop-blur-sm active:scale-95"
              >
                <Heart className="h-5 w-5" />
              </button>
            </Tooltip>
            {likes > 0 && (
              <span className="rounded-full bg-black/50 px-2 py-0.5 text-[11px] font-semibold text-white backdrop-blur-sm">
                {formatCompactCount(likes)}
              </span>
            )}
          </div>
          <Tooltip label="Share stream">
            <button
              onClick={share}
              aria-label="Share stream"
              className="flex h-11 w-11 items-center justify-center rounded-full bg-black/50 text-white backdrop-blur-sm active:scale-95"
            >
              <ShareForward className="h-5 w-5" />
            </button>
          </Tooltip>
          <Tooltip label="More">
            <button
              onClick={() => setMoreOpen(true)}
              aria-label="More options"
              className="flex h-11 w-11 flex-col items-center justify-center gap-[3px] rounded-full bg-black/50 text-white backdrop-blur-sm active:scale-95"
            >
              <span className="h-1 w-1 rounded-full bg-white" aria-hidden />
              <span className="h-1 w-1 rounded-full bg-white" aria-hidden />
              <span className="h-1 w-1 rounded-full bg-white" aria-hidden />
            </button>
          </Tooltip>
        </div>
      )}

      {/* More sheet: report this live, video quality, and the
          companion sound mute. There was no report entry point in
          the room before this sheet. */}
      {moreOpen && (
        <div className="absolute inset-0 z-40 flex items-end justify-center bg-black/60" onClick={() => setMoreOpen(false)}>
          <div
            className="w-full max-w-md rounded-t-3xl border-t border-white/10 bg-live-surface p-5 pb-[max(2rem,env(safe-area-inset-bottom))]"
            onClick={(e) => e.stopPropagation()}
          >
            <p className="text-sm font-bold text-white">More</p>
            <div className="mt-4 space-y-2">
              {!isHostMe && !amGuest && guestPolicy !== 'off' && (
                <button
                  onClick={() => {
                    setMoreOpen(false)
                    setGuestSheetOpen(true)
                  }}
                  className="flex min-h-[48px] w-full items-center gap-3 rounded-2xl bg-white/10 px-4 py-3 text-left text-sm font-semibold text-white"
                >
                  <Mic className="h-4 w-4 shrink-0 text-champagne" />
                  {myGuestRequest?.status === 'pending'
                    ? 'Join requested'
                    : myGuestRequest?.status === 'accepted'
                      ? 'You are a guest in this live'
                      : 'Request to join'}
                </button>
              )}
              {!isHostMe && hostId && (
                <button
                  onClick={() => {
                    setMoreOpen(false)
                    setFanClubOpen(true)
                  }}
                  className="flex min-h-[48px] w-full items-center gap-3 rounded-2xl bg-white/10 px-4 py-3 text-left text-sm font-semibold text-white"
                >
                  <Heart className="h-4 w-4 shrink-0 text-champagne" />
                  Fan club
                </button>
              )}
              {!isHostMe && hostId && hostPrivateShowRate !== null && (
                <button
                  onClick={() => {
                    setMoreOpen(false)
                    setPsSheetOpen(true)
                  }}
                  className="flex min-h-[48px] w-full items-center gap-3 rounded-2xl bg-white/10 px-4 py-3 text-left text-sm font-semibold text-white"
                >
                  <Video className="h-4 w-4 shrink-0 text-champagne" />
                  Private show
                </button>
              )}
              <button
                onClick={() => {
                  setMoreOpen(false)
                  openReport()
                }}
                className="flex min-h-[48px] w-full items-center gap-3 rounded-2xl bg-white/10 px-4 py-3 text-left text-sm font-semibold text-white"
              >
                <Flag className="h-4 w-4 shrink-0 text-red-300" />
                Report this live
              </button>
              {!isHostMe && hostId && (
                <button
                  onClick={() => {
                    // "Not interested" (Phase 2, item 2.2): the
                    // strong negative ranking signal. The feed
                    // keeps this host out of my ranked section
                    // until I follow her or send a gift.
                    setMoreOpen(false)
                    void fetch('/api/live/affinity', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({
                        hostId,
                        action: 'not_interested',
                        language: navigator.language,
                      }),
                    }).catch(() => {})
                    flashNotice(LIVE_COPY.notInterestedDone)
                  }}
                  className="flex min-h-[48px] w-full items-center gap-3 rounded-2xl bg-white/10 px-4 py-3 text-left text-sm font-semibold text-white"
                >
                  <Eye className="h-4 w-4 shrink-0" />
                  {LIVE_COPY.notInterested}
                </button>
              )}
              <button
                onClick={() => {
                  setMoreOpen(false)
                  setPanelOpen(true)
                }}
                className="flex min-h-[48px] w-full items-center gap-3 rounded-2xl bg-white/10 px-4 py-3 text-left text-sm font-semibold text-white"
              >
                <Settings className="h-4 w-4 shrink-0" />
                Video quality
              </button>
              <button
                onClick={toggleSoundMute}
                className="flex min-h-[48px] w-full items-center gap-3 rounded-2xl bg-white/10 px-4 py-3 text-left text-sm font-semibold text-white"
              >
                <Volume2 className="h-4 w-4 shrink-0" />
                {soundMuted ? 'Unmute companion sound' : 'Mute companion sound'}
              </button>
              <button onClick={() => setMoreOpen(false)} className="min-h-[44px] w-full py-2 text-sm text-white/55">
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Report sheet: the seven reasons, sent through
          /api/live/report. The confirmation state is the
          route's received sentence, word for word. */}
      {reportOpen && (
        <div className="absolute inset-0 z-40 flex items-end justify-center bg-black/60" onClick={() => setReportOpen(false)}>
          <div
            className="w-full max-w-md rounded-t-3xl border-t border-white/10 bg-live-surface p-5 pb-[max(2rem,env(safe-area-inset-bottom))]"
            onClick={(e) => e.stopPropagation()}
          >
            <p className="text-sm font-bold text-white">Report this live</p>
            {reportSent ? (
              <>
                <p className="mt-3 text-sm leading-relaxed text-white/70">
                  {LIVE_COPY.reportReceived}
                </p>
                <button
                  onClick={() => setReportOpen(false)}
                  className="mt-4 min-h-[48px] w-full rounded-2xl bg-primary py-3 text-sm font-bold text-white"
                >
                  Done
                </button>
              </>
            ) : (
              <>
                <p className="mt-2 text-sm leading-relaxed text-white/55">
                  Tell us what is wrong and our team will take a look.
                </p>
                <div className="mt-4 space-y-2">
                  {REPORT_REASONS.map((r) => (
                    <button
                      key={r.value}
                      onClick={() => void submitReport(r.value)}
                      disabled={reportBusy !== null}
                      className="flex min-h-[48px] w-full items-center gap-3 rounded-2xl bg-white/10 px-4 py-3 text-left text-sm font-semibold text-white disabled:opacity-60"
                    >
                      <Flag className="h-4 w-4 shrink-0 text-red-300" />
                      {reportBusy === r.value ? 'Sending...' : r.label}
                    </button>
                  ))}
                </div>
                {reportError && (
                  <p className="mt-3 text-sm font-medium text-red-300">{reportError}</p>
                )}
                <button onClick={() => setReportOpen(false)} className="mt-2 min-h-[44px] w-full py-2 text-sm text-white/55">
                  Cancel
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Match invite sheet: a host live in her own room (or
          watching the inviter's room) answers a Live Match
          invite. Accepting ends her own live on the server and
          moves her to the inviter's stage; declining tells the
          inviter she is not ready. */}
      {incomingInvite && (
        <div className="absolute inset-0 z-40 flex items-end justify-center bg-black/60">
          <div className="w-full max-w-md rounded-t-3xl border-t border-white/10 bg-live-surface p-5 pb-[max(2rem,env(safe-area-inset-bottom))]">
            <p className="text-sm font-bold text-white">Live Match invite</p>
            <p className="mt-2 text-sm leading-relaxed text-white/65">
              {incomingInvite.fromName} invites you to a Live Match for{' '}
              {incomingInvite.durationMinutes} minutes.
            </p>
            <p className="mt-2 text-sm leading-relaxed text-white/55">
              Accepting ends this live and puts you on {incomingInvite.fromName}&rsquo;s
              stage. Your viewers will be sent to the match room.
            </p>
            <div className="mt-4 space-y-2">
              <button
                onClick={() => void acceptMatch(incomingInvite)}
                disabled={matchBusy}
                className="flex min-h-[48px] w-full items-center justify-center rounded-2xl bg-primary px-4 py-3 text-sm font-bold text-white disabled:opacity-60"
              >
                {matchBusy ? 'One moment...' : 'Accept match'}
              </button>
              <button
                onClick={() => void declineMatch(incomingInvite)}
                disabled={matchBusy}
                className="flex min-h-[48px] w-full items-center justify-center rounded-2xl bg-white/10 px-4 py-3 text-sm font-semibold text-white disabled:opacity-60"
              >
                Decline
              </button>
              <button
                onClick={() => setMatchInviteDismissed(incomingInvite.matchId)}
                className="min-h-[44px] w-full py-2 text-sm text-white/55"
              >
                Not now
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Request to join sheet: the viewer picks voice (any
          viewer, when the room takes guests) or camera (video
          rooms, verified Companions only) and asks. The host
          approves from her panel; the grant then lands on this
          same connection. */}
      {guestSheetOpen && (
        <div className="absolute inset-0 z-40 flex items-end justify-center bg-black/60" onClick={() => setGuestSheetOpen(false)}>
          <div
            className="w-full max-w-md rounded-t-3xl border-t border-white/10 bg-live-surface p-5 pb-[max(2rem,env(safe-area-inset-bottom))]"
            onClick={(e) => e.stopPropagation()}
          >
            <p className="text-sm font-bold text-white">Join the live</p>
            <p className="mt-2 text-sm leading-relaxed text-white/65">
              The Companion hears you live. Everyone in the room can hear you.
            </p>
            {myGuestRequest?.status === 'pending' ? (
              <>
                <p className="mt-4 rounded-2xl bg-white/5 px-4 py-3 text-sm text-white/75 ring-1 ring-white/10">
                  Your request is with {hostName}. You join the moment it is accepted.
                </p>
                <button
                  onClick={() => setGuestSheetOpen(false)}
                  className="mt-3 min-h-[48px] w-full rounded-2xl bg-white/10 px-4 py-3 text-sm font-semibold text-white"
                >
                  Keep watching
                </button>
              </>
            ) : myGuestRequest?.status === 'accepted' ? (
              <>
                <p className="mt-4 rounded-2xl bg-white/5 px-4 py-3 text-sm text-white/75 ring-1 ring-white/10">
                  You are a guest in this live. Your place on the stage is being restored.
                </p>
                <button
                  onClick={() => setGuestSheetOpen(false)}
                  className="mt-3 min-h-[48px] w-full rounded-2xl bg-white/10 px-4 py-3 text-sm font-semibold text-white"
                >
                  Keep watching
                </button>
              </>
            ) : (
              <div className="mt-4 space-y-2">
                {myGuestRequest?.status === 'declined' && (
                  <p className="text-sm text-white/55">
                    Your last request was not accepted. You can ask again.
                  </p>
                )}
                <button
                  onClick={() => void requestGuest('audio')}
                  disabled={guestBusy}
                  className="flex min-h-[48px] w-full items-center gap-3 rounded-2xl bg-primary px-4 py-3 text-left text-sm font-bold text-white disabled:opacity-60"
                >
                  <Mic className="h-4 w-4 shrink-0" />
                  {guestBusy ? 'Asking...' : 'Join with voice'}
                </button>
                {guestPolicy === 'video' && (
                  <>
                    <button
                      onClick={() => void requestGuest('video')}
                      disabled={guestBusy || !myCanVideo}
                      className="flex min-h-[48px] w-full items-center gap-3 rounded-2xl bg-white/10 px-4 py-3 text-left text-sm font-semibold text-white disabled:opacity-50"
                    >
                      <Video className="h-4 w-4 shrink-0" />
                      Join with video
                    </button>
                    <p className="text-sm text-white/55">
                      Only verified Companions can join with video.
                    </p>
                  </>
                )}
                <button
                  onClick={() => setGuestSheetOpen(false)}
                  className="min-h-[44px] w-full py-2 text-sm text-white/55"
                >
                  Not now
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Companion sheet: who the host is, behind the host chip. */}
      {companionOpen && (
        <CompanionSheet
          hostId={hostId}
          hostName={hostName}
          hostAvatar={stream?.provider?.avatar_url ?? null}
          isSelf={isHostMe}
          following={following}
          followerCount={followerCount}
          onToggleFollow={toggleFollow}
          onClose={() => setCompanionOpen(false)}
          isMember={!!myId && fanIds.has(myId)}
          onOpenFanClub={() => {
            setCompanionOpen(false)
            setFanClubOpen(true)
          }}
          privateShowRate={hostPrivateShowRate}
          onPrivateShow={() => {
            setCompanionOpen(false)
            setPsSheetOpen(true)
          }}
        />
      )}

      {/* Private show offer sheet: the rate, the minimum, the
          viewer's balance, and the request with its 60 second
          answer window. */}
      {psSheetOpen && hostId && hostPrivateShowRate !== null && (
        <PrivateShowSheet
          hostId={hostId}
          hostName={hostName}
          hostAvatar={stream?.provider?.avatar_url ?? null}
          sessionId={id}
          rateCoins={hostPrivateShowRate}
          subject={pro ? pro.subject : hostName}
          onClose={() => setPsSheetOpen(false)}
        />
      )}

      {/* Private show request alert (host): a viewer asked for
          a one to one show. Accepting routes her to the show
          room; this live stays open behind her. */}
      {incomingPs && (
        <div className="absolute inset-0 z-40 flex items-end justify-center bg-black/60">
          <div className="w-full max-w-md rounded-t-3xl border-t border-white/10 bg-live-surface p-5 pb-[max(2rem,env(safe-area-inset-bottom))]">
            <p className="text-sm font-bold text-white">Private show request</p>
            <p className="mt-2 flex flex-wrap items-baseline gap-x-2 text-sm leading-relaxed text-white/65">
              <span>{incomingPs.clientName} wants a private show at</span>
              <CoinPrice coins={incomingPs.rateCoins} className="font-bold text-white" />
              <span>per minute.</span>
            </p>
            <p className="mt-2 text-sm leading-relaxed text-white/55">
              {psSecondsLeft} seconds to answer. Accepting takes you to the
              show room. This live stays open, and your viewers will see that
              you stepped away.
            </p>
            <div className="mt-4 space-y-2">
              <button
                onClick={() => void respondPrivateShow(true)}
                disabled={psBusy}
                className="flex min-h-[48px] w-full items-center justify-center rounded-2xl bg-primary px-4 py-3 text-sm font-bold text-white disabled:opacity-60"
              >
                {psBusy ? 'One moment...' : 'Accept private show'}
              </button>
              <button
                onClick={() => void respondPrivateShow(false)}
                disabled={psBusy}
                className="flex min-h-[48px] w-full items-center justify-center rounded-2xl bg-white/10 px-4 py-3 text-sm font-semibold text-white disabled:opacity-60"
              >
                Decline
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Fan club sheet: the viewer's fan standing and today's
          missions with this host. */}
      {fanClubOpen && hostId && (
        <FanClubSheet
          hostId={hostId}
          hostName={hostName}
          onClose={() => setFanClubOpen(false)}
        />
      )}

      {/* Fan club prompt: once per session, after 90 seconds of
          watching, a non-member is offered the fan club in the
          room. The component owns its timing and memory; the
          page only lends it the pager lock while it is open. */}
      {!isHostMe && myId && hostId && (
        <FanClubPrompt
          sessionId={id}
          hostId={hostId}
          hostName={hostName}
          possessive={pro ? pro.possessiveMid : 'their'}
          onOpenChange={setFanPromptOpen}
        />
      )}

      {/* Consent sheet: one time per account, over the room on
          first entry, until the house rules are acknowledged.
          The room connects behind it; the pager stays locked
          while it is up (consentPending feeds pagerLocked). */}
      {consentPending && (
        <ConsentSheet onDone={() => setConsentPending(false)} />
      )}

      {/* Audience sheet: top gifters + watching now, behind the
          avatar stack at the top of the stage. */}
      {audienceOpen && (
        <AudienceSheet
          sessionId={id}
          tab={audienceTab}
          onTabChange={setAudienceTab}
          audience={audience}
          viewerCount={viewerCount}
          hostId={hostId}
          myId={myId}
          onClose={() => setAudienceOpen(false)}
          sheetRef={audienceSheetRef}
          handleProps={audienceHandleProps}
        />
      )}

      {/* Moderation sheet: tap a name in chat (components/live/room/ModSheet) */}
      {modTarget && (
        <ModSheet
          target={modTarget}
          isHost={isHostMe}
          perms={isHostMe ? null : myModPerms}
          targetIsModerator={modTargetIsMod}
          onDelete={handleModDelete}
          onMute={handleModMute}
          onKick={handleModKick}
          onBlock={handleModBlock}
          onBanAll={handleModBanAll}
          onToggleModerator={handleModToggleModerator}
          onPin={handleModPinComment}
          onClose={() => setModTarget(null)}
        />
      )}

      {/* Stream controls panel: video quality for every viewer, plus
          the host and moderator controls below it. */}
      {panelOpen && (
        <div className="absolute inset-0 z-30 flex items-end justify-center bg-black/60" onClick={() => setPanelOpen(false)}>
          <div
            className="max-h-[85%] w-full overflow-y-auto rounded-t-3xl border-t border-white/10 bg-live-surface p-5 pb-[max(2rem,env(safe-area-inset-bottom))]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <p className="text-sm font-bold text-white">Stream controls</p>
              <button onClick={() => setPanelOpen(false)} aria-label="Close controls" className="flex h-11 w-11 items-center justify-center rounded-full text-white/50 hover:bg-white/10 -mr-2">
                <X className="h-5 w-5" />
              </button>
            </div>
            {!isHostMe && canModerate && (
              <p className="mt-2 text-sm text-white/55">
                You are a moderator here. Tap a name in chat to delete a message or mute its author.
              </p>
            )}
            {/* Video quality (all viewers) */}
            <div className="mt-4">
              <p className="text-[11px] font-bold uppercase tracking-wide text-white/40">Video quality</p>
              <div className="mt-2 grid grid-cols-4 gap-2">
                {QUALITY_OPTIONS.map((o) => (
                  <button
                    key={o.value}
                    onClick={() => chooseQuality(o.value)}
                    className={
                      qualityChoice === o.value
                        ? 'min-h-[44px] rounded-xl bg-primary px-2 py-2 text-sm font-bold text-white'
                        : 'min-h-[44px] rounded-xl bg-white/10 px-2 py-2 text-sm font-semibold text-white'
                    }
                  >
                    {o.label}
                  </button>
                ))}
              </div>
              <p className="mt-2 text-sm text-white/55">
                Auto adjusts to your network strength. High, Medium and Low cap the picture quality for
                this device.
              </p>
              {/* Save data (Phase 2, item 2.4): audio only plus
                  the poster, remembered per device. */}
              <div className="mt-4 flex items-center gap-3">
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-1 text-sm font-semibold text-white">
                    {LIVE_COPY.saveData}
                    <HelpTip text={LIVE_COPY.saveDataHint} />
                  </p>
                  <p className="mt-0.5 text-sm text-white/55">
                    Sound only, with the poster on screen.
                  </p>
                </div>
                <button
                  onClick={() => chooseSaveData(!saveData)}
                  aria-pressed={saveData}
                  aria-label={LIVE_COPY.saveData}
                  className={`flex h-8 w-14 shrink-0 items-center rounded-full p-1 transition-colors ${
                    saveData ? 'bg-primary' : 'bg-white/15'
                  }`}
                >
                  <span
                    className={`h-6 w-6 rounded-full bg-white transition-transform ${
                      saveData ? 'translate-x-6' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>
              {/* Gift sounds (Phase 2, item 2.5): the same switch
                  the gift panel carries; both read one setting. */}
              <div className="mt-4 flex items-center gap-3">
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-1 text-sm font-semibold text-white">
                    {LIVE_COPY.giftSounds}
                    <HelpTip text={LIVE_COPY.giftSoundsHint} />
                  </p>
                  <p className="mt-0.5 text-sm text-white/55">
                    Soft sounds when gifts land on screen.
                  </p>
                </div>
                <button
                  onClick={() => setGiftSoundsOn(!giftSoundsOn)}
                  aria-pressed={giftSoundsOn}
                  aria-label={LIVE_COPY.giftSounds}
                  className={`flex h-8 w-14 shrink-0 items-center rounded-full p-1 transition-colors ${
                    giftSoundsOn ? 'bg-primary' : 'bg-white/15'
                  }`}
                >
                  <span
                    className={`h-6 w-6 rounded-full bg-white transition-transform ${
                      giftSoundsOn ? 'translate-x-6' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>
            </div>
            {isHostMe && (
              <div className="mt-4 space-y-5">
                {/* Soft glow: the softening strength for the
                    WebGL glow (Phase 2, item 2.6). The on and off
                    switch itself lives on the host dock, beside
                    the camera controls, as it always has. */}
                {glowSupported && (
                  <div id="panel-sec-glow" className="scroll-mt-2">
                    <p className="flex items-center gap-1 text-[11px] font-bold uppercase tracking-wide text-white/40">
                      {LIVE_COPY.skinSoftening}
                      <HelpTip text={LIVE_COPY.skinSofteningHint} />
                    </p>
                    <div className="mt-2 flex items-center gap-3">
                      <input
                        type="range"
                        min={0}
                        max={60}
                        step={5}
                        value={glowSoften}
                        aria-label={LIVE_COPY.skinSoftening}
                        onChange={(e) => {
                          const v = Number(e.target.value)
                          setGlowSoften(v)
                          glowSoftenRef.current = v / 100
                        }}
                        className="min-h-[44px] flex-1 accent-[#AC244D]"
                      />
                      <span className="w-10 shrink-0 text-right text-sm font-semibold text-white">
                        {glowSoften}%
                      </span>
                    </div>
                    <p className="mt-1 text-sm text-white/55">
                      {glowOn
                        ? 'Applies to your glow picture right away.'
                        : 'Turn Soft glow on beside your camera to use it.'}
                    </p>
                  </div>
                )}

                {/* Chat settings: who can comment, plus slow mode */}
                <div id="panel-sec-chat" className="scroll-mt-2">
                  <p className="flex items-center gap-1 text-[11px] font-bold uppercase tracking-wide text-white/40">
                    Who can comment
                    <HelpTip text="Choose who can comment in this live. It takes effect right away, and you and your moderators can always comment." />
                  </p>
                  <div className="mt-2 space-y-2">
                    {CHAT_MODES.map((m) => (
                      <button
                        key={m.value}
                        onClick={() => void applyChatMode(m.value)}
                        aria-pressed={chatMode === m.value}
                        className={
                          chatMode === m.value
                            ? 'w-full rounded-2xl bg-primary px-4 py-3 text-left'
                            : 'w-full rounded-2xl bg-white/10 px-4 py-3 text-left'
                        }
                      >
                        <span className="block text-sm font-bold text-white">{m.label}</span>
                        <span
                          className={`mt-0.5 block text-sm ${
                            chatMode === m.value ? 'text-white/80' : 'text-white/55'
                          }`}
                        >
                          {m.help}
                        </span>
                      </button>
                    ))}
                  </div>
                  <p className="mt-4 text-[11px] font-bold uppercase tracking-wide text-white/40">Slow mode</p>
                  <select
                    value={slowSel}
                    onChange={async (e) => {
                      const v = Number(e.target.value)
                      setSlowSel(v)
                      try {
                        await callModerate({ action: 'set_slow', slowModeSeconds: v })
                        setPanelMsg(v === 0 ? 'Slow mode off.' : `Slow mode set to ${v}s.`)
                      } catch (err) {
                        setPanelMsg(err instanceof Error ? err.message : 'Could not set slow mode')
                      }
                    }}
                    className="mt-2 min-h-[44px] w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-base text-white placeholder:text-white/35 outline-none focus:border-primary md:text-sm"
                  >
                    <option value={0}>Off</option>
                    <option value={5}>5 seconds between messages</option>
                    <option value={10}>10 seconds between messages</option>
                    <option value={30}>30 seconds between messages</option>
                  </select>
                </div>

                {/* Pin */}
                <div id="panel-sec-pin" className="scroll-mt-2">
                  <p className="text-[11px] font-bold uppercase tracking-wide text-white/40">Pinned message</p>
                  {pinEditing ? (
                    <div className="mt-2 flex gap-2">
                      <input
                        value={pinDraft}
                        onChange={(e) => setPinDraft(e.target.value)}
                        maxLength={200}
                        placeholder="Pin a message for viewers"
                        className="min-w-0 min-h-[44px] flex-1 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-base text-white placeholder:text-white/35 outline-none focus:border-primary md:text-sm"
                      />
                      <button
                        onClick={async () => {
                          try {
                            await callModerate({ action: 'set_pin', pinnedText: pinDraft })
                            setPinnedText(pinDraft.trim() || null)
                            setPinEditing(false)
                            setPanelMsg('Pin updated.')
                          } catch (e) {
                            setPanelMsg(e instanceof Error ? e.message : 'Could not set pin')
                          }
                        }}
                        className="shrink-0 min-h-[44px] rounded-xl bg-primary px-4 py-2 text-sm font-bold text-white"
                      >
                        Save
                      </button>
                    </div>
                  ) : (
                    <div className="mt-2 flex items-center gap-2">
                      <p className="min-w-0 flex-1 truncate text-sm text-white">
                        {pinnedText || 'No pin yet'}
                      </p>
                      <button
                        onClick={() => {
                          setPinDraft(pinnedText ?? '')
                          setPinEditing(true)
                        }}
                        className="shrink-0 min-h-[44px] rounded-xl bg-white/10 px-3 py-2 text-sm font-semibold text-white"
                      >
                        {pinnedText ? 'Edit pin' : 'Add pin'}
                      </button>
                      {pinnedText && (
                        <button
                          onClick={async () => {
                            try {
                              await callModerate({ action: 'set_pin', pinnedText: '' })
                              setPinnedText(null)
                              setPinDraft('')
                              setPanelMsg('Pin cleared.')
                            } catch (e) {
                              setPanelMsg(e instanceof Error ? e.message : 'Could not clear pin')
                            }
                          }}
                          className="shrink-0 min-h-[44px] rounded-xl bg-red-500/15 px-3 py-2 text-sm font-semibold text-red-300"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Blocked words */}
                <div id="panel-sec-words" className="scroll-mt-2">
                  <p className="text-[11px] font-bold uppercase tracking-wide text-white/40">Blocked words</p>
                  <div className="mt-2 flex gap-2">
                    <input
                      value={blockedDraft}
                      onChange={(e) => setBlockedDraft(e.target.value)}
                      placeholder="Comma separated words"
                      className="min-w-0 min-h-[44px] flex-1 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-base text-white placeholder:text-white/35 outline-none focus:border-primary md:text-sm"
                    />
                    <button
                      onClick={async () => {
                        try {
                          await callModerate({
                            action: 'set_blocked_words',
                            blockedWords: blockedDraft.split(',').map((w) => w.trim()).filter(Boolean),
                          })
                          setPanelMsg('Blocked words saved.')
                        } catch (e) {
                          setPanelMsg(e instanceof Error ? e.message : 'Could not save words')
                        }
                      }}
                      className="shrink-0 min-h-[44px] rounded-xl bg-primary px-4 py-2 text-sm font-bold text-white"
                    >
                      Save
                    </button>
                  </div>
                </div>

                {/* Moderators */}
                <div id="panel-sec-mods" className="scroll-mt-2">
                  <p className="text-[11px] font-bold uppercase tracking-wide text-white/40">Moderators</p>
                  <div className="mt-2 flex gap-2">
                    <input
                      value={modUsername}
                      onChange={(e) => setModUsername(e.target.value)}
                      placeholder="Username"
                      className="min-w-0 min-h-[44px] flex-1 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-base text-white placeholder:text-white/35 outline-none focus:border-primary md:text-sm"
                    />
                    <button
                      onClick={async () => {
                        if (!modUsername.trim()) return
                        try {
                          await callModerate({ action: 'appoint_mod', targetUsername: modUsername.trim() })
                          setPanelMsg(`@${modUsername.trim()} is now a moderator.`)
                          setModUsername('')
                          void loadPanelMods()
                        } catch (e) {
                          setPanelMsg(e instanceof Error ? e.message : 'Could not appoint')
                        }
                      }}
                      className="shrink-0 min-h-[44px] rounded-xl bg-primary px-4 py-2 text-sm font-bold text-white"
                    >
                      Appoint
                    </button>
                    <button
                      onClick={async () => {
                        if (!modUsername.trim()) return
                        try {
                          await callModerate({ action: 'remove_mod', targetUsername: modUsername.trim() })
                          setPanelMsg(`@${modUsername.trim()} is no longer a moderator.`)
                          setModUsername('')
                          void loadPanelMods()
                        } catch (e) {
                          setPanelMsg(e instanceof Error ? e.message : 'Could not remove')
                        }
                      }}
                      className="shrink-0 min-h-[44px] rounded-xl bg-white/10 px-3 py-2 text-sm font-semibold text-white"
                    >
                      Remove
                    </button>
                  </div>
                  {panelMods.length > 0 && (
                    <div className="mt-3 space-y-3">
                      {panelMods.map((mod) => (
                        <div
                          key={mod.userId}
                          className="rounded-2xl bg-white/5 px-3.5 py-3 ring-1 ring-white/10"
                        >
                          <p className="text-sm font-semibold text-white">{mod.name}</p>
                          <p className="mt-0.5 text-sm text-white/50">
                            What this moderator may do in your lives.
                          </p>
                          <div className="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-2.5">
                            {MOD_PERM_KEYS.map((key) => (
                              <div key={key} className="flex items-center justify-between gap-2">
                                <span className="text-sm text-white/70">{MOD_PERM_LABELS[key]}</span>
                                <button
                                  role="switch"
                                  aria-checked={mod.perms[key]}
                                  aria-label={`${MOD_PERM_LABELS[key]} for ${mod.name}`}
                                  onClick={() => void toggleModPerm(mod, key)}
                                  className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${
                                    mod.perms[key] ? 'bg-gold' : 'bg-white/20'
                                  }`}
                                >
                                  <span
                                    className={`absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition-all ${
                                      mod.perms[key] ? 'left-[22px]' : 'left-0.5'
                                    }`}
                                  />
                                </button>
                              </div>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Guests: who may ask onto the stage, the
                    requests waiting on you, and who is on stage
                    now. Accepting grants publishing on the
                    guest's existing connection (guests route);
                    there is no reconnect and no new token. */}
                <div id="panel-sec-guests" className="scroll-mt-2">
                  <p className="flex items-center gap-1 text-[11px] font-bold uppercase tracking-wide text-white/40">
                    Guests
                    <HelpTip text="Guests join your stage from inside this live. Voice guests are heard by everyone; verified Companions can also join on camera. You approve every guest, and removing one ends their stage time at once." />
                  </p>
                  <div className="mt-2 grid grid-cols-3 gap-2">
                    {GUEST_POLICY_OPTIONS.map((o) => (
                      <button
                        key={o.value}
                        onClick={() => void setGuestPolicyAction(o.value)}
                        aria-pressed={guestPolicy === o.value}
                        className={
                          guestPolicy === o.value
                            ? 'min-h-[44px] rounded-xl bg-primary px-2 py-2 text-sm font-bold text-white'
                            : 'min-h-[44px] rounded-xl bg-white/10 px-2 py-2 text-sm font-semibold text-white'
                        }
                      >
                        {o.label}
                      </button>
                    ))}
                  </div>
                  <p className="mt-2 text-sm text-white/55">
                    {GUEST_POLICY_OPTIONS.find((o) => o.value === guestPolicy)?.help}
                  </p>
                  {guestListsJsx}
                  <p className="mt-4 flex items-center gap-1 text-sm font-semibold text-white/70">
                    Invite a Companion
                    <HelpTip text="Invite a verified Companion by username. When she accepts, she joins this live on camera beside you." />
                  </p>
                  <div className="mt-2 flex gap-2">
                    <input
                      value={cohostUsername}
                      onChange={(e) => setCohostUsername(e.target.value)}
                      placeholder="Username to invite"
                      className="min-w-0 min-h-[44px] flex-1 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-base text-white placeholder:text-white/35 outline-none focus:border-primary md:text-sm"
                    />
                    <button
                      onClick={async () => {
                        if (!cohostUsername.trim()) return
                        const uname = cohostUsername.trim()
                        try {
                          await guestPost({ action: 'invite', username: uname })
                          setPanelMsg(`Co-host invite sent to @${uname}.`)
                          setCohostUsername('')
                        } catch (e) {
                          setPanelMsg(
                            e instanceof Error ? e.message : 'Invite failed'
                          )
                        }
                        void loadGuests()
                      }}
                      className="shrink-0 min-h-[44px] rounded-xl bg-primary px-4 py-2 text-sm font-bold text-white"
                    >
                      Invite
                    </button>
                  </div>
                </div>

                {/* Live Match */}
                <div id="panel-sec-match" className="scroll-mt-2">
                  <p className="flex items-center gap-1 text-[11px] font-bold uppercase tracking-wide text-white/40">
                    Live Match
                    <HelpTip text="A Live Match is a timed gift contest with another live Companion. She joins your stage, viewers gift either side, and the host with the most gift points when the clock runs out wins. Every gift still pays out as normal earnings." />
                  </p>
                  {match && match.status === 'pending' ? (
                    <p className="mt-2 text-sm text-white">
                      Invite sent to {match.hostB.name}. Waiting for her to answer.
                    </p>
                  ) : match && match.status === 'active' ? (
                    <div className="mt-2">
                      <p className="text-sm text-white">
                        Match running against{' '}
                        {match.hostA.id === myId ? match.hostB.name : match.hostA.name}. Most
                        gift points when the clock runs out wins.
                      </p>
                      <button
                        onClick={() => void leaveMatch()}
                        disabled={matchBusy}
                        className="mt-2 min-h-[44px] w-full rounded-xl bg-white/10 px-4 py-2 text-sm font-bold text-white disabled:opacity-40"
                      >
                        Leave match
                      </button>
                    </div>
                  ) : matchOptions.length === 0 ? (
                    <p className="mt-2 text-sm text-white/55">No other Companions are live right now.</p>
                  ) : (
                    <div className="mt-2 space-y-2">
                      <div className="flex gap-2">
                        <select
                          value={matchPick}
                          onChange={(e) => setMatchPick(e.target.value)}
                          className="min-w-0 min-h-[44px] flex-1 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-base text-white placeholder:text-white/35 outline-none focus:border-primary md:text-sm"
                        >
                          <option value="">Pick a Companion</option>
                          {matchOptions.map((o) => (
                            <option key={o.userId} value={o.userId}>
                              {o.name}: {o.title}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="flex gap-2">
                        {[3, 5, 10].map((m) => (
                          <button
                            key={m}
                            onClick={() => setMatchMinutes(m)}
                            aria-pressed={matchMinutes === m}
                            className={
                              matchMinutes === m
                                ? 'min-h-[44px] flex-1 rounded-xl bg-primary px-3 py-2 text-sm font-bold text-white'
                                : 'min-h-[44px] flex-1 rounded-xl bg-white/10 px-3 py-2 text-sm font-semibold text-white'
                            }
                          >
                            {m} min
                          </button>
                        ))}
                        <button
                          disabled={!matchPick || matchBusy}
                          onClick={async () => {
                            try {
                              const j = await matchPost({
                                action: 'invite',
                                sessionId: id,
                                targetUserId: matchPick,
                                durationMinutes: matchMinutes,
                              })
                              if (j.match) setMatch(j.match)
                              const picked = matchOptions.find((o) => o.userId === matchPick)
                              setPanelMsg(
                                `Match invite sent to ${picked?.name ?? 'your opponent'}.`
                              )
                            } catch (e) {
                              setPanelMsg(e instanceof Error ? e.message : 'Could not send the invite')
                            }
                          }}
                          className="shrink-0 min-h-[44px] rounded-xl bg-red-600 px-4 py-2 text-sm font-bold text-white disabled:opacity-40"
                        >
                          Invite
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Live goal: one goal for this live, a count of
                    one gift or a total in coins, with the reward
                    line viewers chase. Progress is advanced by
                    the money function, never edited here. */}
                <div id="panel-sec-goal" className="scroll-mt-2">
                  <p className="flex items-center gap-1 text-[11px] font-bold uppercase tracking-wide text-white/40">
                    Live goal
                    <HelpTip text="Set one goal for this live. Viewers see it under your name and chase it with gifts; when it lands, your reward line shows to everyone." />
                  </p>
                  {goal && goal.status === 'active' ? (
                    <div className="mt-2 rounded-2xl bg-white/5 px-4 py-3 ring-1 ring-white/10">
                      <p className="text-sm font-bold text-white">
                        {goal.giftId
                          ? `${formatCompactCount(goal.progressQty)} of ${formatCompactCount(goal.targetQty ?? 0)} ${goal.giftName ?? 'gifts'}`
                          : `${formatCompactCount(goal.progressCoins)} of ${formatCompactCount(goal.targetCoins ?? 0)} coins`}
                      </p>
                      {goal.rewardText && (
                        <p className="mt-0.5 text-sm text-white/55">
                          When viewers reach it, {goal.rewardText}
                        </p>
                      )}
                      <button
                        onClick={() => void cancelGoal()}
                        disabled={goalBusy}
                        className="mt-3 min-h-[44px] w-full rounded-xl bg-white/10 px-4 py-2 text-sm font-bold text-white disabled:opacity-40"
                      >
                        {goalBusy ? 'Cancelling...' : 'Cancel goal'}
                      </button>
                    </div>
                  ) : (
                    <div className="mt-2 space-y-2">
                      {goal?.status === 'done' && (
                        <p className="text-sm font-semibold text-gold">
                          Your last goal was reached. Set a new one whenever you like.
                        </p>
                      )}
                      {goalPresets.length > 0 && (
                        <div>
                          <p className="text-[11px] font-semibold uppercase tracking-wide text-white/40">
                            Use a preset
                          </p>
                          <div className="mt-1.5 flex flex-wrap gap-2">
                            {goalPresets.map((p, i) => (
                              <button
                                key={i}
                                type="button"
                                onClick={() => applyGoalPreset(p)}
                                className="min-h-[44px] rounded-full bg-white/10 px-4 py-2 text-sm font-semibold text-white"
                              >
                                {p.giftId
                                  ? `${catalog.find((g) => g.id === p.giftId)?.name ?? 'Gift'} ×${p.targetQty ?? 0}`
                                  : `${(p.targetCoins ?? 0).toLocaleString()} coins`}
                              </button>
                            ))}
                          </div>
                          <p className="mt-1 text-[11px] leading-snug text-white/40">
                            Saved in your Live Center. Tapping one fills the goal form below.
                          </p>
                        </div>
                      )}
                      <div className="flex gap-2">
                        <button
                          onClick={() => setGoalMode('gift')}
                          aria-pressed={goalMode === 'gift'}
                          className={
                            goalMode === 'gift'
                              ? 'min-h-[44px] flex-1 rounded-xl bg-primary px-3 py-2 text-sm font-bold text-white'
                              : 'min-h-[44px] flex-1 rounded-xl bg-white/10 px-3 py-2 text-sm font-semibold text-white'
                          }
                        >
                          One gift
                        </button>
                        <button
                          onClick={() => setGoalMode('coins')}
                          aria-pressed={goalMode === 'coins'}
                          className={
                            goalMode === 'coins'
                              ? 'min-h-[44px] flex-1 rounded-xl bg-primary px-3 py-2 text-sm font-bold text-white'
                              : 'min-h-[44px] flex-1 rounded-xl bg-white/10 px-3 py-2 text-sm font-semibold text-white'
                          }
                        >
                          Coin total
                        </button>
                      </div>
                      {goalMode === 'gift' ? (
                        <div className="flex gap-2">
                          <select
                            value={goalGiftId || catalog[0]?.id || ''}
                            onChange={(e) => setGoalGiftId(e.target.value)}
                            aria-label="Goal gift"
                            className="min-w-0 min-h-[44px] flex-1 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-base text-white outline-none focus:border-primary md:text-sm"
                          >
                            {catalog.map((g) => (
                              <option key={g.id} value={g.id}>
                                {g.name} ({g.coin_cost} coins)
                              </option>
                            ))}
                          </select>
                          <input
                            value={goalQty}
                            onChange={(e) => setGoalQty(e.target.value.replace(/[^0-9]/g, ''))}
                            inputMode="numeric"
                            aria-label="How many"
                            placeholder="How many"
                            className="w-24 min-h-[44px] rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-base text-white placeholder:text-white/35 outline-none focus:border-primary md:text-sm"
                          />
                        </div>
                      ) : (
                        <input
                          value={goalCoins}
                          onChange={(e) => setGoalCoins(e.target.value.replace(/[^0-9]/g, ''))}
                          inputMode="numeric"
                          aria-label="Coin target"
                          placeholder="Coin target, for example 500"
                          className="w-full min-h-[44px] rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-base text-white placeholder:text-white/35 outline-none focus:border-primary md:text-sm"
                        />
                      )}
                      <label className="block">
                        <span className="flex items-center gap-1 text-sm font-medium text-white/70">
                          Reward when it lands
                          <HelpTip text="Say what viewers get when the goal lands. No meetings, no contact details." />
                        </span>
                        <input
                          value={goalReward}
                          onChange={(e) => setGoalReward(e.target.value)}
                          maxLength={200}
                          placeholder="For example: I will sing your requests for ten minutes"
                          className="mt-1 w-full min-h-[44px] rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-base text-white placeholder:text-white/35 outline-none focus:border-primary md:text-sm"
                        />
                      </label>
                      <button
                        onClick={() => void submitGoal()}
                        disabled={goalBusy || (goalMode === 'gift' ? !goalQty : !goalCoins)}
                        className="min-h-[44px] w-full rounded-xl bg-gold px-4 py-2 text-sm font-bold text-charcoal disabled:opacity-40"
                      >
                        {goalBusy ? 'Setting...' : 'Set goal'}
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}
            {/* Guests, moderator view: a moderator holding the
                guests perm works the same requests and stage
                lists; the policy picker stays the host's. */}
            {!isHostMe && canManageGuests && (
              <div id="panel-sec-guests" className="mt-5 scroll-mt-2">
                <p className="flex items-center gap-1 text-[11px] font-bold uppercase tracking-wide text-white/40">
                  Guests
                  <HelpTip text="Guest requests for this live. Accepting puts the guest on stage at once; removing one ends their stage time at once." />
                </p>
                {guestListsJsx}
              </div>
            )}
            {/* Support: the host's private door to the trust
                team, the same HelpSheet her profile settings
                carry. It opens a safety ticket only she and the
                support team can see; nobody in the room is told
                anything. */}
            {isHostMe && (
              <div className="mt-5">
                <p className="text-[11px] font-bold uppercase tracking-wide text-white/40">Support</p>
                <div className="mt-2 rounded-2xl bg-white/5 px-2 py-1 ring-1 ring-white/10">
                  <HelpSheet variant="dark" />
                </div>
              </div>
            )}
            {panelMsg && <p className="mt-4 text-center text-sm font-medium text-white/55">{panelMsg}</p>}
          </div>
        </div>
      )}

      {/* Gift FX: float lane, bursts, stage, takeovers (GiftFx.tsx) */}
      <GiftFxLayer ref={fxRef} myId={myId} />

      {/* Floating hearts */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        {hearts.map((h) => (
          <span
            key={h.id}
            className="float-heart absolute bottom-24 text-2xl"
            style={{ left: `${h.x}%` }}
          >
            <Heart className="h-7 w-7 fill-primary text-primary drop-shadow-lg" />
          </span>
        ))}
        {bursts.map((b) => (
          <span
            key={b.id}
            className="burst-heart absolute"
            style={
              {
                left: `${b.x}%`,
                top: `${b.y}%`,
                '--tilt': `${b.tilt}deg`,
              } as React.CSSProperties
            }
          >
            <Heart className="h-20 w-20 fill-primary text-white drop-shadow-2xl" />
          </span>
        ))}
      </div>

      {/* No swipe-up teaching pill: the gesture is the habit users
          already bring from TikTok, so the room just honours it.
          The swipe itself, and its end-of-feed note, live in the
          LivePager now (components/live/feed/LivePager). */}

      {/* Legibility scrim: comments float over the video */}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-64 bg-gradient-to-t from-black/60 via-black/25 to-transparent" />

      {/* Floating chat: join chips plus the windowed comment
          feed over the stage (components/live/room/ChatFeed). */}
      <ChatFeed
        messages={visibleMessages}
        joins={joins}
        hostId={hostId}
        fanIds={fanIds}
        canModerate={canModerate}
        onModTarget={(m) => setModTarget(m)}
        emotes={clubEmotes}
        canUseEmotes={canUseEmotes}
        badgeColor={clubBadgeColor}
        onJoinClub={() => setFanClubOpen(true)}
      />

      {/* Gate notice: leak scan, blocked word, mute, or slow mode */}
      {chatBlocked && (
        <div className="absolute inset-x-3 bottom-[4.5rem] z-30 animate-pop-in rounded-2xl bg-red-500/95 px-4 py-2.5 text-center text-sm font-semibold text-white shadow-lg lg:hidden">
          {chatBlocked}
        </div>
      )}

      {/* Co-host invitation prompt */}
      {cohostInvite === 'invited' && (
        <div className="absolute inset-x-3 bottom-36 z-30 rounded-2xl border border-white/10 bg-live-surface p-4 shadow-xl lg:mx-auto lg:max-w-md">
          <p className="text-sm font-bold text-white">Co-host invitation</p>
          <p className="mt-0.5 text-sm text-white/60">
            {hostName} invited you to publish in this stream. Your camera and mic will go live to
            every viewer.
          </p>
          <div className="mt-3 flex gap-2">
            <button
              onClick={acceptCohost}
              disabled={cohostBusy}
              className="flex-1 min-h-[44px] rounded-full bg-primary py-2.5 text-sm font-bold text-white disabled:opacity-50"
            >
              {cohostBusy ? 'Connecting…' : 'Accept and go live'}
            </button>
            <button
              onClick={declineCohost}
              className="min-h-[44px] rounded-full bg-white/10 px-5 py-2.5 text-sm font-semibold text-white"
            >
              Decline
            </button>
          </div>
        </div>
      )}

      {/* On stage as a guest: my standing line, my mic switch,
          and the way off the stage. Leaving unpublishes at once
          and the route revokes the grant behind it. */}
      {amGuest && (
        <div className="absolute inset-x-3 bottom-24 z-30 flex items-center gap-2.5 rounded-2xl border border-white/10 bg-live-surface px-4 py-3 shadow-xl lg:mx-auto lg:max-w-md">
          <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-red-500" aria-hidden />
          <p className="min-w-0 flex-1 text-sm font-semibold text-white">
            You are live as a guest
          </p>
          <button
            onClick={() => void toggleGuestMic()}
            aria-label={guestMicMuted ? 'Unmute my microphone' : 'Mute my microphone'}
            className="flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-full bg-white/10 px-3.5 py-2 text-sm font-semibold text-white"
          >
            {guestMicMuted ? <Mic className="h-4 w-4" /> : <MicOff className="h-4 w-4" />}
            {guestMicMuted ? 'Unmute' : 'Mute'}
          </button>
          <button
            onClick={() => void leaveGuest()}
            className="min-h-[44px] shrink-0 rounded-full bg-red-600 px-4 py-2 text-sm font-bold text-white"
          >
            Leave
          </button>
        </div>
      )}

      {/* Bottom bar: comment input only. Gift and like moved to
          the right rail (components/live/room/BottomBar). */}
      <BottomBar
        draft={draft}
        onDraftChange={setDraft}
        onSend={sendChat}
        showEmoji={showLiveEmoji}
        onToggleEmoji={() => setShowLiveEmoji((v) => !v)}
        onPickEmoji={(g) => setDraft((prev) => (prev + g).slice(0, 200))}
      />

      {/* Safety hold, viewer side: the whole stage is covered
          and every action under it (chat input, gift rail, like)
          is out of reach until an admin resumes the live or it
          ends. The top bar stays above the cover, so leaving is
          always possible. Her publishing is untouched; only the
          audience's view is paused. */}
      {heldViewer && (
        <div className="absolute inset-0 z-[25] flex flex-col items-center justify-center bg-live-void/95 px-8 text-center">
          <span className="flex h-16 w-16 items-center justify-center rounded-full bg-white/10 text-champagne">
            <ShieldAlert className="h-7 w-7" />
          </span>
          <p className="mt-4 max-w-[300px] text-base font-bold leading-relaxed text-white">
            {LIVE_COPY.safetyHold}
          </p>
          <p className="mt-2 max-w-[300px] text-sm leading-relaxed text-white/60">
            {LIVE_COPY.safetyHoldStay}
          </p>
        </div>
      )}

      {/* Safety hold, host side: a banner, not a cover. She
          keeps presenting and keeps every control; only her
          audience's view is paused. */}
      {safetyHold && isHostMe && (
        <div className="absolute inset-x-3 top-[calc(max(env(safe-area-inset-top),12px)+64px)] z-30 flex justify-center">
          <span className="flex items-center gap-2 rounded-full bg-amber-500/95 px-4 py-2 text-sm font-semibold text-charcoal shadow-lg">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            {LIVE_COPY.safetyHoldHost}
          </span>
        </div>
      )}

      {/* Gift store sheet (components/live/GiftPanel.tsx) */}
      {giftOpen && (
        <GiftPanel
          catalog={catalog}
          balance={balance}
          hostName={hostName}
          cohosts={giftCohosts}
          giftMenu={hostGiftMenu}
          initialGiftId={barGiftId ?? giftReturnId}
          initialRecipientId={
            giftSidePick && giftSidePick !== hostId ? giftSidePick : null
          }
          initialView={giftPanelView}
          onSend={sendGiftTracked}
          onComboSummary={handleComboSummary}
          onBuyCoinsStart={stashGiftReturn}
          onBalanceRefresh={refreshBalance}
          onClose={() => { setGiftOpen(false); setBarGiftId(null) }}
        />
      )}

      {/* Local keyframe styles */}
      <style jsx>{`
        .float-heart {
          animation: floatUp 1.4s ease-out forwards;
        }
        .burst-heart {
          animation: burstPop 0.95s ease-out forwards;
          will-change: transform, opacity;
        }
        @keyframes burstPop {
          0% {
            transform: translate(-50%, -50%) scale(0) rotate(0deg);
            opacity: 0;
          }
          16% {
            transform: translate(-50%, -50%) scale(1.3) rotate(var(--tilt, 0deg));
            opacity: 1;
          }
          30% {
            transform: translate(-50%, -50%) scale(0.95) rotate(var(--tilt, 0deg));
            opacity: 1;
          }
          100% {
            transform: translate(-50%, -150%) scale(1.05) rotate(var(--tilt, 0deg));
            opacity: 0;
          }
        }
        @keyframes floatUp {
          0% {
            transform: translateY(0) scale(0.6);
            opacity: 0;
          }
          15% {
            opacity: 1;
          }
          100% {
            transform: translateY(-46vh) scale(1.15) rotate(12deg);
            opacity: 0;
          }
        }
      `}</style>

      {/* Save data (Phase 2, item 2.4): while it is on, the
          poster stands in for the video and only the sound
          plays. Pointer events pass through, so the stage keeps
          its tap behaviour (like, audio unlock). */}
      {saveData && !isHostMe && (
        <div className="pointer-events-none absolute inset-0 z-[5] bg-live-void">
          {stream?.teaser_url || stream?.provider?.avatar_url ? (
            <img
              src={stream.teaser_url ?? stream?.provider?.avatar_url ?? ''}
              alt=""
              className="h-full w-full object-cover"
              draggable={false}
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center bg-live-surface">
              <span className="flex h-24 w-24 items-center justify-center rounded-full bg-primary font-display text-4xl font-bold text-white">
                {hostName[0]?.toUpperCase() ?? 'L'}
              </span>
            </div>
          )}
          <div className="absolute inset-x-0 bottom-28 flex justify-center lg:bottom-8">
            <span className="rounded-full bg-black/60 px-3 py-1.5 text-sm font-medium text-white/85 backdrop-blur-sm">
              {LIVE_COPY.saveDataOnStage}
            </span>
          </div>
        </div>
      )}

      </StageVideo>

        {/* Gift bar: always visible under the stage (desktop).
            On a safety hold it goes inert for viewers, matching
            the covered stage above it. */}
        <div className={`hidden h-[76px] shrink-0 items-center gap-2 border-t border-white/10 bg-live-void px-3 lg:flex ${heldViewer ? 'pointer-events-none opacity-40' : ''}`}>
          <div className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto">
            {catalog.map((g) => (
              <button
                key={g.id}
                onClick={() => sendGift(g)}
                disabled={sendingGift !== null}
                className={`flex min-h-[44px] shrink-0 flex-col items-center rounded-2xl border px-3 py-1 transition-all hover:border-primary/60 active:scale-95 disabled:opacity-50 ${
                  g.tier === 'mega'
                    ? 'border-gold/60 bg-gold/10'
                    : g.tier === 'luxury'
                      ? 'border-primary/50 bg-primary/10'
                      : 'border-white/10 bg-white/5'
                }`}
              >
                <GiftObjectIcon giftId={g.id} size={30} />
                <span className="text-sm font-medium leading-tight text-white">{g.name}</span>
                {sendingGift === g.id ? (
                  <span className="text-sm font-bold leading-tight text-gold">...</span>
                ) : (
                  <CoinPrice coins={g.coin_cost} className="text-sm font-bold leading-tight text-gold" twinClassName="ml-1 text-white/45" />
                )}
              </button>
            ))}
            {catalog.length === 0 && (
              <span className="text-sm text-white/40">Gift catalog unavailable.</span>
            )}
          </div>
          <span className="flex shrink-0 items-center gap-1 rounded-full bg-gold/15 px-3 py-1.5 text-sm font-bold text-gold">
            <span className="inline-block h-3 w-3 rounded-full bg-gold" />
            {balance === null ? '...' : <CoinPrice coins={balance} twinClassName="ml-1 text-gold/70" />}
          </span>
          <button
            onClick={() => openGiftPanel('gifts')}
            className="shrink-0 min-h-[44px] rounded-full bg-white/10 px-4 py-2.5 text-sm font-bold text-white transition-colors hover:bg-white/15"
          >
            All gifts
          </button>
          <Tooltip label="Like (hold for more)">
            <button
              {...likeHoldProps}
              onClick={() => tapLike(1)}
              aria-label="Like"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-primary text-white shadow-lg shadow-primary/40 active:scale-95"
            >
              <Heart className="h-5 w-5" />
            </button>
          </Tooltip>
        </div>
      </div>

      {/* Chat rail: host, viewers, top gifters, the full chat (desktop) */}
      <aside className="hidden w-[340px] shrink-0 flex-col border-l border-white/10 bg-live-void lg:flex">
        <div className="border-b border-white/10 p-4">
          <div className="flex items-center gap-3">
            {stream?.provider?.avatar_url ? (
              <img
                src={stream.provider.avatar_url}
                alt={hostName}
                className="h-11 w-11 rounded-full object-cover"
                draggable={false}
              />
            ) : (
              <span className="flex h-11 w-11 items-center justify-center rounded-full bg-primary font-bold text-white">
                {hostName[0]?.toUpperCase() ?? 'H'}
              </span>
            )}
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-bold text-white">{hostName}</p>
              <p className="truncate text-[11px] text-white/50">{stream?.title ?? 'Live stream'}</p>
            </div>
            <span className="flex shrink-0 items-center gap-1 rounded-md bg-red-600 px-2 py-1 text-[11px] font-bold tracking-wide text-white">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-white" /> LIVE
            </span>
          </div>
          <div className="mt-3 flex items-center gap-2">
            <span className="flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1.5 text-[11px] font-medium text-white">
              <Eye className="h-3.5 w-3.5" aria-hidden /> {formatCompactCount(viewerCount)} watching
            </span>
            <span className="flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1.5 text-[11px] font-medium text-white">
              <Heart className="h-3.5 w-3.5" aria-hidden /> {formatCompactCount(likes)} likes
            </span>
          </div>
          {pinnedText && (
            <p className="mt-3 rounded-xl bg-gold/15 px-3 py-2 text-sm font-medium text-gold">
              Pinned: {pinnedText}
            </p>
          )}
          {pinnedMessage && (
            <div className="mt-3 rounded-xl bg-white/10 px-3 py-2">
              <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-gold">
                {LIVE_COPY.pinnedByLabel}
                <HelpTip text={LIVE_COPY.pinnedHint} />
                {(isHostMe || myModPerms?.pin === true) && (
                  <button
                    onClick={() => void handleUnpinComment()}
                    className="ml-auto rounded-full bg-white/15 px-2.5 py-0.5 text-[11px] font-bold normal-case tracking-normal text-white active:scale-95"
                  >
                    {LIVE_COPY.unpin}
                  </button>
                )}
              </p>
              <p className="mt-1 text-sm leading-snug text-white">
                <span className="font-semibold">{pinnedMessage.name}: </span>
                {pinnedMessage.text}
              </p>
            </div>
          )}
        </div>

        <div className="border-b border-white/10 p-4">
          <GiftLeaderboard sessionId={id} />
        </div>

        <div
          ref={railChatRef}
          data-no-pager-swipe={true}
          onScroll={(e) => {
            const el = e.currentTarget
            railStickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
          }}
          className="min-h-0 flex-1 overflow-y-auto px-4 py-3"
        >
          <div className="flex flex-col gap-2">
            {visibleMessages.length === 0 && (
              <p className="text-sm text-white/40">No comments yet. Say the first hello.</p>
            )}
            {visibleMessages.map((m) => (
              <ChatFeedRow
                key={m.id}
                m={m}
                hostId={hostId}
                isFan={m.senderId ? fanIds.has(m.senderId) : false}
                canModerate={canModerate}
                onModTarget={(msg) => setModTarget(msg)}
                emotes={clubEmotes}
                canUseEmotes={canUseEmotes}
                badgeColor={clubBadgeColor}
                onJoinClub={() => setFanClubOpen(true)}
                variant="plain"
              />
            ))}
          </div>
        </div>

        {chatBlocked && (
          <p className="mx-3 mb-2 rounded-xl bg-red-500/95 px-3 py-2 text-center text-sm font-semibold text-white">
            {chatBlocked}
          </p>
        )}

        <div className={`relative flex items-center gap-2 border-t border-white/10 p-3 ${heldViewer ? 'pointer-events-none opacity-40' : ''}`}>
          {showLiveEmoji && (
            <div className="absolute inset-x-3 bottom-full z-30 mb-2">
              <EmojiPicker dark onPick={(g) => setDraft((prev) => (prev + g).slice(0, 200))} />
            </div>
          )}
          <div className="flex min-w-0 flex-1 items-center rounded-full bg-white/10">
            <button
              onClick={() => setShowLiveEmoji((v) => !v)}
              aria-label="Emoji"
              className="ml-1 flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white/70"
            >
              <Smile className="h-5 w-5" />
            </button>
            <input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && sendChat()}
              placeholder="Say something nice..."
              maxLength={200}
              className="min-w-0 min-h-[44px] flex-1 bg-transparent px-4 py-2.5 text-base md:text-sm text-white outline-none placeholder:text-white/40"
            />
            <Tooltip label="Send comment">
              <button
                onClick={sendChat}
                disabled={!draft.trim()}
                aria-label="Send comment"
                className="mr-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white disabled:opacity-40"
              >
                <Send className="h-4 w-4" />
              </button>
            </Tooltip>
          </div>
          <Tooltip label="Send a gift">
            <button
              onClick={() => openGiftPanel('gifts')}
              aria-label="Send a gift"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-primary text-white shadow-lg shadow-primary/40 active:scale-95"
            >
              <Gift className="h-5 w-5" />
            </button>
          </Tooltip>
          <Tooltip label="Like (hold for more)">
            <button
              {...likeHoldProps}
              onClick={() => tapLike(1)}
              aria-label="Like"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/10 text-white active:scale-95"
            >
              <Heart className="h-5 w-5" />
            </button>
          </Tooltip>
        </div>
      </aside>
    </div>
  )
}
