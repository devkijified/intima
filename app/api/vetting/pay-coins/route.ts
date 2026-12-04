import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import {
  createVettingDb,
  startVetting,
  settleVettingPayment,
  vettingStatePayload,
} from '@/lib/vetting';
import { VETTING_COPY } from '@/lib/vetting/copy';

/**
 * POST /api/vetting/pay-coins
 * Pays the Verification fee from the coin wallet: exactly
 * fee / 10 coins through spend_coins, with the deterministic
 * ref verification-{vettingId} (kind verification_fee), then
 * the shared settler. The ledger's (kind, ref) uniqueness
 * makes a double tap charge once: a repeat finds the spend
 * already recorded and only settles. An insufficient balance
 * charges nothing and answers with a plain sentence.
 */
export async function POST() {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

  const svc = createVettingDb();
  const { row } = await startVetting(svc, user.id);

  if (row.status === 'verified') {
    const payload = await vettingStatePayload(svc, user.id, row);
    return NextResponse.json({ ...payload, alreadyVerified: true });
  }
  if (row.status === 'paid' || row.status === 'verifying') {
    const payload = await vettingStatePayload(svc, user.id, row);
    return NextResponse.json({ ...payload, alreadyPaid: true });
  }

  const coins = Math.round(row.fee_ngn / 10);
  const ref = `verification-${row.id}`;
  if (coins > 0) {
    const { error: spendError } = await svc.rpc('spend_coins', {
      p_user_id: user.id,
      p_amount: coins,
      p_kind: 'verification_fee',
      p_ref: ref,
      p_meta: { vetting_id: row.id },
    });
    if (spendError) {
      const message = spendError.message ?? '';
      if (/insufficient/i.test(message)) {
        return NextResponse.json(
          { error: VETTING_COPY.insufficientCoins },
          { status: 402 }
        );
      }
      // The one case that is not an error: the spend already
      // landed (a double tap, or a retry after a dropped
      // response) and the ledger's unique (kind, ref) refused
      // the second write. Settle from the recorded spend.
      const { data: prior } = await svc
        .from('coin_ledger')
        .select('id')
        .eq('kind', 'verification_fee')
        .eq('ref', ref)
        .maybeSingle();
      if (!prior) {
        return NextResponse.json(
          { error: 'We could not take that payment just now. Please try again.' },
          { status: 500 }
        );
      }
    }
  }

  const settled = await settleVettingPayment(svc, ref);
  const payload = await vettingStatePayload(svc, user.id, settled.row ?? row);
  return NextResponse.json({ ...payload, paid: true });
}
