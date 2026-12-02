'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Video, X } from '@/lib/icons'
import { createClient } from '@/lib/supabase/client'
import { CoinPrice } from '@/components/live/CoinPrice'
import { formatCompactCount } from '@/lib/utils/helpers'

/**
 * The compact companion sheet behind the host chip: who she is,
 * her bio and follower count, a Follow toggle, and the way into
 * her fan club (her companion page). Opened by tapping the chip,
 * never by the Follow pill itself.
 */
interface CompanionSheetProps {
  hostId: string | null
  hostName: string
  hostAvatar: string | null
  isSelf: boolean
  following: boolean
  followerCount: number | null
  onToggleFollow: () => void
  onClose: () => void
  /** The viewer already belongs to her fan club: the fan club
   * button then opens the in-room Fan Club sheet (standing and
   * missions) instead of the join screen. */
  isMember?: boolean
  onOpenFanClub?: () => void
  /** Her private show rate in coins per minute, when private
   * shows are on: renders the door into the offer sheet. */
  privateShowRate?: number | null
  onPrivateShow?: () => void
}

export function CompanionSheet({
  hostId,
  hostName,
  hostAvatar,
  isSelf,
  following,
  followerCount,
  onToggleFollow,
  onClose,
  isMember,
  onOpenFanClub,
  privateShowRate,
  onPrivateShow,
}: CompanionSheetProps) {
  const supabase = createClient()
  const [bio, setBio] = useState<string | null>(null)
  const [username, setUsername] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    if (!hostId) return
    ;(async () => {
      const { data } = await supabase
        .from('profiles')
        .select('bio, username')
        .eq('id', hostId)
        .maybeSingle()
      if (!live || !data) return
      const p = data as { bio?: string | null; username?: string | null }
      setBio(p.bio ?? null)
      setUsername(p.username ?? null)
    })()
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hostId])

  return (
    <div className="absolute inset-0 z-40 flex items-end justify-center bg-black/60" onClick={onClose}>
      <div
        className="w-full max-w-md rounded-t-3xl border-t border-white/10 bg-live-surface p-5 pb-[max(2rem,env(safe-area-inset-bottom))]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start gap-3">
          {hostAvatar ? (
            <img src={hostAvatar} alt={hostName} className="h-14 w-14 shrink-0 rounded-full object-cover" draggable={false} />
          ) : (
            <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-primary text-lg font-bold text-white">
              {hostName[0]?.toUpperCase() ?? 'H'}
            </span>
          )}
          <div className="min-w-0 flex-1">
            <p className="truncate font-display text-base font-bold text-white">{hostName}</p>
            {username && <p className="truncate text-sm text-white/50">@{username}</p>}
            {followerCount !== null && (
              <p className="mt-0.5 text-sm text-white/60">
                {formatCompactCount(followerCount)} {followerCount === 1 ? 'follower' : 'followers'}
              </p>
            )}
          </div>
          <button
            onClick={onClose}
            aria-label="Close companion details"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/10 text-white active:scale-95"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        {bio && <p className="mt-3 line-clamp-4 text-sm leading-relaxed text-white/75">{bio}</p>}
        <div className="mt-4 flex gap-2">
          {!isSelf && (
            <button
              onClick={onToggleFollow}
              className={`flex min-h-[44px] flex-1 items-center justify-center rounded-full py-2.5 text-sm font-bold active:scale-[0.98] ${
                following ? 'bg-white/10 text-white' : 'bg-primary text-white shadow-live-glow'
              }`}
            >
              {following ? 'Following' : 'Follow'}
            </button>
          )}
          {hostId &&
            (isMember && onOpenFanClub && !isSelf ? (
              <button
                onClick={onOpenFanClub}
                className="flex min-h-[44px] flex-1 items-center justify-center rounded-full border border-champagne/60 py-2.5 text-sm font-bold text-champagne active:scale-[0.98]"
              >
                Your fan club
              </button>
            ) : (
              <Link
                href={`/companion/${hostId}`}
                className="flex min-h-[44px] flex-1 items-center justify-center rounded-full border border-champagne/60 py-2.5 text-sm font-bold text-champagne active:scale-[0.98]"
              >
                Join the fan club
              </Link>
            ))}
        </div>
        {!isSelf && privateShowRate != null && onPrivateShow && (
          <button
            onClick={onPrivateShow}
            className="mt-2 flex min-h-[44px] w-full flex-wrap items-center justify-center gap-x-2 rounded-full bg-white/10 py-2.5 text-sm font-bold text-white active:scale-[0.98]"
          >
            <span className="flex items-center gap-1.5">
              <Video className="h-4 w-4 text-champagne" /> Private show
            </span>
            <CoinPrice coins={privateShowRate} className="text-sm font-bold text-white" />
            <span className="text-white/60">per minute</span>
          </button>
        )}
      </div>
    </div>
  )
}
