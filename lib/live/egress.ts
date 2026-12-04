import {
  EgressClient,
  EgressStatus,
  EncodedFileOutput,
  EncodedFileType,
  S3Upload,
  type EgressInfo,
} from 'livekit-server-sdk';
import type { SupabaseClient } from '@supabase/supabase-js';
import { livekitHttpUrl, roomNameFor, roomService } from '@/lib/live/server';

/**
 * Replay recording (Phase 5 wave 3): when a live starts with a
 * replay mode on its session row, a LiveKit room composite
 * egress records the room to the private Supabase Storage
 * bucket 'live-replays' (migration 104). One live_replays row
 * follows the recording from 'recording' to 'ready' or 'failed'.
 *
 * The egress writes through Supabase Storage's S3 endpoint, and
 * S3 access keys for a Supabase project can only be minted in
 * the dashboard, so the keys reach this code two ways: the
 * REPLAY_S3_ACCESS_KEY_ID and REPLAY_S3_SECRET_ACCESS_KEY env
 * vars, or the platform_settings rows replay_s3_access_key_id
 * and replay_s3_secret_access_key, which the owner pastes into
 * the Admin Settings replay storage card (deliberately outside
 * the get_public_setting whitelist, and never returned by any
 * API). When no keys exist, startReplayEgress logs one line and
 * returns: nothing records, and nothing else about the live
 * changes. Replays begin the moment the keys land.
 *
 * Private shows are never recorded: this module is only called
 * from the public live start paths, never from the private
 * show flow.
 *
 * The same file carries the safety recording (migration 105):
 * public and ticketed lives also record into the private
 * 'live-safety' bucket for admin-only review, kept 14 days,
 * sharing the opt-in replay's file when one exists instead of
 * recording the room twice. Fans Lounge rooms never get a
 * safety copy.
 *
 * Server-only: it carries the LiveKit API secret and the
 * storage keys. Never import from client code.
 */

export const REPLAY_BUCKET = 'live-replays';
export const SAFETY_BUCKET = 'live-safety';
export const REPLAY_S3_ENDPOINT =
  'https://zkvxecqvopalhpgiygbu.storage.supabase.co/storage/v1/s3';
export const REPLAY_S3_REGION = 'eu-west-1';

/** Safety recordings are kept 14 days from the live (migration 105). */
export const SAFETY_RETENTION_MS = 14 * 24 * 60 * 60 * 1000;

const SETTING_ACCESS_KEY = 'replay_s3_access_key_id';
const SETTING_SECRET_KEY = 'replay_s3_secret_access_key';

export interface ReplayStorageConfig {
  accessKeyId: string;
  secretAccessKey: string;
  endpoint: string;
  region: string;
  bucket: string;
}

export interface ReplayRow {
  id: string;
  session_id: string;
  host_id: string;
  egress_id: string | null;
  storage_path: string | null;
  status: 'recording' | 'ready' | 'failed';
  duration_seconds: number | null;
  mode: 'free' | 'coins' | 'fans';
  coins: number;
  created_at: string;
  ready_at: string | null;
}

export interface ReplaySession {
  id: string;
  provider_id: string;
  livekit_room?: string | null;
  replay_mode?: string | null;
  replay_coins?: number | null;
}

/**
 * The session shape the safety recording judges: which access
 * the room runs under decides whether a safety copy is made at
 * all (see safetyApplies).
 */
export interface SafetySession {
  id: string;
  provider_id: string;
  livekit_room?: string | null;
  access_mode?: string | null;
  ticket_coins?: number | null;
}

export interface SafetyRecordingRow {
  id: string;
  session_id: string;
  host_id: string;
  egress_id: string | null;
  storage_path: string | null;
  status: 'recording' | 'ready' | 'failed';
  shared_with_replay: boolean;
  created_at: string;
  expires_at: string;
}

let egress: EgressClient | null = null;

