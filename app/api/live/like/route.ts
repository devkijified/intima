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
 * tap lands here and public.live_like_batch (migration 113) does
 * the whole batch in one transaction: a database token bucket
 * (live_like_keys, one accepted batch per user per session per
 * 2 seconds, matching the client's batching; this replaces the
 * old per-instance memory map, which gave every instance its own
 * budget), the atomic like_count bump, and the broadcast
 * decision. Broadcasts coalesce per session: the RPC returns
 * broadcast_due at most once per second, and only then does this
 * route publish the new total on the 'likes' topic as a lossy
 * packet. Clients render the total, never a locally incremented
 * guess. A throttled batch is not an error: the client keeps its
 * pending taps and folds them into the next batch.
 */

interface LikeBatchResult {
  accepted: boolean;
  throttled: boolean;
  total: number | null;
  broadcast_due: boolean;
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
    const nRaw = Number(body.n ?? 1);
    const n = Number.isFinite(nRaw) ? Math.min(Math.max(Math.floor(nRaw), 1), 15) : 1;

    const { data, error } = await supabase.rpc('live_like_batch', {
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
    const result = data as unknown as LikeBatchResult;
    const total = typeof result?.total === 'number' ? result.total : null;

    if (!result?.accepted) {
      return NextResponse.json({ success: true, throttled: true, total });
    }

    // Broadcast the new total only when the coalescing window
    // says it is due (at most once per second per session),
    // lossy: a dropped like packet is overtaken by the next
    // total anyway.
    if (result.broadcast_due && total !== null) {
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
    }

    return NextResponse.json({ success: true, total });
  } catch (e) {
    console.error('[live/like]', e);
    return NextResponse.json({ error: 'Like failed' }, { status: 500 });
  }
}
