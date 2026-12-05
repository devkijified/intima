'use client';

import { useEffect, useState } from 'react';
import { showToast } from '@/lib/toast';
import { CoinPrice } from '@/components/ui/CoinPrice';
import { HelpTip } from '@/components/ui/Tooltip';
import { POST_COPY } from '@/lib/content/copy';
import { Gift, Loader2, X } from '@/lib/icons';

/**
 * The tip sheet (Phase 4): preset amounts from the server (each
 * with its naira twin through CoinPrice), a custom amount, and an
 * optional note. Used on post cards and in the message thread
 * header; the money itself moves in /api/tips through send_tip.
 */
interface TipSheetProps {
  to: string;
  toName: string;
  postId?: string | null;
  threadId?: string | null;
  onClose: () => void;
  onSent?: () => void;
}

export function TipSheet({ to, toName, postId, threadId, onClose, onSent }: TipSheetProps) {
  const [presets, setPresets] = useState<number[]>([25, 50, 100, 250, 500]);
  const [minCoins, setMinCoins] = useState(10);
  const [amount, setAmount] = useState<number | null>(null);
  const [custom, setCustom] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch('/api/tips');
        if (!res.ok) return;
        const j = await res.json();
        if (Array.isArray(j.presets) && j.presets.length > 0) setPresets(j.presets);
        if (typeof j.minCoins === 'number') setMinCoins(j.minCoins);
      } catch {
        /* presets fall back to the defaults above */
      }
    })();
  }, []);

  const customAmount = custom.trim() ? Number(custom) : NaN;
  const finalAmount =
    amount ?? (Number.isFinite(customAmount) && customAmount > 0 ? Math.round(customAmount) : null);

  async function send() {
    if (busy || !finalAmount) return;
    if (finalAmount < minCoins) {
      setError(POST_COPY.tipTooSmall(minCoins));
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/tips', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to,
          amount: finalAmount,
          note: note.trim() || undefined,
          postId: postId ?? undefined,
          threadId: threadId ?? undefined,
        }),
      });
      const j = await res.json().catch(() => ({}));
      if (res.status === 402) {
        setError('Not enough coins. Top up your coins and try again.');
        return;
      }
      if (!res.ok) {
        setError(j.error || 'Could not send the tip. Please try again.');
        return;
      }
      showToast(POST_COPY.tipSent);
      onSent?.();
      onClose();
    } catch {
      setError('Could not send the tip. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50" role="dialog" aria-modal="true">
      <div className="w-full max-w-md rounded-t-3xl bg-white p-5 pb-8 shadow-xl">
        <div className="mb-1 flex items-center justify-between">
          <h3 className="flex items-center gap-2 font-display text-lg font-semibold text-charcoal">
            <Gift className="h-5 w-5 text-[#AC244D]" />
            {POST_COPY.tipTitle}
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
        <p className="flex items-start gap-1 text-sm text-neutral-500">
          {toName}
          <HelpTip text={POST_COPY.tipHint} />
        </p>

        <p className="mt-4 text-xs font-semibold uppercase tracking-wider text-neutral-400">
          {POST_COPY.tipAmountLabel}
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          {presets.map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => {
                setAmount(p);
                setCustom('');
              }}
              aria-pressed={amount === p}
              className={`min-h-[44px] rounded-full border px-3.5 py-1.5 text-sm font-medium transition-all active:scale-95 ${
                amount === p
                  ? 'border-[#AC244D] bg-[#AC244D] text-white'
                  : 'border-neutral-200 bg-white text-neutral-700'
              }`}
            >
              <CoinPrice coins={p} twinClassName={amount === p ? 'ml-1.5 text-white/60' : 'ml-1.5 text-neutral-400'} />
            </button>
          ))}
        </div>
        <input
          className="mt-3 w-full rounded-xl border border-neutral-200 px-3.5 py-2.5 text-base text-charcoal outline-none focus:border-[#AC244D]"
          inputMode="numeric"
          placeholder={POST_COPY.tipCustomPlaceholder}
          value={custom}
          onChange={(e) => {
            setCustom(e.target.value.replace(/[^0-9]/g, ''));
            setAmount(null);
          }}
        />
        <input
          className="mt-3 w-full rounded-xl border border-neutral-200 px-3.5 py-2.5 text-base text-charcoal outline-none focus:border-[#AC244D]"
          placeholder={POST_COPY.tipNotePlaceholder}
          value={note}
          maxLength={300}
          onChange={(e) => setNote(e.target.value)}
        />
        {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
        <button
          type="button"
          onClick={send}
          disabled={busy || !finalAmount}
          className="btn-luxe mt-4 flex min-h-[48px] w-full items-center justify-center gap-2 px-5 py-3 text-sm disabled:opacity-50"
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
          {POST_COPY.tipSend}
          {finalAmount ? (
            <CoinPrice coins={finalAmount} twinClassName="ml-1.5 text-white/60" />
          ) : null}
        </button>
      </div>
    </div>
  );
}
