'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { showToast } from '@/lib/toast';
import { coinsWithNgn } from '@/lib/utils/helpers';
import { HelpTip } from '@/components/ui/Tooltip';
import { CoinPrice } from '@/components/ui/CoinPrice';
import { CLUB_COPY, POST_COPY } from '@/lib/content/copy';
import { clubBadgeColor } from '@/lib/content/club';

interface SubState {
  status: string;
  cancelled: boolean;
  current_period_end: string;
  autoRenew?: boolean;
  grace?: boolean;
  tierId?: string | null;
  pendingTierId?: string | null;
  isTrial?: boolean;
  trialEndsAt?: string | null;
  periodMonths?: number;
}

interface TierLite {
  id: string;
  rank: number;
  name: string;
  priceCoins: number;
  perks: string;
  isActive: boolean;
}

interface BundleLite {
  id: string;
  months: number;
  discountPct: number;
  isActive: boolean;
}

interface ClubState {
  name: string | null;
  badgeColor: string | null;
}

interface SubscribeCardProps {
  providerId: string;
  providerName: string;
}

function fmtDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-NG', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

/**
 * Fan club card for a companion profile. Renders nothing when the
 * provider has not set a fan club price (price null or 0). Handles
 * subscribe (coins, via /api/subscriptions) and cancel; perks run to
 * current_period_end either way.
 */
