import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { serviceDb } from '@/lib/supabase/service';
import { scanForLeaksV2 } from '@/lib/moderation/contactCheck';
import { LIVE_COPY } from '@/lib/live/copy';
import { resolveLiveAccess, type LiveGateSession } from '@/lib/live/access';
import { publishToRoom, roomNameFor } from '@/lib/live/server';
import { shapeGoal, type LiveGoal, type LiveGoalRow } from '@/lib/live/goal';

/**
 * Live goals: one goal per session, set by the host, chased by
 * the room. Progress is advanced inside send_live_gift
 * (migration 093); this route only creates, reads, and cancels
 * the goal row, and announces changes to the room on the 'goal'
 * topic so every client updates without polling (the GoalBar
 * still polls this GET every 15 seconds as a fallback).
 *
 * GET    ?sessionId=  the session's active or just-reached goal,
 *                     for anyone who passes the room access gate.
 * POST   { sessionId, giftId, targetQty, targetCoins, rewardText }
 *                     host only, her live session. One active
 *                     goal at a time: a second POST while one is
 *                     running is a 409; once a goal is done or
 *                     cancelled a new one can be set.
 * DELETE ?sessionId=  host only: cancels the active goal.
 *
 * Writes run on the service client: live_goals grants inserts
 * and updates to service_role only (migration 093), after this
 * route has proven the caller is the session's host.
 */

const SESSION_SELECT =
  'id, provider_id, status, is_public, price_ngn, ticket_coins, fans_free, access_mode, livekit_room';
const GOAL_SELECT =
  'id, session_id, gift_id, target_qty, target_coins, progress_qty, progress_coins, reward_text, status, created_at';

type Service = ReturnType<typeof serviceDb>;

async function loadSession(service: Service, sessionId: string) {
  const { data } = await service
    .from('live_sessions')
    .select(SESSION_SELECT)
    .eq('id', sessionId)
    .maybeSingle();
  return data as (LiveGateSession & { status: string }) | null;
}

async function giftName(service: Service, giftId: string | null): Promise<string | null> {
  if (!giftId) return null;
  const { data } = await service
    .from('gift_catalog')
    .select('name')
    .eq('id', giftId)
    .maybeSingle();
  return (data as { name?: string } | null)?.name ?? null;
}

async function shapeRow(service: Service, row: LiveGoalRow): Promise<LiveGoal> {
  return shapeGoal(row, await giftName(service, row.gift_id));
}

/** Announce a goal change to the room; a failed packet never
 * fails the write, clients recover on the next poll or gift. */
async function announce(
  session: LiveGateSession,
  goal: LiveGoal | null
): Promise<void> {
  try {
    await publishToRoom(roomNameFor(session), 'goal', { topic: 'goal', goal });
  } catch (e) {
    console.error('[live/goal] broadcast failed', e);
  }
}

