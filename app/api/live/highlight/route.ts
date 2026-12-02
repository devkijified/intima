import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { serviceDb } from '@/lib/supabase/service';

/**
 * POST /api/live/highlight
 * A host cuts a 15 to 60 second moment from one of her ready
 * replays and posts it to her story. Body:
 * { replayId, startSeconds, lengthSeconds }.
 *
 * The story row is the record: its media_url points at
 * /api/live/highlight-play with the story id, and carries the
 * replay id and the segment inside its own query string, which
 * is where the playback route reads them back from (the stories
 * table has no metadata field, and no extra table was added;
 * the Live Center can count highlights later by that URL
 * prefix). The story expires in 24 hours like every story.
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

    const body = await req.json().catch(() => ({}));
    const replayId = body.replayId as string | undefined;
    const startSeconds = Math.floor(Number(body.startSeconds));
    const lengthSeconds = Math.floor(Number(body.lengthSeconds));
    if (!replayId) {
      return NextResponse.json({ error: 'replayId required' }, { status: 400 });
    }
    if (!Number.isFinite(lengthSeconds) || lengthSeconds < 15 || lengthSeconds > 60) {
      return NextResponse.json(
        { error: 'Highlights run 15 to 60 seconds.' },
        { status: 400 }
      );
    }
    if (!Number.isFinite(startSeconds) || startSeconds < 0) {
      return NextResponse.json(
        { error: 'Pick a start inside the replay.' },
        { status: 400 }
      );
    }

    const svc = serviceDb();
    const { data: replay } = await svc
      .from('live_replays')
      .select('id, session_id, host_id, status, duration_seconds')
      .eq('id', replayId)
      .maybeSingle();
    if (!replay) {
      return NextResponse.json({ error: 'Replay not found' }, { status: 404 });
    }
    const replayRow = replay as {
      session_id: string;
      host_id: string;
      status: string;
      duration_seconds: number | null;
    };
    if (replayRow.host_id !== user.id) {
      return NextResponse.json(
        { error: 'Only the host can post highlights from this replay.' },
        { status: 403 }
      );
    }
    if (replayRow.status !== 'ready') {
      return NextResponse.json(
        { error: 'This replay is not ready yet.' },
        { status: 409 }
      );
    }
    const duration = replayRow.duration_seconds;
    if (typeof duration !== 'number' || duration <= 0) {
      return NextResponse.json(
        { error: 'This replay has no timing yet. Try again in a moment.' },
        { status: 400 }
      );
    }
    if (startSeconds + lengthSeconds > duration) {
      return NextResponse.json(
        { error: 'That moment sits outside the replay.' },
        { status: 400 }
      );
    }

    const { data: session } = await svc
      .from('live_sessions')
      .select('title')
      .eq('id', replayRow.session_id)
      .maybeSingle();
    const title =
      (session as { title: string | null } | null)?.title?.slice(0, 200) || null;

    const storyId = crypto.randomUUID();
    const endSeconds = startSeconds + lengthSeconds;
    const mediaUrl =
      `/api/live/highlight-play?story=${storyId}` +
      `&r=${replayId}&s=${startSeconds}&e=${endSeconds}`;

    const { error } = await supabase.from('stories').insert({
      id: storyId,
      provider_id: user.id,
      media_url: mediaUrl,
      media_type: 'video',
      caption: title,
      is_subscribers_only: false,
    });
    if (error) throw error;

    return NextResponse.json({ ok: true, storyId });
  } catch (e) {
    console.error('[live/highlight]', e);
    return NextResponse.json(
      { error: 'Could not post the highlight' },
      { status: 500 }
    );
  }
}
