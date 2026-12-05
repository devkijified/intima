'use client';

import { useEffect, useState } from 'react';
import { Crown } from '@/lib/icons';
import { CLUB_COPY } from '@/lib/content/copy';
import { formatCompactCount } from '@/lib/utils/helpers';

interface BoardFan {
  userId: string;
  name: string;
  avatar: string | null;
  points: number;
  level: number;
}

/**
 * Top fans this week (Phase 3, item 3.7): the strip on a
 * Companion's public profile naming the fans who earned the
 * most club points in her club this Lagos week. Only fans whose
 * week is not anonymous appear (the board route enforces it).
 * Level 10 fans carry the gold crown: the weekly fans board is
 * their club perk (item 3.4).
 */
export function TopFansStrip({ providerId }: { providerId: string }) {
  const [fans, setFans] = useState<BoardFan[] | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await fetch(
          `/api/live/fans-board?hostId=${encodeURIComponent(providerId)}`
        );
        if (!res.ok) throw new Error('fans board failed');
        const j = (await res.json()) as { fans: BoardFan[] };
        if (live) setFans(j.fans ?? []);
      } catch {
        if (live) setFans([]);
      }
    })();
    return () => {
      live = false;
    };
  }, [providerId]);

  if (fans === null) return null;

  return (
    <section className="rounded-3xl border border-cream-dark bg-white p-5 shadow-sm">
      <h2 className="font-display text-base font-bold text-charcoal">
        {CLUB_COPY.topFansTitle}
      </h2>
      {fans.length === 0 ? (
        <p className="mt-2 text-sm leading-relaxed text-charcoal/60">
          {CLUB_COPY.topFansEmpty}
        </p>
      ) : (
        <ol className="mt-3 space-y-2.5">
          {fans.map((f, i) => (
            <li key={f.userId} className="flex items-center gap-3">
              <span className="w-5 shrink-0 text-center text-sm font-bold text-charcoal/40">
                {i + 1}
              </span>
              {f.avatar ? (
                <img
                  src={f.avatar}
                  alt=""
                  className="h-9 w-9 shrink-0 rounded-full object-cover"
                  draggable={false}
                />
              ) : (
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary text-sm font-bold text-white">
                  {f.name[0]?.toUpperCase() ?? 'S'}
                </span>
              )}
              <span className="min-w-0 flex-1 truncate text-sm font-semibold text-charcoal">
                {f.name}
              </span>
              {f.level >= 10 && (
                <Crown className="h-4 w-4 shrink-0 text-gold" aria-hidden />
              )}
              <span className="shrink-0 rounded-full bg-gold/15 px-2 py-1 text-[11px] font-bold text-charcoal">
                FAN {f.level}
              </span>
              <span className="shrink-0 text-sm text-charcoal/55">
                {formatCompactCount(f.points)} pts
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
