import { notFound } from 'next/navigation';
import Link from 'next/link';
import { serviceDb } from '@/lib/supabase/service';
import { POST_COPY } from '@/lib/content/copy';
import { JoinPromoButton } from './JoinPromoButton';

export const dynamic = 'force-dynamic';

/**
 * The promo landing page (Phase 4). /join/<code> resolves the
 * code (codes are unique across Intima) to its Companion and the
 * offer, then the join button redeems it through the
 * subscriptions route, which revalidates everything at charge
 * time. Expired, used up or switched off codes land on the
 * not found copy here.
 */
export default async function JoinPage({
  params,
}: {
  params: { code: string };
}) {
  const code = decodeURIComponent(params.code || '').trim().toUpperCase();
  if (!code) notFound();

  const svc = serviceDb();
  const { data: promo } = await svc
    .from('promo_codes')
    .select(
      'id, provider_id, code, kind, percent_off, trial_days, max_redemptions, redeemed_count, expires_at, is_active'
    )
    .eq('code', code)
    .maybeSingle();

  const usable =
    promo &&
    promo.is_active &&
    (!promo.expires_at || new Date(promo.expires_at).getTime() > Date.now()) &&
    (promo.max_redemptions === null ||
      promo.redeemed_count < promo.max_redemptions);

  if (!promo || !usable) {
    return (
      <main className="mx-auto flex min-h-[100svh] w-full max-w-md flex-col items-center justify-center px-6 py-16 text-center">
        <h1 className="font-display text-2xl font-semibold text-charcoal">
          {POST_COPY.joinTitle}
        </h1>
        <p className="mt-3 text-sm text-neutral-500">{POST_COPY.promoInvalid}</p>
        <Link
          href="/"
          className="mt-6 inline-flex min-h-[48px] items-center rounded-full bg-white px-6 py-3 text-sm font-semibold text-neutral-700 shadow-soft ring-1 ring-black/[0.08]"
        >
          Back to Intima
        </Link>
      </main>
    );
  }

  const { data: profile } = await svc
    .from('profiles')
    .select('id, display_name, username, avatar_url')
    .eq('id', promo.provider_id)
    .maybeSingle();
  if (!profile) notFound();

  const name = profile.display_name || 'this Companion';
  const slug = profile.username || profile.id;
  const offer =
    promo.kind === 'trial'
      ? POST_COPY.joinOfferTrial(promo.trial_days ?? 3)
      : POST_COPY.joinOfferPercent(promo.percent_off ?? 0);

  return (
    <main className="mx-auto flex min-h-[100svh] w-full max-w-md flex-col items-center justify-center px-6 py-16 text-center">
      {profile.avatar_url && (
        <img
          src={profile.avatar_url}
          alt=""
          className="h-24 w-24 rounded-full object-cover ring-2 ring-[#C9A84C]"
          draggable={false}
        />
      )}
      <h1 className="mt-5 font-display text-2xl font-semibold text-charcoal">
        {POST_COPY.joinTitle}
      </h1>
      <p className="mt-3 text-sm text-neutral-600">{POST_COPY.joinBody(name)}</p>
      <p className="mt-4 rounded-full bg-[#AC244D]/10 px-4 py-2 text-sm font-semibold text-primary">
        {offer}
      </p>
      {promo.kind === 'trial' && (
        <p className="mt-3 text-xs text-neutral-400">{POST_COPY.trialHint}</p>
      )}
      <div className="mt-6">
        <JoinPromoButton code={promo.code} providerId={promo.provider_id} slug={slug} />
      </div>
      <Link
        href={`/companion/${slug}`}
        className="mt-4 text-sm font-medium text-neutral-500 underline"
      >
        See her profile first
      </Link>
    </main>
  );
}
