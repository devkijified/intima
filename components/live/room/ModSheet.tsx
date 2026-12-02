'use client'

/**
 * The tap-a-message moderation sheet (Phase 1, item 1.5):
 * tapping a name in chat opens this for the host and her
 * moderators. Every action is one of the moderate route's
 * payloads (or, for Block, the stream_moderation write the room
 * has always used); the page owns the handlers and the local
 * state updates, this sheet only renders the choices. Ban
 * everywhere and the moderator toggle are host-only, matching
 * the route's own rules.
 */
export interface ModSheetTarget {
  id: string
  name: string
  senderId?: string
}

interface ModSheetProps {
  target: ModSheetTarget
  isHost: boolean
  targetIsModerator: boolean
  onDelete: () => void
  onMute: () => void
  onKick: () => void
  onBlock: () => void
  onBanAll: () => void
  onToggleModerator: () => void
  onClose: () => void
}

const rowClass =
  'w-full min-h-[44px] rounded-2xl bg-white/10 py-3 text-sm font-semibold text-white'
const dangerClass =
  'w-full min-h-[44px] rounded-2xl bg-red-500/15 py-3 text-sm font-semibold text-red-300'

export function ModSheet({
  target,
  isHost,
  targetIsModerator,
  onDelete,
  onMute,
  onKick,
  onBlock,
  onBanAll,
  onToggleModerator,
  onClose,
}: ModSheetProps) {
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
          <button onClick={onDelete} className={rowClass}>
            Delete this message
          </button>
          {target.senderId && (
            <button onClick={onMute} className={rowClass}>
              Mute for this stream
            </button>
          )}
          {target.senderId && (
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
