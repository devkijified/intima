import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { serviceDb } from '@/lib/supabase/service';
import { scanForLeaksV2 } from '@/lib/moderation/contactCheck';
import { requireAdult, ageRequiredResponse } from '@/lib/auth/adult';
import { notifyUsers } from '@/lib/push-server';
import { POST_COPY } from '@/lib/content/copy';
import { coinsWithNgn } from '@/lib/utils/helpers';

/**
 * Tips (Phase 4).
 *
 * GET:  the tip presets and the minimum, both from
 *       platform_settings, so the sheet never hardcodes money.
 * POST { to, amount, note?, postId?, threadId? }: the note passes
 *       the leak scan, then the send_tip function moves the money
 *       in one transaction (spend kind tip_send, credit kind
 *       tip_receive, cut from tip_platform_cut_pct). The
 *       Companion is told with the tip_received type.
 */

async function tipSettings(svc: ReturnType<typeof serviceDb>) {
  const { data } = await svc
    .from('platform_settings')
    .select('key, value')
    .in('key', ['tip_min_coins', 'tip_preset_coins']);
  let min = 10;
  let presets = [25, 50, 100, 250, 500];
  for (const row of (data ?? []) as { key: string; value: unknown }[]) {
    if (row.key === 'tip_min_coins' && typeof row.value === 'number') {
      min = row.value;
    }
    if (row.key === 'tip_preset_coins' && Array.isArray(row.value)) {
      const clean = (row.value as unknown[]).filter(
        (v): v is number => typeof v === 'number' && v > 0
      );
      if (clean.length > 0) presets = clean;
    }
  }
  return { min, presets };
}

export async function GET() {
  try {
    const svc = serviceDb();
    const { min, presets } = await tipSettings(svc);
    return NextResponse.json({ minCoins: min, presets });
  } catch (e) {
    console.error('[tips GET]', e);
    return NextResponse.json({ error: 'Could not load tips' }, { status: 500 });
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
    if (!(await requireAdult(user.id))) return ageRequiredResponse();

    const body = (await req.json().catch(() => null)) as {
      to?: unknown;
      amount?: unknown;
      note?: unknown;
      postId?: unknown;
      threadId?: unknown;
    } | null;
    const to = body?.to;
    const amount = body?.amount;
    if (typeof to !== 'string' || !to) {
      return NextResponse.json({ error: 'to required' }, { status: 400 });
    }
    if (to === user.id) {
      return NextResponse.json({ error: 'You cannot tip yourself' }, { status: 400 });
    }
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
      return NextResponse.json({ error: 'Set a tip amount in coins.' }, { status: 400 });
    }

    const note =
      typeof body?.note === 'string' && body.note.trim()
        ? body.note.trim().slice(0, 300)
        : null;
    if (note && !scanForLeaksV2(note).clean) {
      return NextResponse.json(
        { error: 'That note cannot be sent. Please remove any contact details and try again.' },
        { status: 400 }
      );
    }

    const svc = serviceDb();
    const { min } = await tipSettings(svc);
    if (Math.round(amount) < min) {
      return NextResponse.json(
        { error: POST_COPY.tipTooSmall(min) },
        { status: 400 }
      );
    }

    // send_tip reads auth.uid(); call it on the caller's client.
    const { data, error } = await supabase.rpc('send_tip', {
      p_recipient: to,
      p_amount: Math.round(amount),
      p_note: note,
      p_post_id: typeof body?.postId === 'string' ? body.postId : null,
      p_thread_id: typeof body?.threadId === 'string' ? body.threadId : null,
    });
    if (error) {
      if (/insufficient_balance/.test(error.message)) {
        return NextResponse.json({ error: 'Not enough coins' }, { status: 402 });
      }
      if (/below_minimum/.test(error.message)) {
        return NextResponse.json({ error: POST_COPY.tipTooSmall(min) }, { status: 400 });
      }
      if (/no_recipient/.test(error.message)) {
        return NextResponse.json({ error: 'That member could not be found.' }, { status: 404 });
      }
      throw error;
    }

    await notifyUsers({
      userIds: [to],
      type: 'tip_received',
      title: POST_COPY.tipReceivedTitle,
      body: POST_COPY.tipReceivedBody(Math.round(amount)),
      link: '/models/earnings',
    }).catch(() => {});

    return NextResponse.json({
      ok: true,
      tipId: data as string,
      note: `You tipped ${coinsWithNgn(Math.round(amount))}.`,
    });
  } catch (e) {
    console.error('[tips POST]', e);
    return NextResponse.json({ error: 'Could not send the tip' }, { status: 500 });
  }
}