export function SubscribeCard({ providerId, providerName }: SubscribeCardProps) {
  const [loading, setLoading] = useState(true);
  const [priceCoins, setPriceCoins] = useState<number | null>(null);
  const [club, setClub] = useState<ClubState>({ name: null, badgeColor: null });
  const [sub, setSub] = useState<SubState | null>(null);
  const [tiers, setTiers] = useState<TierLite[]>([]);
  const [bundles, setBundles] = useState<BundleLite[]>([]);
  const [joinTierId, setJoinTierId] = useState<string>('');
  const [joinMonths, setJoinMonths] = useState(1);
  const [promoCode, setPromoCode] = useState('');
  const [tierNote, setTierNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [needCoins, setNeedCoins] = useState(false);
  const [error, setError] = useState('');

  const loadStatus = async (initial = false) => {
    try {
      const res = await fetch(
        `/api/subscriptions?provider_id=${encodeURIComponent(providerId)}`
      );
      if (!res.ok) return;
      const j = await res.json();
      setPriceCoins(typeof j.priceCoins === 'number' ? j.priceCoins : null);
      if (j.club) {
        setClub({
          name: (j.club.name as string | null) ?? null,
          badgeColor: (j.club.badgeColor as string | null) ?? null,
        });
      }
      setSub(j.subscription ?? null);
      const tierList = (j.tiers ?? []) as TierLite[];
      setTiers(tierList);
      setBundles((j.bundles ?? []) as BundleLite[]);
      setJoinTierId((cur) => {
        if (cur && tierList.some((t) => t.id === cur)) return cur;
        const rank1 = tierList.find((t) => t.rank === 1);
        return rank1 ? rank1.id : cur;
      });
    } catch {
      /* fan club card is best effort */
    } finally {
      if (initial) setLoading(false);
    }
  };

  useEffect(() => {
    void loadStatus(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [providerId]);

  // Every instance of this card on the page stays in sync: subscribing
  // from the profile card must flip the copy inside the Private tab
  // too, and the other way round.
  useEffect(() => {
    const onChange = () => {
      void loadStatus();
    };
    window.addEventListener('intima:subscription-changed', onChange);
    return () =>
      window.removeEventListener('intima:subscription-changed', onChange);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [providerId]);

  if (loading || !priceCoins || priceCoins <= 0) return null;

  const subscribe = async () => {
    if (busy) return;
    setBusy(true);
    setNeedCoins(false);
    setError('');
    try {
      const body: Record<string, unknown> = { provider_id: providerId };
      if (joinTierId) body.tier_id = joinTierId;
      if (joinMonths > 1) body.bundle_months = joinMonths;
      if (promoCode.trim()) body.promo_code = promoCode.trim();
      const res = await fetch('/api/subscriptions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const j = await res.json().catch(() => ({}));
      if (res.status === 401) {
        showToast('Log in to join the fan club');
        window.location.href = '/login';
        return;
      }
      if (res.status === 402) {
        setNeedCoins(true);
        return;
      }
      if (!res.ok) {
        setError(j.error || 'Could not subscribe. Please try again.');
        return;
      }
      if (j.subscription) {
        setSub({
          status: 'active',
          cancelled: false,
          autoRenew: true,
          grace: false,
          current_period_end: j.subscription.current_period_end,
          tierId: j.tierId ?? null,
          isTrial: !!j.isTrial,
          trialEndsAt: j.trialEndsAt ?? null,
          periodMonths: joinMonths,
        });
        window.dispatchEvent(new CustomEvent('intima:subscription-changed'));
      }
    } catch {
      setError('Could not subscribe. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const changeTier = async (tier: TierLite) => {
    if (busy || !sub) return;
    setBusy(true);
    setError('');
    setTierNote('');
    try {
      const res = await fetch('/api/subscriptions/tier', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider_id: providerId, tier_id: tier.id }),
      });
      const j = await res.json().catch(() => ({}));
      if (res.status === 402) {
        setNeedCoins(true);
        return;
      }
      if (!res.ok) {
        setError(j.error || 'Could not change tier. Please try again.');
        return;
      }
      if (j.mode === 'upgrade_now') {
        setSub((prev) =>
          prev ? { ...prev, tierId: tier.id, pendingTierId: null } : prev
        );
        setTierNote(
          `Upgrade paid: ${coinsWithNgn(j.chargedCoins ?? 0)} for the rest of this month. ${POST_COPY.tierRankLabel(tier.rank)}: ${tier.name} starts now.`
        );
      } else if (j.mode === 'downgrade_at_renewal') {
        setSub((prev) => (prev ? { ...prev, pendingTierId: tier.id } : prev));
        setTierNote(POST_COPY.downgradeSet(fmtDate(sub.current_period_end)));
      } else if (j.mode === 'already') {
        setSub((prev) => (prev ? { ...prev, pendingTierId: null } : prev));
        setTierNote(
          `${POST_COPY.currentTier}: ${POST_COPY.tierRankLabel(tier.rank)}`
        );
      }
      window.dispatchEvent(new CustomEvent('intima:subscription-changed'));
    } catch {
      setError('Could not change tier. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/subscriptions/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider_id: providerId }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        setError(j.error || 'Could not cancel. Please try again.');
        return;
      }
      setSub((prev) => (prev ? { ...prev, cancelled: true } : prev));
      window.dispatchEvent(new CustomEvent('intima:subscription-changed'));
    } catch {
      setError('Could not cancel. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const toggleAutoRenew = async () => {
    if (busy || !sub) return;
    const next = !(sub.autoRenew !== false);
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/subscriptions/auto-renew', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider_id: providerId, auto_renew: next }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        setError(j.error || 'Could not save that. Please try again.');
        return;
      }
      setSub((prev) => (prev ? { ...prev, autoRenew: next } : prev));
      window.dispatchEvent(new CustomEvent('intima:subscription-changed'));
    } catch {
      setError('Could not save that. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const palette = club.badgeColor ? clubBadgeColor(club.badgeColor) : null;

  return (
    <div className="card-luxe mt-4 p-4">
      <p className="flex items-center gap-1.5 text-[13px] font-bold uppercase tracking-[0.1em] text-neutral-400">
        {palette && (
          <span
            className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
            style={{ backgroundColor: palette.hex }}
            aria-hidden
          />
        )}
        {club.name ?? 'Fan club'}
        <HelpTip text="Membership renews every month in coins (1 coin = ₦10), taken from your coin balance. If you cancel, you keep full access until the month you paid for ends." />
      </p>
      {sub ? (
        <>
          <p className="mt-2 text-sm text-charcoal">
            You are in the fan club until {fmtDate(sub.current_period_end)}
          </p>
          {sub.grace && (
            <p className="mt-1 text-sm font-semibold text-primary">
              {CLUB_COPY.graceNote(priceCoins)}{' '}
              <Link href="/coins" className="underline">
                Top up your coins
              </Link>
            </p>
          )}
          {!sub.cancelled && !sub.grace && (
            <p className="mt-1 text-xs text-neutral-500">
              Renews at <CoinPrice coins={priceCoins} twinClassName="ml-1 text-neutral-400" /> a month unless you cancel.
            </p>
          )}
          {sub.isTrial && sub.trialEndsAt && (
            <p className="mt-1 text-sm font-semibold text-primary">
              {POST_COPY.trialActiveNote(fmtDate(sub.trialEndsAt))}
            </p>
          )}
          {tiers.length > 0 && !sub.isTrial && (
            <div className="mt-3 space-y-2">
              {tiers.map((tier) => {
                const isCurrent = sub.tierId
                  ? sub.tierId === tier.id
                  : tier.rank === 1;
                const isPending = sub.pendingTierId === tier.id;
                return (
                  <div
                    key={tier.id}
                    className="rounded-2xl border border-neutral-100 p-3"
                  >
                    <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-charcoal">
                      {POST_COPY.tierRankLabel(tier.rank)}: {tier.name}
                      {isCurrent && (
                        <span className="rounded-full bg-[#AC244D]/10 px-2 py-0.5 text-xs font-semibold text-primary">
                          {POST_COPY.currentTier}
                        </span>
                      )}
                      {isPending && (
                        <span className="rounded-full bg-neutral-100 px-2 py-0.5 text-xs font-medium text-neutral-500">
                          Starts at renewal
                        </span>
                      )}
                    </p>
                    <p className="mt-0.5 text-sm text-neutral-600">
                      <CoinPrice
                        coins={tier.priceCoins}
                        twinClassName="ml-1.5 text-neutral-400"
                      />{' '}
                      a month
                    </p>
                    {tier.perks && (
                      <p className="mt-1 whitespace-pre-line text-xs text-neutral-500">
                        {tier.perks}
                      </p>
                    )}
                    {!isCurrent && !isPending && (
                      <button
                        type="button"
                        onClick={() => void changeTier(tier)}
                        disabled={busy}
                        className="mt-2 inline-flex min-h-[40px] items-center rounded-full bg-white px-4 py-1.5 text-[13px] font-semibold text-neutral-700 shadow-soft ring-1 ring-black/[0.08] transition-all active:scale-[0.98] disabled:opacity-50"
                      >
                        {tier.rank >
                        (tiers.find((t) =>
                          sub.tierId ? t.id === sub.tierId : t.rank === 1
                        )?.rank ?? 1)
                          ? POST_COPY.upgrade
                          : POST_COPY.downgrade}
                      </button>
                    )}
                  </div>
                );
              })}
              <p className="flex items-center gap-1 text-xs text-neutral-400">
                {POST_COPY.upgradeHint}
                <HelpTip text={POST_COPY.downgradeHint} />
              </p>
              {tierNote && <p className="text-sm text-charcoal">{tierNote}</p>}
              {needCoins && (
                <p className="text-sm text-red-600">
                  Not enough coins.{' '}
                  <Link href="/coins" className="font-semibold text-primary underline">
                    Top up your coins
                  </Link>
                </p>
              )}
              {error && <p className="text-sm text-red-600">{error}</p>}
            </div>
          )}
          {!sub.cancelled && (
            <div className="mt-3 flex items-center justify-between gap-3">
              <span className="flex items-center gap-1 text-sm font-semibold text-charcoal">
                {CLUB_COPY.autoRenew}
                <HelpTip text={CLUB_COPY.autoRenewHint} />
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={sub.autoRenew !== false}
                aria-label={CLUB_COPY.autoRenew}
                onClick={toggleAutoRenew}
                disabled={busy}
                className={`relative h-7 w-12 shrink-0 rounded-full transition-colors disabled:opacity-50 ${
                  sub.autoRenew !== false ? 'bg-primary' : 'bg-neutral-300'
                }`}
              >
                <span
                  className={`absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition-all ${
                    sub.autoRenew !== false ? 'left-[22px]' : 'left-0.5'
                  }`}
                />
              </button>
            </div>
          )}
          {!sub.cancelled && sub.autoRenew === false && (
            <p className="mt-1 text-xs text-neutral-500">
              {CLUB_COPY.autoRenewOffNote}
            </p>
          )}
          {sub.cancelled ? (
            <p className="mt-1 text-xs text-neutral-500">
              Cancelled. Your access runs until {fmtDate(sub.current_period_end)}.
            </p>
          ) : (
            <>
              <button
                onClick={cancel}
                disabled={busy}
                className="mt-3 inline-flex min-h-[44px] items-center rounded-full bg-white px-5 py-2 text-[13px] font-semibold text-neutral-600 shadow-soft ring-1 ring-black/[0.08] transition-all active:scale-[0.98] disabled:opacity-50"
              >
                {busy ? 'Cancelling...' : 'Cancel subscription'}
              </button>
              <p className="mt-2 text-xs text-neutral-400">
                Cancelling keeps your access until {fmtDate(sub.current_period_end)}.
              </p>
            </>
          )}
        </>
      ) : (
        <>
          {tiers.length > 0 ? (
            <div className="mt-3 space-y-2">
              {tiers.map((tier) => {
                const selected = joinTierId === tier.id;
                return (
                  <button
                    key={tier.id}
                    type="button"
                    onClick={() => setJoinTierId(tier.id)}
                    aria-pressed={selected}
                    className={`block w-full rounded-2xl border p-3 text-left transition-all active:scale-[0.99] ${
                      selected
                        ? 'border-[#AC244D] bg-[#AC244D]/5'
                        : 'border-neutral-100 bg-white'
                    }`}
                  >
                    <span className="flex flex-wrap items-center justify-between gap-2 text-sm font-semibold text-charcoal">
                      {POST_COPY.tierRankLabel(tier.rank)}: {tier.name}
                      <CoinPrice
                        coins={tier.priceCoins}
                        twinClassName="ml-1.5 font-normal text-neutral-400"
                      />
                    </span>
                    {tier.perks && (
                      <span className="mt-1 block whitespace-pre-line text-xs text-neutral-500">
                        {tier.perks}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ) : (
            <>
              <p className="mt-2 text-sm text-charcoal">
                Join the fan club for <CoinPrice coins={priceCoins} twinClassName="ml-1 text-neutral-400" /> a month
              </p>
              <p className="mt-1 text-xs text-neutral-500">
                Fan club members get a Fan badge in chat and access to subscribers only
                stories from {providerName}.
              </p>
            </>
          )}
          {bundles.length > 0 &&
            (() => {
              const joinTier =
                tiers.find((t) => t.id === joinTierId) ?? tiers[0];
              const monthly = joinTier ? joinTier.priceCoins : priceCoins;
              return (
                <div className="mt-3">
                  <p className="flex items-center gap-1 text-xs font-semibold uppercase tracking-wider text-neutral-400">
                    {POST_COPY.bundlesTitle}
                    <HelpTip text={POST_COPY.bundleHint} />
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {[1, ...bundles.map((b) => b.months)].map((months) => {
                      const bundle = bundles.find((b) => b.months === months);
                      const total =
                        months === 1
                          ? monthly
                          : Math.floor(
                              (monthly * months * (100 - (bundle?.discountPct ?? 0))) /
                                100
                            );
                      const selected = joinMonths === months;
                      return (
                        <button
                          key={months}
                          type="button"
                          onClick={() => setJoinMonths(months)}
                          aria-pressed={selected}
                          className={`min-h-[44px] rounded-2xl border px-3 py-1.5 text-left text-sm font-medium transition-all active:scale-95 ${
                            selected
                              ? 'border-[#AC244D] bg-[#AC244D] text-white'
                              : 'border-neutral-200 bg-white text-neutral-700'
                          }`}
                        >
                          {months === 1 ? 'Monthly' : POST_COPY.bundleMonths(months)}
                          <span
                            className={`block text-xs ${selected ? 'text-white/80' : 'text-neutral-400'}`}
                          >
                            <CoinPrice coins={total} twinClassName="ml-1 text-current opacity-70" />
                            {bundle && bundle.discountPct > 0
                              ? ` · ${POST_COPY.bundleSave(bundle.discountPct)}`
                              : ''}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })()}
          <div className="mt-3">
            <label className="text-xs font-semibold uppercase tracking-wider text-neutral-400">
              {POST_COPY.promoCodeLabel}
            </label>
            <input
              className="mt-1 w-full rounded-xl border border-neutral-200 px-3.5 py-2.5 text-base uppercase text-charcoal outline-none focus:border-[#AC244D]"
              placeholder={POST_COPY.promoCodePlaceholder}
              value={promoCode}
              onChange={(e) => setPromoCode(e.target.value)}
            />
            <p className="mt-1 flex items-center gap-1 text-xs text-neutral-400">
              {POST_COPY.trialHint}
            </p>
          </div>
          <button
            onClick={subscribe}
            disabled={busy}
            className="btn-luxe mt-3 min-h-[44px] px-5 py-2.5 text-[13px] disabled:opacity-50"
          >
            {busy ? 'Subscribing...' : 'Subscribe'}
          </button>
          {needCoins && (
            <p className="mt-2 text-sm text-red-600">
              Not enough coins.{' '}
              <Link href="/coins" className="font-semibold text-primary underline">
                Top up your coins
              </Link>
            </p>
          )}
          {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
        </>
      )}
    </div>
  );
}