function egressClient(): EgressClient {
  if (!egress) {
    egress = new EgressClient(
      livekitHttpUrl(),
      process.env.LIVEKIT_API_KEY!,
      process.env.LIVEKIT_API_SECRET!
    );
  }
  return egress;
}

function cleanKey(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * The storage credentials for egress, env first, then the
 * platform_settings rows the admin card writes. Null when
 * either half is missing: a half configured store records
 * nothing rather than failing lives.
 */
export async function readReplayStorageConfig(
  svc: SupabaseClient
): Promise<ReplayStorageConfig | null> {
  const envAccess = cleanKey(process.env.REPLAY_S3_ACCESS_KEY_ID);
  const envSecret = cleanKey(process.env.REPLAY_S3_SECRET_ACCESS_KEY);
  if (envAccess && envSecret) {
    return {
      accessKeyId: envAccess,
      secretAccessKey: envSecret,
      endpoint: REPLAY_S3_ENDPOINT,
      region: REPLAY_S3_REGION,
      bucket: REPLAY_BUCKET,
    };
  }
  try {
    const { data } = await svc
      .from('platform_settings')
      .select('key, value')
      .in('key', [SETTING_ACCESS_KEY, SETTING_SECRET_KEY]);
    let accessKeyId: string | null = null;
    let secretAccessKey: string | null = null;
    for (const row of (data ?? []) as { key: string; value: unknown }[]) {
      if (row.key === SETTING_ACCESS_KEY) accessKeyId = cleanKey(row.value);
      if (row.key === SETTING_SECRET_KEY) secretAccessKey = cleanKey(row.value);
    }
    if (!accessKeyId || !secretAccessKey) return null;
    return {
      accessKeyId,
      secretAccessKey,
      endpoint: REPLAY_S3_ENDPOINT,
      region: REPLAY_S3_REGION,
      bucket: REPLAY_BUCKET,
    };
  } catch (e) {
    console.error('[replay] storage config read failed', e);
    return null;
  }
}

/** True when egress could record right now (either source set). */
export async function replayStorageConfigured(
  svc: SupabaseClient
): Promise<boolean> {
  return (await readReplayStorageConfig(svc)) !== null;
}

/**
 * Open the recording for a live that just started. Quiet by
 * design: a session with replay off, or a deployment without
 * storage keys, logs one line and returns, and the live runs
 * exactly as it would without replays. Callers still wrap this
 * in try/catch; an egress API failure must never fail a start.
 */
export async function startReplayEgress(
  svc: SupabaseClient,
  session: ReplaySession
): Promise<void> {
  const mode = session.replay_mode ?? 'off';
  if (mode === 'off') {
    console.log('[replay] egress skipped: replay is off for this live');
    return;
  }
  if (mode !== 'free' && mode !== 'coins' && mode !== 'fans') {
    console.log('[replay] egress skipped: unknown replay mode', mode);
    return;
  }
  const config = await readReplayStorageConfig(svc);
  if (!config) {
    console.log('[replay] egress skipped: storage keys not configured');
    return;
  }

  const filepath = `replays/${session.id}.mp4`;
  const info = await startRoomRecording(session, config, filepath);

  const { error } = await svc.from('live_replays').upsert(
    {
      session_id: session.id,
      host_id: session.provider_id,
      egress_id: info.egressId,
      storage_path: filepath,
      status: 'recording',
      mode,
      coins: mode === 'coins' ? Math.max(0, Math.round(session.replay_coins ?? 0)) : 0,
    },
    { onConflict: 'session_id' }
  );
  if (error) throw error;
}

/**
 * One room composite egress to the given bucket and path,
 * shared by the replay recording and the safety recording.
 * The storage config carries the replay bucket as its default;
 * the bucket argument is what actually lands on the upload.
 */
async function startRoomRecording(
  session: { id: string; livekit_room?: string | null },
  config: ReplayStorageConfig,
  filepath: string,
  bucket: string = config.bucket
): Promise<EgressInfo> {
  const keyMaterial = config.secretAccessKey;
  const upload = new S3Upload({
    accessKey: config.accessKeyId,
    region: config.region,
    endpoint: config.endpoint,
    bucket,
    forcePathStyle: true,
  });
  upload.secret = keyMaterial;
  const roomName = roomNameFor(session);
  // Egress is requested the moment a live starts, but the host
  // only joins the room a few seconds later, and LiveKit refuses
  // an egress for a room that does not exist yet ("requested
  // room does not exist"). Create the room first: creating an
  // existing room just returns it, and the egress then waits
  // for the host's first track before it records.
  try {
    await roomService().createRoom({
      name: roomName,
      emptyTimeout: 10 * 60,
      maxParticipants: 100,
    });
  } catch {
    // The egress start below is the step that must succeed;
    // its own error still surfaces to the caller's log.
  }
  return egressClient().startRoomCompositeEgress(
    roomName,
    new EncodedFileOutput({
      fileType: EncodedFileType.MP4,
      filepath,
      output: { case: 's3', value: upload },
    }),
    { layout: 'speaker' }
  );
}

/**
 * Where an egress stands, in the words the recording tables
 * use: 'ready' once LiveKit completed it, 'failed' for the
 * failed family, 'running' while it is still going (or when
 * LiveKit has no record of it yet).
 */
async function egressOutcome(
  egressId: string,
  knownInfo?: EgressInfo
): Promise<{ outcome: 'ready' | 'failed' | 'running'; info: EgressInfo | null }> {
  let info = knownInfo;
  if (!info) {
    const listed = await egressClient().listEgress({ egressId });
    info = listed[0];
  }
  if (!info) return { outcome: 'running', info: null };
  if (info.status === EgressStatus.EGRESS_COMPLETE) {
    return { outcome: 'ready', info };
  }
  if (
    info.status === EgressStatus.EGRESS_FAILED ||
    info.status === EgressStatus.EGRESS_ABORTED ||
    info.status === EgressStatus.EGRESS_LIMIT_REACHED
  ) {
    return { outcome: 'failed', info };
  }
  return { outcome: 'running', info };
}

/** Duration from a finished egress: the file's own seconds, else the wall clock span. */
function egressDurationSeconds(info: EgressInfo): number | null {
  const fileSeconds = info.fileResults?.[0]?.duration;
  if (typeof fileSeconds === 'bigint' && fileSeconds > BigInt(0)) {
    return Number(fileSeconds);
  }
  if (
    info.endedAt > BigInt(0) &&
    info.startedAt > BigInt(0) &&
    info.endedAt > info.startedAt
  ) {
    return Math.round(Number(info.endedAt - info.startedAt) / 1e9);
  }
  return null;
}

/**
 * Settle a recording row against LiveKit's account of its
 * egress. With no egress info at hand it asks listEgress; the
 * webhook passes the event's own info. A still running egress
 * leaves the row untouched. Returns the freshest row known.
 */
export async function finalizeReplay(
  svc: SupabaseClient,
  replay: ReplayRow,
  knownInfo?: EgressInfo
): Promise<ReplayRow> {
  if (replay.status !== 'recording') return replay;
  if (!replay.egress_id) return replay;

  const { outcome, info } = await egressOutcome(replay.egress_id, knownInfo);
  if (outcome === 'ready' && info) {
    const patch = {
      status: 'ready' as const,
      duration_seconds: egressDurationSeconds(info),
      ready_at: new Date().toISOString(),
    };
    const { error } = await svc
      .from('live_replays')
      .update(patch)
      .eq('id', replay.id);
    if (error) throw error;
    return { ...replay, ...patch };
  }
  if (outcome === 'failed') {
    const { error } = await svc
      .from('live_replays')
      .update({ status: 'failed' })
      .eq('id', replay.id);
    if (error) throw error;
    return { ...replay, status: 'failed' };
  }
  return replay;
}

/**
 * Safety recordings (migration 105): public and ticketed lives
 * are recorded for safety whether or not the Companion opted
 * into replays. Fans Lounge rooms are excluded here, and
 * private shows never reach the start paths that call this.
 */
export function safetyApplies(session: SafetySession): boolean {
  if (session.access_mode === 'public') return true;
  return (session.ticket_coins ?? 0) > 0;
}

/**
 * Open the safety recording for a live that just started.
 * Quiet like the replay path: a room that does not qualify, or
 * a deployment without storage keys, logs one line and
 * returns, and the live runs exactly as before. Callers wrap
 * this in its own try/catch, apart from the replay call.
 *
 * Dedupe: when the host opted into replays, her replay egress
 * already records this room, so the safety row shares that
 * file (shared_with_replay, the replay's own storage_path in
 * the live-replays bucket) and no second egress runs. The
 * retention sweep reads that flag and never deletes a shared
 * file. Without a replay row, a second egress writes
 * safety/<sessionId>.mp4 into the live-safety bucket.
 */
export async function startSafetyRecording(
  svc: SupabaseClient,
  session: SafetySession
): Promise<void> {
  if (!safetyApplies(session)) {
    console.log('[safety] recording skipped: room is not public or ticketed');
    return;
  }
  const config = await readReplayStorageConfig(svc);
  if (!config) {
    console.log('[safety] recording skipped: storage keys not configured');
    return;
  }

  const expiresAt = new Date(Date.now() + SAFETY_RETENTION_MS).toISOString();

  const { data: replay } = await svc
    .from('live_replays')
    .select('egress_id, storage_path, status')
    .eq('session_id', session.id)
    .maybeSingle();
  const replayRow = replay as {
    egress_id: string | null;
    storage_path: string | null;
    status: 'recording' | 'ready' | 'failed';
  } | null;

  if (replayRow && replayRow.storage_path) {
    const { error } = await svc.from('live_safety_recordings').upsert(
      {
        session_id: session.id,
        host_id: session.provider_id,
        egress_id: replayRow.egress_id,
        storage_path: replayRow.storage_path,
        status: replayRow.status,
        shared_with_replay: true,
        expires_at: expiresAt,
      },
      { onConflict: 'session_id' }
    );
    if (error) throw error;
    return;
  }

  const filepath = `safety/${session.id}.mp4`;
  const info = await startRoomRecording(session, config, filepath, SAFETY_BUCKET);

  const { error } = await svc.from('live_safety_recordings').upsert(
    {
      session_id: session.id,
      host_id: session.provider_id,
      egress_id: info.egressId,
      storage_path: filepath,
      status: 'recording',
      shared_with_replay: false,
      expires_at: expiresAt,
    },
    { onConflict: 'session_id' }
  );
  if (error) throw error;
}

/**
 * Settle a safety recording row against LiveKit's account of
 * its egress, the same shape as finalizeReplay minus the
 * replay-only fields (the safety table carries no duration or
 * ready stamp). A still running egress leaves the row
 * untouched. Returns the freshest row known.
 */
export async function finalizeSafetyRecording(
  svc: SupabaseClient,
  row: SafetyRecordingRow,
  knownInfo?: EgressInfo
): Promise<SafetyRecordingRow> {
  if (row.status !== 'recording') return row;
  if (!row.egress_id) return row;

  const { outcome } = await egressOutcome(row.egress_id, knownInfo);
  if (outcome === 'ready') {
    const { error } = await svc
      .from('live_safety_recordings')
      .update({ status: 'ready' })
      .eq('id', row.id);
    if (error) throw error;
    return { ...row, status: 'ready' };
  }
  if (outcome === 'failed') {
    const { error } = await svc
      .from('live_safety_recordings')
      .update({ status: 'failed' })
      .eq('id', row.id);
    if (error) throw error;
    return { ...row, status: 'failed' };
  }
  return row;
}
