import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { serviceDb } from '@/lib/supabase/service';
import { scanForLeaksV2 } from '@/lib/moderation/contactCheck';

/**
 * Membership tiers, bundles and promo codes (Phase 4).
 *
 * GET ?provider_id=: the public offers for a Companion: active
 *      tiers and bundles. When the caller is the Companion
 *      herself, the answer also carries her inactive rows and her
 *      promo codes with redemption counts (codes are never listed
 *      to anyone else; a code is a link secret).
 * POST: the owner saves one offer:
 *      { kind: 'tier', rank, name, priceCoins, perks }
 *      { kind: 'bundle', months, discountPct, isActive }
 *      { kind: 'promo', code, promoKind, percentOff?, trialDays?,
 *        maxRedemptions?, expiresAt? }
 *      Tier names and perks and promo codes pass the leak scan.
 *      Tier 1 is the fan club itself: saving it also moves
 *      profiles.sub_price_coins, so the club price and the tier
 *      price can never drift apart. Existing subscribers keep
 *      the price on their own rows either way.
 * DELETE ?kind=&id=: the owner switches an offer off. Tier 1
 *      cannot be switched off (it is the club); its price can
 *      still change through POST.
 */

interface TierRow {
  id: string;
  rank: number;
  name: string;
  price_coins: number;
  perks: string;
  is_active: boolean;
}

