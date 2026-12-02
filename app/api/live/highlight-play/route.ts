import { NextRequest, NextResponse } from 'next/server';
import { serviceDb } from '@/lib/supabase/service';
import { REPLAY_BUCKET } from '@/lib/live/egress';

/**
 * GET /api/live/highlight-play?story=<id>
 * The playback door for a highlight story. The story viewer
 * loads the story's media_url like any story media; that URL
 * is this route, which answers with a 302 to a fresh ten
 * minute signed URL for the replay file, with the media
 * fragment for the cut appended (#t=<start>,<end>), so the
 * player opens on the moment and stops at its end.
 *
 * Only the story id is taken from the caller. The replay id
 * and the segment are read back from the story's own stored
 * media_url, which only the highlight creation route writes,
 * and the replay must belong to the story's owner: a hand
 * edited link cannot point a story at someone else's replay.
 */
export async function GET(req: NextRequest) {
  try {
    const storyId = req.nextUrl.searchParams.get('story');
    if (!storyId) {
      return NextResponse.json({ error: 'story required' }, { status: 400 });
    }

    const svc = serviceDb();
    const { data: story } = await svc
      .from('stories')
      .select('id, provider_id, media_url, media_type')
      .eq('id', storyId)
      .maybeSingle();
    const storyRow = story as {
      provider_id: string;
      media_url: string;
      media_type: string;
    } | null;
    if (!storyRow || storyRow.media_type !== 'video') {
      return NextResponse.json({ error: 'Story not found' }, { status: 404 });
    }
    if (!storyRow.media_url.startsWith('/api/live/highlight-play')) {
      return NextResponse.json({ error: 'Story not found' }, { status: 404 });
    }

    const stored = new URL(storyRow.media_url, 'https://intima.local');
    const replayId = stored.searchParams.get('r');
    const start = Math.max(0, Math.floor(Number(stored.searchParams.get('s')) || 0));
    const end = Math.floor(Number(stored.searchParams.get('e')) || 0);
    if (!replayId || end <= start) {
      return NextResponse.json({ error: 'Story not found' }, { status: 404 });
    }

    const { data: replay } = await svc
      .from('live_replays')
      .select('id, host_id, status, storage_path')
      .eq('id', replayId)
      .maybeSingle();
    const replayRow = replay as {
      host_id: string;
      status: string;
      storage_path: string | null;
    } | null;
    if (
      !replayRow ||
      replayRow.host_id !== storyRow.provider_id ||
      replayRow.status !== 'ready' ||
      !replayRow.storage_path
    ) {
      return NextResponse.json({ error: 'Story not found' }, { status: 404 });
    }

    const { data: signed, error } = await svc.storage
      .from(REPLAY_BUCKET)
      .createSignedUrl(replayRow.storage_path, 600);
    if (error || !signed?.signedUrl) {
      console.error('[live/highlight-play] signed url failed', error);
      return NextResponse.json(
        { error: 'Could not open this highlight' },
        { status: 500 }
      );
    }

    return NextResponse.redirect(`${signed.signedUrl}#t=${start},${end}`, 302);
  } catch (e) {
    console.error('[live/highlight-play]', e);
    return NextResponse.json(
      { error: 'Could not open this highlight' },
      { status: 500 }
    );
  }
}
