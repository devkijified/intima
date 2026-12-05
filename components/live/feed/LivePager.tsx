'use client'

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import { Crown, Eye, Lock } from '@/lib/icons'
import { formatCompactCount } from '@/lib/utils/helpers'
import { LIVE_COPY } from '@/lib/live/copy'
import { CoinPrice } from '@/components/live/CoinPrice'
import { LivePreviewVideo } from '@/components/live/LivePreviewVideo'
import {
  PAGER_GOTO_EVENT,
  PAGER_LOCK_EVENT,
  PAGER_NEXT_EVENT,
} from '@/lib/live/pagerBus'

/**
 * One feed card, as GET /api/live/feed returns it. Shared with
 * the ended screen, which lists the next rooms from the same
 * endpoint.
 */
export interface FeedRoom {
  id: string
  title: string
  hostId: string
  hostName: string
  hostAvatar: string | null
  viewerCount: number
  likeCount: number
  featured: boolean
  access: 'open' | 'ticket' | 'fans' | 'paid'
  ticketCoins: number | null
  priceNgn: number | null
  locked: boolean
  poster: string | null
  host: boolean
}

/**
 * The poster for a neighbouring room: cover art, host, title,
 * the LIVE and 18+ chips, and the lock badge on gated rooms.
 * Ungated rooms also warm a preview connection (the existing
 * #preview identity), so their video is already moving if the
 * viewer swipes them in. Gated rooms never preview: the token
 * rules give them no free peek.
 */
function PosterSlide({
  room,
  preview,
  onNotInterested,
}: {
  room: FeedRoom
  preview?: boolean
  /** "Not interested" (Phase 2, item 2.2): writes the strong
   *  negative ranking signal and drops the room from the feed. */
  onNotInterested?: (room: FeedRoom) => void
}) {
  return (
    <div className="absolute inset-0 bg-live-void">
      {room.poster ? (
        <img
          src={room.poster}
          alt=""
          className="absolute inset-0 h-full w-full object-cover"
          draggable={false}
        />
      ) : (
        <div className="absolute inset-0 flex items-center justify-center bg-live-surface">
          <span className="flex h-24 w-24 items-center justify-center rounded-full bg-primary font-display text-4xl font-bold text-white">
            {room.hostName[0]?.toUpperCase() ?? 'L'}
          </span>
        </div>
      )}
      {preview && !room.locked && room.access === 'open' && (
        <LivePreviewVideo sessionId={room.id} hostId={room.hostId} />
      )}
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-black/40" />
      <div className="absolute left-3 top-[max(env(safe-area-inset-top),12px)] flex items-center gap-2">
        <span className="flex items-center gap-1.5 rounded-full bg-red-600 px-3 py-1 text-[11px] font-bold text-white">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-white" />
          LIVE
        </span>
        <span className="rounded-full bg-white/15 px-2 py-1 text-[11px] font-bold text-white backdrop-blur-sm">
          18+
        </span>
        {room.featured && (
          <span className="rounded-full bg-gold px-2.5 py-1 text-[11px] font-bold text-charcoal">
            Featured
          </span>
        )}
      </div>
      <div className="absolute inset-x-0 bottom-0 p-4 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
        <div className="flex items-center gap-3">
          {room.hostAvatar ? (
            <img
              src={room.hostAvatar}
              alt=""
              className="h-11 w-11 rounded-full border-2 border-white object-cover"
              draggable={false}
            />
          ) : (
            <span className="flex h-11 w-11 items-center justify-center rounded-full bg-neutral-600 font-bold text-white">
              {room.hostName[0]?.toUpperCase() ?? 'C'}
            </span>
          )}
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-white">{room.hostName}</p>
            <p className="truncate text-sm text-white/80">{room.title}</p>
          </div>
          <span className="flex shrink-0 items-center gap-1 rounded-full bg-black/55 px-2.5 py-1 text-[11px] text-white backdrop-blur-sm">
            <Eye className="h-3 w-3" />
            {formatCompactCount(room.viewerCount)}
          </span>
          {onNotInterested && (
            <button
              type="button"
              onClick={() => onNotInterested(room)}
              className="pointer-events-auto shrink-0 rounded-full bg-black/55 px-3 py-1.5 text-[11px] font-semibold text-white backdrop-blur-sm active:scale-95"
            >
              {LIVE_COPY.notInterested}
            </button>
          )}
        </div>
        {room.locked && (
          <p className="mt-3 flex w-fit items-center gap-1.5 rounded-full bg-black/60 px-3 py-1.5 text-sm font-semibold text-white backdrop-blur-sm">
            {room.access === 'fans' ? (
              <>
                <Crown className="h-4 w-4 text-gold" /> Fans only
              </>
            ) : room.access === 'ticket' ? (
              <>
                <Lock className="h-4 w-4 text-gold" /> Ticketed room ·{' '}
                <CoinPrice
                  coins={room.ticketCoins ?? 0}
                  className="text-sm font-semibold text-white"
                  twinClassName="text-white/60"
                />
              </>
            ) : (
              <>
                <Lock className="h-4 w-4 text-gold" /> Paid · ₦
                {(room.priceNgn ?? 0).toLocaleString()}
              </>
            )}
          </p>
        )}
      </div>
    </div>
  )
}

