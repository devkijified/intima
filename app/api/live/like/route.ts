import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { serviceDb } from '@/lib/supabase/service';
import { publishToRoom, roomNameFor } from '@/lib/live/server';

/**
 * POST /api/live/like
 * Server-authoritative likes. Body: { sessionId, n }.
 *
 * Likes used to ride lossy client data packets, so any client
 * could inflate the count and no total was ever recorded. Now the
 * tap lands here: public.live_add_likes (migration 093) bumps
 * live_sessions.like_count atomically (it clamps n to 1..15 and
 * refuses a session that is not live), and the new total is
 * broadcast on the 'likes' topic as a lossy packet. Clients render
 * the total, never a locally incremented guess.
 */

// Per-instance best effort throttle: one accepted call per second
// per user. Module memory only, so a multi-instance deploy gives
// each instance its own budget; the database count stays correct
// regardless, this just sheds spammy bursts.
const lastLikeAt = new Map<string, number>();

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
    const nRaw = Number(body.n ?? 1);
    const n = Number.isFinite(nRaw) ? Math.min(Math.max(Math.floor(nRaw), 1), 15) : 1;

    const now = Date.now();
    const last = lastLikeAt.get(user.id) ?? 0;
    if (now - last < 1000) {
      return NextResponse.json({ success: true, throttled: true, total: null });
    }
    lastLikeAt.set(user.id, now);
    if (lastLikeAt.size > 10_000) {
      for (const [key, value] of lastLikeAt) {
        if (now - value > 60_000) lastLikeAt.delete(key);
      }
    }

    const { data, error } = await supabase.rpc('live_add_likes', {
      p_session: sessionId,
      p_n: n,
    });
    if (error) {
      const message = String(error.message ?? '');
      if (message.includes('session_not_live')) {
        return NextResponse.json({ error: 'Stream is not live' }, { status: 404 });
      }
      if (message.includes('not_signed_in')) {
        return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
      }
      console.error('[live/like]', error);
      return NextResponse.json({ error: 'Like failed' }, { status: 500 });
    }
    const total = typeof data === 'number' ? data : Number(data ?? 0);

    // Broadcast the new total, lossy: a dropped like packet is
    // overtaken by the next tap's total anyway.
    try {
      const service = serviceDb();
      const { data: session } = await service
        .from('live_sessions')
        .select('id, livekit_room')
        .eq('id', sessionId)
        .maybeSingle();
      if (session) {
        await publishToRoom(
          roomNameFor(session),
          'likes',
          { topic: 'likes', total, delta: n },
          { lossy: true }
        );
      }
    } catch (e) {
      console.error('[live/like] broadcast failed', e);
    }

    return NextResponse.json({ success: true, total });
  } catch (e) {
    console.error('[live/like]', e);
    return NextResponse.json({ error: 'Like failed' }, { status: 500 });
  }
}
