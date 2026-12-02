'use client'

import type { MouseEvent as ReactMouseEvent, ReactNode, RefObject } from 'react'

/**
 * The video stage (Phase 1 shell): the host's video under the
 * theme vignette and warm-black scrims, the parked remote-audio
 * elements, the co-host tiles rail, and the host-away / camera-off
 * overlay restyled onto the theme surfaces. Overlay UI (top bar,
 * chat, rail, sheets) renders as children above the stage. Tap
 * handling stays with the page: a single tap is the audio unlock
 * gesture, a double tap is a like.
 */
export interface StageAway {
  avatarUrl: string | null
  hostName: string
  title: string
  body: string
  /** The big countdown clock (away state), or null. */
  countdown: string | null
  /** The line under the clock, or null. */
  countdownNote: string | null
  /** Pulsing dots (camera-off state). */
  showDots: boolean
}

interface StageVideoProps {
  stageRef: RefObject<HTMLDivElement>
  videoRef: RefObject<HTMLVideoElement>
  audioBoxRef: RefObject<HTMLDivElement>
  tilesRef: RefObject<HTMLDivElement>
  onStagePointerDown: () => void
  onVideoClick: (e: ReactMouseEvent<HTMLVideoElement>) => void
  away: StageAway | null
  children?: ReactNode
}

export function StageVideo({
  stageRef,
  videoRef,
  audioBoxRef,
  tilesRef,
  onStagePointerDown,
  onVideoClick,
  away,
  children,
}: StageVideoProps) {
  return (
    <div
      ref={stageRef}
      className="relative min-w-0 flex-1 overflow-hidden [touch-action:manipulation]"
      onPointerDown={onStagePointerDown}
    >
      <video
        ref={videoRef}
        autoPlay
        playsInline
        onClick={onVideoClick}
        className="absolute inset-0 h-full w-full cursor-pointer object-cover"
      />
      {/* Remote audio elements park here (they need to be in the
          DOM for some browsers to keep playing them). */}
      <div ref={audioBoxRef} aria-hidden className="hidden" />

      {/* Readability: the theme vignette and warm-black scrims. */}
      <div className="live-vignette pointer-events-none absolute inset-0 z-[1]" aria-hidden />
      <div className="live-scrim-top pointer-events-none absolute inset-x-0 top-0 z-[1] h-28" aria-hidden />
      <div className="live-scrim-bottom pointer-events-none absolute inset-x-0 bottom-0 z-[1] h-48" aria-hidden />

      {/* Host away / camera off. */}
      {away && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-live-void/70 px-8 text-center backdrop-blur-[2px]">
          {away.avatarUrl ? (
            <img
              src={away.avatarUrl}
              alt=""
              className="h-20 w-20 rounded-full object-cover ring-2 ring-champagne/70"
              draggable={false}
            />
          ) : (
            <span className="flex h-20 w-20 items-center justify-center rounded-full bg-primary text-2xl font-bold text-white ring-2 ring-champagne/70">
              {away.hostName[0]?.toUpperCase() ?? 'H'}
            </span>
          )}
          <p className="mt-4 text-base font-bold text-white">{away.title}</p>
          <p className="mt-1 max-w-[260px] text-sm leading-relaxed text-white/70">{away.body}</p>
          {away.countdown && (
            <>
              <p className="mt-4 text-3xl font-semibold tabular-nums text-white">{away.countdown}</p>
              {away.countdownNote && (
                <p className="mt-1.5 max-w-[260px] text-sm text-white/60">{away.countdownNote}</p>
              )}
            </>
          )}
          {away.showDots && (
            <div className="mt-4 flex items-center gap-1.5" aria-hidden>
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-champagne" />
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-champagne [animation-delay:200ms]" />
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-champagne [animation-delay:400ms]" />
            </div>
          )}
        </div>
      )}

      {/* Co-host / guest video tiles (LiveKit attaches here). */}
      <div ref={tilesRef} className="absolute right-3 top-24 z-10 flex flex-col gap-2" />

      {children}
    </div>
  )
}
