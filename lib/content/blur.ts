import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import ffmpegPath from 'ffmpeg-static';
import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Server-made blurred previews for locked post media (Phase 4).
 *
 * A locked post never ships its original file to a member who has
 * not paid: the feed carries only this derivative, a real second
 * image made here on the server with the ffmpeg-static binary the
 * highlight cutter already uses. The original is downscaled to
 * at most 480px on the long side and blurred hard (boxblur), then
 * written back into the same private bucket beside the original
 * as <owner>/blur/<item>.<jpg>. For a video the derivative is a
 * blurred still frame taken near the start.
 *
 * Best effort by design: any failure returns null, and the caller
 * stores a null blur path. A null blur renders as a plain locked
 * tile in the client, never as the original.
 */

const execFileAsync = promisify(execFile);

type ServiceClient = SupabaseClient;

export async function makeBlurDerivative(
  svc: ServiceClient,
  opts: {
    bucket: string;
    ownerId: string;
    itemKey: string;
    storagePath: string;
    mediaType: 'image' | 'video';
  }
): Promise<string | null> {
  if (!ffmpegPath) return null;
  const tag = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const inFile = path.join(os.tmpdir(), `blur-in-${tag}`);
  const outFile = path.join(os.tmpdir(), `blur-out-${tag}.jpg`);
  try {
    const { data: blob, error: dlErr } = await svc.storage
      .from(opts.bucket)
      .download(opts.storagePath);
    if (dlErr || !blob) return null;
    const buf = Buffer.from(await blob.arrayBuffer());
    if (buf.length === 0) return null;
    await fs.writeFile(inFile, buf);

    const scale = "scale='min(480,iw)':'min(480,ih)':force_original_aspect_ratio=decrease";
    const args =
      opts.mediaType === 'video'
        ? [
            '-ss', '1',
            '-i', inFile,
            '-frames:v', '1',
            '-vf', `${scale},boxblur=luma_radius=24:luma_power=3:chroma_radius=16:chroma_power=3`,
            '-q:v', '5',
            '-y', outFile,
          ]
        : [
            '-i', inFile,
            '-vf', `${scale},boxblur=luma_radius=24:luma_power=3:chroma_radius=16:chroma_power=3`,
            '-q:v', '5',
            '-y', outFile,
          ];
    await execFileAsync(ffmpegPath, args, {
      timeout: 50_000,
      maxBuffer: 16 * 1024 * 1024,
    });

    const out = await fs.readFile(outFile);
    if (out.length === 0) return null;

    const blurPath = `${opts.ownerId}/blur/${opts.itemKey}.jpg`;
    const { error: upErr } = await svc.storage
      .from(opts.bucket)
      .upload(blurPath, out, { contentType: 'image/jpeg', upsert: true });
    if (upErr) return null;
    return blurPath;
  } catch (e) {
    console.error('[content/blur] derivative failed', e);
    return null;
  } finally {
    await fs.rm(inFile, { force: true }).catch(() => {});
    await fs.rm(outFile, { force: true }).catch(() => {});
  }
}
