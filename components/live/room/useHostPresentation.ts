'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * Host presentation helpers (Phase 1, item 1.5): keep the screen
 * awake while she is live, and warn her before a low battery can
 * end the show. Both are browser-side only and best effort: a
 * phone that offers neither API simply skips them.
 */

interface WakeLockSentinelLike {
  released: boolean
  release: () => Promise<void>
}

interface BatteryLike {
  level: number
  charging: boolean
  addEventListener: (type: string, listener: () => void) => void
  removeEventListener: (type: string, listener: () => void) => void
}

/**
 * Keep the screen awake while `active`. First choice is the
 * Screen Wake Lock API, re-requested whenever the tab comes back
 * to the front (the browser drops the lock when the page hides).
 * Where the API does not exist (older Safari), fall back to the
 * standard trick: a silent, looping, muted inline video kept
 * playing off-screen, fed by a tiny canvas stream so no media
 * file is needed. The fallback is best effort; the wake lock is
 * the path modern phones take.
 */
export function useScreenAwake(active: boolean) {
  useEffect(() => {
    if (!active) return
    const nav = navigator as Navigator & {
      wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> }
    }
    let stopped = false
    let sentinel: WakeLockSentinelLike | null = null
    let fallbackVideo: HTMLVideoElement | null = null
    let fallbackCanvas: HTMLCanvasElement | null = null
    let raf = 0

    const requestLock = async () => {
      if (!nav.wakeLock || stopped) return
      try {
        const lock = await nav.wakeLock.request('screen')
        if (stopped) {
          // The effect ended while the request was in flight.
          if (!lock.released) void lock.release().catch(() => {})
          return
        }
        sentinel = lock
      } catch {
        /* not visible or not allowed; visibilitychange retries */
      }
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible' && (!sentinel || sentinel.released)) {
        void requestLock()
      }
    }

    if (nav.wakeLock) {
      void requestLock()
      document.addEventListener('visibilitychange', onVisibility)
    } else {
      try {
        fallbackCanvas = document.createElement('canvas')
        fallbackCanvas.width = 2
        fallbackCanvas.height = 2
        const ctx = fallbackCanvas.getContext('2d')
        const draw = () => {
          if (ctx) ctx.fillRect(0, 0, 2, 2)
          raf = requestAnimationFrame(draw)
        }
        draw()
        fallbackVideo = document.createElement('video')
        fallbackVideo.muted = true
        fallbackVideo.playsInline = true
        fallbackVideo.loop = true
        fallbackVideo.setAttribute('aria-hidden', 'true')
        fallbackVideo.style.cssText =
          'position:fixed;left:0;bottom:0;width:2px;height:2px;opacity:0;pointer-events:none;'
        fallbackVideo.srcObject = fallbackCanvas.captureStream(1)
        document.body.appendChild(fallbackVideo)
        void fallbackVideo.play().catch(() => {})
      } catch {
        /* best effort only */
      }
    }

    return () => {
      stopped = true
      document.removeEventListener('visibilitychange', onVisibility)
      if (sentinel && !sentinel.released) void sentinel.release().catch(() => {})
      if (raf) cancelAnimationFrame(raf)
      if (fallbackVideo) {
        fallbackVideo.pause()
        fallbackVideo.srcObject = null
        fallbackVideo.remove()
      }
    }
  }, [active])
}

/**
 * Low battery warning for the presenting host: shows when the
 * battery drops under 15 percent while not charging, checked on
 * mount and on every level or charging change. Once she dismisses
 * it, it never comes back in the same session.
 */
export function useLowBatteryWarning(active: boolean) {
  const [showLowBattery, setShowLowBattery] = useState(false)
  const dismissedRef = useRef(false)

  useEffect(() => {
    if (!active) return
    const nav = navigator as Navigator & {
      getBattery?: () => Promise<BatteryLike>
    }
    if (!nav.getBattery) return
    let battery: BatteryLike | null = null
    let cancelled = false
    const check = () => {
      if (!battery || dismissedRef.current) return
      setShowLowBattery(battery.level < 0.15 && !battery.charging)
    }
    nav
      .getBattery()
      .then((b) => {
        if (cancelled) return
        battery = b
        check()
        b.addEventListener('levelchange', check)
        b.addEventListener('chargingchange', check)
      })
      .catch(() => {})
    return () => {
      cancelled = true
      if (battery) {
        battery.removeEventListener('levelchange', check)
        battery.removeEventListener('chargingchange', check)
      }
    }
  }, [active])

  const dismissLowBattery = useCallback(() => {
    dismissedRef.current = true
    setShowLowBattery(false)
  }, [])

  return { showLowBattery, dismissLowBattery }
}
