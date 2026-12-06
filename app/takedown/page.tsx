'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import Script from 'next/script';
import { BUSINESS_COPY } from '@/lib/content/copy';
import { REPORT_REASONS } from '@/components/content/ReportSheet';
import { Flag, Loader2 } from '@/lib/icons';

/**
 * The public takedown page (Standards Phase 5): anyone, signed in
 * or not, can report a post, a vault item, a story or a comment,
 * for example content of themselves posted without permission.
 * Reports land in the same content_reports queue as the in-app
 * report actions. Signed-out reporters give a locator (a link or
 * the Companion's username) instead of a content id, plus an
 * email if they want a reply.
 *
 * Bot check (owner decision, 2026-12-06): when
 * NEXT_PUBLIC_TURNSTILE_SITE_KEY is set, the form renders a
 * Cloudflare Turnstile widget and sends its token with the
 * report; the route verifies it. With no key set the widget
 * never renders and the form works as before, so local and
 * preview deploys do not break.
 */

const TURNSTILE_SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;

interface TurnstileApi {
  render: (
    el: HTMLElement,
    opts: {
      sitekey: string;
      callback: (token: string) => void;
      'expired-callback'?: () => void;
      'error-callback'?: () => void;
    }
  ) => string;
  reset: (id?: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const TARGET_TYPES: Array<{ value: string; label: string }> = [
  { value: 'post', label: 'A post' },
  { value: 'vault_item', label: 'A vault item (Fans Only)' },
  { value: 'story', label: 'A story' },
  { value: 'comment', label: 'A comment' },
];

export default function TakedownPage() {
  const [targetType, setTargetType] = useState('post');
  const [targetRef, setTargetRef] = useState('');
  const [reason, setReason] = useState('');
  const [details, setDetails] = useState('');
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState('');
  const turnstileBoxRef = useRef<HTMLDivElement | null>(null);
  const turnstileWidgetRef = useRef<string | null>(null);

  const renderTurnstile = () => {
    if (!TURNSTILE_SITE_KEY || !window.turnstile || !turnstileBoxRef.current) return;
    if (turnstileWidgetRef.current !== null) return;
    turnstileWidgetRef.current = window.turnstile.render(turnstileBoxRef.current, {
      sitekey: TURNSTILE_SITE_KEY,
      callback: (t: string) => setTurnstileToken(t),
      'expired-callback': () => setTurnstileToken(''),
      'error-callback': () => setTurnstileToken(''),
    });
  };

  // Covers a revisit where the script was already loaded before
  // this page mounted; the Script onLoad covers the first visit.
  useEffect(() => {
    renderTurnstile();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const resetTurnstile = () => {
    setTurnstileToken('');
    if (window.turnstile && turnstileWidgetRef.current !== null) {
      try {
        window.turnstile.reset(turnstileWidgetRef.current);
      } catch {
        // A fresh token comes from the next render instead.
      }
    }
  };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/content-reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetType,
          targetRef,
          reason,
          details,
          contactEmail: email,
          turnstileToken,
        }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || 'Your report could not be sent.');
      setSent(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Your report could not be sent.');
      // Turnstile tokens are single use: a failed send needs a
      // fresh check before the next try.
      resetTurnstile();
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto min-h-[100svh] w-full max-w-xl px-4 py-8 pb-16">
      <Link href="/" className="font-display text-xl font-bold text-primary">
        Intima
      </Link>
      <h1 className="mt-6 flex items-center gap-2 font-display text-2xl font-semibold text-charcoal">
        <Flag className="h-6 w-6 text-primary" /> {BUSINESS_COPY.takedownTitle}
      </h1>
      <p className="mt-2 text-sm leading-relaxed text-neutral-500">
        {BUSINESS_COPY.takedownIntro}
      </p>

      {sent ? (
        <p className="mt-6 rounded-3xl border border-emerald-200 bg-emerald-50 px-5 py-4 text-sm text-emerald-700">
          {BUSINESS_COPY.takedownSent}
        </p>
      ) : (
        <form
          onSubmit={submit}
          className="mt-6 rounded-3xl border border-neutral-200/80 bg-white p-5 shadow-xs"
        >
          <label className="block">
            <span className="text-xs font-semibold text-neutral-500">What are you reporting?</span>
            <select
              value={targetType}
              onChange={(e) => setTargetType(e.target.value)}
              className="mt-1 w-full rounded-2xl border border-neutral-200 bg-white px-4 py-3 text-base outline-none focus:border-primary"
            >
              {TARGET_TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
          </label>

          <label className="mt-4 block">
            <span className="text-xs font-semibold text-neutral-500">
              Link to the content, or the Companion's username
            </span>
            <input
              value={targetRef}
              onChange={(e) => setTargetRef(e.target.value)}
              required
              maxLength={500}
              className="mt-1 w-full rounded-2xl border border-neutral-200 px-4 py-3 text-base outline-none focus:border-primary"
              placeholder="e.g. intimahub.app/companion/hername"
            />
          </label>

          <p className="mt-4 text-xs font-semibold text-neutral-500">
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

          <label className="mt-4 block">
            <span className="text-xs font-semibold text-neutral-500">
              {BUSINESS_COPY.reportDetailsLabel}
            </span>
            <textarea
              value={details}
              onChange={(e) => setDetails(e.target.value)}
              rows={4}
              maxLength={1000}
              className="mt-1 w-full rounded-2xl border border-neutral-200 px-4 py-3 text-base outline-none focus:border-primary"
            />
          </label>

          <label className="mt-4 block">
            <span className="text-xs font-semibold text-neutral-500">
              {BUSINESS_COPY.reportEmailLabel}
            </span>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              maxLength={200}
              className="mt-1 w-full rounded-2xl border border-neutral-200 px-4 py-3 text-base outline-none focus:border-primary"
              placeholder="you@example.com"
            />
          </label>

          {TURNSTILE_SITE_KEY && (
            <>
              <Script
                src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"
                strategy="afterInteractive"
                onLoad={renderTurnstile}
              />
              <div ref={turnstileBoxRef} className="mt-4" />
            </>
          )}

          {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
          <button
            type="submit"
            disabled={busy || !reason || !targetRef.trim() || (!!TURNSTILE_SITE_KEY && !turnstileToken)}
            className="mt-5 flex w-full items-center justify-center gap-2 rounded-full bg-primary py-3.5 text-sm font-bold text-white disabled:opacity-60"
            style={{ touchAction: 'manipulation' }}
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            {BUSINESS_COPY.reportSubmit}
          </button>
        </form>
      )}
    </main>
  );
}
