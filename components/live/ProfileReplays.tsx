'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Play } from '@/lib/icons';
import { CoinPrice } from '@/components/live/CoinPrice';

/**
 * The companion profile's Replays strip (pack 5.3): her ready
 * replays, newest first, each a row to the replay page. Served
 * by GET /api/live/replay?hostId=, which lists public metadata
 * only; the replay page itself resolves who may watch. Renders
 * nothing when she has no ready replay.
 */

interface ReplayItem {
  id: string;
  title: string;
  startedAt: string;
  durationSeconds: number | null;
  mode: 'free' | 'coins' | 'fans';
  coins: number;
}

function formatWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function formatDuration(totalSeconds: number | null): string | null {
  if (!totalSeconds || totalSeconds <= 0) return null;
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  if (mins < 1) return `${secs} sec`;
  return secs > 0 ? `${mins} min ${secs} sec` : `${mins} min`;
}

export function ProfileReplays({ providerId }: { providerId: string }) {
  const [replays, setReplays] = useState<ReplayItem[]>([]);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await fetch(
          `/api/live/replay?hostId=${encodeURIComponent(providerId)}`
        );
        if (!res.ok) return;
        const j = (await res.json()) as { replays?: ReplayItem[] };
        if (live && Array.isArray(j.replays)) setReplays(j.replays);
      } catch {
        /* the profile stands without the strip */
      }
    })();
    return () => {
      live = false;
    };
  }, [providerId]);

  if (replays.length === 0) return null;

  return (
    <section className="card-luxe mt-4 p-4">
      <p className="flex items-center gap-1.5 text-[13px] font-bold uppercase tracking-[0.1em] text-neutral-400">
        <Play className="h-4 w-4 text-primary" aria-hidden /> Replays
      </p>
      <div className="mt-2.5 space-y-2">
        {replays.map((r) => {
          const duration = formatDuration(r.durationSeconds);
          return (
            <Link
              key={r.id}
              href={`/live/replay/${r.id}`}
              className="flex items-center gap-3 rounded-2xl bg-neutral-50 p-3 ring-1 ring-neutral-100 transition-all hover:bg-cream active:scale-[0.99]"
            >
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary-muted text-primary">
                <Play className="h-4 w-4" aria-hidden />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold text-charcoal">
                  {r.title}
                </span>
                <span className="block text-[11px] text-neutral-500">
                  {formatWhen(r.startedAt)}
                  {duration ? ` · ${duration}` : ''}
                </span>
              </span>
              {r.mode === 'coins' ? (
                <CoinPrice
                  coins={r.coins}
                  className="shrink-0 text-sm font-bold text-charcoal"
                  twinClassName="ml-1.5 text-neutral-500"
                />
              ) : (
                <span className="shrink-0 rounded-full bg-primary-muted px-2.5 py-1 text-[11px] font-bold text-primary">
                  {r.mode === 'fans' ? 'Fans only' : 'Free'}
                </span>
              )}
            </Link>
          );
        })}
      </div>
    </section>
  );
}
