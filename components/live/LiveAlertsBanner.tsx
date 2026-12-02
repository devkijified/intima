'use client';

import { useEffect, useState } from 'react';
import { Smartphone, X } from '@/lib/icons';
import { iosNeedsInstall, pushState } from '@/lib/push-client';

/**
 * The live alerts banner (pack 5.1): on an iPhone or iPad still
 * in the browser tab, Web Push cannot reach the viewer at all
 * (Apple only delivers to Home Screen apps), so go-live alerts
 * would silently never arrive. This slim banner says the one
 * thing that fixes it. It shows only where push truly cannot
 * work: iOS Safari not in standalone mode and no push
 * subscription on this device. Everywhere push already works,
 * and everywhere it can work without installing, it never
 * renders.
 *
 * Dismissing snoozes for 3 days through the same localStorage
 * discipline as the install pop and the push card
 * (intima_*_snooze_until keys), so one tap quiets it without
 * silencing it forever.
 */

const SNOOZE_KEY = 'intima_live_alerts_snooze_until';
const SNOOZE_MS = 3 * 24 * 60 * 60 * 1000;

export function LiveAlertsBanner({
  variant = 'light',
  className,
}: {
  variant?: 'dark' | 'light';
  className?: string;
}) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const until = Number(localStorage.getItem(SNOOZE_KEY) ?? 0);
        if (until && Date.now() < until) return;
      } catch {
        return;
      }
      // Not iOS-in-a-tab: push either works or can be switched on
      // without installing, so the banner has nothing to teach.
      if (!iosNeedsInstall()) return;
      const state = await pushState();
      if (!live) return;
      // A subscription already exists on this device: alerts can
      // arrive, banner stays down.
      if (state === 'subscribed') return;
      setVisible(true);
    })();
    return () => {
      live = false;
    };
  }, []);

  if (!visible) return null;

  const dismiss = () => {
    try {
      localStorage.setItem(SNOOZE_KEY, String(Date.now() + SNOOZE_MS));
    } catch { /* silent */ }
    setVisible(false);
  };

  if (variant === 'dark') {
    return (
      <div
        className={`flex items-center gap-2 rounded-full bg-black/70 py-1.5 pl-4 pr-1.5 text-white shadow-lg backdrop-blur-sm ${className ?? ''}`}
      >
        <Smartphone className="h-4 w-4 shrink-0 text-gold" aria-hidden />
        <p className="text-sm font-medium leading-snug">
          Add Intima to your Home Screen to get live alerts.
        </p>
        <button
          onClick={dismiss}
          aria-label="Dismiss"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/15 text-white active:scale-95"
        >
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>
    );
  }

  return (
    <div
      className={`flex items-center gap-3 rounded-2xl border border-primary/15 bg-primary/5 p-3.5 ${className ?? ''}`}
    >
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/10">
        <Smartphone className="h-5 w-5 text-primary" aria-hidden />
      </span>
      <p className="min-w-0 flex-1 text-sm font-medium leading-snug text-charcoal">
        Add Intima to your Home Screen to get live alerts.
      </p>
      <button
        onClick={dismiss}
        aria-label="Dismiss"
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-neutral-400 transition-colors hover:text-charcoal"
      >
        <X className="h-4 w-4" aria-hidden />
      </button>
    </div>
  );
}
