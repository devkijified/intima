import type { SupabaseClient } from '@supabase/supabase-js';
import { notifyUsers } from '@/lib/push-server';

/**
 * Paystack card disputes on coin top-ups (Standards Phase 5).
 *
 * charge.dispute.create: a cardholder asked her bank to reverse
 * a top-up. The payment is marked disputed (a payment_disputes
 * row keyed to the transaction reference), the member's cash-out
 * and further card top-ups freeze, and an admin ticket opens in
 * the payments queue carrying the dispute evidence.
 *
 * charge.dispute.resolve: the bank decided. A won dispute lifts
 * the freeze. A lost dispute claws the coins back through
 * clawback_coins, which may take the balance below zero; a
 * negative balance blocks every new spend (spend_coins requires
 * balance >= amount) until top-ups clear it. The freeze lifts on
 * resolution either way, because card top-ups are how a member
 * clears a negative balance; the balance itself is the block.
 *
 * A Companion's already paid out earnings are NEVER clawed back
 * automatically. When the disputed coins have already moved
 * onward (the member's wallet holds less than the top-up), the
 * dispute is flagged needs_admin_review for a human decision.
 */

export interface PaystackDisputeData {
  id?: number | string;
  status?: string;
  resolution?: string | null;
  transaction_reference?: string;
  transaction?: { reference?: string; amount?: number } | null;
  [key: string]: unknown;
}

function disputeReference(data: PaystackDisputeData): string {
  return `paystack-dispute-${String(data.id ?? 'unknown')}`;
}

function transactionReference(data: PaystackDisputeData): string | null {
  return (
    data.transaction_reference ??
    data.transaction?.reference ??
    null
  );
}

/** True while an open dispute freeze sits on the member. */
export async function isPaymentFrozen(
  svc: SupabaseClient,
  userId: string
): Promise<boolean> {
  const { data } = await svc
    .from('member_payment_freezes')
    .select('id')
    .eq('user_id', userId)
    .eq('active', true)
    .maybeSingle();
  return !!data;
}

export async function handleChargeDisputeCreate(
  svc: SupabaseClient,
  data: PaystackDisputeData
): Promise<void> {
  const reference = disputeReference(data);
  const txnRef = transactionReference(data);

  const { data: existing } = await svc
    .from('payment_disputes')
    .select('id')
    .eq('reference', reference)
    .maybeSingle();
  if (existing) return;

  // The disputed payment: a coin top-up on any Paystack rail
  // (card or dedicated account transfer) carries its reference in
  // coin_topups.
  let userId: string | null = null;
  let coins = 0;
  let amountNgn = 0;
  if (txnRef) {
    const { data: topup } = await svc
      .from('coin_topups')
      .select('user_id, coins, amount_ngn')
      .eq('reference', txnRef)
      .maybeSingle();
    if (topup) {
      userId = topup.user_id as string;
      coins = Number(topup.coins ?? 0);
      amountNgn = Number(topup.amount_ngn ?? 0);
    }
  }

  // If the wallet no longer holds the full top-up, some of the
  // disputed coins already moved onward, possibly into earnings
  // that were paid out. Flag for admin review; nothing is taken
  // from any Companion automatically.
  let needsAdminReview = false;
  if (userId && coins > 0) {
    const { data: bal } = await svc
      .from('coin_balances')
      .select('balance')
      .eq('user_id', userId)
      .maybeSingle();
    needsAdminReview = Number(bal?.balance ?? 0) < coins;
  }

  const { data: dispute, error: disputeErr } = await svc
    .from('payment_disputes')
    .insert({
      reference,
      transaction_reference: txnRef,
      user_id: userId,
      coins,
      amount_ngn: amountNgn,
      status: 'open',
      evidence: data as Record<string, unknown>,
      needs_admin_review: needsAdminReview,
    })
    .select('id')
    .single();
  if (disputeErr || !dispute) {
    console.error('dispute insert failed', reference, disputeErr?.message);
    return;
  }

  if (userId) {
    const { data: activeFreeze } = await svc
      .from('member_payment_freezes')
      .select('id')
      .eq('user_id', userId)
      .eq('active', true)
      .maybeSingle();
    if (!activeFreeze) {
      await svc.from('member_payment_freezes').insert({
        user_id: userId,
        reason: 'dispute',
        dispute_id: dispute.id,
      });
    }
  }

  // The admin ticket: the payments queue is where disputes are
  // worked. The evidence rides on the dispute row and is
  // summarised in the opening ticket message.
  const { data: ticket } = await svc
    .from('support_tickets')
    .insert({
      user_id: userId,
      category: 'payments',
      subject: 'Card payment dispute',
      status: 'open',
    })
    .select('id')
    .single();
  if (ticket) {
    await svc
      .from('payment_disputes')
      .update({ ticket_id: ticket.id })
      .eq('id', dispute.id);
    if (userId) {
      await svc.from('ticket_messages').insert({
        ticket_id: ticket.id,
        author_id: userId,
        body: [
          `A cardholder dispute was opened against a coin top-up.`,
          `Transaction reference: ${txnRef ?? 'unknown'}.`,
          `Coins: ${coins}. Amount: ${amountNgn} naira.`,
          needsAdminReview
            ? 'The member no longer holds the full top-up in her wallet, so some of these coins already moved onward. Flagged for admin review: do not claw back any Companion earnings automatically.'
            : 'The member still holds the full top-up in her wallet.',
          'Full dispute evidence is stored on the linked payment dispute record.',
        ].join('\n'),
      });
    }
  }

  if (userId) {
    await notifyUsers({
      userIds: [userId],
      type: 'dispute_opened',
      title: 'A payment dispute was opened',
      body: 'Your bank opened a dispute on a coin payment. Cashing out and buying coins by card are paused while it is reviewed. Your coins and account are otherwise unchanged.',
      link: '/coins',
    }).catch(() => {});
  }
}

