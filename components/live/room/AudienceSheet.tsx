'use client'

import type { HTMLAttributes, RefObject } from 'react'
import { X } from '@/lib/icons'
import { formatCompactCount } from '@/lib/utils/helpers'
import { LeaderboardList, RankingsList } from '@/components/live/GiftLeaderboard'

/**
 * The audience sheet: top gifters for this live and who is
 * watching now, behind the avatar stack at the top of the stage.
 * The gifters side carries three windows over the same ranked
 * rows: this session, today, and this week (the windows come
 * from /api/live/rankings, summed server-side). Drag-to-dismiss
 * is wired by the page (useSheetDrag) and passed in as the sheet
 * ref and handle props.
 */
export interface AudiencePerson {
  id: string
  name: string
  avatar: string | null
}

export type AudienceTab = 'gifters' | 'today' | 'week' | 'viewers'

interface AudienceSheetProps {
  sessionId: string
  tab: AudienceTab
  onTabChange: (tab: AudienceTab) => void
  audience: AudiencePerson[]
  viewerCount: number
  hostId: string | null
  myId: string | null
  onClose: () => void
  sheetRef: RefObject<HTMLDivElement>
  handleProps: HTMLAttributes<HTMLDivElement>
}

export function AudienceSheet({
  sessionId,
  tab,
  onTabChange,
  audience,
  viewerCount,
  hostId,
  myId,
  onClose,
  sheetRef,
  handleProps,
}: AudienceSheetProps) {
  return (
    <div className="absolute inset-0 z-40 flex items-end justify-center bg-black/60" onPointerDown={onClose}>
      <div
        ref={sheetRef}
        onPointerDown={(e) => e.stopPropagation()}
        className="flex max-h-[72%] w-full max-w-md flex-col overflow-hidden rounded-t-3xl bg-live-surface pb-[max(1rem,env(safe-area-inset-bottom))]"
      >
        <div {...handleProps} className="shrink-0 cursor-grab touch-none px-4 pt-2.5">
          <div className="mx-auto h-1 w-10 rounded-full bg-white/20" aria-hidden />
          <div className="mt-2.5 flex items-center justify-between">
            <p className="text-sm font-bold text-white">In this live</p>
            <button
              onClick={onClose}
              aria-label="Close audience list"
              className="flex h-9 w-9 items-center justify-center rounded-full bg-white/10 text-white active:scale-95"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="mt-3 flex flex-wrap gap-2 pb-3">
            <button
              onClick={() => onTabChange('gifters')}
              className={`rounded-full px-3.5 py-1.5 text-sm font-bold ${tab === 'gifters' ? 'bg-gold text-charcoal' : 'bg-white/10 text-white/70'}`}
            >
              Top gifters
            </button>
            <button
              onClick={() => onTabChange('today')}
              className={`rounded-full px-3.5 py-1.5 text-sm font-bold ${tab === 'today' ? 'bg-gold text-charcoal' : 'bg-white/10 text-white/70'}`}
            >
              Today
            </button>
            <button
              onClick={() => onTabChange('week')}
              className={`rounded-full px-3.5 py-1.5 text-sm font-bold ${tab === 'week' ? 'bg-gold text-charcoal' : 'bg-white/10 text-white/70'}`}
            >
              This week
            </button>
            <button
              onClick={() => onTabChange('viewers')}
              className={`rounded-full px-3.5 py-1.5 text-sm font-bold ${tab === 'viewers' ? 'bg-gold text-charcoal' : 'bg-white/10 text-white/70'}`}
            >
              Watching ({formatCompactCount(Math.max(viewerCount, audience.length))})
            </button>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-2">
          {tab === 'gifters' ? (
            <LeaderboardList sessionId={sessionId} />
          ) : tab === 'today' || tab === 'week' ? (
            <RankingsList scope={tab} hostId={hostId} />
          ) : audience.length === 0 ? (
            <p className="px-2 py-6 text-center text-sm text-white/50">Just the host so far. Share the stream to bring people in.</p>
          ) : (
            <div className="space-y-1">
              {audience.map((p) => (
                <div key={p.id} className="flex items-center gap-2.5 rounded-2xl px-3 py-2">
                  {p.avatar ? (
                    <img src={p.avatar} alt="" className="h-8 w-8 shrink-0 rounded-full object-cover" draggable={false} />
                  ) : (
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary text-sm font-bold text-white">
                      {p.name[0]?.toUpperCase() ?? 'S'}
                    </span>
                  )}
                  <span className="min-w-0 flex-1 truncate text-sm text-white">{p.name}</span>
                  {p.id === hostId && (
                    <span className="shrink-0 rounded-full bg-red-600 px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-white">Host</span>
                  )}
                  {p.id === myId && (
                    <span className="shrink-0 rounded-full bg-white/15 px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-white/80">You</span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
