import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requireAdult, ageRequiredResponse } from '@/lib/auth/adult';

/**
 * POST /api/chat/ppv/unlock: spend coins to unlock a PPV message.
 * Body: { messageId }.
 *
 * The money work is one transaction inside the database:
 * public.unlock_ppv_message (migration 112) checks membership,
 * price and ownership, locks the message row, returns early for
 * a member who already unlocked, then debits the caller and
 * credits the sender her share (the cut comes from the
 * platform_settings key ppv_platform_cut_pct) and appends the
 * caller to unlocked_by. This route only gates on the adult
 * check and maps the function's refusals to plain sentences.
 */
export async function POST(req: NextRequest) {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

  const { messageId } = await req.json().catch(() => ({}));
  if (typeof messageId !== 'string' || !messageId) {
    return NextResponse.json({ error: 'messageId required' }, { status: 400 });
  }

  if (!(await requireAdult(user.id))) return ageRequiredResponse();

  const { data, error } = await supabase.rpc('unlock_ppv_message', {
    p_message: messageId,
  });
  if (error) {
    const code = String(error.message ?? '');
    if (code.includes('insufficient_balance')) {
      const { data: msg } = await supabase
        .from('messages')
        .select('ppv_price_coins')
        .eq('id', messageId)
        .maybeSingle();
      return NextResponse.json(
        {
          error: 'Not enough coins',
          cost: (msg as { ppv_price_coins?: number | null } | null)?.ppv_price_coins ?? undefined,
        },
        { status: 402 },
      );
    }
    if (code.includes('not_locked')) {
      return NextResponse.json({ error: 'Not a locked message' }, { status: 404 });
    }
    if (code.includes('own_message')) {
      return NextResponse.json({ error: 'Cannot unlock your own message' }, { status: 400 });
    }
    if (code.includes('not_member')) {
      return NextResponse.json({ error: 'You are not part of this chat' }, { status: 403 });
    }
    console.error('[ppv/unlock] unlock failed:', error);
    return NextResponse.json(
      { error: 'The unlock failed and your coins were not spent. Please try again.' },
      { status: 502 },
    );
  }

  if (data === 'already_unlocked') {
    return NextResponse.json({ success: true, alreadyUnlocked: true });
  }
  return NextResponse.json({ success: true });
}