export async function GET(req: NextRequest) {
  try {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }
    const sessionId = req.nextUrl.searchParams.get('sessionId');
    if (!sessionId) {
      return NextResponse.json({ error: 'sessionId required' }, { status: 400 });
    }

    const service = serviceDb();
    const session = await loadSession(service, sessionId);
    if (!session) {
      return NextResponse.json({ error: 'Stream not found' }, { status: 404 });
    }
    const access = await resolveLiveAccess(service, session, user.id);
    if (!access.allowed) {
      return NextResponse.json(
        { error: 'You do not have access to this live.' },
        { status: 403 }
      );
    }

    // The latest goal is the room's goal: an active one, a
    // just-reached one, or none when the latest was cancelled.
    const { data: row } = await service
      .from('live_goals')
      .select(GOAL_SELECT)
      .eq('session_id', sessionId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    const goal =
      row && (row as LiveGoalRow).status !== 'cancelled'
        ? await shapeRow(service, row as LiveGoalRow)
        : null;
    return NextResponse.json(
      { goal },
      { headers: { 'Cache-Control': 'private, max-age=2' } }
    );
  } catch (e) {
    console.error('[live/goal GET]', e);
    return NextResponse.json({ error: 'Could not load the goal' }, { status: 500 });
  }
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

    const service = serviceDb();
    const session = await loadSession(service, sessionId);
    if (!session) {
      return NextResponse.json({ error: 'Stream not found' }, { status: 404 });
    }
    if (session.provider_id !== user.id) {
      return NextResponse.json(
        { error: 'Only the host can set a goal for this live.' },
        { status: 403 }
      );
    }
    if (session.status !== 'live') {
      return NextResponse.json({ error: 'Stream is not live' }, { status: 400 });
    }

    // Targets: a count of one gift, a total in coins, or both
    // (the goal completes on whichever lands first).
    const giftId =
      typeof body.giftId === 'string' && body.giftId ? body.giftId : null;
    const targetQtyRaw = Number(body.targetQty);
    const targetQty =
      Number.isInteger(targetQtyRaw) && targetQtyRaw >= 1 && targetQtyRaw <= 9999
        ? targetQtyRaw
        : null;
    const targetCoinsRaw = Number(body.targetCoins);
    const targetCoins =
      Number.isInteger(targetCoinsRaw) &&
      targetCoinsRaw >= 1 &&
      targetCoinsRaw <= 10000000
        ? targetCoinsRaw
        : null;

    if (giftId && !targetQty) {
      return NextResponse.json(
        { error: 'Set how many of that gift make the goal.' },
        { status: 400 }
      );
    }
    if (!giftId && !targetCoins) {
      return NextResponse.json(
        { error: 'Pick a gift goal or set a coin target.' },
        { status: 400 }
      );
    }
    if (giftId) {
      const { data: gift } = await service
        .from('gift_catalog')
        .select('id, is_active')
        .eq('id', giftId)
        .maybeSingle();
      if (!gift || (gift as { is_active?: boolean }).is_active === false) {
        return NextResponse.json(
          { error: 'That gift is not available.' },
          { status: 400 }
        );
      }
    }

    // The reward line is user text shown to the whole room, so
    // it passes the leak scan like any other live surface.
    const rewardText =
      typeof body.rewardText === 'string'
        ? body.rewardText.trim().slice(0, 200)
        : '';
    if (rewardText && !scanForLeaksV2(rewardText).clean) {
      return NextResponse.json(
        { error: LIVE_COPY.contactBlocked },
        { status: 400 }
      );
    }

    // One active goal at a time: the money function advances
    // every active goal it finds, so a second live goal would
    // double-count the chase. A done or cancelled goal frees
    // the slot.
    const { data: active } = await service
      .from('live_goals')
      .select('id')
      .eq('session_id', sessionId)
      .eq('status', 'active')
      .limit(1)
      .maybeSingle();
    if (active) {
      return NextResponse.json(
        {
          error:
            'A goal is already running in this live. Cancel it before setting a new one.',
        },
        { status: 409 }
      );
    }

    const { data: inserted, error: insErr } = await service
      .from('live_goals')
      .insert({
        session_id: sessionId,
        gift_id: giftId,
        target_qty: targetQty,
        target_coins: targetCoins,
        reward_text: rewardText || null,
      })
      .select(GOAL_SELECT)
      .single();
    if (insErr) throw insErr;

    const goal = await shapeRow(service, inserted as LiveGoalRow);
    await announce(session, goal);
    return NextResponse.json({ goal });
  } catch (e) {
    console.error('[live/goal POST]', e);
    return NextResponse.json({ error: 'Could not set the goal' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }
    const sessionId = req.nextUrl.searchParams.get('sessionId');
    if (!sessionId) {
      return NextResponse.json({ error: 'sessionId required' }, { status: 400 });
    }

    const service = serviceDb();
    const session = await loadSession(service, sessionId);
    if (!session) {
      return NextResponse.json({ error: 'Stream not found' }, { status: 404 });
    }
    if (session.provider_id !== user.id) {
      return NextResponse.json(
        { error: 'Only the host can cancel the goal for this live.' },
        { status: 403 }
      );
    }

    const { error: updErr } = await service
      .from('live_goals')
      .update({ status: 'cancelled' })
      .eq('session_id', sessionId)
      .eq('status', 'active');
    if (updErr) throw updErr;

    await announce(session, null);
    return NextResponse.json({ goal: null });
  } catch (e) {
    console.error('[live/goal DELETE]', e);
    return NextResponse.json({ error: 'Could not cancel the goal' }, { status: 500 });
  }
}