export async function handleChargeDisputeResolve(
  svc: SupabaseClient,
  data: PaystackDisputeData
): Promise<void> {
  const reference = disputeReference(data);
  const txnRef = transactionReference(data);

  let dispute: {
    id: string;
    user_id: string | null;
    coins: number;
    status: string;
    ticket_id: string | null;
    evidence: Record<string, unknown> | null;
  } | null = null;
  {
    const { data: byRef } = await svc
      .from('payment_disputes')
      .select('id, user_id, coins, status, ticket_id, evidence')
      .eq('reference', reference)
      .maybeSingle();
    dispute = byRef;
  }
  if (!dispute && txnRef) {
    const { data: byTxn } = await svc
      .from('payment_disputes')
      .select('id, user_id, coins, status, ticket_id, evidence')
      .eq('transaction_reference', txnRef)
      .eq('status', 'open')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    dispute = byTxn;
  }
  if (!dispute || dispute.status !== 'open') return;

  // Paystack resolves a dispute as merchant-accepted (the refund
  // stands, the merchant lost) or declined (the merchant won).
  const lost = data.resolution === 'merchant-accepted';
  const outcome = lost ? 'lost' : 'won';

  await svc
    .from('payment_disputes')
    .update({
      status: outcome,
      resolution: data.resolution ?? data.status ?? null,
      resolved_at: new Date().toISOString(),
      evidence: {
        ...(dispute.evidence ?? {}),
        resolve: data as Record<string, unknown>,
      },
    })
    .eq('id', dispute.id);

  const userId = dispute.user_id;
  if (userId) {
    if (lost && dispute.coins > 0) {
      // Claw the coins back from the member who topped up. The
      // balance may go negative; spend_coins then refuses every
      // new spend until top-ups clear it. Paid out Companion
      // earnings are never touched here: if the coins had moved
      // onward, the dispute was already flagged for admin review
      // at create time.
      const { error: clawErr } = await svc.rpc('clawback_coins', {
        p_user_id: userId,
        p_amount: dispute.coins,
        p_kind: 'dispute_clawback',
        p_ref: `dispute-${reference}`,
        p_meta: {
          dispute_reference: reference,
          transaction_reference: txnRef,
        },
      });
      if (clawErr) {
        console.error('dispute clawback failed', reference, clawErr.message);
      }
    }

    // Lift the freeze either way. After a win the money is good;
    // after a loss, card top-ups are how the member clears the
    // negative balance, and the balance itself blocks spending
    // and cash-out until it is back to zero or above.
    await svc
      .from('member_payment_freezes')
      .update({ active: false, lifted_at: new Date().toISOString() })
      .eq('user_id', userId)
      .eq('active', true);
  }

  if (dispute.ticket_id && userId) {
    await svc.from('ticket_messages').insert({
      ticket_id: dispute.ticket_id,
      author_id: userId,
      body: lost
        ? `The dispute was resolved against us. ${dispute.coins} coins were taken back from the member's wallet; a negative balance must be cleared by topping up before she can spend again. The freeze is lifted. Resolution evidence is stored on the linked payment dispute record.`
        : 'The dispute was resolved in our favour. No coins were taken back and the freeze is lifted. Resolution evidence is stored on the linked payment dispute record.',
    });
  }

  if (userId) {
    await notifyUsers({
      userIds: [userId],
      type: 'dispute_resolved',
      title: 'Payment dispute resolved',
      body: lost
        ? 'The dispute on your coin payment was decided by the bank and the coins were taken back. If your balance is below zero, top up to clear it before you can spend again.'
        : 'The dispute on your coin payment was closed in your favour. Nothing was taken from your wallet and the pause on cashing out and card payments is lifted.',
      link: '/coins',
    }).catch(() => {});
  }
}
