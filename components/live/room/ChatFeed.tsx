'use client'

import { useRef, useState, type ReactNode } from 'react'
import { Crown, Lock } from '@/lib/icons'
import { FanBadge } from '@/components/social/FanBadge'
import { VipBadge, vipTierName } from '@/components/live/VipBadge'
import { LIVE_COPY } from '@/lib/live/copy'
import { clubBadgeColor } from '@/lib/content/club'
import { emoteTokensIn, type ClubEmote } from '@/lib/live/emotes'

export { vipTierName }

/**
 * The floating chat over the stage (Phase 1 shell). Messages keep
 * the packet data the server already sends: the sender's name and
 * body, the VIP tier (vipTier, from gifter stats), the fan level
 * with this host (level), the fan club badge, and the moderator
 * flag (mod, from live_moderators) behind the MOD badge. The floating
 * window shows at most 5 messages; each fades out at 12 seconds
 * (the .live-chat-msg keyframes, opacity and transform only) and
 * the page's list cap removes the node after that. Tap and hold
 * on the feed freezes the fade and the window until release.
 * Join notices are small chips that live 3 seconds; an Obsidian
 * or Black Label join gets the gold chip treatment, and the VIP
 * entry effects ride along: a champagne shimmer for Noir and
 * above, a full glow for Black Label, each capped at 2.5
 * seconds and off under prefers-reduced-motion (globals.css).
 * The desktop rail renders the same row through ChatFeedRow,
 * variant "plain".
 */
export interface ChatFeedMessage {
  id: string
  name: string
  body: string
  mine: boolean
  senderId?: string
  /** Fan level with this host, from the chat packet. */
  level?: number
  /** VIP gift tier 1..5, from the chat packet. */
  vipTier?: number
  /** Appointed moderator of this host, from the chat packet. */
  mod?: boolean
  gift?: boolean
}

export interface JoinChip {
  key: string
  name: string
  avatar: string | null
  gold: boolean
  /** VIP gift tier 1..5, when known: drives the entry effect. */
  tier?: number
}

interface ChatFeedRowProps {
  m: ChatFeedMessage
  hostId: string | null
  isFan: boolean
  canModerate: boolean
  onModTarget: (m: ChatFeedMessage) => void
  variant?: 'bubble' | 'plain'
  /** Approved club emotes for this room's club (Phase 3). */
  emotes?: ClubEmote[]
  /** Whether the viewer may see emote images (member perk). */
  canUseEmotes?: boolean
  /** The club's badge colour key, when the Companion picked one. */
  badgeColor?: string | null
  /** Opens the fan club sheet: the locked emote join path. */
  onJoinClub?: () => void
}

export function ChatFeedRow({ m, hostId, isFan, canModerate, onModTarget, variant = 'bubble', emotes, canUseEmotes, badgeColor, onJoinClub }: ChatFeedRowProps) {
  const palette = badgeColor ? clubBadgeColor(badgeColor) : null
  // Club emotes (Phase 3, item 3.3): an approved :name: renders
  // as its image for members; everyone else sees the locked
  // chip with the join path. Level 5 members also get the gold
  // name highlight (item 3.4).
  const renderBody = (body: string): ReactNode => {
    if (!emotes || emotes.length === 0) return body
    if (emoteTokensIn(body, emotes).length === 0) return body
    const byName = new Map(emotes.map((e) => [e.name.toLowerCase(), e]))
    const parts: ReactNode[] = []
    let last = 0
    let key = 0
    for (const match of body.matchAll(/:([a-zA-Z0-9_]{2,16}):/g)) {
      const emote = byName.get(match[1].toLowerCase())
      if (!emote || match.index === undefined) continue
      if (match.index > last) parts.push(body.slice(last, match.index))
      if (canUseEmotes) {
        parts.push(
          <img
            key={key++}
            src={emote.imageUrl}
            alt={`:${emote.name}:`}
            title={`:${emote.name}:`}
            className="mx-0.5 inline-block h-6 w-6 align-middle"
            draggable={false}
          />
        )
      } else {
        parts.push(
          <button
            key={key++}
            type="button"
            onClick={onJoinClub}
            title={LIVE_COPY.emoteLockedHint}
            className="mx-0.5 inline-flex items-center gap-1 rounded-full bg-white/15 px-1.5 py-px align-middle text-[11px] font-semibold text-white/85"
          >
            <Lock className="h-3 w-3" aria-hidden />
            :{emote.name}:
          </button>
        )
      }
      last = match.index + match[0].length
    }
    if (last < body.length) parts.push(body.slice(last))
    return parts
  }
  const line = (
    <p className="pointer-events-auto text-sm leading-snug text-white">
      <VipBadge level={m.vipTier} className="mr-1" />
      {typeof m.level === 'number' && (
        <span
          className={`mr-1 rounded-full px-1.5 py-px align-middle text-[11px] font-bold ${palette ? '' : 'bg-gold text-charcoal'}`}
          style={palette ? { backgroundColor: palette.hex, color: palette.text } : undefined}
        >
          FAN {m.level}
        </span>
      )}
      {isFan && <FanBadge className="mr-1" color={badgeColor} />}
      {m.senderId && hostId && m.senderId === hostId && (
        <span className="mr-1 rounded-full bg-red-600 px-1.5 py-px align-middle text-[11px] font-bold uppercase tracking-wide text-white">
          Host
        </span>
      )}
      {m.mod && !(m.senderId && hostId && m.senderId === hostId) && (
        <span className="mr-1 rounded-full bg-white/20 px-1.5 py-px align-middle text-[11px] font-bold uppercase tracking-wide text-white">
          Mod
        </span>
      )}
      <button
        type="button"
        disabled={!canModerate || m.mine}
        onClick={() => onModTarget(m)}
        className={`font-semibold ${m.mine || isFan || (m.level ?? 0) >= 5 ? 'text-gold' : variant === 'plain' ? 'text-white/70' : 'text-white/85'} ${
          canModerate && !m.mine ? 'underline decoration-dotted' : ''
        }`}
      >
        {m.name}:{' '}
      </button>
      <span className="text-white/95">{renderBody(m.body)}</span>
    </p>
  )
  if (variant === 'plain') return line
  return (
    <div
      className={
        m.gift
          ? 'w-fit max-w-full rounded-2xl bg-gold/25 px-2.5 py-1.5 ring-1 ring-gold/60 backdrop-blur-[2px]'
          : 'w-fit max-w-full rounded-2xl bg-black/35 px-2.5 py-1.5 backdrop-blur-[2px]'
      }
    >
      {line}
    </div>
  )
}