export async function GET(req: NextRequest) {
  try {
    const providerId = req.nextUrl.searchParams.get('provider_id');
    if (!providerId) {
      return NextResponse.json({ error: 'provider_id required' }, { status: 400 });
    }
    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    const isOwner = !!user && user.id === providerId;

    const svc = serviceDb();
    let tierQuery = svc
      .from('sub_tiers')
      .select('id, rank, name, price_coins, perks, is_active')
      .eq('provider_id', providerId)
      .order('rank', { ascending: true });
    if (!isOwner) tierQuery = tierQuery.eq('is_active', true);
    let bundleQuery = svc
      .from('sub_bundles')
      .select('id, months, discount_pct, is_active')
      .eq('provider_id', providerId)
      .order('months', { ascending: true });
    if (!isOwner) bundleQuery = bundleQuery.eq('is_active', true);

    const [{ data: tiers }, { data: bundles }] = await Promise.all([
      tierQuery,
      bundleQuery,
    ]);

    const body: Record<string, unknown> = {
      tiers: ((tiers ?? []) as TierRow[]).map((t) => ({
        id: t.id,
        rank: t.rank,
        name: t.name,
        priceCoins: t.price_coins,
        perks: t.perks,
        isActive: t.is_active,
      })),
      bundles: ((bundles ?? []) as {
        id: string;
        months: number;
        discount_pct: number;
        is_active: boolean;
      }[]).map((b) => ({
        id: b.id,
        months: b.months,
        discountPct: b.discount_pct,
        isActive: b.is_active,
      })),
    };

    if (isOwner) {
      const { data: promos } = await svc
        .from('promo_codes')
        .select('id, code, kind, percent_off, trial_days, max_redemptions, redeemed_count, expires_at, is_active, created_at')
        .eq('provider_id', providerId)
        .order('created_at', { ascending: false });
      body.promos = (promos ?? []).map((p) => {
        const row = p as {
          id: string; code: string; kind: string; percent_off: number | null;
          trial_days: number | null; max_redemptions: number | null;
          redeemed_count: number; expires_at: string | null;
          is_active: boolean; created_at: string;
        };
        return {
          id: row.id,
          code: row.code,
          kind: row.kind,
          percentOff: row.percent_off,
          trialDays: row.trial_days,
          maxRedemptions: row.max_redemptions,
          redeemedCount: row.redeemed_count,
          expiresAt: row.expires_at,
          isActive: row.is_active,
          createdAt: row.created_at,
          joinPath: `/join/${row.code}`,
        };
      });
    }

    return NextResponse.json(body);
  } catch (e) {
    console.error('[tiers GET]', e);
    return NextResponse.json({ error: 'Could not load offers' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }
    const svc = serviceDb();
    const { data: profile } = await svc
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .maybeSingle();
    if (profile?.role !== 'model') {
      return NextResponse.json(
        { error: 'Only companions can set offers' },
        { status: 403 }
      );
    }

    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    const kind = body?.kind;

    if (kind === 'tier') {
      const rank = body?.rank;
      if (rank !== 1 && rank !== 2 && rank !== 3) {
        return NextResponse.json({ error: 'rank must be 1, 2 or 3' }, { status: 400 });
      }
      const name = typeof body?.name === 'string' ? body.name.trim().slice(0, 40) : '';
      const price = body?.priceCoins;
      if (!name) {
        return NextResponse.json({ error: 'Give the tier a name.' }, { status: 400 });
      }
      if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) {
        return NextResponse.json({ error: 'Set a monthly price in coins.' }, { status: 400 });
      }
      const perks = typeof body?.perks === 'string' ? body.perks.trim().slice(0, 600) : '';
      for (const text of [name, perks]) {
        if (text && !scanForLeaksV2(text).clean) {
          return NextResponse.json(
            { error: 'That text cannot be used. Please remove any contact details and try again.' },
            { status: 400 }
          );
        }
      }
      const { data, error } = await svc
        .from('sub_tiers')
        .upsert(
          {
            provider_id: user.id,
            rank,
            name,
            price_coins: Math.round(price),
            perks,
            is_active: true,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'provider_id,rank' }
        )
        .select('id, rank, name, price_coins, perks, is_active')
        .single();
      if (error) throw error;
      if (rank === 1) {
        // Tier 1 is the club price itself.
        await svc
          .from('profiles')
          .update({ sub_price_coins: Math.round(price) })
          .eq('id', user.id);
      }
      const t = data as TierRow;
      return NextResponse.json({
        ok: true,
        tier: { id: t.id, rank: t.rank, name: t.name, priceCoins: t.price_coins, perks: t.perks, isActive: t.is_active },
      });
    }

    if (kind === 'bundle') {
      const months = body?.months;
      if (months !== 3 && months !== 6 && months !== 12) {
        return NextResponse.json({ error: 'months must be 3, 6 or 12' }, { status: 400 });
      }
      const discount = body?.discountPct;
      if (typeof discount !== 'number' || discount < 0 || discount > 90) {
        return NextResponse.json({ error: 'discountPct must be between 0 and 90' }, { status: 400 });
      }
      const { data, error } = await svc
        .from('sub_bundles')
        .upsert(
          {
            provider_id: user.id,
            months,
            discount_pct: Math.round(discount),
            is_active: body?.isActive !== false,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'provider_id,months' }
        )
        .select('id, months, discount_pct, is_active')
        .single();
      if (error) throw error;
      const b = data as { id: string; months: number; discount_pct: number; is_active: boolean };
      return NextResponse.json({
        ok: true,
        bundle: { id: b.id, months: b.months, discountPct: b.discount_pct, isActive: b.is_active },
      });
    }

    if (kind === 'promo') {
      const rawCode = typeof body?.code === 'string' ? body.code.trim().toUpperCase() : '';
      if (!/^[A-Z0-9_-]{3,24}$/.test(rawCode)) {
        return NextResponse.json(
          { error: 'A code is 3 to 24 letters, numbers, dashes or underscores.' },
          { status: 400 }
        );
      }
      if (!scanForLeaksV2(rawCode).clean) {
        return NextResponse.json(
          { error: 'That code cannot be used. Please remove any contact details and try another code.' },
          { status: 400 }
        );
      }
      const promoKind = body?.promoKind;
      if (promoKind !== 'percent' && promoKind !== 'trial') {
        return NextResponse.json({ error: 'promoKind must be percent or trial' }, { status: 400 });
      }
      let percentOff: number | null = null;
      let trialDays: number | null = null;
      if (promoKind === 'percent') {
        const p = body?.percentOff;
        if (typeof p !== 'number' || p < 1 || p > 100) {
          return NextResponse.json({ error: 'percentOff must be between 1 and 100' }, { status: 400 });
        }
        percentOff = Math.round(p);
      } else {
        const d = body?.trialDays;
        if (d !== 3 && d !== 7) {
          return NextResponse.json({ error: 'trialDays must be 3 or 7' }, { status: 400 });
        }
        trialDays = d;
      }
      const maxRedemptions =
        typeof body?.maxRedemptions === 'number' && body.maxRedemptions > 0
          ? Math.round(body.maxRedemptions)
          : null;
      let expiresAt: string | null = null;
      if (typeof body?.expiresAt === 'string' && body.expiresAt) {
        const when = new Date(body.expiresAt);
        if (!Number.isNaN(when.getTime())) expiresAt = when.toISOString();
      }
      const { data, error } = await svc
        .from('promo_codes')
        .insert({
          provider_id: user.id,
          code: rawCode,
          kind: promoKind,
          percent_off: percentOff,
          trial_days: trialDays,
          max_redemptions: maxRedemptions,
          expires_at: expiresAt,
        })
        .select('id, code, kind')
        .single();
      if (error) {
        if ((error as { code?: string }).code === '23505') {
          return NextResponse.json(
            { error: 'That code is already in use. Codes are unique across Intima, so try another one.' },
            { status: 409 }
          );
        }
        throw error;
      }
      const p = data as { id: string; code: string; kind: string };
      return NextResponse.json({
        ok: true,
        promo: { id: p.id, code: p.code, kind: p.kind, joinPath: `/join/${p.code}` },
      });
    }

    return NextResponse.json({ error: 'Unknown offer kind' }, { status: 400 });
  } catch (e) {
    console.error('[tiers POST]', e);
    return NextResponse.json({ error: 'Could not save that offer' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }
    const kind = req.nextUrl.searchParams.get('kind');
    const id = req.nextUrl.searchParams.get('id');
    if (!id || (kind !== 'tier' && kind !== 'bundle' && kind !== 'promo')) {
      return NextResponse.json({ error: 'kind and id required' }, { status: 400 });
    }
    const svc = serviceDb();
    const table =
      kind === 'tier' ? 'sub_tiers' : kind === 'bundle' ? 'sub_bundles' : 'promo_codes';
    if (kind === 'tier') {
      const { data: tier } = await svc
        .from('sub_tiers')
        .select('rank')
        .eq('id', id)
        .eq('provider_id', user.id)
        .maybeSingle();
      if ((tier as { rank: number } | null)?.rank === 1) {
        return NextResponse.json(
          { error: 'Tier 1 is your fan club and cannot be switched off.' },
          { status: 400 }
        );
      }
    }
    const { error } = await svc
      .from(table)
      .update({ is_active: false })
      .eq('id', id)
      .eq('provider_id', user.id);
    if (error) throw error;
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error('[tiers DELETE]', e);
    return NextResponse.json({ error: 'Could not switch that off' }, { status: 500 });
  }
}
