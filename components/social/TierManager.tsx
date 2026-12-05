'use client';

import { useCallback, useEffect, useState } from 'react';
import { showToast } from '@/lib/toast';
import { CoinPrice } from '@/components/ui/CoinPrice';
import { HelpTip } from '@/components/ui/Tooltip';
import { POST_COPY } from '@/lib/content/copy';
import { Copy, Loader2 } from '@/lib/icons';

/**
 * Tiers, bundles and promo codes (Phase 4), managed by the
 * Companion on her profile edit page. Tier 1 is the fan club
 * itself (its price also drives profiles.sub_price_coins on the
 * server). Promo join links point at /join/<code>.
 */

interface Tier {
  id: string;
  rank: number;
  name: string;
  priceCoins: number;
  perks: string;
  isActive: boolean;
}
interface Bundle {
  id: string;
  months: number;
  discountPct: number;
  isActive: boolean;
}
interface Promo {
  id: string;
  code: string;
  kind: 'percent' | 'trial';
  percentOff: number | null;
  trialDays: number | null;
  maxRedemptions: number | null;
  redeemedCount: number;
  expiresAt: string | null;
  isActive: boolean;
  joinPath: string;
}

const inputCls =
  'w-full rounded-xl border border-neutral-200 px-3.5 py-2.5 text-base text-charcoal outline-none focus:border-[#AC244D]';
const labelCls = 'text-xs font-semibold uppercase tracking-wider text-neutral-400';

