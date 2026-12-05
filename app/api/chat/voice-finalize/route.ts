import { NextResponse } from 'next/server'
import { execFile } from 'node:child_process'
import { chmod, copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ffmpegStatic from 'ffmpeg-static'
import { createClient } from '@/lib/supabase/server'
import { serviceDb } from '@/lib/supabase/service'

export const runtime = 'nodejs'
export const maxDuration = 60

/**
 * POST /api/chat/voice-finalize (Phase 6): the server side of
 * a voice note. Two shapes:
 *
 * { path, durationSeconds? }: a note the caller just uploaded
 * to the private chat-media bucket under their own folder.
 * webm and ogg recordings (Android and desktop Chrome) are
 * transcoded here to AAC m4a, mono, 48 kbps, because iPhones
 * cannot play webm or opus at all. Waveform peaks are computed
 * from the finished audio and returned, so the composer sends
 * them with the message and every device draws the same bars.
 * The response carries the final storage path, which may
 * differ from the upload path when a transcode happened.
 *
 * { messageId }: retry for a note already stored on a message
 * (the "cannot play on your device" recovery). The message
 * must be a voice note in a thread the caller belongs to. The
 * stored file is converted in place and the message row gains
 * the new path and waveform.
 *
 * ffmpeg is the repo's bundled ffmpeg-static binary, the same
 * one the live highlight route uses. A failure answers 500
 * with a plain sentence; the composer then sends the note
 * unconverted rather than losing it.
 */

const FFMPEG = ffmpegStatic as unknown as string
const BUCKET = 'chat-media'
const PEAKS = 40

/** The traced ffmpeg binary can land in the serverless bundle
 * without its execute bit. Copy it into the temp dir and mark
 * it executable once per process, then always run the copy. */
let ffmpegReady: Promise<string> | null = null
function ffmpegPath(): Promise<string> {
  if (!ffmpegReady) {
    ffmpegReady = (async () => {
      try {
        const target = join(tmpdir(), 'intima-ffmpeg-bin')
        await copyFile(FFMPEG, target)
        await chmod(target, 0o755)
        return target
      } catch {
        return FFMPEG
      }
    })()
  }
  return ffmpegReady
}

async function runFfmpeg(args: string[]): Promise<Buffer> {
  const bin = await ffmpegPath()
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      args,
      { maxBuffer: 64 * 1024 * 1024, encoding: 'buffer' },
      (err, stdout) => {
        if (err) reject(err)
        else resolve(stdout as Buffer)
      },
    )
  })
}

/** Peak heights 0..100 from raw little-endian 16-bit PCM, plus
 * the true duration the sample count implies. */
function peaksFromPcm(pcm: Buffer, sampleRate: number): { peaks: number[]; seconds: number } {
  const samples = Math.floor(pcm.length / 2)
  const seconds = samples / sampleRate
  if (samples === 0) return { peaks: [], seconds: 0 }
  const perPeak = Math.max(1, Math.floor(samples / PEAKS))
  const raw: number[] = []
  let max = 0
  for (let p = 0; p < PEAKS; p++) {
    let peak = 0
    const start = p * perPeak
    const end = Math.min(samples, start + perPeak)
    for (let i = start; i < end; i++) {
      const v = Math.abs(pcm.readInt16LE(i * 2)) / 32768
      if (v > peak) peak = v
    }
    raw.push(peak)
    if (peak > max) max = peak
  }
  const scale = max > 0 ? 100 / max : 0
  return { peaks: raw.map((v) => Math.max(2, Math.round(v * scale))), seconds }
}

