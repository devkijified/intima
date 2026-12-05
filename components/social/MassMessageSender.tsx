'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { CoinPrice } from '@/components/ui/CoinPrice'
import { createClient } from '@/lib/supabase/client';
import { showToast } from '@/lib/toast';
import { formatCompactCount } from '@/lib/utils/helpers';
import { HelpTip } from '@/components/ui/Tooltip';
import { POST_COPY } from '@/lib/content/copy';
import { ImageIcon, Loader2, Send } from '@/lib/icons';

/**
 * The mass message sender (Phase 4), on the Companion's profile
 * edit page. One message to a segment of her members, with an
 * optional locked photo or video from her own uploads. Past sends
 * list below with their delivered, unlocked and earned report.
 */

interface SendReport {
  id: string;
  segment: string;
  body: string;
  hasMedia: boolean;
  ppvPriceCoins: number | null;
  createdAt: string;
  delivered: number;
  unlocked: number;
  earnedCoins: number;
}

interface TierLite {
  id: string;
  rank: number;
  name: string;
}

export function MassMessageSender({ providerId }: { providerId: string }) {
  const [segment, setSegment] = useState<'all' | 'tier' | 'expired' | 'top_spenders'>('all');
  const [tiers, setTiers] = useState<TierLite[]>([]);
  const [tierId, setTierId] = useState<string>('');
  const [text, setText] = useState('');
  const [mediaPath, setMediaPath] = useState<string | null>(null);
  const [mediaType, setMediaType] = useState<'image' | 'video' | null>(null);
  const [lockPrice, setLockPrice] = useState('');
  const [uploading, setUploading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sends, setSends] = useState<SendReport[] | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const [tiersRes, sendsRes] = await Promise.all([
        fetch(`/api/tiers?provider_id=${encodeURIComponent(providerId)}`),
        fetch('/api/mass-messages'),
      ]);
      if (tiersRes.ok) {
        const j = await tiersRes.json();
        const list = ((j.tiers ?? []) as TierLite[]).filter((t) => t.rank >= 1);
        setTiers(list);
        if (list.length > 0) setTierId((cur) => cur || list[0].id);
      }
      if (sendsRes.ok) {
        const j = await sendsRes.json();
        setSends((j.sends ?? []) as SendReport[]);
      }
    } catch {
      setSends([]);
    }
  }, [providerId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function uploadMedia(file: File) {
    setUploading(true);
    setError('');
    try {
      const supabase = createClient();
      const isImage = file.type.startsWith('image/');
      const isVideo = file.type.startsWith('video/');
      if (!isImage && !isVideo) throw new Error('Please choose a photo or a video file.');
      const ext =
        (file.name.split('.').pop() || (isImage ? 'jpg' : 'mp4'))
          .toLowerCase()
          .replace(/[^a-z0-9]/g, '') || (isImage ? 'jpg' : 'mp4');
      const path = `${providerId}/mass-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
      const { error: upErr } = await supabase.storage
        .from('private-snaps')
        .upload(path, file, { contentType: file.type || undefined, upsert: false });
      if (upErr) throw upErr;
      setMediaPath(path);
      setMediaType(isVideo ? 'video' : 'image');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not upload that file.');
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  async function send() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/mass-messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          segment,
          tierId: segment === 'tier' ? tierId : undefined,
          body: text,
          mediaPath: mediaPath ?? undefined,
          mediaType: mediaType ?? undefined,
          ppvPriceCoins: mediaPath && lockPrice ? Number(lockPrice) : undefined,
        }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(j.error || 'Could not send that message.');
        return;
      }
      showToast(j.note || POST_COPY.massSent(j.delivered ?? 0));
      setText('');
      setMediaPath(null);
      setMediaType(null);
      setLockPrice('');
      await load();
    } catch {
      setError('Could not send that message.');
    } finally {
      setBusy(false);
    }
  }

  const inputCls =
    'w-full rounded-xl border border-neutral-200 px-3.5 py-2.5 text-base text-charcoal outline-none focus:border-[#AC244D]';
  const labelCls = 'text-xs font-semibold uppercase tracking-wider text-neutral-400';

  const segmentOptions = [
    ['all', POST_COPY.massSegmentAll],
    ['tier', POST_COPY.massSegmentTier],
    ['expired', POST_COPY.massSegmentExpired],
    ['top_spenders', POST_COPY.massSegmentTop],
  ] as const;

  return (
    <div className="mt-6 border-t border-neutral-100 pt-5">
      <h3 className="flex items-center gap-1 font-display text-base font-semibold text-charcoal">
        {POST_COPY.massTitle}
        <HelpTip text={POST_COPY.massHint} />
      </h3>

      <p className={`${labelCls} mt-4`}>{POST_COPY.massSegmentLabel}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {segmentOptions.map(([value, label]) => (
          <button
            key={value}
            type="button"
            onClick={() => setSegment(value)}
            aria-pressed={segment === value}
            className={`min-h-[44px] rounded-full border px-3.5 py-1.5 text-sm font-medium transition-all active:scale-95 ${
              segment === value
                ? 'border-[#AC244D] bg-[#AC244D] text-white'
                : 'border-neutral-200 bg-white text-neutral-700'
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      {segment === 'tier' && tiers.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-2">
          {tiers.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTierId(t.id)}
              aria-pressed={tierId === t.id}
              className={`min-h-[40px] rounded-full border px-3.5 py-1.5 text-sm font-medium transition-all active:scale-95 ${
                tierId === t.id
                  ? 'border-charcoal bg-charcoal text-white'
                  : 'border-neutral-200 bg-white text-neutral-700'
              }`}
            >
              {POST_COPY.tierRankLabel(t.rank)}: {t.name}
            </button>
          ))}
        </div>
      )}

      <textarea
        className={`${inputCls} mt-4`}
        rows={3}
        maxLength={1000}
        placeholder={POST_COPY.massBodyPlaceholder}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />

      <div className="mt-3 flex flex-wrap items-center gap-3">
        <input
          ref={fileRef}
          type="file"
          accept="image/*,video/*"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void uploadMedia(f);
          }}
        />
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          disabled={uploading}
          className="inline-flex min-h-[44px] items-center gap-2 rounded-full bg-white px-4 py-2 text-[13px] font-semibold text-neutral-700 shadow-soft ring-1 ring-black/[0.08] transition-all active:scale-[0.98] disabled:opacity-50"
        >
          {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <ImageIcon className="h-4 w-4" />}
          {mediaPath ? 'Change the photo or video' : 'Add a photo or video'}
        </button>
        {mediaPath && (
          <button
            type="button"
            className="text-[13px] font-medium text-neutral-400 underline"
            onClick={() => {
              setMediaPath(null);
              setMediaType(null);
            }}
          >
            Remove it
          </button>
        )}
      </div>
      {mediaPath && (
        <div className="mt-3">
          <label className={`${labelCls} flex items-center gap-1`}>
            Lock it for a price (coins, optional) <HelpTip text={POST_COPY.massPpvHint} />
          </label>
          <input
            className={`${inputCls} mt-1`}
            inputMode="numeric"
            placeholder="Leave empty for a free photo"
            value={lockPrice}
            onChange={(e) => setLockPrice(e.target.value.replace(/[^0-9]/g, ''))}
          />
        </div>
      )}

      {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
      <button
        type="button"
        onClick={send}
        disabled={busy || (!text.trim() && !mediaPath)}
        className="btn-luxe mt-4 inline-flex min-h-[48px] items-center gap-2 px-6 py-3 text-sm disabled:opacity-50"
      >
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
        {POST_COPY.massSend}
      </button>

      <div className="mt-6">
        {sends === null ? (
          <p className="flex items-center gap-2 text-sm text-neutral-400">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading your sends
          </p>
        ) : sends.length === 0 ? (
          <p className="text-sm text-neutral-400">{POST_COPY.massEmpty}</p>
        ) : (
          <div className="space-y-3">
            {sends.map((s) => (
              <div key={s.id} className="rounded-2xl border border-neutral-100 p-4 text-sm">
                <p className="line-clamp-2 text-charcoal">{s.body}</p>
                <p className="mt-1 text-xs text-neutral-400">
                  {new Date(s.createdAt).toLocaleString('en-NG', {
                    day: 'numeric',
                    month: 'short',
                    hour: 'numeric',
                    minute: '2-digit',
                  })}
                  {' · '}
                  {segmentOptions.find(([v]) => v === s.segment)?.[1] ?? s.segment}
                </p>
                <p className="mt-2 flex flex-wrap gap-4 text-xs font-medium text-neutral-600">
                  <span>
                    {POST_COPY.massReportDelivered}: {formatCompactCount(s.delivered)}
                  </span>
                  <span>
                    {POST_COPY.massReportUnlocked}: {formatCompactCount(s.unlocked)}
                  </span>
                  <span>
                    {POST_COPY.massReportEarned}: <CoinPrice coins={s.earnedCoins} twinClassName="ml-1 text-neutral-400" />
                  </span>
                </p>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
