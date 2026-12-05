'use client';

import { useState } from 'react';
import { BUSINESS_COPY } from '@/lib/content/copy';
import { Flag, Loader2, X } from '@/lib/icons';

/**
 * The report sheet (Standards Phase 5): one sheet for reporting a
 * post, a vault item, a story or a comment, posting to
 * /api/content-reports. The public /takedown page carries the
 * same fields in page form for signed-out reporters.
 */

export const REPORT_REASONS: Array<{ value: string; label: string }> = [
  { value: 'posted_without_permission', label: 'Posted without permission' },
  { value: 'underage', label: 'Someone under 18' },
  { value: 'harassment', label: 'Harassment or threats' },
  { value: 'contact_or_solicitation', label: 'Contact details or selling meetings' },
  { value: 'violence_or_self_harm', label: 'Violence or self-harm' },
  { value: 'spam', label: 'Spam' },
  { value: 'other', label: 'Something else' },
];

interface ReportSheetProps {
  targetType: 'post' | 'vault_item' | 'story' | 'comment';
  targetId: string;
  onClose: () => void;
}

export function ReportSheet({ targetType, targetId, onClose }: ReportSheetProps) {
  const [reason, setReason] = useState('');
  const [details, setDetails] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);

  async function submit() {
    if (!reason || busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/content-reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetType, targetId, reason, details }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || 'Your report could not be sent.');
      setSent(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Your report could not be sent.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50"
      role="dialog"
      aria-modal="true"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md rounded-t-3xl bg-white p-5 pb-8 shadow-xl">
        <div className="mb-1 flex items-center justify-between">
          <h3 className="flex items-center gap-2 font-display text-lg font-semibold text-charcoal">
            <Flag className="h-5 w-5 text-[#AC244D]" />
            {BUSINESS_COPY.reportTitle}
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
        {sent ? (
          <>
            <p className="mt-2 text-sm text-neutral-600">{BUSINESS_COPY.reportSent}</p>
            <button
              type="button"
              onClick={onClose}
              className="mt-4 w-full rounded-full bg-primary py-3 text-sm font-bold text-white"
              style={{ touchAction: 'manipulation' }}
            >
              Done
            </button>
          </>
        ) : (
          <>
            <p className="mt-2 text-sm font-semibold text-neutral-600">
              {BUSINESS_COPY.reportReasonLabel}
            </p>
            <div className="mt-2 space-y-1.5">
              {REPORT_REASONS.map((r) => (
                <button
                  key={r.value}
                  type="button"
                  onClick={() => setReason(r.value)}
                  aria-pressed={reason === r.value}
                  className={`block w-full rounded-2xl border px-4 py-2.5 text-left text-sm ${
                    reason === r.value
                      ? 'border-primary bg-primary/5 font-semibold text-charcoal'
                      : 'border-neutral-200 text-neutral-600'
                  }`}
                  style={{ touchAction: 'manipulation' }}
                >
                  {r.label}
                </button>
              ))}
            </div>
            <label className="mt-3 block">
              <span className="text-xs font-semibold text-neutral-500">
                {BUSINESS_COPY.reportDetailsLabel}
              </span>
              <textarea
                value={details}
                onChange={(e) => setDetails(e.target.value)}
                rows={3}
                maxLength={1000}
                className="mt-1 w-full rounded-2xl border border-neutral-200 px-4 py-3 text-base outline-none focus:border-primary"
              />
            </label>
            {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
            <button
              type="button"
              onClick={submit}
              disabled={!reason || busy}
              className="mt-4 flex w-full items-center justify-center gap-2 rounded-full bg-primary py-3 text-sm font-bold text-white disabled:opacity-60"
              style={{ touchAction: 'manipulation' }}
            >
              {busy && <Loader2 className="h-4 w-4 animate-spin" />}
              {BUSINESS_COPY.reportSubmit}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
