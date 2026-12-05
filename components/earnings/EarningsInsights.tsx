'use client';

import { useEffect, useState } from 'react';
import { CoinPrice } from '@/components/ui/CoinPrice';
import { HelpTip } from '@/components/ui/Tooltip';
import { BUSINESS_COPY } from '@/lib/content/copy';
import { formatCompactCount } from '@/lib/utils/helpers';
import { Chart, Users, Eye, Heart, MessageCircle, Video, Clock } from '@/lib/icons';

/**
 * Creator business insights (Standards Phase 5): pending versus
 * available under the payout hold, earnings by source with the
 * rounding rule in plain words, member analytics, per-post and
 * per-live stats, and the monthly statement download. Data comes
 * from GET /api/earnings; this component renders only.
 */

interface SourceBucket {
  coins: number;
  events: number;
}

interface EarningsData {
  balance: number;
  holdDays: number;
  pendingCoins: number;
  availableCoins: number;
  lifetime: { total: number; bySource: Record<string, SourceBucket> };
  last30: Record<string, SourceBucket>;
  subscribers: {
    active: number;
    new30: number;
    lapsed30: number;
    renewalRate: number | null;
    churn30: number | null;
    avgMonths: number | null;
  };
  posts: Array<{
    id: string;
    caption: string | null;
    access: string;
    createdAt: string;
    likes: number;
    comments: number;
    unlocks: number;
    unlockCoinsGross: number;
  }>;
  lives: Array<{
    id: string;
    title: string | null;
    status: string;
    startedAt: string | null;
    viewers: number;
    peakViewers: number;
    giftCoins: number;
    ticketCoins: number;
  }>;
  sourceLabels: Record<string, string>;
}

function monthOptions(): Array<{ value: string; label: string }> {
  const out: Array<{ value: string; label: string }> = [];
  const now = new Date();
  for (let i = 0; i < 6; i += 1) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const label = d.toLocaleDateString([], { month: 'long', year: 'numeric' });
    out.push({ value, label });
  }
  return out;
}

function SourceList({
  data,
  buckets,
}: {
  data: EarningsData;
  buckets: Record<string, SourceBucket>;
}) {
  const entries = Object.entries(buckets).sort((a, b) => b[1].coins - a[1].coins);
  if (entries.length === 0) {
    return <p className="text-sm text-neutral-400">Nothing yet.</p>;
  }
  return (
    <div className="divide-y divide-neutral-100">
      {entries.map(([source, bucket]) => (
        <div key={source} className="flex items-center justify-between py-2">
          <div>
            <p className="text-sm font-semibold text-charcoal">
              {data.sourceLabels[source] ?? source}
            </p>
            <p className="text-xs text-neutral-400">
              {formatCompactCount(bucket.events)}{' '}
              {bucket.events === 1 ? 'payment' : 'payments'}
            </p>
          </div>
          <CoinPrice coins={bucket.coins} className="text-sm" twinClassName="ml-1.5 text-neutral-400" />
        </div>
      ))}
    </div>
  );
}

