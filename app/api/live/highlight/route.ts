import { NextRequest, NextResponse } from 'next/server';
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import ffmpegPath from 'ffmpeg-static';
import { createClient } from '@/lib/supabase/server';
import { serviceDb } from '@/lib/supabase/service';
import { REPLAY_BUCKET } from '@/lib/live/egress';

/**
 * POST /api/live/highlight
 * A host cuts a 15 to 60 second moment from one of her ready
 * replays and posts it to her story. Body:
 * { replayId, startSeconds, lengthSeconds }.
 *
 * The cut is a real file, made here on the server: ffmpeg
 * (the static binary from ffmpeg-static, traced into this
 * route only, see next.config.js) stream-copies the segment
 * out of a short lived signed URL for the replay, and the
 * clip uploads to the live-replays bucket at
 * highlights/<storyId>.mp4. Only then is the story created,
 * with a media_url pointing at /api/live/highlight-play,
 * which signs the CLIP, never the replay. If any step of the
 * cut fails, no story is created: a highlight must never fall
 * back to pointing at the full paid file.
 *
 * The story row is the record (the stories table has no
 * metadata field, and the Live Center can count highlights
 * later by the media_url prefix). The story expires in 24
 * hours like every story; the clip file outlives it in the
 * bucket, which is fine: playback still goes through the
 * story, and a dead story signs nothing.
 */

export const runtime = 'nodejs';
export const maxDuration = 60;

const execFileAsync = promisify(execFile);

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
      .select('id, session_id, host_id, status, duration_seconds, storage_path')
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
      storage_path: string | null;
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
    if (!replayRow.storage_path) {
      return NextResponse.json(
        { error: 'This replay has no recording to cut from.' },
        { status: 409 }
      );
    }

    const { data: session } = await svc
      .from('live_sessions')
      .select('title')
      .eq('id', replayRow.session_id)
      .maybeSingle();
    const title =
      (session as { title: string | null } | null)?.title?.slice(0, 200) || null;

    // The story id comes first: the clip path carries it, so a
    // clip on disk always names the story it belongs to.
    const storyId = crypto.randomUUID();
    const clipPath = `highlights/${storyId}.mp4`;
    const tmpFile = path.join(os.tmpdir(), `highlight-${storyId}.mp4`);

    try {
      if (!ffmpegPath) throw new Error('ffmpeg binary unavailable');

      const { data: signed, error: signError } = await svc.storage
        .from(REPLAY_BUCKET)
        .createSignedUrl(replayRow.storage_path, 600);
      if (signError || !signed?.signedUrl) {
        throw signError ?? new Error('could not sign the replay');
      }

      // Input seeking (-ss before -i) with stream copy: fast,
      // no re-encode, cut lands on the nearest keyframe.
      await execFileAsync(
        ffmpegPath,
        [
          '-ss', String(startSeconds),
          '-i', signed.signedUrl,
          '-t', String(lengthSeconds),
          '-c', 'copy',
          '-movflags', '+faststart',
          '-y', tmpFile,
        ],
        { timeout: 50_000, maxBuffer: 16 * 1024 * 1024 }
      );

      const clip = await fs.readFile(tmpFile);
      if (clip.length === 0) throw new Error('the cut came out empty');

      const { error: uploadError } = await svc.storage
        .from(REPLAY_BUCKET)
        .upload(clipPath, clip, { contentType: 'video/mp4', upsert: true });
      if (uploadError) throw uploadError;
    } catch (cutError) {
      console.error('[live/highlight] cut failed', cutError);
      return NextResponse.json(
        { error: 'Could not cut that highlight. Try again in a moment.' },
        { status: 500 }
      );
    } finally {
      await fs.rm(tmpFile, { force: true }).catch(() => {});
    }

    const mediaUrl =
      `/api/live/highlight-play?story=${storyId}` +
      `&clip=${encodeURIComponent(clipPath)}`;

    const { error } = await supabase.from('stories').insert({
      id: storyId,
      provider_id: user.id,
      media_url: mediaUrl,
      media_type: 'video',
      caption: title,
      is_subscribers_only: false,
    });
    if (error) {
      // The story never landed, so the clip has no door: take
      // it back off the bucket rather than leave an orphan.
      await svc.storage.from(REPLAY_BUCKET).remove([clipPath]).catch(() => {});
      throw error;
    }

    return NextResponse.json({ ok: true, storyId });
  } catch (e) {
    console.error('[live/highlight]', e);
    return NextResponse.json(
      { error: 'Could not post the highlight' },
      { status: 500 }
    );
  }
}
