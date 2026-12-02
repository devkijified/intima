import { NextRequest, NextResponse } from 'next/server';
import { serviceDb } from '@/lib/supabase/service';
import { REPLAY_BUCKET } from '@/lib/live/egress';

/**
 * GET /api/live/highlight-play?story=<id>
 * The playback door for a highlight story. The story viewer
 * loads the story's media_url like any story media; that URL
 * is this route, which answers with a 302 to a fresh ten
 * minute signed URL for the highlight CLIP: its own short
 * file, cut at creation time by /api/live/highlight. A
 * highlight link can only ever play the clip; the replay it
 * was cut from is never signed here.
 *
 * Only the story id is taken from the caller. The clip path
 * is read back from the story's own stored media_url, which
 * only the highlight creation route writes, and the path must
 * sit under highlights/ in the replay bucket: a hand edited
 * link cannot point a story at the full replay file.
 *
 * Highlights posted before the cut change carried the old
 * r/s/e segment parameters and played through a media
 * fragment; those answer 410 now rather than fall back to
 * the full file.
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
    const clipPath = stored.searchParams.get('clip');
    if (!clipPath) {
      if (stored.searchParams.get('r')) {
        // The old fragment format: retired on purpose, never
        // a fallback to the full replay.
        return NextResponse.json(
          { error: 'This highlight can no longer be played.' },
          { status: 410 }
        );
      }
      return NextResponse.json({ error: 'Story not found' }, { status: 404 });
    }
    if (!clipPath.startsWith('highlights/') || clipPath.includes('..')) {
      return NextResponse.json({ error: 'Story not found' }, { status: 404 });
    }

    const { data: signed, error } = await svc.storage
      .from(REPLAY_BUCKET)
      .createSignedUrl(clipPath, 600);
    if (error || !signed?.signedUrl) {
      console.error('[live/highlight-play] signed url failed', error);
      return NextResponse.json(
        { error: 'Could not open this highlight' },
        { status: 500 }
      );
    }

    return NextResponse.redirect(signed.signedUrl, 302);
  } catch (e) {
    console.error('[live/highlight-play]', e);
    return NextResponse.json(
      { error: 'Could not open this highlight' },
      { status: 500 }
    );
  }
}
