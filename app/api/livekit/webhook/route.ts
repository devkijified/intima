import { NextRequest, NextResponse } from 'next/server';
import { WebhookReceiver } from 'livekit-server-sdk';
import { serviceDb } from '@/lib/supabase/service';
import { awardWatchPoints } from '@/lib/live/access';
import {
  finalizeReplay,
  finalizeSafetyRecording,
  type ReplayRow,
  type SafetyRecordingRow,
} from '@/lib/live/egress';

type ServiceClient = ReturnType<typeof serviceDb>;

/**
 * POST /api/livekit/webhook
 * LiveKit's own account of who is in each room, kept in the
 * database: live_viewers rows per join, viewer_count and
 * peak_viewers on the session, host presence stamps for the away
 * flow, and watch-time fan points when a viewer leaves.
 *
 * The route is public by necessity (LiveKit servers call it, no
 * session cookie), so it authenticates by signature instead:
 * WebhookReceiver verifies the Authorization token against the
 * raw body with the API secret, and anything that fails is a 401.
 * The middleware bypasses this path for the same reason.
 *
 * Identities ending in '#preview' are pre-join shop-window
 * viewers: they never count, never earn, and never stamp.
 */

interface WebhookSession {
  id: string;
  provider_id: string;
  status: string;
  livekit_room: string | null;
  peak_viewers: number | null;
}

async function resolveSession(
  service: ServiceClient,
  roomName: string
): Promise<WebhookSession | null> {
  const cols = 'id, provider_id, status, livekit_room, peak_viewers';
  const { data } = await service
    .from('live_sessions')
    .select(cols)
    .eq('livekit_room', roomName)
    .maybeSingle();
  if (data) return data as WebhookSession;
  // Fallback room name shape: intima-live-<session uuid>.
  const match = /^intima-live-([0-9a-fA-F-]{36})$/.exec(roomName);
  if (match) {
    const { data: byId } = await service
      .from('live_sessions')
      .select(cols)
      .eq('id', match[1])
      .maybeSingle();
    if (byId) return byId as WebhookSession;
  }
  return null;
}

/** viewer_count is the count of open live_viewers rows; peak only grows. */
async function syncViewerCount(
  service: ServiceClient,
  session: WebhookSession
): Promise<void> {
  const { count } = await service
    .from('live_viewers')
    .select('id', { count: 'exact', head: true })
    .eq('session_id', session.id)
    .is('left_at', null);
  const viewerCount = count ?? 0;
  await service
    .from('live_sessions')
    .update({
      viewer_count: viewerCount,
      peak_viewers: Math.max(session.peak_viewers ?? 0, viewerCount),
      // The count is fresh from room truth as of now (Phase 2,
      // item 2.1): the reminders sweep only re-syncs a live
      // session whose stamp has gone stale.
      count_synced_at: new Date().toISOString(),
    })
    .eq('id', session.id);
}

