import { NextRequest, NextResponse } from 'next/server';
import { withCronRun } from '@/lib/cron/runs';
import {
  createClient as createServiceClient,
  type SupabaseClient,
} from '@supabase/supabase-js';
import {
  attemptFeeRefund,
  loadHeldFee,
  type HeldFee,
} from '@/lib/payments/heldFee';
import {
  listRefundsForTransaction,
  paystackCandidateConfigs,
  refundStateForGatewayStatus,
  refundTransaction,
  verifyTransactionId,
  type PaystackConfig,
} from '@/lib/payments/paystack';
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
 * Board-linked rows sit in the same selection but are not
 * held fees (loadHeldFee excludes them on purpose: the board
 * runs its own lifecycle). Those are reconciled against the
 * gateway instead: the refunds already on the transaction
 * are summed, any missing difference up to the full amount
 * is refunded once, and the payment row's disposition is
 * brought in line with what the gateway actually holds.
 *
 * Both paths first probe every configured Paystack key for
 * the row's reference: these charges predate the test/live
 * mode switch, so a transaction can live under a key the
 * resolved config no longer points at. The first key that
 * recognises the transaction drives the refund, and its
 * label is reported as keySource. A reference no configured
 * key recognises is reported as not found and left untouched.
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
async function openRefundFailureTicket(
  svc: SupabaseClient,
  args: { userId: string; reference: string; amountNgn: number }
): Promise<void> {
  const { data: payer } = await svc
    .from('profiles')
    .select('display_name')
    .eq('id', args.userId)
    .maybeSingle();
  const name =
    (payer as { display_name?: string | null } | null)?.display_name ??
    'A member';
  const { data: ticket } = await svc
    .from('support_tickets')
    .insert({
      user_id: args.userId,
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
    body: `Automatic note from the legacy fee drain: the full refund of ${formatPrice(args.amountNgn)} for ${name} (payment reference ${args.reference}) failed at Paystack again. The payment row is marked refund_failed. Please complete the refund by hand and update this ticket.`,
  });
}

async function openAdminTicket(
  svc: SupabaseClient,
  fee: HeldFee
): Promise<void> {
  await openRefundFailureTicket(svc, {
    userId: fee.userId,
    reference: fee.reference,
    amountNgn: fee.amountNgn,
  });
}

interface SettleResult {
  reference: string;
  payerUserId: string;
  state: string;
  refundAmountNgn: number;
  pct: number;
  gatewayRefundId: number | string | null;
  /** Label of the configured key that holds the transaction,
   * or null when no configured key recognises the reference. */
  keySource: string | null;
  error: string | null;
  note?: string;
}

interface BoardCardRow {
  reference: string;
  board_request_id: string | null;
  user_id: string;
  amount_ngn: number;
  fee_disposition: string;
}

/**
 * Reconcile one board-linked card payment against Paystack.
 * The board sweep already tracks the refund on the request
 * row; this pass makes the card_payments row agree with the
 * gateway: sum the refunds that count (anything not failed),
 * refund the missing difference up to the full amount once
 * on the card rail, then set the disposition from the total
 * and whether any of it is still in flight. A row that
 * cannot be brought to refunded or refund_pending opens the
 * same support ticket a repeat held fee failure opens.
 */
