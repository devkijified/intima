/**
 * Live room plumbing shared by the room page: remote audio
 * playback, the browser sound unlock, and the reconnect loop.
 *
 * The room page's boot is woven through session loading, the
 * one-screen presence gate, realtime channels and the co-host
 * second connection, so the Room lifecycle itself stays in the
 * page for this wave. What lives here is the machinery the page
 * drives: where remote audio elements are kept, how the sound
 * unlock is remembered, and how a dropped connection retries.
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import type { RemoteTrack, Room } from 'livekit-client'

/* ------------------------- sound unlock state ------------------------ */

const SOUND_KEY = 'intima_live_sound'

/**
 * Module flag: has the viewer touched the stage yet in this app
 * session? Browsers only let a page start sound after a gesture,
 * so the room remembers the first pointerdown on the stage and
 * uses it to unlock audio without waiting for the pill.
 */
let gestureSeenFlag = false

export function noteStageGesture(): void {
  gestureSeenFlag = true
}

export function stageGestureSeen(): boolean {
  return gestureSeenFlag
}

/** True once sound has been unlocked in this browser session. */
export function soundRemembered(): boolean {
  try {
    return window.sessionStorage.getItem(SOUND_KEY) === '1'
  } catch {
    return false
  }
}

function rememberSound(): void {
  try {
    window.sessionStorage.setItem(SOUND_KEY, '1')
  } catch {
    /* storage unavailable; the pill still covers this session */
  }
}

/**
 * Ask the room to start audio playback. Resolves true when audio
 * can play afterwards, false when the browser still refuses (the
 * caller then shows the Tap to hear pill).
 */
export async function tryStartAudio(room: Room): Promise<boolean> {
  try {
    await room.startAudio()
  } catch {
    /* the browser refused; canPlaybackAudio below carries the truth */
  }
  return room.canPlaybackAudio
}

/* ---------------------------- reconnect loop ---------------------------- */

/** Backoff between re-mint-and-reconnect attempts, in milliseconds. */
export const RECONNECT_DELAYS_MS = [1000, 2000, 4000, 8000, 15000]

/**
 * Retries a dropped connection: re-mint the token and reconnect,
 * up to five attempts on the backoff ladder above. The page owns
 * the attempt itself (the token role differs for host, viewer and
 * co-host); this class owns the timing, the attempt count, and
 * the give-up call.
 */
export class ReconnectLoop {
  private timer: number | null = null
  private attempts = 0
  private running = false

  constructor(
    private readonly tryReconnect: () => Promise<boolean>,
    private readonly onGiveUp: () => void,
  ) {}

  /** Begin the ladder from the first delay. No-op when already running. */
  start(): void {
    if (this.running) return
    this.running = true
    this.attempts = 0
    this.schedule()
  }

  /** Abandon the ladder and start again from the first delay. */
  restart(): void {
    this.stop()
    this.start()
  }

  stop(): void {
    this.running = false
    if (this.timer !== null) {
      window.clearTimeout(this.timer)
      this.timer = null
    }
  }

  private schedule(): void {
    if (!this.running) return
    if (this.attempts >= RECONNECT_DELAYS_MS.length) {
      this.running = false
      this.onGiveUp()
      return
    }
    const delay = RECONNECT_DELAYS_MS[this.attempts]
    this.timer = window.setTimeout(() => {
      void this.run()
    }, delay)
  }

  private async run(): Promise<void> {
    if (!this.running) return
    this.attempts += 1
    let ok = false
    try {
      ok = await this.tryReconnect()
    } catch {
      ok = false
    }
    if (!this.running) return
    if (ok) {
      this.running = false
      return
    }
    this.schedule()
  }
}

/* --------------------------------- hook --------------------------------- */

export interface LiveRoomAudio {
  /** Hidden container the page renders inside the stage; remote audio elements live here. */
  audioBoxRef: RefObject<HTMLDivElement>
  /** True while the browser is blocking remote audio playback. */
  audioBlocked: boolean
  setAudioBlocked: (blocked: boolean) => void
  /** Attach a remote audio track so it can actually be heard. */
  attachAudio: (track: RemoteTrack) => void
  /** Detach and remove a remote audio track's element. */
  detachAudio: (track: RemoteTrack) => void
  /** Try to start audio on a room; remembers the unlock on success. */
  unlockAudio: (room: Room) => Promise<boolean>
}

/**
 * Remote audio bookkeeping for one room page. Audio elements are
 * created with track.attach() and parked in a hidden container;
 * until the page's live tree mounts, they wait on document.body
 * (an audio element with no controls is invisible anywhere) and
 * are moved into the container by the attach path once it exists.
 */
export function useLiveRoom(): LiveRoomAudio {
  const audioBoxRef = useRef<HTMLDivElement>(null)
  const audioElsRef = useRef(new Map<string, HTMLMediaElement>())
  const [audioBlocked, setAudioBlocked] = useState(false)

  const attachAudio = useCallback((track: RemoteTrack) => {
    const sid = track.sid
    if (!sid) return
    const els = audioElsRef.current
    if (els.has(sid)) return
    const el = track.attach() as HTMLMediaElement
    el.autoplay = true
    els.set(sid, el)
    const box = audioBoxRef.current
    if (box) box.appendChild(el)
    else document.body.appendChild(el)
    // The SDK reports playback refusal through
    // AudioPlaybackStatusChanged; a direct play attempt covers
    // the gap before that event lands.
    if (el instanceof HTMLAudioElement) {
      void el.play().catch(() => {})
    }
  }, [])

  const detachAudio = useCallback((track: RemoteTrack) => {
    const els = audioElsRef.current
    try {
      track.detach()
    } catch {
      /* already gone */
    }
    const sid = track.sid
    if (!sid) return
    const el = els.get(sid)
    if (el) {
      el.remove()
      els.delete(sid)
    }
  }, [])

  const unlockAudio = useCallback(async (room: Room): Promise<boolean> => {
    const ok = await tryStartAudio(room)
    if (ok) {
      rememberSound()
      setAudioBlocked(false)
    } else {
      setAudioBlocked(true)
    }
    return ok
  }, [])

  // Move any early audio elements into the hidden container once
  // the page's live tree has mounted it, and drop everything on
  // unmount so no element outlives the room.
  useEffect(() => {
    const box = audioBoxRef.current
    if (box) {
      audioElsRef.current.forEach((el) => {
        if (el.parentElement !== box) box.appendChild(el)
      })
    }
  })

  useEffect(() => {
    const els = audioElsRef.current
    return () => {
      els.forEach((el) => el.remove())
      els.clear()
    }
  }, [])

  return { audioBoxRef, audioBlocked, setAudioBlocked, attachAudio, detachAudio, unlockAudio }
}
