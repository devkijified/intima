import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { serviceDb } from '@/lib/supabase/service';
import { deleteRoom, publishToRoom, roomNameFor } from '@/lib/live/server';

/**
 * POST /api/live/end
 * The host ends her live. Body: { sessionId }.
 *
 * Server-side teardown, replacing the old client-side session
 * update: the session row flips to ended, the room hears a
 * 'system' ended packet (so every viewer lands on the ended
 * screen at once instead of noticing a frozen stage), and the
 * LiveKit room is deleted, which disconnects anyone still inside.
 * Only the session's own host may call it. Ending an already
 * ended session is a success, so retries are safe.
 */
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
    const { data: session } = await service
      .from('live_sessions')
      .select('id, provider_id, status, livekit_room')
      .eq('id', sessionId)
      .single();
    if (!session) {
      return NextResponse.json({ error: 'Stream not found' }, { status: 404 });
    }
    if (session.provider_id !== user.id) {
      return NextResponse.json(
        { error: 'Only the host can end this live' },
        { status: 403 }
      );
    }
    if (session.status === 'ended') {
      return NextResponse.json({ success: true, alreadyEnded: true });
    }

    const { error } = await service
      .from('live_sessions')
      .update({
        status: 'ended',
        ended_at: new Date().toISOString(),
        ended_reason: 'host',
      })
      .eq('id', sessionId);
    if (error) throw error;

    const roomName = roomNameFor(session);
    try {
      await publishToRoom(roomName, 'system', { topic: 'system', type: 'ended' });
    } catch (e) {
      console.error('[live/end] ended packet failed', e);
    }
    try {
      await deleteRoom(roomName);
    } catch (e) {
      // The room may already be empty or gone; the session row is
      // the record that matters and it is already flipped.
      console.error('[live/end] deleteRoom failed', e);
    }

    return NextResponse.json({ success: true });
  } catch (e) {
    console.error('[live/end]', e);
    return NextResponse.json({ error: 'End failed' }, { status: 500 });
  }
}
