'use client';

import { useEffect, useState } from 'react';
import { showToast } from '@/lib/toast';
import { CoinPrice } from '@/components/ui/CoinPrice';
import { HelpTip } from '@/components/ui/Tooltip';
import { POST_COPY, BUSINESS_COPY } from '@/lib/content/copy';
import { PerformerSection } from '@/components/content/PerformerSection';
import { Check, ImageIcon, Loader2, Play, X } from '@/lib/icons';

/**
 * The post composer (Phase 4). A Companion picks approved items
 * from her vault, writes a caption, chooses who can open the
 * post (everyone, fan club with a lowest tier, or pay to view),
 * and can schedule it. Times are entered and shown in Lagos time
 * (Africa/Lagos), the composer's stated default. Submitting sends
 * the post to the human review queue.
 */

interface VaultPick {
  id: string;
  mediaType: 'image' | 'video';
  reviewStatus: string;
  folder: string;
}

/** A Lagos wall time from a datetime-local input, as a UTC ISO. */
function lagosInputToIso(value: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value);
  if (!m) return null;
  const utc = Date.UTC(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]) - 1, // Lagos is UTC+1 all year
    Number(m[5])
  );
  return new Date(utc).toISOString();
}

export function PostComposer({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: () => void;
}) {
  const [items, setItems] = useState<VaultPick[] | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [caption, setCaption] = useState('');
  const [access, setAccess] = useState<'free' | 'subscribers' | 'ppv'>('subscribers');
  const [tierMin, setTierMin] = useState(1);
  const [price, setPrice] = useState('');
  const [schedule, setSchedule] = useState('');
  const [featuresAnother, setFeaturesAnother] = useState(false);
  const [createdPostId, setCreatedPostId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch('/api/vault');
        if (!res.ok) {
          setItems([]);
          return;
        }
        const j = await res.json();
        setItems(
          ((j.items ?? []) as VaultPick[]).filter((i) => i.reviewStatus === 'approved')
        );
      } catch {
        setItems([]);
      }
    })();
  }, []);

  function togglePick(id: string) {
    setPicked((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id].slice(0, 10)
    );
  }

  async function submit() {
    if (busy) return;
    if (picked.length === 0) {
      setError('Choose at least one photo or video from your vault.');
      return;
    }
    if (access === 'ppv' && (!price || Number(price) <= 0)) {
      setError('Set a price in coins for a pay to view post.');
      return;
    }
    const scheduledFor = schedule ? lagosInputToIso(schedule) : null;
    if (schedule && !scheduledFor) {
      setError('That schedule time does not look right.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/posts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          itemIds: picked,
          caption: caption.trim() || undefined,
          access,
          tierMin: access === 'subscribers' ? tierMin : undefined,
          ppvPriceCoins: access === 'ppv' ? Number(price) : undefined,
          scheduledFor: scheduledFor ?? undefined,
          featuresAnotherPerson: featuresAnother,
        }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(j.error || 'Could not create the post.');
        return;
      }
      showToast(POST_COPY.postPendingReview);
      // Flagged posts get their consent step next: she names the
      // people in it before the sheet closes.
      if (featuresAnother && j.post?.id) {
        setCreatedPostId(j.post.id as string);
        return;
      }
      onCreated();
    } catch {
      setError('Could not create the post.');
    } finally {
      setBusy(false);
    }
  }

  const inputCls =
    'w-full rounded-xl border border-neutral-200 px-3.5 py-2.5 text-base text-charcoal outline-none focus:border-[#AC244D]';
  const labelCls = 'text-xs font-semibold uppercase tracking-wider text-neutral-400';

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50" role="dialog" aria-modal="true">
      <div className="max-h-[92svh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-white p-5 pb-8 shadow-xl">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="font-display text-lg font-semibold text-charcoal">
            {POST_COPY.newPost}
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="inline-flex h-10 w-10 items-center justify-center rounded-full text-neutral-500 active:scale-95"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <p className={labelCls}>From your vault</p>
        {items === null ? (
          <p className="mt-2 flex items-center gap-2 text-sm text-neutral-400">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading your vault
          </p>
        ) : items.length === 0 ? (
          <p className="mt-2 text-sm text-neutral-500">
            No approved items yet. Upload to your vault first; items join posts once our team approves them.
          </p>
        ) : (
          <div className="mt-2 flex flex-wrap gap-2">
            {items.map((item) => {
              const active = picked.includes(item.id);
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => togglePick(item.id)}
                  aria-pressed={active}
                  className={`inline-flex min-h-[44px] items-center gap-2 rounded-full border px-3.5 py-1.5 text-sm font-medium transition-all active:scale-95 ${
                    active
                      ? 'border-[#AC244D] bg-[#AC244D] text-white'
                      : 'border-neutral-200 bg-white text-neutral-700'
                  }`}
                >
                  {item.mediaType === 'video' ? (
                    <Play className="h-4 w-4" />
                  ) : (
                    <ImageIcon className="h-4 w-4" />
                  )}
                  {item.folder}
                  {active && <Check className="h-4 w-4" />}
                </button>
              );
            })}
          </div>
        )}

        <label className={`${labelCls} mt-4 block`}>Caption</label>
        <textarea
          className={`${inputCls} mt-1.5`}
          rows={3}
          maxLength={1000}
          placeholder={POST_COPY.captionPlaceholder}
          value={caption}
          onChange={(e) => setCaption(e.target.value)}
        />

        <p className={`${labelCls} mt-4 flex items-center gap-1`}>
          Who can open it <HelpTip text={POST_COPY.accessHint} />
        </p>
        <div className="mt-2 flex gap-2">
          {(
            [
              ['free', POST_COPY.accessFree],
              ['subscribers', POST_COPY.accessSubscribers],
              ['ppv', POST_COPY.accessPpv],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              onClick={() => setAccess(value)}
              aria-pressed={access === value}
              className={`min-h-[44px] flex-1 rounded-full border px-3 py-1.5 text-sm font-medium transition-all active:scale-95 ${
                access === value
                  ? 'border-[#AC244D] bg-[#AC244D] text-white'
                  : 'border-neutral-200 bg-white text-neutral-700'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {access === 'subscribers' && (
          <div className="mt-4">
            <label className={`${labelCls} flex items-center gap-1`}>
              {POST_COPY.tierMinLabel} <HelpTip text={POST_COPY.tierMinHint} />
            </label>
            <div className="mt-2 flex gap-2">
              {[1, 2, 3].map((rank) => (
                <button
                  key={rank}
                  type="button"
                  onClick={() => setTierMin(rank)}
                  aria-pressed={tierMin === rank}
                  className={`min-h-[44px] flex-1 rounded-full border px-3 py-1.5 text-sm font-medium transition-all active:scale-95 ${
                    tierMin === rank
                      ? 'border-charcoal bg-charcoal text-white'
                      : 'border-neutral-200 bg-white text-neutral-700'
                  }`}
                >
                  {POST_COPY.tierRankLabel(rank)} and up
                </button>
              ))}
            </div>
          </div>
        )}

        {access === 'ppv' && (
          <div className="mt-4">
            <label className={`${labelCls} flex items-center gap-1`}>
              {POST_COPY.ppvPriceLabel} <HelpTip text={POST_COPY.ppvPriceHint} />
            </label>
            <input
              className={`${inputCls} mt-1.5`}
              inputMode="numeric"
              placeholder="100"
              value={price}
              onChange={(e) => setPrice(e.target.value.replace(/[^0-9]/g, ''))}
            />
            {price && Number(price) > 0 && (
              <p className="mt-1 text-sm text-neutral-500">
                Members pay <CoinPrice coins={Number(price)} twinClassName="ml-1.5 text-neutral-400" />
              </p>
            )}
          </div>
        )}

        <div className="mt-4">
          <label className={`${labelCls} flex items-center gap-1`}>
            {POST_COPY.scheduleLabel} <HelpTip text={POST_COPY.scheduleHint} />
          </label>
          <input
            type="datetime-local"
            className={`${inputCls} mt-1.5`}
            value={schedule}
            onChange={(e) => setSchedule(e.target.value)}
          />
          <p className="mt-1 text-xs text-neutral-400">Africa/Lagos time. Leave empty to post as soon as review approves it.</p>
        </div>

        {!createdPostId && (
          <label className="mt-4 flex items-center justify-between gap-3">
            <span className={`${labelCls} flex items-center gap-1`}>
              {BUSINESS_COPY.featuresAnotherLabel}
              <HelpTip text={BUSINESS_COPY.performersHelp} />
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={featuresAnother}
              onClick={() => setFeaturesAnother(!featuresAnother)}
              className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${featuresAnother ? 'bg-[#AC244D]' : 'bg-neutral-300'}`}
              style={{ touchAction: 'manipulation' }}
            >
              <span
                className={`absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition-transform ${featuresAnother ? 'translate-x-[22px]' : 'translate-x-0.5'}`}
              />
            </button>
          </label>
        )}

        {createdPostId ? (
          <div className="mt-4">
            <PerformerSection targetType="post" targetId={createdPostId} />
            <button
              type="button"
              onClick={onCreated}
              className="btn-luxe mt-4 flex min-h-[48px] w-full items-center justify-center gap-2 px-5 py-3 text-sm"
            >
              Done
            </button>
          </div>
        ) : (
          <>
            {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
            <button
              type="button"
              onClick={submit}
              disabled={busy}
              className="btn-luxe mt-4 flex min-h-[48px] w-full items-center justify-center gap-2 px-5 py-3 text-sm disabled:opacity-50"
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              {schedule ? POST_COPY.schedulePost : POST_COPY.submitForReview}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
