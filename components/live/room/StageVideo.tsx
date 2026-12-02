'use client'

import type { MouseEvent as ReactMouseEvent, ReactNode, RefObject } from 'react'

/**
 * The video stage (Phase 1 shell): the host's video under the
 * theme vignette and warm-black scrims, the parked remote-audio
 * elements, the guest layout system (solo, split and grid cells
 * plus the audio-guest avatar row, Phase 3 wave 2), and the
 * host-away / camera-off overlay restyled onto the theme
 * surfaces. Overlay UI (top bar, chat, rail, sheets) renders as
 * children above the stage. Tap handling stays with the page: a
 * single tap is the audio unlock gesture, a double tap is a like.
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
  /** Stage layout from the publishing video count (Phase 3 guests). */
  layout?: StageLayoutMode
  /** Video publishers to render as cells (solo, split and grid). */
  cells?: StageCell[]
  /** Audio-only guests, rendered as an avatar row under the video. */
  audioGuests?: StageAudioGuest[]
  /** Callback ref sink: the page attaches each cell's camera track. */
  onCellVideo?: (identity: string, el: HTMLVideoElement | null) => void
  children?: ReactNode
}

/**
 * Stage layouts by publishing video count (Phase 3 wave 2):
 * 'full' is the classic single host video filling the stage;
 * 'solo' is one guest video filling the stage while the host has
 * no camera; 'split' is two 4:5 tiles side by side in the upper
 * half; 'grid' is a 2x2 of 4:5 tiles. Audio-only guests always
 * render as a wrapping avatar row under the video area.
 */
export type StageLayoutMode = 'full' | 'solo' | 'split' | 'grid'

export interface StageCell {
  identity: string
  name: string
  avatar: string | null
  isSelf: boolean
  isHost: boolean
  speaking: boolean
  micMuted: boolean
}

export interface StageAudioGuest {
  identity: string
  name: string
  avatar: string | null
  speaking: boolean
}

function CellAvatar({ name, avatar }: { name: string; avatar: string | null }) {
  if (avatar) {
    return (
      <img
        src={avatar}
        alt=""
        className="absolute inset-0 h-full w-full object-cover"
        draggable={false}
      />
    )
  }
  return (
    <span className="absolute inset-0 flex items-center justify-center bg-primary text-2xl font-bold text-white">
      {name[0]?.toUpperCase() ?? 'G'}
    </span>
  )
}

function StageCellView({
  cell,
  onCellVideo,
}: {
  cell: StageCell
  onCellVideo?: (identity: string, el: HTMLVideoElement | null) => void
}) {
  return (
    <div
      className={`relative aspect-[4/5] w-full overflow-hidden rounded-2xl bg-live-surface ${
        cell.speaking ? 'ring-2 ring-emerald-400' : 'ring-1 ring-white/20'
      }`}
    >
      <CellAvatar name={cell.name} avatar={cell.avatar} />
      <video
        ref={(el) => {
          onCellVideo?.(cell.identity, el)
        }}
        autoPlay
        playsInline
        muted={cell.isSelf}
        className="absolute inset-0 h-full w-full object-cover"
      />
      <span className="absolute bottom-1.5 left-1.5 flex max-w-[85%] items-center gap-1 rounded-full bg-black/55 px-2 py-0.5 text-[11px] font-medium text-white">
        <span className="truncate">
          {cell.isSelf ? 'You' : cell.name}
          {cell.isHost ? ' · Host' : ''}
        </span>
        {cell.micMuted && <span aria-label="Microphone muted">Muted</span>}
      </span>
    </div>
  )
}

export function StageVideo({
  stageRef,
  videoRef,
  audioBoxRef,
  tilesRef,
  onStagePointerDown,
  onVideoClick,
  away,
  layout = 'full',
  cells = [],
  audioGuests = [],
  onCellVideo,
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

      {/* Legacy co-host tile rail (kept for compatibility; the
          guest layout system below renders publishers now). */}
      <div ref={tilesRef} className="absolute right-3 top-24 z-10 flex flex-col gap-2" />

      {/* Guest layouts (Phase 3 wave 2): a lone guest video fills
          the stage; two publishers split the upper half; three or
          four form a 2x2 grid. Pointer events stay off so stage
          taps still reach the like and sound handlers. */}
      {layout === 'solo' && cells[0] && (
        <div className="pointer-events-none absolute inset-0 z-[2]">
          <div className="relative h-full w-full overflow-hidden bg-live-surface">
            <CellAvatar name={cells[0].name} avatar={cells[0].avatar} />
            <video
              ref={(el) => {
                onCellVideo?.(cells[0].identity, el)
              }}
              autoPlay
              playsInline
              muted={cells[0].isSelf}
              className="absolute inset-0 h-full w-full object-cover"
            />
            <span className="absolute bottom-24 left-3 flex max-w-[70%] items-center gap-1 rounded-full bg-black/55 px-2.5 py-1 text-[11px] font-medium text-white">
              <span className="truncate">
                {cells[0].isSelf ? 'You' : cells[0].name}
                {cells[0].isHost ? ' · Host' : ''}
              </span>
              {cells[0].micMuted && <span>Muted</span>}
            </span>
          </div>
        </div>
      )}
      {(layout === 'split' || layout === 'grid' || audioGuests.length > 0) && (
        <div className="pointer-events-none absolute inset-x-3 top-24 z-10 flex flex-col gap-2.5">
          {layout === 'split' && (
            <div className="flex items-start justify-center gap-2">
              {cells.slice(0, 2).map((cell) => (
                <div key={cell.identity} className="w-[calc(50%-4px)] max-w-[240px]">
                  <StageCellView cell={cell} onCellVideo={onCellVideo} />
                </div>
              ))}
            </div>
          )}
          {layout === 'grid' && (
            <div className="mx-auto grid w-full max-w-[420px] grid-cols-2 gap-2">
              {cells.slice(0, 4).map((cell) => (
                <StageCellView key={cell.identity} cell={cell} onCellVideo={onCellVideo} />
              ))}
            </div>
          )}
          {/* Audio-only guests: avatar row under the video area,
              wrapping, never a horizontal scroll. */}
          {audioGuests.length > 0 && (
            <div className="flex flex-wrap gap-2.5">
              {audioGuests.map((g) => (
                <div key={g.identity} className="flex w-14 flex-col items-center gap-1">
                  <span
                    className={`relative block h-11 w-11 overflow-hidden rounded-full ${
                      g.speaking ? 'ring-2 ring-emerald-400' : 'ring-1 ring-white/30'
                    }`}
                  >
                    {g.avatar ? (
                      <img
                        src={g.avatar}
                        alt=""
                        className="h-full w-full object-cover"
                        draggable={false}
                      />
                    ) : (
                      <span className="flex h-full w-full items-center justify-center bg-primary text-sm font-bold text-white">
                        {g.name[0]?.toUpperCase() ?? 'G'}
                      </span>
                    )}
                  </span>
                  <span className="w-full truncate text-center text-[11px] text-white/85">
                    {g.name}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {children}
    </div>
  )
}
