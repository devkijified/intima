'use client'

import { useEffect, useState } from 'react'
import { Send, Smile } from '@/lib/icons'
import { Tooltip } from '@/components/ui/Tooltip'
import EmojiPicker from '@/components/chat/EmojiPicker'

/**
 * The mobile comment bar (Phase 1 shell). The input stays at
 * 16px on purpose: anything smaller makes iOS zoom the page on
 * focus. The bar rides the keyboard through the visualViewport
 * API: when the visible viewport shrinks, the bar is translated
 * up by the covered amount so it never sits behind the keyboard.
 * Gift and like live on the right rail now, not in this bar.
 */
interface BottomBarProps {
  draft: string
  onDraftChange: (value: string) => void
  onSend: () => void
  showEmoji: boolean
  onToggleEmoji: () => void
  onPickEmoji: (emoji: string) => void
}

export function BottomBar({ draft, onDraftChange, onSend, showEmoji, onToggleEmoji, onPickEmoji }: BottomBarProps) {
  const [kbLift, setKbLift] = useState(0)

  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    const update = () => {
      const covered = window.innerHeight - vv.height - vv.offsetTop
      setKbLift(covered > 60 ? covered : 0)
    }
    update()
    vv.addEventListener('resize', update)
    vv.addEventListener('scroll', update)
    return () => {
      vv.removeEventListener('resize', update)
      vv.removeEventListener('scroll', update)
    }
  }, [])

  return (
    <div
      data-no-pager-swipe={true}
      className="absolute inset-x-0 bottom-0 z-20 lg:hidden"
      style={{ transform: kbLift > 0 ? `translateY(-${kbLift}px)` : undefined }}
    >
      {showEmoji && (
        <div className="absolute inset-x-3 bottom-full z-30 mb-2">
          <EmojiPicker dark onPick={onPickEmoji} />
        </div>
      )}
      <div className="flex items-center gap-2 px-3 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-2">
        <div className="flex min-w-0 flex-1 items-center rounded-full bg-black/50 shadow-lg ring-1 ring-white/10 backdrop-blur-sm">
          <button
            type="button"
            onClick={onToggleEmoji}
            aria-label="Emoji"
            className="ml-1 flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white/70"
          >
            <Smile className="h-5 w-5" />
          </button>
          <input
            value={draft}
            onChange={(e) => onDraftChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') onSend()
            }}
            placeholder="Say something nice…"
            maxLength={200}
            className="min-w-0 min-h-[44px] flex-1 bg-transparent px-4 py-2.5 text-base text-white outline-none placeholder:text-white/50"
          />
          <Tooltip label="Send comment">
            <button
              type="button"
              onClick={onSend}
              disabled={!draft.trim()}
              aria-label="Send comment"
              className="mr-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white disabled:opacity-40"
            >
              <Send className="h-4 w-4" />
            </button>
          </Tooltip>
        </div>
      </div>
    </div>
  )
}