interface ChatFeedProps {
  messages: ChatFeedMessage[]
  joins: JoinChip[]
  hostId: string | null
  fanIds: Set<string>
  canModerate: boolean
  onModTarget: (m: ChatFeedMessage) => void
  emotes?: ClubEmote[]
  canUseEmotes?: boolean
  badgeColor?: string | null
  onJoinClub?: () => void
}

export function ChatFeed({ messages, joins, hostId, fanIds, canModerate, onModTarget, emotes, canUseEmotes, badgeColor, onJoinClub }: ChatFeedProps) {
  const [held, setHeld] = useState(false)
  const frozenRef = useRef<ChatFeedMessage[] | null>(null)
  const windowed = held && frozenRef.current ? frozenRef.current : messages.slice(-5)

  const startHold = () => {
    frozenRef.current = messages.slice(-5)
    setHeld(true)
  }
  const endHold = () => {
    frozenRef.current = null
    setHeld(false)
  }

  return (
    <>
      {joins.length > 0 && (
        <div className="pointer-events-none absolute bottom-24 left-3 z-10 flex flex-col gap-1.5 lg:bottom-4">
          {joins.map((j) => (
            <div
              key={j.key}
              className={`live-chip-in flex w-fit items-center gap-1.5 rounded-full py-1 pl-1 pr-3 backdrop-blur-sm ${
                j.gold ? 'bg-gold/25 ring-1 ring-gold/70' : 'bg-black/50'
              } ${(j.tier ?? 0) >= 3 ? 'live-join-shimmer' : ''} ${j.tier === 5 ? 'live-join-glow' : ''}`}
            >
              {j.avatar ? (
                <img src={j.avatar} alt="" className="h-5 w-5 rounded-full object-cover" draggable={false} />
              ) : (
                <span
                  className={`flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-bold ${
                    j.gold ? 'bg-gold text-charcoal' : 'bg-primary text-white'
                  }`}
                >
                  {j.name[0]?.toUpperCase() ?? 'S'}
                </span>
              )}
              <span className="text-sm text-white">
                <span className="font-semibold">{j.name}</span> <span className="text-white/70">joined</span>
              </span>
              {j.gold && <Crown className="h-3.5 w-3.5 text-gold" aria-hidden />}
            </div>
          ))}
        </div>
      )}
      <div
        data-no-pager-swipe={true}
        className={`pointer-events-none absolute left-3 right-20 flex max-h-56 flex-col justify-end gap-1.5 overflow-hidden lg:hidden ${
          held ? 'live-hold-paused' : ''
        }`}
        style={{ bottom: joins.length > 0 ? `calc(6rem + ${joins.length * 2.25}rem)` : '6rem' }}
      >
        {windowed.map((m) => (
          <div
            key={m.id}
            className="live-chat-msg pointer-events-auto w-fit max-w-full"
            onPointerDown={startHold}
            onPointerUp={endHold}
            onPointerCancel={endHold}
            onPointerLeave={endHold}
          >
            <ChatFeedRow
              m={m}
              hostId={hostId}
              isFan={m.senderId ? fanIds.has(m.senderId) : false}
              canModerate={canModerate}
              onModTarget={onModTarget}
              emotes={emotes}
              canUseEmotes={canUseEmotes}
              badgeColor={badgeColor}
              onJoinClub={onJoinClub}
            />
          </div>
        ))}
      </div>
    </>
  )
}