export async function POST(req: NextRequest) {
  const body = await req.text();
  const receiver = new WebhookReceiver(
    process.env.LIVEKIT_API_KEY!,
    process.env.LIVEKIT_API_SECRET!
  );

  let event;
  try {
    event = await receiver.receive(body, req.headers.get('Authorization') ?? '');
  } catch (e) {
    console.error('[livekit/webhook] signature check failed', e);
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 });
  }

  try {
    // Replay finalization (wave 3): an egress_ended event names
    // its egress, not a participant, so it is settled here
    // before the room flow. This is a bonus path only: the
    // replay route also finalizes lazily, so nothing depends on
    // this event arriving.
    if (event.event === 'egress_ended' && event.egressInfo?.egressId) {
      const service = serviceDb();
      const { data: replay } = await service
        .from('live_replays')
        .select(
          'id, session_id, host_id, egress_id, storage_path, status, duration_seconds, mode, coins, created_at, ready_at'
        )
        .eq('egress_id', event.egressInfo.egressId)
        .maybeSingle();
      if (replay) {
        await finalizeReplay(
          service,
          replay as unknown as ReplayRow,
          event.egressInfo
        );
      }
      // Safety recordings (migration 105) settle on the same
      // event: a safety row either names this egress itself or
      // shares the replay's egress and file, so both tables are
      // checked before the event is acknowledged.
      const { data: safety } = await service
        .from('live_safety_recordings')
        .select(
          'id, session_id, host_id, egress_id, storage_path, status, shared_with_replay, created_at, expires_at'
        )
        .eq('egress_id', event.egressInfo.egressId)
        .maybeSingle();
      if (safety) {
        await finalizeSafetyRecording(
          service,
          safety as unknown as SafetyRecordingRow,
          event.egressInfo
        );
      }
      return NextResponse.json({ ok: true });
    }

    const roomName = event.room?.name ?? '';
    const identity = event.participant?.identity ?? '';
    if (!roomName) return NextResponse.json({ ok: true });
    if (identity.endsWith('#preview')) return NextResponse.json({ ok: true });

    const service = serviceDb();
    const session = await resolveSession(service, roomName);
    if (!session) return NextResponse.json({ ok: true });

    const now = new Date();
    const nowIso = now.toISOString();

    if (event.event === 'participant_joined' && identity) {
      // One open row per viewer per session: a rejoin after a
      // drop reuses the open row instead of stacking a new one.
      const { data: open } = await service
        .from('live_viewers')
        .select('id')
        .eq('session_id', session.id)
        .eq('user_id', identity)
        .is('left_at', null)
        .limit(1);
      if (!open || open.length === 0) {
        await service.from('live_viewers').insert({
          session_id: session.id,
          user_id: identity,
          joined_at: nowIso,
        });
      }
      if (identity === session.provider_id) {
        // The host is in the room: presence stamp fresh, and any
        // away countdown stamp is cleared at the source.
        await service
          .from('live_sessions')
          .update({ host_last_seen: nowIso, away_since: null })
          .eq('id', session.id);
      }
      await syncViewerCount(service, session);
    } else if (event.event === 'participant_left' && identity) {
      const { data: openRows } = await service
        .from('live_viewers')
        .select('id, joined_at')
        .eq('session_id', session.id)
        .eq('user_id', identity)
        .is('left_at', null)
        .order('joined_at', { ascending: false })
        .limit(1);
      const openRow = openRows?.[0] as { id: string; joined_at: string } | undefined;
      let watchSeconds = 0;
      if (openRow) {
        watchSeconds = Math.max(
          0,
          Math.floor((now.getTime() - new Date(openRow.joined_at).getTime()) / 1000)
        );
        await service
          .from('live_viewers')
          .update({ left_at: nowIso, watch_seconds: watchSeconds })
          .eq('id', openRow.id);
      }
      if (identity === session.provider_id) {
        // Server truth for the away countdown: the host was here
        // until now, and is away from now until she rejoins.
        await service
          .from('live_sessions')
          .update({ host_last_seen: nowIso, away_since: nowIso })
          .eq('id', session.id);
      } else {
        // Watch fan points (Phase 3, item 3.5): minutes actually
        // watched, from this viewer's own joined and left stamps
        // on their live_viewers row, never from the count sync.
        // The rate and the daily cap come from platform_settings
        // inside awardWatchPoints.
        try {
          await awardWatchPoints(
            service,
            session.provider_id,
            identity,
            watchSeconds
          );
        } catch (e) {
          console.error('[livekit/webhook] watch points failed', e);
        }
      }
      await syncViewerCount(service, session);
    } else if (event.event === 'room_finished') {
      if (session.status === 'live') {
        await service
          .from('live_sessions')
          .update({
            status: 'ended',
            ended_at: nowIso,
            ended_reason: 'room_finished',
          })
          .eq('id', session.id);
      }
      // Close any viewer rows still open (their participant_left
      // may never arrive once the room is gone). Their watch time
      // earns fan points on the same joined-to-left basis as a
      // normal leave (item 3.5); the host's own row never earns.
      const { data: openRows } = await service
        .from('live_viewers')
        .select('id, user_id, joined_at')
        .eq('session_id', session.id)
        .is('left_at', null);
      for (const row of (openRows ?? []) as {
        id: string;
        user_id: string;
        joined_at: string;
      }[]) {
        const watchSeconds = Math.max(
          0,
          Math.floor((now.getTime() - new Date(row.joined_at).getTime()) / 1000)
        );
        await service
          .from('live_viewers')
          .update({ left_at: nowIso, watch_seconds: watchSeconds })
          .eq('id', row.id);
        if (row.user_id !== session.provider_id) {
          try {
            await awardWatchPoints(
              service,
              session.provider_id,
              row.user_id,
              watchSeconds
            );
          } catch (e) {
            console.error('[livekit/webhook] watch points on room close failed', e);
          }
        }
      }
      await service
        .from('live_sessions')
        .update({ viewer_count: 0, count_synced_at: nowIso })
        .eq('id', session.id);
    }
    // Every other event: acknowledged, no writes.

    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error('[livekit/webhook]', e);
    // A 200 even on a processing error: the signature was valid,
    // and a 5xx would make LiveKit retry a poison event forever.
    return NextResponse.json({ ok: true });
  }
}
