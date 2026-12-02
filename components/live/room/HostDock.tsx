'use client'

import { useState } from 'react'
import {
  Flag,
  Mic,
  MicOff,
  RefreshCw,
  Settings,
  Shield,
  Sparkles,
  Trophy,
  UserPlus,
  XCircle,
} from '@/lib/icons'

/**
 * The presenting host's dock (Phase 1, item 1.5): one pinned
 * glass panel above her comment bar. The top row is her tools:
 * mic, camera flip, soft glow lighting, the live goal door
 * (Phase 2, item 2.2), and the doors into the stream controls
 * panel (guests, match, moderators, more). End sits apart on
 * its own row and always asks first, because one stray tap
 * should never kill a live show.
 */
interface HostDockProps {
  micBlocked: boolean
  muted: boolean
  onToggleMute: () => void
  onFlip: () => void
  glowAvailable: boolean
  glowOn: boolean
  onToggleGlow: () => void
  onOpenGoal: () => void
  onOpenGuests: () => void
  onOpenMatch: () => void
  onOpenMods: () => void
  onOpenMore: () => void
  ending: boolean
  onEnd: () => void
}

function ToolButton({
  label,
  active,
  onClick,
  children,
}: {
  label: string
  active?: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      onClick={onClick}
      aria-label={label}
      aria-pressed={active}
      className={`flex min-h-[52px] min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-2xl px-1 text-white transition-transform active:scale-95 ${
        active ? 'bg-primary/80' : 'hover:bg-white/10'
      }`}
    >
      {children}
      <span className="text-[11px] font-medium leading-tight">{label}</span>
    </button>
  )
}

export function HostDock({
  micBlocked,
  muted,
  onToggleMute,
  onFlip,
  glowAvailable,
  glowOn,
  onToggleGlow,
  onOpenGoal,
  onOpenGuests,
  onOpenMatch,
  onOpenMods,
  onOpenMore,
  ending,
  onEnd,
}: HostDockProps) {
  const [confirming, setConfirming] = useState(false)

  return (
    <>
      <div className="pointer-events-none absolute inset-x-0 bottom-24 z-20 flex justify-center px-4 lg:bottom-6">
        <div className="pointer-events-auto w-full max-w-sm rounded-3xl bg-black/55 p-2 shadow-2xl ring-1 ring-white/15 backdrop-blur-md">
          <div className="flex items-stretch gap-1">
            {!micBlocked && (
              <ToolButton label={muted ? 'Unmute' : 'Mute'} active={muted} onClick={onToggleMute}>
                {muted ? <MicOff className="h-5 w-5" /> : <Mic className="h-5 w-5" />}
              </ToolButton>
            )}
            <ToolButton label="Flip" onClick={onFlip}>
              <RefreshCw className="h-5 w-5" />
            </ToolButton>
            {glowAvailable && (
              <ToolButton label="Glow" active={glowOn} onClick={onToggleGlow}>
                <Sparkles className="h-5 w-5" />
              </ToolButton>
            )}
            <ToolButton label="Goal" onClick={onOpenGoal}>
              <Flag className="h-5 w-5" />
            </ToolButton>
            <ToolButton label="Guests" onClick={onOpenGuests}>
              <UserPlus className="h-5 w-5" />
            </ToolButton>
            <ToolButton label="Match" onClick={onOpenMatch}>
              <Trophy className="h-5 w-5" />
            </ToolButton>
            <ToolButton label="Mods" onClick={onOpenMods}>
              <Shield className="h-5 w-5" />
            </ToolButton>
            <ToolButton label="More" onClick={onOpenMore}>
              <Settings className="h-5 w-5" />
            </ToolButton>
          </div>
          <button
            onClick={() => setConfirming(true)}
            disabled={ending}
            aria-label="End stream"
            className="mt-1.5 flex min-h-[44px] w-full items-center justify-center gap-2 rounded-full bg-red-600 px-5 text-sm font-bold text-white shadow-lg transition-transform active:scale-95 disabled:opacity-50"
          >
            <XCircle className="h-5 w-5" /> {ending ? 'Ending...' : 'End'}
          </button>
        </div>
      </div>

      {/* End confirm: the one destructive action in the dock
          always takes a second, deliberate tap. */}
      {confirming && (
        <div
          className="absolute inset-0 z-40 flex items-end justify-center bg-black/60"
          onClick={() => setConfirming(false)}
        >
          <div
            className="w-full max-w-md rounded-t-3xl border-t border-white/10 bg-live-surface p-5 pb-[max(2rem,env(safe-area-inset-bottom))]"
            onClick={(e) => e.stopPropagation()}
          >
            <p className="text-center text-base font-bold text-white">End your live?</p>
            <p className="mt-1 text-center text-sm text-white/60">
              Viewers will see the end screen.
            </p>
            <div className="mt-4 space-y-2">
              <button
                onClick={() => {
                  setConfirming(false)
                  onEnd()
                }}
                disabled={ending}
                className="min-h-[48px] w-full rounded-2xl bg-red-600 py-3 text-sm font-bold text-white disabled:opacity-50"
              >
                End live
              </button>
              <button
                onClick={() => setConfirming(false)}
                className="min-h-[48px] w-full rounded-2xl bg-white/10 py-3 text-sm font-semibold text-white"
              >
                Keep going
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