async function reconcileBoardRow(
  svc: SupabaseClient,
  row: BoardCardRow,
  config: PaystackConfig,
  keySource: string
): Promise<SettleResult> {
  const amountNgn = Number(row.amount_ngn ?? 0);
  const targetKobo = Math.round(amountNgn * 100);
  let state = 'open';
  let totalKobo = 0;
  let gatewayRefundId: number | string | null = null;
  let largestExistingId: number | null = null;
  let error: string | null = null;
  try {
    const { data: boardData } = await svc
      .from('board_requests')
      .select('id, payment_ref, payment_rail, refund_state, client_id')
      .eq('id', row.board_request_id)
      .maybeSingle();
    const board = boardData as {
      id: string;
      payment_ref: string;
      payment_rail: string | null;
      refund_state: string | null;
      client_id: string;
    } | null;
    if (!board) {
      throw new Error(`Board request ${row.board_request_id} was not found`);
    }
    const refunds = await listRefundsForTransaction(board.payment_ref, config);
    const counted = refunds.filter(
      (r) => refundStateForGatewayStatus(r.status) !== 'failed'
    );
    totalKobo = counted.reduce((sum, r) => sum + Number(r.amount ?? 0), 0);
    let anyPending = counted.some(
      (r) => refundStateForGatewayStatus(r.status) === 'pending'
    );
    for (const r of counted) {
      if (
        typeof r.id === 'number' &&
        (largestExistingId === null || r.id > largestExistingId)
      ) {
        largestExistingId = r.id;
      }
    }
    gatewayRefundId = largestExistingId;
    const delta = targetKobo - totalKobo;
    if (delta > 0) {
      if (board.payment_rail === 'card') {
        const created = await refundTransaction(board.payment_ref, delta, config);
        if (typeof created.id === 'number') gatewayRefundId = created.id;
        const createdState = refundStateForGatewayStatus(created.status);
        if (createdState !== 'failed') {
          totalKobo += delta;
          if (createdState === 'pending') anyPending = true;
        } else {
          error = `Paystack marked the refund of the remaining ${formatPrice(delta / 100)} as failed`;
        }
      } else {
        error = `Board payment arrived by ${board.payment_rail ?? 'an unknown rail'}, so the missing ${formatPrice(delta / 100)} cannot be refunded automatically`;
      }
    }
    if (targetKobo > 0 && totalKobo >= targetKobo) {
      state = anyPending ? 'refund_pending' : 'refunded';
    } else if (!error) {
      error = `Gateway refunds total ${formatPrice(totalKobo / 100)} of the ${formatPrice(amountNgn)} paid`;
    }
    if (state !== 'open') {
      await svc
        .from('card_payments')
        .update({
          fee_disposition: state,
          updated_at: new Date().toISOString(),
        })
        .eq('reference', row.reference);
    }
  } catch (e) {
    error =
      e instanceof Error ? e.message : 'Board refund reconciliation failed';
    state = 'open';
  }
  if (state !== 'refunded' && state !== 'refund_pending') {
    try {
      await openRefundFailureTicket(svc, {
        userId: row.user_id,
        reference: row.reference,
        amountNgn,
      });
    } catch (e) {
      console.error(
        '[cron/settle-legacy-holds] admin ticket failed',
        row.reference,
        e
      );
    }
  }
  return {
    reference: row.reference,
    payerUserId: row.user_id,
    state,
    refundAmountNgn: totalKobo / 100,
    pct: 100,
    gatewayRefundId,
    keySource,
    error,
    note: 'board',
  };
}

async function run() {
  const svc = createServiceClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );

  const { data } = await svc
    .from('card_payments')
    .select('reference, board_request_id, user_id, amount_ngn, fee_disposition')
    .eq('kind', 'connection_fee')
    .eq('status', 'paid')
    .in('fee_disposition', ['open', 'refund_failed'])
    .order('created_at', { ascending: true })
    .limit(50);

  const results: SettleResult[] = [];

  for (const row of (data ?? []) as BoardCardRow[]) {
    // Probe every configured key for this reference first:
    // the first key that recognises the transaction is the
    // one its refund must run under. No key recognising it
    // means there is nothing to refund against, so the row
    // is reported as it stands and left untouched (no
    // ticket: the parent reports this case directly).
    let winning: { label: string; config: PaystackConfig } | null = null;
    for (const candidate of paystackCandidateConfigs()) {
      const txId = await verifyTransactionId(row.reference, candidate.config);
      if (txId !== null) {
        winning = candidate;
        break;
      }
    }
    if (!winning) {
      results.push({
        reference: row.reference,
        payerUserId: row.user_id,
        state: row.fee_disposition,
        refundAmountNgn: 0,
        pct: 100,
        gatewayRefundId: null,
        keySource: null,
        error: 'Transaction not found under any configured Paystack key',
      });
      continue;
    }
    // loadHeldFee re-checks the row (settled, board-free,
    // connection_fee) before any money moves.
    const fee = await loadHeldFee(svc, row.reference);
    if (!fee) {
      // Board-linked rows are not held fees; reconcile them
      // against the gateway instead of skipping them.
      if (row.board_request_id) {
        results.push(
          await reconcileBoardRow(svc, row, winning.config, winning.label)
        );
      }
      continue;
    }
    const outcome = await attemptFeeRefund(svc, fee, {
      pctOverride: 100,
      configOverride: winning.config,
    });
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
      keySource: winning.label,
      error: outcome.error ?? null,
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

async function handlePOST(req: NextRequest) {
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

// Cron health: every run is recorded in cron_runs (migration 112).
export const POST = (req: NextRequest) =>
  withCronRun('settle-legacy-holds', req, () => handlePOST(req));
