'use client'

import type { ReactNode } from 'react'
import Link from 'next/link'
import { Settings, X } from '@/lib/icons'
import { Tooltip } from '@/components/ui/Tooltip'
import { formatCompactCount } from '@/lib/utils/helpers'
import { useGiftLeaders } from '@/components/live/GiftLeaderboard'

/**
 * The room's top bar (Phase 1 shell). Left: one host chip (avatar,
 * name, 18+ and LIVE tags) that opens the companion sheet, with
 * the Follow pill beside it. Right: the top 3 gifters' avatars and
 * the compact watching count (tap opens the audience sheet), the
 * stream controls button, a page-supplied PiP or minimize button,
 * and close. Under the row sit three slots in order: goal bar,
 * match bar, pinned message; a slot renders only when the page
 * passes it content. All state and handlers stay in the page.
 */
interface TopBarProps {
  sessionId: string
  hostId: string | null
  myId: string | null
  hostName: string
  hostAvatar: string | null
  viewerCount: number
  following: boolean
  onToggleFollow: () => void
  onOpenCompanion: () => void
  onOpenAudience: () => void
  onOpenPanel: () => void
  pipButton?: ReactNode
  goalSlot?: ReactNode
  matchSlot?: ReactNode
  pinSlot?: ReactNode
}

export function TopBar({
  sessionId,
  hostId,
  myId,
  hostName,
  hostAvatar,
  viewerCount,
  following,
  onToggleFollow,
  onOpenCompanion,
  onOpenAudience,
  onOpenPanel,
  pipButton,
  goalSlot,
  matchSlot,
  pinSlot,
}: TopBarProps) {
  const leaders = useGiftLeaders(sessionId, 'topbar')
  const top3 = leaders.slice(0, 3)
  const isSelf = !!myId && !!hostId && myId === hostId

  return (
    <>
      {/* Top-left: host chip + Follow. Mobile only, as before: the
          desktop theatre carries the host in its rail header. */}
      <div className="absolute left-3 top-0 z-30 pt-[max(env(safe-area-inset-top),12px)] lg:hidden">
        <div className="flex items-center gap-2">
          <button
            onClick={onOpenCompanion}
            aria-label={`About ${hostName}`}
            className="flex items-center gap-2 rounded-full bg-black/50 py-1 pl-1 pr-2 backdrop-blur-sm transition-transform active:scale-95"
          >
            {hostAvatar ? (
              <img src={hostAvatar} alt={hostName} className="h-8 w-8 rounded-full object-cover" draggable={false} />
            ) : (
              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-primary font-bold text-white">
                {hostName[0]?.toUpperCase() ?? 'H'}
              </span>
            )}
            <span className="max-w-[104px] truncate text-sm font-semibold text-white">{hostName}</span>
            <span className="rounded-md bg-white/15 px-1.5 py-0.5 text-[11px] font-bold tracking-wide text-white/85">
              18+
            </span>
            <span className="flex items-center gap-1 rounded-md bg-red-600 px-1.5 py-0.5 text-[11px] font-bold tracking-wide text-white">
              <span className="h-1 w-1 animate-pulse rounded-full bg-white" /> LIVE
            </span>
          </button>
          {!isSelf && myId && (
            <button
              onClick={onToggleFollow}
              aria-label={following ? `Unfollow ${hostName}` : `Follow ${hostName}`}
              className={`flex min-h-[36px] items-center rounded-full px-3.5 py-1.5 text-sm font-bold backdrop-blur-sm transition-transform active:scale-95 ${
                following ? 'bg-white/15 text-white' : 'bg-primary text-white shadow-live-glow'
              }`}
            >
              {following ? 'Following' : 'Follow'}
            </button>
          )}
        </div>
      </div>

      {/* Top-right: top gifters + count, controls, PiP, close. */}
      <div className="absolute right-3 top-[max(env(safe-area-inset-top),12px)] z-30 flex items-center gap-1.5">
        <Tooltip label="Top gifters and who is watching" side="bottom">
          <button
            onClick={onOpenAudience}
            aria-label="See top gifters and who is watching"
            className="flex h-10 items-center gap-2 rounded-full bg-black/50 py-1 pl-1.5 pr-2.5 text-white backdrop-blur-sm transition-transform active:scale-95"
          >
            {top3.length > 0 && (
              <span className="flex -space-x-1.5">
                {top3.map((r) =>
                  r.avatar ? (
                    <img
                      key={r.userId}
                      src={r.avatar}
                      alt=""
                      className="h-6 w-6 rounded-full object-cover ring-1 ring-black/50"
                      draggable={false}
                    />
                  ) : (
                    <span
                      key={r.userId}
                      className="flex h-6 w-6 items-center justify-center rounded-full bg-primary text-[11px] font-bold text-white ring-1 ring-black/50"
                    >
                      {r.name[0]?.toUpperCase() ?? 'S'}
                    </span>
                  )
                )}
              </span>
            )}
            <span className="text-sm font-bold">{formatCompactCount(Math.max(viewerCount, 1))}</span>
          </button>
        </Tooltip>
        <Tooltip label="Stream controls" side="bottom">
          <button
            onClick={onOpenPanel}
            aria-label="Stream controls"
            className="flex h-10 w-10 items-center justify-center rounded-full bg-black/50 text-white backdrop-blur-sm active:scale-95"
          >
            <Settings className="h-4 w-4" />
          </button>
        </Tooltip>
        {pipButton}
        <Tooltip label="Close stream" side="bottom" align="end">
          <Link
            href="/live"
            aria-label="Close stream"
            className="flex h-10 w-10 items-center justify-center rounded-full bg-black/50 text-white backdrop-blur-sm active:scale-95"
          >
            <X className="h-4 w-4" />
          </Link>
        </Tooltip>
      </div>

      {/* Slots under the top row: goal, match, pinned. A slot with
          no content renders nothing, never a placeholder box. */}
      {(goalSlot || matchSlot || pinSlot) && (
        <div className="absolute inset-x-3 top-[5.75rem] z-10 flex flex-col items-start gap-1.5">
          {goalSlot}
          {matchSlot}
          {pinSlot}
        </div>
      )}
    </>
  )
}
