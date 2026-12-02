import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';

/**
 * /api/live/remind
 * The Remind me promise behind the viewer end screen's next
 * scheduled live (migration 094, live_reminders).
 *
 * POST { sessionId } sets the caller's reminder for a session
 * that must exist and still be scheduled. DELETE { sessionId }
 * clears it. Delivery lives in POST /api/live/go-live: when the
 * session starts, reminded members are fanned the live_started
 * notification with the followers and their rows are deleted.
 * Writes go through the caller's own client, so the own-row RLS
 * policies on live_reminders are the enforcement.
 */
export async function POST(req: NextRequest) {
  try {
    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }

    const { sessionId } = await req.json();
    if (!sessionId || typeof sessionId !== 'string') {
      return NextResponse.json({ error: 'sessionId required' }, { status: 400 });
    }

    const { data: session } = await supabase
      .from('live_sessions')
      .select('id, status')
      .eq('id', sessionId)
      .maybeSingle();
    if (!session) {
      return NextResponse.json({ error: 'Stream not found' }, { status: 404 });
    }
    if (session.status !== 'scheduled') {
      return NextResponse.json(
        { error: 'This stream is no longer scheduled' },
        { status: 400 }
      );
    }

    const { error } = await supabase
      .from('live_reminders')
      .insert({ scheduled_session_id: sessionId, user_id: user.id });
    // A duplicate tap is the same promise kept, not an error.
    if (error && error.code !== '23505') throw error;

    return NextResponse.json({ ok: true, reminding: true });
  } catch (e) {
    console.error('[live/remind POST]', e);
    return NextResponse.json({ error: 'Could not set the reminder' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }

    const { sessionId } = await req.json();
    if (!sessionId || typeof sessionId !== 'string') {
      return NextResponse.json({ error: 'sessionId required' }, { status: 400 });
    }

    const { error } = await supabase
      .from('live_reminders')
      .delete()
      .eq('scheduled_session_id', sessionId)
      .eq('user_id', user.id);
    if (error) throw error;

    return NextResponse.json({ ok: true, reminding: false });
  } catch (e) {
    console.error('[live/remind DELETE]', e);
    return NextResponse.json({ error: 'Could not clear the reminder' }, { status: 500 });
  }
}
