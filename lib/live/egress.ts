import {
  EgressClient,
  EgressStatus,
  EncodedFileOutput,
  EncodedFileType,
  S3Upload,
  type EgressInfo,
} from 'livekit-server-sdk';
import type { SupabaseClient } from '@supabase/supabase-js';
import { livekitHttpUrl, roomNameFor } from '@/lib/live/server';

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
 * Server-only: it carries the LiveKit API secret and the
 * storage keys. Never import from client code.
 */

export const REPLAY_BUCKET = 'live-replays';
export const REPLAY_S3_ENDPOINT =
  'https://zkvxecqvopalhpgiygbu.storage.supabase.co/storage/v1/s3';
export const REPLAY_S3_REGION = 'eu-west-1';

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
  const keyMaterial = config.secretAccessKey;
  const upload = new S3Upload({
    accessKey: config.accessKeyId,
    region: config.region,
    endpoint: config.endpoint,
    bucket: config.bucket,
    forcePathStyle: true,
  });
  upload.secret = keyMaterial;
  const info = await egressClient().startRoomCompositeEgress(
    roomNameFor(session),
    new EncodedFileOutput({
      fileType: EncodedFileType.MP4,
      filepath,
      output: { case: 's3', value: upload },
    }),
    { layout: 'speaker' }
  );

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

  let info = knownInfo;
  if (!info) {
    const listed = await egressClient().listEgress({
      egressId: replay.egress_id,
    });
    info = listed[0];
  }
  if (!info) return replay;

  if (info.status === EgressStatus.EGRESS_COMPLETE) {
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
  if (
    info.status === EgressStatus.EGRESS_FAILED ||
    info.status === EgressStatus.EGRESS_ABORTED ||
    info.status === EgressStatus.EGRESS_LIMIT_REACHED
  ) {
    const { error } = await svc
      .from('live_replays')
      .update({ status: 'failed' })
      .eq('id', replay.id);
    if (error) throw error;
    return { ...replay, status: 'failed' };
  }
  return replay;
}
