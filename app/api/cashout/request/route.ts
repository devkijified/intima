import { NextRequest, NextResponse } from 'next/server';
import { createClient as createServiceClient } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/server';
import { resolveAccountName, resolvePaystackConfig } from '@/lib/payments/paystack';
import { requireIdentityRecheck } from '@/lib/verification/recheck';
import { isPaymentFrozen } from '@/lib/payments/disputes';
import { detectFlagsForUser } from '@/lib/safety/detect';

/**
 * Loose name comparison for payout checks. Bank account names and
 * profile names disagree in harmless ways (middle names dropped,
 * order swapped), so compare token sets: a match when every token
 * of the shorter name appears in the other, or at least 60 percent
 * of the shorter name's tokens do. A single-token name only matches
 * the same single token: one word is not enough to compare safely.
 */
function nameTokens(name: string): string[] {
  return name
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function namesMatch(a: string, b: string): boolean {
  const ta = new Set(nameTokens(a));
  const tb = new Set(nameTokens(b));
  if (ta.size === 0 || tb.size === 0) return false;
  const [shorter, longer] = ta.size <= tb.size ? [ta, tb] : [tb, ta];
  if (shorter.size === 1) {
    return longer.size === 1 && [...shorter][0] === [...longer][0];
  }
  let hits = 0;
  for (const token of shorter) if (longer.has(token)) hits += 1;
  return hits === shorter.size || hits / shorter.size >= 0.6;
}

/**
 * POST /api/cashout/request
 * Companion requests a cash-out: coins are deducted immediately and held
 * in the request. Refunded if admin rejects.
 * Body: { coins, bankName, accountNumber, accountName, bankCode? }
 *
 * Safety gates run before any coins move (migration 091): a due
 * identity recheck blocks until she re-verifies, changing her payout
 * account triggers that recheck, and the payout must land in an
 * account whose name matches the name she verified with.
 */
export async function POST(req: NextRequest) {
  try {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }

    // Only companions can cash out. full_name and
    // verification_status ride along for the payout safety checks
    // below (identity recheck gate, payout name match).
    const { data: profile } = await supabase
      .from('profiles')
      .select('role, full_name, verification_status')
      .eq('id', user.id)
      .single();
    if (profile?.role !== 'model') {
      return NextResponse.json({ error: 'Only companions can cash out' }, { status: 403 });
    }

    const service = createServiceClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );

    // Standards Phase 5: an open card dispute freezes cash-out
    // until the dispute resolves. The freeze lifts on its own
    // when Paystack settles the dispute.
    if (await isPaymentFrozen(service, user.id)) {
      return NextResponse.json(
        {
          error:
            'Cashing out is paused while a card payment dispute on your account is reviewed. It opens again on its own when the dispute is settled.',
          code: 'payment_frozen',
        },
        { status: 403 }
      );
    }

    const { coins, bankName, accountNumber, accountName, bankCode } = await req.json();
    const coinAmount = Math.floor(Number(coins));
    if (!Number.isFinite(coinAmount) || coinAmount <= 0) {
      return NextResponse.json({ error: 'Invalid coin amount' }, { status: 400 });
    }
    if (!bankName?.trim() || !accountNumber?.trim() || !accountName?.trim()) {
      return NextResponse.json({ error: 'Bank details required' }, { status: 400 });
    }
    if (!/^\d{10}$/.test(accountNumber.trim())) {
      return NextResponse.json({ error: 'Account number must be 10 digits' }, { status: 400 });
    }

    // Minimum from platform settings.
    const { data: setting } = await service
      .from('platform_settings')
      .select('value')
      .eq('key', 'cashout_min_coins')
      .maybeSingle();
    const minCoins = Number(setting?.value ?? 500);
    if (coinAmount < minCoins) {
      return NextResponse.json(
        { error: `Minimum cash-out is ${minCoins.toLocaleString()} coins` },
        { status: 400 }
      );
    }

    const cleanAccountNumber = accountNumber.trim();
    const cleanAccountName = accountName.trim();
    const cleanBankCode =
      typeof bankCode === 'string' && bankCode.trim() ? bankCode.trim() : null;
    const ownName = typeof profile.full_name === 'string' ? profile.full_name.trim() : '';
    const isVerified = profile.verification_status === 'verified';

    // Gate 1: a due identity recheck. Defensive read: before
    // migration 091 the columns do not exist, the read errors,
    // and the gate quietly skips itself. last_identity_check_at
    // rides along for gate 2.
    let lastIdentityCheckAt: string | null = null;
    try {
      const { data: gate } = await service
        .from('profiles')
        .select('identity_recheck_due_at, last_identity_check_at')
        .eq('id', user.id)
        .maybeSingle();
      const gateRow = gate as {
        identity_recheck_due_at?: string | null;
        last_identity_check_at?: string | null;
      } | null;
      lastIdentityCheckAt = gateRow?.last_identity_check_at ?? null;
      const dueAt = gateRow?.identity_recheck_due_at;
      if (isVerified && dueAt && new Date(dueAt).getTime() <= Date.now()) {
        return NextResponse.json(
          {
            error:
              'Before your next cash-out, we need a quick identity recheck. It takes about two minutes. Go to Verification to complete it.',
          },
          { status: 400 }
        );
      }
    } catch {
      /* column missing pre-migration: skip the gate */
    }

    // Gate 2: paying into a different account than last time means
    // a fresh identity recheck before this cash-out, so an account
    // cannot be quietly redirected to someone else's bank. The one
    // exception: she already completed a recheck after that last
    // cash-out landed, which is exactly the state this gate sends
    // her to create, so she is not asked twice for one change.
    const { data: previous } = await service
      .from('cashout_requests')
      .select('account_number, created_at')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    const recheckedSinceLastCashout =
      !!lastIdentityCheckAt &&
      !!previous?.created_at &&
      new Date(lastIdentityCheckAt).getTime() > new Date(previous.created_at).getTime();
    if (
      previous &&
      previous.account_number !== cleanAccountNumber &&
      isVerified &&
      !recheckedSinceLastCashout
    ) {
      await requireIdentityRecheck(service, user.id, 'payout_change');
      return NextResponse.json(
        {
          error:
            'You changed your bank details, so we need a quick identity recheck before this cash-out. Go to Verification, complete the short check, then request your cash-out again.',
        },
        { status: 400 }
      );
    }

    // Gate 3: the money can only go to an account in her own name.
    // When the bank code is known, ask the bank whose name is on
    // the account; the typed name must match it, and it must match
    // the name she verified with. When the bank cannot answer,
    // fall back to comparing the typed name with her profile name.
    let resolvedName: string | null = null;
    if (cleanBankCode) {
      const config = await resolvePaystackConfig(service);
      resolvedName = await resolveAccountName(cleanAccountNumber, cleanBankCode, config);
    }
    if (resolvedName) {
      if (!namesMatch(resolvedName, cleanAccountName)) {
        return NextResponse.json(
          {
            error:
              'The account name you entered does not match the name on that bank account. Check it and try again.',
          },
          { status: 400 }
        );
      }
      // Own-name check only applies when we actually hold a name
      // for her; a missing profile name must not hard-block every
      // cash-out (admin review sees the bank details either way).
      if (ownName && !namesMatch(resolvedName, ownName)) {
        return NextResponse.json(
          {
            error:
              'Cash-out can only go to a bank account in your own name, the name you verified with. Use your own account and try again.',
          },
          { status: 400 }
        );
      }
    } else if (ownName && !namesMatch(cleanAccountName, ownName)) {
      return NextResponse.json(
        {
          error:
            'Cash-out can only go to a bank account in your own name, the name you verified with. Use your own account and try again.',
        },
        { status: 400 }
      );
    }

    // Atomic deduct: one statement, balance-checked in the database, so
    // concurrent requests cannot double-spend. Create the request AFTER,
    // so a failed insert never burns coins.
    const { error: spendErr } = await service.rpc('spend_coins', {
      p_user_id: user.id,
      p_amount: coinAmount,
      p_kind: 'cashout_request',
      p_ref: null,
      p_meta: {},
    });
    if (spendErr) {
      if (String(spendErr.message).includes('insufficient_balance')) {
        return NextResponse.json({ error: 'Not enough coins' }, { status: 400 });
      }
      throw spendErr;
    }

    const insertFields = {
      user_id: user.id,
      coins: coinAmount,
      amount_ngn: coinAmount * 10, // 1 coin = ₦10
      bank_name: bankName.trim(),
      account_number: cleanAccountNumber,
      account_name: cleanAccountName,
      status: 'pending',
    };
    let { data: request, error } = await service
      .from('cashout_requests')
      .insert({ ...insertFields, bank_code: cleanBankCode })
      .select('id, coins, amount_ngn, status, created_at')
      .single();
    if (error && String(error.message).includes('bank_code')) {
      // Pre-migration database: bank_code does not exist yet.
      ({ data: request, error } = await service
        .from('cashout_requests')
        .insert(insertFields)
        .select('id, coins, amount_ngn, status, created_at')
        .single());
    }
    if (error) throw error;

    // Shared-account detection (best effort): a new payout account
    // is one of the signals the review queue is built from.
    try {
      await detectFlagsForUser(service, user.id);
    } catch {
      /* detection never blocks a cash-out */
    }

    return NextResponse.json({ success: true, request });
  } catch (e) {
    console.error('[cashout/request]', e);
    return NextResponse.json({ error: 'Cash-out request failed' }, { status: 500 });
  }
}