/**
 * LivePager: the TikTok swipe between live rooms, wrapped
 * around the room page for viewers.
 *
 * The pager owns the ranked feed (GET /api/live/feed?around=)
 * and the active index. The room itself renders through
 * renderRoom, keyed by session id, so a move remounts the room
 * cleanly on the new session and history.replaceState keeps the
 * URL honest: share and refresh land on the room being watched.
 *
 * Gestures are native touch listeners on the pager root (the
 * room's own lesson: React synthetic touch props proved
 * unreliable under real touch). A drag slides the neighbouring
 * room's poster in with transform only; the current room never
 * moves. On commit the poster covers the screen, the room swaps
 * underneath, and the poster fades away over the new room's
 * boot. At most two LiveKit connections exist at once: the
 * active room plus the next room's preview. Promotion discards
 * the preview and the room connects fully on its own token; the
 * preview Room object is not reused.
 *
 * The host never swipes: her own room renders with the pager
 * idle (the wrapper also bypasses the pager entirely for the
 * ?host=1 studio entry). The room locks the gesture through the
 * pager bus whenever it is not fully live or any sheet, panel
 * or modal is open over it.
 */
export function LivePager({
  initialSessionId,
  renderRoom,
}: {
  initialSessionId: string
  renderRoom: (sessionId: string) => ReactNode
}) {
  const router = useRouter()
  const [rooms, setRooms] = useState<FeedRoom[]>([])
  const [activeId, setActiveId] = useState(initialSessionId)
  const [leaving, setLeaving] = useState<FeedRoom | null>(null)
  const [toast, setToast] = useState<string | null>(null)

  const rootRef = useRef<HTMLDivElement>(null)
  const nextSlideRef = useRef<HTMLDivElement>(null)
  const prevSlideRef = useRef<HTMLDivElement>(null)
  const roomsRef = useRef<FeedRoom[]>([])
  roomsRef.current = rooms
  const activeIdRef = useRef(activeId)
  activeIdRef.current = activeId
  const lockedRef = useRef(false)
  const animRef = useRef(false)
  const toastTimerRef = useRef<number | null>(null)
  const leavingTimerRef = useRef<number | null>(null)

  const activeIndex = rooms.findIndex((r) => r.id === activeId)
  const activeCard = activeIndex >= 0 ? rooms[activeIndex] : undefined
  const isHostRoom = activeCard?.host === true
  const nextRoom =
    activeIndex >= 0
      ? rooms[activeIndex + 1]
      : rooms.find((r) => r.id !== activeId)
  const prevRoom = activeIndex > 0 ? rooms[activeIndex - 1] : undefined
  const nextRef = useRef<FeedRoom | undefined>(undefined)
  nextRef.current = nextRoom
  const prevRef = useRef<FeedRoom | undefined>(undefined)
  prevRef.current = prevRoom
  const hostRef = useRef(false)
  hostRef.current = isHostRoom

  const showToast = useCallback((msg: string) => {
    setToast(msg)
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2600)
  }, [])

  // "Not interested" on a neighbour poster (Phase 2, item 2.2):
  // store the strong negative signal, drop the room from this
  // feed at once, and say so plainly.
  const markNotInterested = useCallback(
    (room: FeedRoom) => {
      void fetch('/api/live/affinity', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          hostId: room.hostId,
          action: 'not_interested',
          language: navigator.language,
        }),
      }).catch(() => {})
      setRooms((list) => list.filter((r) => r.id !== room.id))
      showToast(LIVE_COPY.notInterestedDone)
    },
    [showToast]
  )

  const jumpTo = useCallback((room: FeedRoom) => {
    window.history.replaceState(null, '', `/live/${room.id}`)
    setActiveId(room.id)
  }, [])

  const advanceNext = useCallback(() => {
    const list = roomsRef.current
    const cur = activeIdRef.current
    const idx = list.findIndex((r) => r.id === cur)
    const target = list[idx + 1] ?? list.find((r) => r.id !== cur)
    if (target) jumpTo(target)
    else router.push('/live')
  }, [jumpTo, router])

  const gotoRoom = useCallback(
    (sessionId: string) => {
      const target = roomsRef.current.find((r) => r.id === sessionId)
      if (target) jumpTo(target)
      else router.push(`/live/${sessionId}`)
    },
    [jumpTo, router]
  )
  const advanceRef = useRef(advanceNext)
  advanceRef.current = advanceNext
  const gotoRef = useRef(gotoRoom)
  gotoRef.current = gotoRoom

  // Feed load: the window around the room the viewer opened.
  useEffect(() => {
    let live = true
    ;(async () => {
      try {
        const res = await fetch(
          `/api/live/feed?around=${encodeURIComponent(initialSessionId)}`
        )
        if (!res.ok) return
        const j = (await res.json()) as { rooms?: FeedRoom[] }
        if (live && Array.isArray(j.rooms)) setRooms(j.rooms)
      } catch {
        /* the room still works; there is just nowhere to swipe */
      }
    })()
    return () => {
      live = false
    }
  }, [initialSessionId])

  // Bus wiring: mounted flag for the ended screen, the room's
  // lock reports, and move requests from the ended screen.
  useEffect(() => {
    document.documentElement.dataset.livePager = '1'
    const onLock = (e: Event) => {
      lockedRef.current = !!(e as CustomEvent<{ locked?: boolean }>).detail?.locked
    }
    const onNext = () => advanceRef.current()
    const onGoto = (e: Event) => {
      const sid = (e as CustomEvent<{ sessionId?: string }>).detail?.sessionId
      if (sid) gotoRef.current(sid)
    }
    window.addEventListener(PAGER_LOCK_EVENT, onLock)
    window.addEventListener(PAGER_NEXT_EVENT, onNext)
    window.addEventListener(PAGER_GOTO_EVENT, onGoto)
    return () => {
      delete document.documentElement.dataset.livePager
      window.removeEventListener(PAGER_LOCK_EVENT, onLock)
      window.removeEventListener(PAGER_NEXT_EVENT, onNext)
      window.removeEventListener(PAGER_GOTO_EVENT, onGoto)
    }
  }, [])

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current)
      if (leavingTimerRef.current) window.clearTimeout(leavingTimerRef.current)
    }
  }, [])

  // Native touch handling: drag follows the finger on the
  // neighbouring poster only, a flick or a long drag commits.
  useEffect(() => {
    const el = rootRef.current
    if (!el) return
    let tracking = false
    let startY = 0
    let startT = 0
    let dy = 0

    const setSlide = (slide: HTMLDivElement | null, px: number, animate: boolean) => {
      if (!slide) return
      slide.style.transition = animate ? 'transform 240ms ease-out' : 'none'
      slide.style.transform = `translateY(${px}px)`
    }

    const onStart = (e: TouchEvent) => {
      tracking = false
      if (lockedRef.current || animRef.current || hostRef.current) return
      if (e.touches.length !== 1) return
      const t = e.changedTouches[0]
      const target = e.target as HTMLElement | null
      if (!t || !target) return
      if (target.closest('button, a, input, textarea, select, [data-no-pager-swipe]')) return
      startY = t.clientY
      startT = Date.now()
      dy = 0
      tracking = true
    }

    const onMove = (e: TouchEvent) => {
      if (!tracking) return
      const t = e.changedTouches[0]
      if (!t) return
      dy = t.clientY - startY
      const h = window.innerHeight
      if (dy < 0) {
        if (nextRef.current) setSlide(nextSlideRef.current, Math.max(0, h + dy), false)
        setSlide(prevSlideRef.current, -h, false)
      } else if (dy > 0) {
        if (prevRef.current) setSlide(prevSlideRef.current, Math.min(0, -h + dy), false)
        setSlide(nextSlideRef.current, h, false)
      }
    }

    const snapBack = () => {
      const h = window.innerHeight
      setSlide(nextSlideRef.current, h, true)
      setSlide(prevSlideRef.current, -h, true)
    }

    const promote = (room: FeedRoom, slide: HTMLDivElement | null) => {
      animRef.current = true
      if (slide) {
        slide.style.transition = 'transform 260ms ease-out'
        slide.style.transform = 'translateY(0px)'
      }
      window.setTimeout(() => {
        // The poster stays up as a fading cover while the new
        // room boots underneath, then clears.
        setLeaving(room)
        jumpTo(room)
        leavingTimerRef.current = window.setTimeout(() => {
          setLeaving(null)
          animRef.current = false
        }, 340)
      }, 270)
    }

    const onEnd = () => {
      if (!tracking) return
      tracking = false
      const dt = Math.max(1, Date.now() - startT)
      const velocity = Math.abs(dy) / dt
      const commit = Math.abs(dy) > 90 || (Math.abs(dy) > 40 && velocity > 0.5)
      if (dy < 0 && nextRef.current && commit) {
        promote(nextRef.current, nextSlideRef.current)
      } else if (dy > 0 && prevRef.current && commit) {
        promote(prevRef.current, prevSlideRef.current)
      } else {
        if (Math.abs(dy) > 70 && ((dy < 0 && !nextRef.current) || (dy > 0 && !prevRef.current))) {
          if (roomsRef.current.length <= 1) {
            showToast('No other companions are live right now')
          } else if (dy < 0) {
            showToast('This is the last live room')
          } else {
            showToast('This is the first live room')
          }
        }
        snapBack()
      }
      dy = 0
    }

    const onCancel = () => {
      if (!tracking) return
      tracking = false
      dy = 0
      snapBack()
    }

    el.addEventListener('touchstart', onStart, { passive: true })
    el.addEventListener('touchmove', onMove, { passive: true })
    el.addEventListener('touchend', onEnd)
    el.addEventListener('touchcancel', onCancel)
    return () => {
      el.removeEventListener('touchstart', onStart)
      el.removeEventListener('touchmove', onMove)
      el.removeEventListener('touchend', onEnd)
      el.removeEventListener('touchcancel', onCancel)
    }
  }, [jumpTo, showToast])

  return (
    <div ref={rootRef}>
      {renderRoom(activeId)}

      {/* Neighbour posters: the next room waits below the fold
          with its preview warming, the previous room above.
          Transform only, and only ever one preview connection
          beside the active room. */}
      {!isHostRoom && (nextRoom || prevRoom) && (
        <div
          className="pointer-events-none fixed inset-0 z-[80] overflow-hidden lg:hidden"
          aria-hidden
        >
          {prevRoom && (
            <div
              key={`prev-${prevRoom.id}`}
              ref={prevSlideRef}
              className="absolute inset-0 will-change-transform"
              style={{ transform: 'translateY(-100%)' }}
            >
              <PosterSlide room={prevRoom} onNotInterested={markNotInterested} />
            </div>
          )}
          {nextRoom && (
            <div
              key={`next-${nextRoom.id}`}
              ref={nextSlideRef}
              className="absolute inset-0 will-change-transform"
              style={{ transform: 'translateY(100%)' }}
            >
              <PosterSlide room={nextRoom} preview onNotInterested={markNotInterested} />
            </div>
          )}
        </div>
      )}

      {/* The promoted room's poster, fading out over the new
          room as it boots. */}
      {leaving && (
        <div
          className="pager-leaving pointer-events-none fixed inset-0 z-[90] lg:hidden"
          aria-hidden
        >
          <PosterSlide room={leaving} />
        </div>
      )}

      {/* End of the feed feedback, the pager's own toast in the
          old swipe hint's copy style. */}
      {toast && (
        <div className="pointer-events-none fixed inset-x-0 bottom-44 z-[90] flex justify-center lg:hidden">
          <span className="rounded-full bg-black/70 px-4 py-2 text-sm font-semibold text-white backdrop-blur-sm">
            {toast}
          </span>
        </div>
      )}

      <style jsx>{`
        .pager-leaving {
          animation: pagerLeave 320ms ease-out forwards;
        }
        @keyframes pagerLeave {
          from {
            opacity: 1;
          }
          to {
            opacity: 0;
          }
        }
      `}</style>
    </div>
  )
}
