'use client'

import type { ModPerms } from '@/lib/live/modPerms'

/**
 * The tap-a-message moderation sheet (Phase 1, item 1.5):
 * tapping a name in chat opens this for the host and her
 * moderators. Every action is one of the moderate route's
 * payloads (or, for Block, the stream_moderation write the room
 * has always used); the page owns the handlers and the local
 * state updates, this sheet only renders the choices. Ban
 * everywhere and the moderator toggle are host-only, matching
 * the route's own rules. A moderator caller sees only the
 * actions their permissions allow (Phase 3, item 3.3): the
 * perms prop carries their set, and null means the host, who
 * sees everything. The route enforces the same matrix, so a
 * hidden button is a courtesy, not the guard.
 */
export interface ModSheetTarget {
  id: string
  name: string
  senderId?: string
}

interface ModSheetProps {
  target: ModSheetTarget
  isHost: boolean
  /** The caller's own moderator permissions; null for the host. */
  perms: ModPerms | null
  targetIsModerator: boolean
  onDelete: () => void
  onMute: () => void
  onKick: () => void
  onBlock: () => void
  onBanAll: () => void
  onToggleModerator: () => void
  /** Pin this comment above chat (Phase 2, item 2.3). Optional:
   *  the row renders only when a handler is given. */
  onPin?: () => void
  onClose: () => void
}

const rowClass =
  'w-full min-h-[44px] rounded-2xl bg-white/10 py-3 text-sm font-semibold text-white'
const dangerClass =
  'w-full min-h-[44px] rounded-2xl bg-red-500/15 py-3 text-sm font-semibold text-red-300'

export function ModSheet({
  target,
  isHost,
  perms,
  targetIsModerator,
  onDelete,
  onMute,
  onKick,
  onBlock,
  onBanAll,
  onToggleModerator,
  onPin,
  onClose,
}: ModSheetProps) {
  const canDelete = isHost || perms?.delete === true
  const canMute = isHost || perms?.mute === true
  const canKick = isHost || perms?.kick === true
  const canPin = onPin != null && (isHost || perms?.pin === true)
  return (
    <div
      className="absolute inset-0 z-30 flex items-end justify-center bg-black/60"
      onClick={onClose}
    >
      <div
        className="w-full rounded-t-3xl border-t border-white/10 bg-live-surface p-5 pb-[max(2rem,env(safe-area-inset-bottom))]"
        onClick={(e) => e.stopPropagation()}
      >
        <p className="text-center text-sm font-bold text-white">{target.name}</p>
        <div className="mt-4 space-y-2">
          {canDelete && (
            <button onClick={onDelete} className={rowClass}>
              Delete this message
            </button>
          )}
          {canPin && (
            <button onClick={onPin} className={rowClass}>
              Pin this comment
            </button>
          )}
          {canMute && target.senderId && (
            <button onClick={onMute} className={rowClass}>
              Mute for this stream
            </button>
          )}
          {canKick && target.senderId && (
            <button onClick={onKick} className={rowClass}>
              Kick from this live
            </button>
          )}
          {isHost && target.senderId && (
            <button onClick={onBlock} className={dangerClass}>
              Block from this stream
            </button>
          )}
          {isHost && target.senderId && (
            <button onClick={onBanAll} className={dangerClass}>
              Ban from every live
            </button>
          )}
          {isHost && target.senderId && (
            <button onClick={onToggleModerator} className={rowClass}>
              {targetIsModerator ? 'Remove as moderator' : 'Make moderator'}
            </button>
          )}
          <button onClick={onClose} className="min-h-[44px] w-full py-2 text-sm text-white/55">
            Cancel
          </button>
        </div>
      </div>
    </div>
  )
}