export function EarningsInsights() {
  const [data, setData] = useState<EarningsData | null>(null);
  const [month, setMonth] = useState(() => monthOptions()[0]?.value ?? '');

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await fetch('/api/earnings');
        if (!res.ok) return;
        const json = (await res.json()) as EarningsData;
        if (live) setData(json);
      } catch {
        // The insights card simply stays hidden on a failed load.
      }
    })();
    return () => {
      live = false;
    };
  }, []);

  if (!data) return null;
  const subs = data.subscribers;
  const months = monthOptions();

  return (
    <div className="mt-5 space-y-5">
      {/* Pending versus available */}
      <div className="rounded-3xl border border-neutral-200/80 bg-white p-5 shadow-xs">
        <h2 className="flex items-center gap-1 text-sm font-bold uppercase tracking-widest text-neutral-400">
          <Clock className="h-4 w-4" /> Pending and available
          <HelpTip text={BUSINESS_COPY.holdHelp} />
        </h2>
        <div className="mt-3 grid grid-cols-2 gap-3">
          <div className="rounded-2xl bg-amber-50 px-4 py-3">
            <p className="text-xs font-semibold text-amber-700">{BUSINESS_COPY.pendingLabel}</p>
            <CoinPrice coins={data.pendingCoins} className="mt-1 text-base" twinClassName="ml-1.5 text-amber-600" />
            <p className="mt-1 text-xs text-amber-600">
              From the last {data.holdDays} {data.holdDays === 1 ? 'day' : 'days'}
            </p>
          </div>
          <div className="rounded-2xl bg-emerald-50 px-4 py-3">
            <p className="text-xs font-semibold text-emerald-700">{BUSINESS_COPY.availableLabel}</p>
            <CoinPrice coins={data.availableCoins} className="mt-1 text-base" twinClassName="ml-1.5 text-emerald-600" />
            <p className="mt-1 text-xs text-emerald-600">Ready when you are</p>
          </div>
        </div>
      </div>

      {/* Earnings by source */}
      <div className="rounded-3xl border border-neutral-200/80 bg-white p-5 shadow-xs">
        <h2 className="flex items-center gap-1 text-sm font-bold uppercase tracking-widest text-neutral-400">
          <Chart className="h-4 w-4" /> {BUSINESS_COPY.bySourceTitle}
        </h2>
        <p className="mt-3 text-xs font-semibold uppercase tracking-wide text-neutral-400">
          {BUSINESS_COPY.last30Label}
        </p>
        <SourceList data={data} buckets={data.last30} />
        <p className="mt-4 text-xs font-semibold uppercase tracking-wide text-neutral-400">
          {BUSINESS_COPY.lifetimeLabel}
        </p>
        <SourceList data={data} buckets={data.lifetime.bySource} />
        <p className="mt-3 text-xs leading-relaxed text-neutral-400">
          {BUSINESS_COPY.roundingNote}
        </p>
      </div>

      {/* Member analytics */}
      <div className="rounded-3xl border border-neutral-200/80 bg-white p-5 shadow-xs">
        <h2 className="flex items-center gap-1 text-sm font-bold uppercase tracking-widest text-neutral-400">
          <Users className="h-4 w-4" /> {BUSINESS_COPY.subscribersTitle}
          <HelpTip text={BUSINESS_COPY.subscribersHelp} />
        </h2>
        <div className="mt-3 grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
          <div>
            <p className="font-display text-xl font-bold text-charcoal">
              {formatCompactCount(subs.active)}
            </p>
            <p className="text-xs text-neutral-400">{BUSINESS_COPY.statActive}</p>
          </div>
          <div>
            <p className="font-display text-xl font-bold text-charcoal">
              {formatCompactCount(subs.new30)}
            </p>
            <p className="text-xs text-neutral-400">{BUSINESS_COPY.statNew}</p>
          </div>
          <div>
            <p className="font-display text-xl font-bold text-charcoal">
              {formatCompactCount(subs.lapsed30)}
            </p>
            <p className="text-xs text-neutral-400">{BUSINESS_COPY.statLapsed}</p>
          </div>
          <div>
            <p className="font-display text-xl font-bold text-charcoal">
              {subs.renewalRate === null ? '...' : `${subs.renewalRate}%`}
            </p>
            <p className="text-xs text-neutral-400">{BUSINESS_COPY.statRenewal}</p>
          </div>
          <div>
            <p className="font-display text-xl font-bold text-charcoal">
              {subs.churn30 === null ? '...' : `${subs.churn30}%`}
            </p>
            <p className="text-xs text-neutral-400">{BUSINESS_COPY.statChurn}</p>
          </div>
          <div>
            <p className="font-display text-xl font-bold text-charcoal">
              {subs.avgMonths === null ? '...' : subs.avgMonths}
            </p>
            <p className="text-xs text-neutral-400">{BUSINESS_COPY.statAvgMonths}</p>
          </div>
        </div>
      </div>

      {/* Per-post stats */}
      {data.posts.length > 0 && (
        <div className="rounded-3xl border border-neutral-200/80 bg-white p-5 shadow-xs">
          <h2 className="text-sm font-bold uppercase tracking-widest text-neutral-400">
            {BUSINESS_COPY.postsTitle}
          </h2>
          <div className="mt-2 divide-y divide-neutral-100">
            {data.posts.map((p) => (
              <div key={p.id} className="py-3">
                <p className="line-clamp-1 text-sm font-semibold text-charcoal">
                  {p.caption?.trim() || 'Untitled post'}
                </p>
                <p className="mt-1 flex flex-wrap items-center gap-3 text-xs text-neutral-400">
                  <span className="flex items-center gap-1">
                    <Heart className="h-3.5 w-3.5" /> {formatCompactCount(p.likes)}
                  </span>
                  <span className="flex items-center gap-1">
                    <MessageCircle className="h-3.5 w-3.5" /> {formatCompactCount(p.comments)}
                  </span>
                  {p.access === 'ppv' && (
                    <span>
                      {formatCompactCount(p.unlocks)} unlocks,{' '}
                      <CoinPrice coins={p.unlockCoinsGross} className="text-xs" twinClassName="ml-1 text-neutral-400" /> paid
                    </span>
                  )}
                </p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Per-live stats */}
      {data.lives.length > 0 && (
        <div className="rounded-3xl border border-neutral-200/80 bg-white p-5 shadow-xs">
          <h2 className="flex items-center gap-1 text-sm font-bold uppercase tracking-widest text-neutral-400">
            <Video className="h-4 w-4" /> {BUSINESS_COPY.livesTitle}
          </h2>
          <div className="mt-2 divide-y divide-neutral-100">
            {data.lives.map((s) => (
              <div key={s.id} className="py-3">
                <p className="line-clamp-1 text-sm font-semibold text-charcoal">
                  {s.title?.trim() || 'Live session'}
                </p>
                <p className="mt-1 flex flex-wrap items-center gap-3 text-xs text-neutral-400">
                  <span className="flex items-center gap-1">
                    <Eye className="h-3.5 w-3.5" /> {formatCompactCount(s.viewers)} watched, peak{' '}
                    {formatCompactCount(s.peakViewers)}
                  </span>
                  {s.giftCoins > 0 && (
                    <span>
                      Gifts <CoinPrice coins={s.giftCoins} className="text-xs" twinClassName="ml-1 text-neutral-400" />
                    </span>
                  )}
                  {s.ticketCoins > 0 && (
                    <span>
                      Tickets <CoinPrice coins={s.ticketCoins} className="text-xs" twinClassName="ml-1 text-neutral-400" />
                    </span>
                  )}
                </p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Monthly statement */}
      <div className="rounded-3xl border border-neutral-200/80 bg-white p-5 shadow-xs">
        <h2 className="flex items-center gap-1 text-sm font-bold uppercase tracking-widest text-neutral-400">
          {BUSINESS_COPY.statementTitle}
          <HelpTip text={BUSINESS_COPY.statementHelp} />
        </h2>
        <div className="mt-3 flex items-center gap-2">
          <select
            value={month}
            onChange={(e) => setMonth(e.target.value)}
            className="min-w-0 flex-1 rounded-2xl border border-neutral-200 bg-white px-4 py-3 text-base outline-none focus:border-primary"
            aria-label="Statement month"
          >
            {months.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </select>
          <a
            href={`/api/earnings?format=csv&month=${month}`}
            className="shrink-0 rounded-full bg-primary px-4 py-3 text-sm font-bold text-white"
          >
            {BUSINESS_COPY.downloadStatement}
          </a>
        </div>
      </div>
    </div>
  );
}
