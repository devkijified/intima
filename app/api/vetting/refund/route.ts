import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import {
  createVettingDb,
  loadLatestRow,
  refundVetting,
} from '@/lib/vetting';
import { VETTING_COPY } from '@/lib/vetting/copy';

/**
 * POST /api/vetting/refund
 * Applies the Verification refund policy to the caller's own
 * row: a completed check never refunds; a failed check, or one
 * stuck past the refund window, refunds in full through the
 * original rail. The policy itself lives in refundVetting.
 */
export async function POST() {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

  const svc = createVettingDb();
  const row = await loadLatestRow(svc, user.id);
  if (!row) {
    return NextResponse.json({ error: VETTING_COPY.nothingToRefund }, { status: 404 });
  }
  const outcome = await refundVetting(svc, row.id);
  return NextResponse.json(
    { ok: outcome.ok, state: outcome.state, message: outcome.message },
    { status: outcome.ok ? 200 : 409 }
  );
}