/**
 * GET /api/cashout/mine: companion's cash-out history.
 */
export async function GET() {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

  const { data } = await supabase
    .from('cashout_requests')
    .select('id, coins, amount_ngn, status, created_at, processed_at')
    .eq('user_id', user.id)
    .order('created_at', { ascending: false })
    .limit(20);

  const { data: profile } = await supabase
    .from('profiles')
    .select('weekly_payout_opt_in')
    .eq('id', user.id)
    .maybeSingle();

  return NextResponse.json({
    requests: data ?? [],
    weeklyPayout: profile?.weekly_payout_opt_in === true,
  });
}

/**
 * PATCH /api/cashout/request
 * Body: { weeklyPayout: boolean }
 * The weekly payout opt-in (Standards Phase 5): when on, the
 * Monday run files a cash-out request for the available balance
 * into the admin queue, using the bank details from her most
 * recent request. Off by default.
 */
export async function PATCH(req: NextRequest) {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

  const body = await req.json().catch(() => null);
  if (!body || typeof body.weeklyPayout !== 'boolean') {
    return NextResponse.json({ error: 'weeklyPayout must be true or false' }, { status: 400 });
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .maybeSingle();
  if (profile?.role !== 'model') {
    return NextResponse.json({ error: 'Only companions can cash out' }, { status: 403 });
  }

  const { error } = await supabase
    .from('profiles')
    .update({ weekly_payout_opt_in: body.weeklyPayout })
    .eq('id', user.id);
  if (error) {
    return NextResponse.json({ error: 'Could not save that. Please try again.' }, { status: 500 });
  }
  return NextResponse.json({ ok: true, weeklyPayout: body.weeklyPayout });
}