export function TierManager({ providerId }: { providerId: string }) {
  const [tiers, setTiers] = useState<Tier[]>([]);
  const [bundles, setBundles] = useState<Bundle[]>([]);
  const [promos, setPromos] = useState<Promo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [tierDrafts, setTierDrafts] = useState<Record<number, { name: string; price: string; perks: string }>>({});
  const [bundleDrafts, setBundleDrafts] = useState<Record<number, string>>({});
  const [promoForm, setPromoForm] = useState({
    code: '',
    promoKind: 'percent' as 'percent' | 'trial',
    percentOff: '20',
    trialDays: '3',
    maxRedemptions: '',
    expiresAt: '',
  });
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/tiers?provider_id=${encodeURIComponent(providerId)}`);
      if (!res.ok) return;
      const j = await res.json();
      setTiers((j.tiers ?? []) as Tier[]);
      setBundles((j.bundles ?? []) as Bundle[]);
      setPromos((j.promos ?? []) as Promo[]);
    } catch {
      /* best effort */
    } finally {
      setLoading(false);
    }
  }, [providerId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function post(payload: Record<string, unknown>): Promise<boolean> {
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/tiers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(j.error || 'Could not save that.');
        return false;
      }
      await load();
      return true;
    } catch {
      setError('Could not save that.');
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function switchOff(kind: 'tier' | 'bundle' | 'promo', id: string) {
    setBusy(true);
    try {
      await fetch(`/api/tiers?kind=${kind}&id=${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      await load();
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return (
      <p className="mt-6 flex items-center gap-2 border-t border-neutral-100 pt-5 text-sm text-neutral-400">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading your offers
      </p>
    );
  }

  return (
    <div className="mt-6 border-t border-neutral-100 pt-5">
      <h3 className="flex items-center gap-1 font-display text-base font-semibold text-charcoal">
        {POST_COPY.tiersTitle}
        <HelpTip text={POST_COPY.tiersHint} />
      </h3>

      {[1, 2, 3].map((rank) => {
        const tier = tiers.find((t) => t.rank === rank);
        const draft = tierDrafts[rank] ?? {
          name: tier?.name ?? '',
          price: tier ? String(tier.priceCoins) : '',
          perks: tier?.perks ?? '',
        };
        const set = (patch: Partial<typeof draft>) =>
          setTierDrafts((d) => ({ ...d, [rank]: { ...draft, ...patch } }));
        return (
          <div key={rank} className="mt-4 rounded-2xl border border-neutral-100 p-4">
            <p className="flex items-center justify-between text-sm font-semibold text-charcoal">
              {POST_COPY.tierRankLabel(rank)}
              {tier && !tier.isActive && (
                <span className="text-xs font-medium text-neutral-400">Off</span>
              )}
              {tier && tier.isActive && rank !== 1 && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void switchOff('tier', tier.id)}
                  className="text-xs font-medium text-neutral-400 underline"
                >
                  Switch off
                </button>
              )}
            </p>
            <label className={`${labelCls} mt-3 block`}>{POST_COPY.tierNameLabel}</label>
            <input
              className={`${inputCls} mt-1`}
              value={draft.name}
              maxLength={40}
              placeholder={rank === 1 ? 'Fan club' : 'e.g. Inner circle'}
              onChange={(e) => set({ name: e.target.value })}
            />
            <label className={`${labelCls} mt-3 block`}>
              {POST_COPY.tierPriceLabel} (coins a month)
            </label>
            <input
              className={`${inputCls} mt-1`}
              inputMode="numeric"
              value={draft.price}
              onChange={(e) => set({ price: e.target.value.replace(/[^0-9]/g, '') })}
            />
            {draft.price && Number(draft.price) > 0 && (
              <p className="mt-1 text-sm text-neutral-500">
                <CoinPrice coins={Number(draft.price)} twinClassName="ml-1.5 text-neutral-400" /> a month
              </p>
            )}
            <label className={`${labelCls} mt-3 flex items-center gap-1`}>
              {POST_COPY.tierPerksLabel} <HelpTip text={POST_COPY.tierPerksHint} />
            </label>
            <textarea
              className={`${inputCls} mt-1`}
              rows={3}
              maxLength={600}
              value={draft.perks}
              onChange={(e) => set({ perks: e.target.value })}
            />
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                const ok = await post({
                  kind: 'tier',
                  rank,
                  name: draft.name,
                  priceCoins: Number(draft.price),
                  perks: draft.perks,
                });
                if (ok) showToast('Tier saved.');
              }}
              className="btn-luxe mt-3 min-h-[44px] px-5 py-2 text-[13px] disabled:opacity-50"
            >
              Save tier {rank}
            </button>
          </div>
        );
      })}

      <h4 className="mt-6 flex items-center gap-1 font-display text-base font-semibold text-charcoal">
        {POST_COPY.bundlesTitle}
        <HelpTip text={POST_COPY.bundleHint} />
      </h4>
      {[3, 6, 12].map((months) => {
        const bundle = bundles.find((b) => b.months === months);
        const draft = bundleDrafts[months] ?? String(bundle?.discountPct ?? 0);
        return (
          <div key={months} className="mt-3 flex flex-wrap items-end gap-3 rounded-2xl border border-neutral-100 p-4">
            <div className="min-w-[120px] flex-1">
              <p className="text-sm font-semibold text-charcoal">
                {POST_COPY.bundleMonths(months)}
                {bundle && !bundle.isActive && (
                  <span className="ml-2 text-xs font-medium text-neutral-400">{POST_COPY.bundleOff}</span>
                )}
              </p>
              <label className={`${labelCls} mt-2 block`}>Discount percent</label>
              <input
                className={`${inputCls} mt-1`}
                inputMode="numeric"
                value={draft}
                onChange={(e) =>
                  setBundleDrafts((d) => ({
                    ...d,
                    [months]: e.target.value.replace(/[^0-9]/g, ''),
                  }))
                }
              />
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                const ok = await post({
                  kind: 'bundle',
                  months,
                  discountPct: Number(draft || 0),
                  isActive: true,
                });
                if (ok) showToast(POST_COPY.bundleSet);
              }}
              className="btn-luxe min-h-[44px] px-5 py-2 text-[13px] disabled:opacity-50"
            >
              Save
            </button>
            {bundle && bundle.isActive && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void switchOff('bundle', bundle.id)}
                className="min-h-[44px] px-3 py-2 text-[13px] font-medium text-neutral-400 underline"
              >
                Switch off
              </button>
            )}
          </div>
        );
      })}

      <h4 className="mt-6 flex items-center gap-1 font-display text-base font-semibold text-charcoal">
        {POST_COPY.promoTitle}
        <HelpTip text={POST_COPY.promoHint} />
      </h4>
      <div className="mt-3 rounded-2xl border border-neutral-100 p-4">
        <label className={`${labelCls} block`}>{POST_COPY.promoCodeLabel}</label>
        <input
          className={`${inputCls} mt-1 uppercase`}
          value={promoForm.code}
          maxLength={24}
          placeholder="e.g. WELCOME20"
          onChange={(e) => setPromoForm((f) => ({ ...f, code: e.target.value }))}
        />
        <div className="mt-3 flex gap-2">
          {(
            [
              ['percent', POST_COPY.promoKindPercent],
              ['trial', POST_COPY.promoKindTrial],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              onClick={() => setPromoForm((f) => ({ ...f, promoKind: value }))}
              aria-pressed={promoForm.promoKind === value}
              className={`min-h-[44px] flex-1 rounded-full border px-3 py-1.5 text-sm font-medium transition-all active:scale-95 ${
                promoForm.promoKind === value
                  ? 'border-[#AC244D] bg-[#AC244D] text-white'
                  : 'border-neutral-200 bg-white text-neutral-700'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        {promoForm.promoKind === 'percent' ? (
          <div className="mt-3">
            <label className={`${labelCls} block`}>Percent off</label>
            <input
              className={`${inputCls} mt-1`}
              inputMode="numeric"
              value={promoForm.percentOff}
              onChange={(e) =>
                setPromoForm((f) => ({ ...f, percentOff: e.target.value.replace(/[^0-9]/g, '') }))
              }
            />
          </div>
        ) : (
          <div className="mt-3">
            <label className={`${labelCls} block`}>Trial days</label>
            <div className="mt-1 flex gap-2">
              {['3', '7'].map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setPromoForm((f) => ({ ...f, trialDays: d }))}
                  aria-pressed={promoForm.trialDays === d}
                  className={`min-h-[44px] flex-1 rounded-full border px-3 py-1.5 text-sm font-medium transition-all active:scale-95 ${
                    promoForm.trialDays === d
                      ? 'border-charcoal bg-charcoal text-white'
                      : 'border-neutral-200 bg-white text-neutral-700'
                  }`}
                >
                  {d} days
                </button>
              ))}
            </div>
            <p className="mt-1 flex items-center gap-1 text-xs text-neutral-400">
              {POST_COPY.trialHint}
            </p>
          </div>
        )}
        <div className="mt-3 grid grid-cols-2 gap-3">
          <div>
            <label className={`${labelCls} block`}>{POST_COPY.promoLimitLabel}</label>
            <input
              className={`${inputCls} mt-1`}
              inputMode="numeric"
              placeholder="No limit"
              value={promoForm.maxRedemptions}
              onChange={(e) =>
                setPromoForm((f) => ({ ...f, maxRedemptions: e.target.value.replace(/[^0-9]/g, '') }))
              }
            />
          </div>
          <div>
            <label className={`${labelCls} block`}>{POST_COPY.promoExpiryLabel}</label>
            <input
              type="date"
              className={`${inputCls} mt-1`}
              value={promoForm.expiresAt}
              onChange={(e) => setPromoForm((f) => ({ ...f, expiresAt: e.target.value }))}
            />
          </div>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={async () => {
            const ok = await post({
              kind: 'promo',
              code: promoForm.code,
              promoKind: promoForm.promoKind,
              percentOff: promoForm.promoKind === 'percent' ? Number(promoForm.percentOff) : undefined,
              trialDays: promoForm.promoKind === 'trial' ? Number(promoForm.trialDays) : undefined,
              maxRedemptions: promoForm.maxRedemptions ? Number(promoForm.maxRedemptions) : undefined,
              expiresAt: promoForm.expiresAt
                ? new Date(`${promoForm.expiresAt}T23:59:59+01:00`).toISOString()
                : undefined,
            });
            if (ok) {
              showToast('Promo created. Share the join link anywhere.');
              setPromoForm((f) => ({ ...f, code: '' }));
            }
          }}
          className="btn-luxe mt-4 min-h-[44px] px-5 py-2 text-[13px] disabled:opacity-50"
        >
          Create promo
        </button>
      </div>

      {promos.length > 0 && (
        <div className="mt-4 space-y-3">
          {promos.map((promo) => (
            <div key={promo.id} className="rounded-2xl border border-neutral-100 p-4 text-sm">
              <p className="flex flex-wrap items-center gap-2 font-semibold text-charcoal">
                {promo.code}
                <span className="rounded-full bg-neutral-100 px-2 py-0.5 text-xs font-medium text-neutral-500">
                  {promo.kind === 'percent'
                    ? POST_COPY.joinOfferPercent(promo.percentOff ?? 0)
                    : POST_COPY.joinOfferTrial(promo.trialDays ?? 3)}
                </span>
                {!promo.isActive && (
                  <span className="text-xs font-medium text-neutral-400">Off</span>
                )}
              </p>
              <p className="mt-1 text-xs text-neutral-500">
                Used {promo.redeemedCount}
                {promo.maxRedemptions ? ` of ${promo.maxRedemptions}` : ''} times
                {promo.expiresAt
                  ? ` · ends ${new Date(promo.expiresAt).toLocaleDateString('en-NG')}`
                  : ''}
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <code className="rounded-lg bg-neutral-50 px-2.5 py-1.5 text-xs text-neutral-600">
                  {typeof window !== 'undefined' ? window.location.origin : ''}
                  {promo.joinPath}
                </code>
                <button
                  type="button"
                  className="inline-flex min-h-[36px] items-center gap-1 rounded-full bg-neutral-100 px-3 py-1 text-xs font-semibold text-neutral-700 active:scale-95"
                  onClick={() => {
                    const url = `${window.location.origin}${promo.joinPath}`;
                    void navigator.clipboard?.writeText(url).then(() => showToast('Join link copied.'));
                  }}
                >
                  <Copy className="h-3.5 w-3.5" /> Copy link
                </button>
                {promo.isActive && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void switchOff('promo', promo.id)}
                    className="min-h-[36px] px-2 py-1 text-xs font-medium text-neutral-400 underline"
                  >
                    Switch off
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
      <p className="mt-3 text-xs text-neutral-400">
        Members already in the club keep the price they joined at. Price changes only touch new joins and renewals from the change on.
      </p>
    </div>
  );
}
