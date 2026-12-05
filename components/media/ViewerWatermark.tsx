'use client';

import { useEffect, useState } from 'react';
import { createClient } from '@/lib/supabase/client';

/**
 * Per-viewer watermark for paid media (Standards Phase 5). The
 * creator watermark (PhotoWatermark) names the Companion; this
 * one names the member who is viewing, tiled faintly across the
 * media and repositioning every 8 seconds, so a shared screenshot
 * or recording points back at the account it came from. It is a
 * deterrent and a trace, not a lock: the honest line shown with
 * it says no app can fully prevent screenshots.
 *
 * The overlay never takes touches (pointer-events none) and only
 * animates transform, per the iOS 16 rules.
 */

const TILE_POSITIONS: Array<{ top: string; left: string }> = [
  { top: '8%', left: '6%' },
  { top: '8%', left: '58%' },
  { top: '30%', left: '32%' },
  { top: '30%', left: '80%' },
  { top: '52%', left: '8%' },
  { top: '52%', left: '56%' },
  { top: '74%', left: '30%' },
  { top: '74%', left: '78%' },
  { top: '90%', left: '52%' },
  { top: '90%', left: '4%' },
];

/** The signed-in member's label for the watermark: her username,
 * falling back to a short form of her id. Null until loaded. */
export function useViewerLabel(): string | null {
  const [label, setLabel] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const supabase = createClient();
        const {
          data: { user },
        } = await supabase.auth.getUser();
        if (!user) return;
        const { data } = await supabase
          .from('profiles')
          .select('username')
          .eq('id', user.id)
          .maybeSingle();
        if (!live) return;
        const username = (data as { username?: string | null } | null)?.username;
        setLabel(username ? `@${username}` : user.id.slice(0, 8));
      } catch {
        // No label, no watermark: the media still renders.
      }
    })();
    return () => {
      live = false;
    };
  }, []);
  return label;
}

/** True while the page is hidden (tab switched, app backgrounded). */
export function usePageHidden(): boolean {
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    const onChange = () => setHidden(document.hidden);
    onChange();
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);
  return hidden;
}

export function ViewerWatermark({ label }: { label: string | null }) {
  const [step, setStep] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setStep((s) => (s + 1) % 4), 8000);
    return () => clearInterval(t);
  }, []);
  if (!label) return null;
  const dx = (step % 2 === 0 ? 0 : 14) + step * 3;
  const dy = (step < 2 ? 0 : 10) + step * 2;
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-0 overflow-hidden"
      style={{ zIndex: 5 }}
    >
      <div
        className="absolute inset-0 transition-transform duration-1000"
        style={{ transform: `translate(${dx}px, ${dy}px)` }}
      >
        {TILE_POSITIONS.map((pos, i) => (
          <span
            key={i}
            className="absolute whitespace-nowrap text-[11px] font-semibold text-white"
            style={{
              top: pos.top,
              left: pos.left,
              opacity: 0.16,
              transform: 'rotate(-18deg)',
              textShadow: '0 1px 2px rgba(0,0,0,0.45)',
            }}
          >
            {label}
          </span>
        ))}
      </div>
    </div>
  );
}

/** The CSS that keeps paid media from being long-pressed or
 * dragged out of the viewer on touch devices. */
export const PAID_MEDIA_GUARD_CLASS =
  'select-none [-webkit-touch-callout:none] [-webkit-user-select:none]';