async function finalizeBytes(
  bytes: Buffer,
  needsTranscode: boolean,
): Promise<{ out: Buffer | null; peaks: number[]; seconds: number }> {
  const dir = await mkdtemp(join(tmpdir(), 'intima-voice-'))
  try {
    const inPath = join(dir, 'in.bin')
    const outPath = join(dir, 'out.m4a')
    await writeFile(inPath, bytes)
    let finalPath = inPath
    let out: Buffer | null = null
    if (needsTranscode) {
      await runFfmpeg(['-y', '-i', inPath, '-vn', '-ac', '1', '-ar', '44100', '-c:a', 'aac', '-b:a', '48k', outPath])
      out = await readFile(outPath)
      finalPath = outPath
    }
    const pcm = await runFfmpeg(['-y', '-i', finalPath, '-vn', '-ac', '1', '-ar', '8000', '-f', 's16le', '-'])
    const { peaks, seconds } = peaksFromPcm(pcm, 8000)
    return { out, peaks, seconds }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

function extOf(path: string): string {
  const dot = path.lastIndexOf('.')
  return dot >= 0 ? path.slice(dot + 1).toLowerCase() : ''
}

export async function POST(req: Request) {
  const supabase = createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Please sign in again.' }, { status: 401 })

  let body: { path?: string; messageId?: string; durationSeconds?: number }
  try {
    body = (await req.json()) as typeof body
  } catch {
    return NextResponse.json({ error: 'That request did not come through. Please try again.' }, { status: 400 })
  }

  const db = serviceDb()

  let storagePath: string | null = null
  let messageId: string | null = null
  let contentType = ''

  if (typeof body.messageId === 'string' && body.messageId) {
    messageId = body.messageId
    const { data: msg } = await db
      .from('messages')
      .select('id, connection_id, media_url, media_type')
      .eq('id', messageId)
      .maybeSingle()
    if (!msg || msg.media_type !== 'audio' || !msg.media_url) {
      return NextResponse.json({ error: 'That voice note could not be found.' }, { status: 404 })
    }
    const { data: conn } = await db
      .from('connections')
      .select('client_id, provider_id')
      .eq('id', msg.connection_id as string)
      .maybeSingle()
    if (!conn || (conn.client_id !== user.id && conn.provider_id !== user.id)) {
      return NextResponse.json({ error: 'That voice note could not be found.' }, { status: 404 })
    }
    storagePath = msg.media_url as string
  } else if (typeof body.path === 'string' && body.path) {
    // A fresh upload must sit under the caller's own folder,
    // the same rule the bucket policies enforce.
    if (!body.path.startsWith(`${user.id}/`)) {
      return NextResponse.json({ error: 'That upload could not be found.' }, { status: 404 })
    }
    storagePath = body.path
  }

  if (!storagePath) {
    return NextResponse.json({ error: 'That request did not come through. Please try again.' }, { status: 400 })
  }

  const { data: file, error: dlError } = await db.storage.from(BUCKET).download(storagePath)
  if (dlError || !file) {
    return NextResponse.json({ error: 'That voice note could not be loaded. Please try again.' }, { status: 404 })
  }
  contentType = file.type || ''
  const bytes = Buffer.from(await file.arrayBuffer())

  const ext = extOf(storagePath)
  const playableEverywhere =
    contentType.startsWith('audio/mp4') || contentType === 'audio/aac' || ext === 'm4a' || ext === 'mp4'

  try {
    const { out, peaks, seconds } = await finalizeBytes(bytes, !playableEverywhere)
    let finalPath = storagePath
    if (out) {
      finalPath = storagePath.replace(/\.[^.]+$/, '') + '.m4a'
      const { error: upError } = await db.storage
        .from(BUCKET)
        .upload(finalPath, out, { contentType: 'audio/mp4', upsert: true })
      if (upError) throw upError
      if (finalPath !== storagePath) {
        await db.storage.from(BUCKET).remove([storagePath])
      }
    }
    const durationSeconds =
      typeof body.durationSeconds === 'number' && body.durationSeconds > 0
        ? Math.round(body.durationSeconds)
        : Math.max(1, Math.round(seconds))
    if (messageId) {
      await db
        .from('messages')
        .update({ media_url: finalPath, waveform: peaks, media_duration_seconds: durationSeconds })
        .eq('id', messageId)
    }
    return NextResponse.json({
      path: finalPath,
      waveform: peaks,
      durationSeconds,
      contentType: 'audio/mp4',
    })
  } catch (err) {
    // Never fail silent: the error lands in error_logs so a
    // broken transcode is diagnosable from the database.
    try {
      await db.from('error_logs').insert({
        message: ('voice-finalize: ' + (err instanceof Error ? err.message : String(err))).slice(0, 900),
        route: '/api/chat/voice-finalize',
        source: 'server',
        user_id: user.id,
      })
    } catch {}
    return NextResponse.json(
      { error: 'That voice note could not be prepared. Please try again.' },
      { status: 500 },
    )
  }
}
