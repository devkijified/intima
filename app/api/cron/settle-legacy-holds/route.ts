import { NextRequest, NextResponse } from 'next/server';
import {
  createClient as createServiceClient,
  type SupabaseClient,
} from '@supabase/supabase-js';
import {
  attemptFeeRefund,
  loadHeldFee,
  type HeldFee,
} from '@/lib/payments/heldFee';
import { formatPrice } from '@/lib/utils/helpers';

/**
 * /api/cron/settle-legacy-holds
 * The owner-ordered drain for the frozen legacy connection fee
 * holds (2026-12-04). Every card_payments row with kind
 * connection_fee, status paid and fee_disposition open or
 * refund_failed is refunded in FULL through Paystack, using
 * attemptFeeRefund's one-time pctOverride of 100: the standing
 * refund_pct setting is read for the log line but never
 * changed. Rows already refunded or consumed by a connection
 * are reported as their state and left alone.
 *
 * A row whose refund fails again also opens a payments
 * support ticket in the payer's name, so it lands in the
 * admin tickets queue with the member attached instead of
 * vanishing into a log. This route is a one-off drain tool
 * and is removed with the Phase 5 legacy cleanup.
 *
 * Auth: callers send `Authorization: Bearer <CRON_SECRET>`,
 * same as the other cron routes, with the platform_settings
 * reminder_cron_secret token accepted alongside it. POST
 * only.
 */

/**
 * Put a repeat refund failure in front of a human: a support
 * ticket on the payer's account (the queue the admin tickets
 * page reviews), with the member's name in the subject and
 * the payment reference in an opening note written as an
 * admin-role system message.
 */
async function openAdminTicket(
  svc: SupabaseClient,
  fee: HeldFee
): Promise<void> {
  const { data: payer } = await svc
    .from('profiles')
    .select('display_name')
    .eq('id', fee.userId)
    .maybeSingle();
  const name =
    (payer as { display_name?: string | null } | null)?.display_name ??
    'A member';
  const { data: ticket } = await svc
    .from('support_tickets')
    .insert({
      user_id: fee.userId,
      subject: `Refund failed again for ${name}: held connection fee`,
      category: 'payments',
      status: 'open',
    })
    .select('id')
    .single();
  if (!ticket) return;
  await svc.from('ticket_messages').insert({
    ticket_id: (ticket as { id: string }).id,
    sender_id: null,
    sender_role: 'admin',
    body: `Automatic note from the legacy fee drain: the full refund of ${formatPrice(fee.amountNgn)} for ${name} (payment reference ${fee.reference}) failed at Paystack again. The payment row is marked refund_failed. Please complete the refund by hand and update this ticket.`,
  });
}

async function run() {
  const svc = createServiceClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );

  const { data } = await svc
    .from('card_payments')
    .select('reference')
    .eq('kind', 'connection_fee')
    .eq('status', 'paid')
    .in('fee_disposition', ['open', 'refund_failed'])
    .order('created_at', { ascending: true })
    .limit(50);

  const results: {
    reference: string;
    payerUserId: string;
    state: string;
    refundAmountNgn: number;
    pct: number;
    gatewayRefundId: number | string | null;
  }[] = [];

  for (const row of (data ?? []) as { reference: string }[]) {
    // loadHeldFee re-checks the row (settled, board-free,
    // connection_fee) before any money moves.
    const fee = await loadHeldFee(svc, row.reference);
    if (!fee) continue;
    const outcome = await attemptFeeRefund(svc, fee, { pctOverride: 100 });
    if (outcome.state === 'refund_failed') {
      try {
        await openAdminTicket(svc, fee);
      } catch (e) {
        console.error(
          '[cron/settle-legacy-holds] admin ticket failed',
          fee.reference,
          e
        );
      }
    }
    results.push({
      reference: fee.reference,
      payerUserId: fee.userId,
      state: outcome.state,
      refundAmountNgn: outcome.refundAmountNgn,
      pct: outcome.pct,
      gatewayRefundId: outcome.gatewayRefundId ?? null,
    });
  }

  return NextResponse.json(results);
}

async function authorized(req: NextRequest): Promise<boolean> {
  const auth = req.headers.get('authorization');
  if (!auth || !auth.startsWith('Bearer ')) return false;
  const token = auth.slice('Bearer '.length);
  if (process.env.CRON_SECRET && token === process.env.CRON_SECRET) return true;
  // The pg_cron callers hold no env access, so they present the
  // token seeded into platform_settings under
  // reminder_cron_secret, a key outside the public settings
  // whitelist, readable only with the service key used here.
  try {
    const svc = createServiceClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );
    const { data } = await svc
      .from('platform_settings')
      .select('value')
      .eq('key', 'reminder_cron_secret')
      .maybeSingle();
    const stored = (data as { value?: unknown } | null)?.value;
    return typeof stored === 'string' && stored.length >= 16 && token === stored;
  } catch {
    return false;
  }
}

export async function POST(req: NextRequest) {
  if (!(await authorized(req))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }
  try {
    return await run();
  } catch (e) {
    console.error('[cron/settle-legacy-holds]', e);
    return NextResponse.json({ error: 'Settle run failed' }, { status: 500 });
  }
}
