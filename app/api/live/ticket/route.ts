import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { LIVE_COPY } from '@/lib/live/copy';

/**
 * POST /api/live/ticket
 * Buys a ticket to a ticketed live room. Body:
 * { sessionId, idempotencyKey? }.
 *
 * The money moves inside public.buy_live_ticket (migration 093):
 * one Postgres transaction checks the caller does not already hold
 * a ticket, debits the buyer, writes the live_tickets row, and
 * credits the host her share (floor of the price at the platform
 * cut). This route authenticates, calls the function with the USER
 * client (so auth.uid() inside the function is the buyer, never a
 * body field), maps its error codes to friendly sentences, and
 * reads back the buyer's new balance. Nothing else moves money.
 */

interface TicketResult {
  ticket_id: string;
  session_id: string;
  user_id: string;
  coins: number;
  platform_coins: number;
  host_coins: number;
  already_held?: boolean;
  idempotent_replay?: boolean;
}

function mapTicketError(message: string): { status: number; error: string } {
  if (message.includes('insufficient_balance')) {
    return { status: 402, error: LIVE_COPY.notEnoughCoins };
  }
  if (message.includes('session_not_live')) {
    return { status: 404, error: 'Stream is not live' };
  }
  if (message.includes('ticket_not_required')) {
    return { status: 400, error: 'This live does not need a ticket.' };
  }
  if (message.includes('not_signed_in')) {
    return { status: 401, error: 'Sign in required' };
  }
  return { status: 500, error: 'Ticket purchase failed' };
}

export async function POST(req: NextRequest) {
  try {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }

    const body = await req.json().catch(() => ({}));
    const sessionId = body.sessionId as string | undefined;
    if (!sessionId) {
      return NextResponse.json({ error: 'sessionId required' }, { status: 400 });
    }
    // One key per purchase attempt from the client; the function
    // also dedupes on (session, buyer), so a missing key is safe.
    const idempotencyKey =
      typeof body.idempotencyKey === 'string' && body.idempotencyKey
        ? body.idempotencyKey
        : null;

    const { data: rpcData, error: rpcErr } = await supabase.rpc('buy_live_ticket', {
      p_session: sessionId,
      p_key: idempotencyKey,
    });
    if (rpcErr) {
      const mapped = mapTicketError(String(rpcErr.message ?? ''));
      if (mapped.status === 500) console.error('[live/ticket]', rpcErr);
      return NextResponse.json({ error: mapped.error }, { status: mapped.status });
    }
    const result = rpcData as unknown as TicketResult;

    const { data: bal } = await supabase
      .from('coin_balances')
      .select('balance')
      .eq('user_id', user.id)
      .maybeSingle();

    return NextResponse.json({
      success: true,
      ticketId: result.ticket_id,
      coins: result.coins,
      alreadyHeld: result.already_held === true || result.idempotent_replay === true,
      newBalance: (bal as { balance?: number } | null)?.balance ?? null,
    });
  } catch (e) {
    console.error('[live/ticket]', e);
    return NextResponse.json({ error: 'Ticket purchase failed' }, { status: 500 });
  }
}
