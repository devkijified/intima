'use client';

import { useState } from 'react';
import Link from 'next/link';
import { showToast } from '@/lib/toast';
import { POST_COPY } from '@/lib/content/copy';

/**
 * The join button on /join/<code>. Redeems the promo through the
 * subscriptions route (which revalidates the code, its limit and
 * expiry, the one trial rule and the verified member rule) and
 * then sends the member to the Companion's profile.
 */
export function JoinPromoButton({
  code,
  providerId,
  slug,
}: {
  code: string;
  providerId: string;
  slug: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [needLogin, setNeedLogin] = useState(false);
  const [needCoins, setNeedCoins] = useState(false);

  async function join() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/subscriptions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider_id: providerId, promo_code: code }),
      });
      const j = await res.json().catch(() => ({}));
      if (res.status === 401) {
        setNeedLogin(true);
        return;
      }
      if (res.status === 402) {
        setNeedCoins(true);
        return;
      }
      if (!res.ok) {
        setError(j.error || 'Could not join with that code.');
        return;
      }
      showToast(
        j.isTrial
          ? 'Your free trial has started.'
          : 'You are in. Welcome to the fan club.'
      );
      window.location.href = `/companion/${slug}`;
    } catch {
      setError('Could not join with that code.');
    } finally {
      setBusy(false);
    }
  }

  if (needLogin) {
    return (
      <Link
        href={`/login?next=${encodeURIComponent(`/join/${code}`)}`}
        className="btn-luxe inline-flex min-h-[48px] items-center px-6 py-3 text-sm"
      >
        Log in to join
      </Link>
    );
  }

  return (
    <div>
      <button
        type="button"
        onClick={join}
        disabled={busy}
        className="btn-luxe min-h-[48px] px-6 py-3 text-sm disabled:opacity-50"
      >
        {busy ? 'Joining...' : POST_COPY.joinCta}
      </button>
      {needCoins && (
        <p className="mt-3 text-sm text-red-600">
          Not enough coins.{' '}
          <Link href="/coins" className="font-semibold text-primary underline">
            Top up your coins
          </Link>
        </p>
      )}
      {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
    </div>
  );
}
