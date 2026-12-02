import {
  DataPacket_Kind,
  RoomServiceClient,
  type ParticipantInfo,
  type ParticipantPermission,
} from 'livekit-server-sdk';

/**
 * Server-side LiveKit room control: the one place API routes and
 * the webhook publish data into rooms, remove participants, and
 * delete rooms. Server-sent data packets arrive at clients with
 * no participant attached, which is how the room page knows a
 * packet is authoritative (chat, gifts, likes, system notices).
 *
 * Never import this from client code: it carries the LiveKit API
 * secret. Same rule as lib/supabase/service.ts.
 */

let client: RoomServiceClient | null = null;

/** LIVEKIT_URL is a wss URL for clients; the room service wants https. */
export function livekitHttpUrl(): string {
  const lkUrl = process.env.LIVEKIT_URL ?? '';
  return lkUrl.replace(/^wss:\/\//, 'https://').replace(/^ws:\/\//, 'http://');
}

export function roomService(): RoomServiceClient {
  if (!client) {
    client = new RoomServiceClient(
      livekitHttpUrl(),
      process.env.LIVEKIT_API_KEY!,
      process.env.LIVEKIT_API_SECRET!
    );
  }
  return client;
}

/** The room name a session answers to (same rule as the token route). */
export function roomNameFor(session: {
  id: string;
  livekit_room?: string | null;
}): string {
  return session.livekit_room || `intima-live-${session.id}`;
}

/**
 * Publish one JSON payload to everyone in the room on a topic.
 * Reliable by default; pass { lossy: true } for high-rate,
 * drop-tolerant traffic like like counts.
 */
export async function publishToRoom(
  roomName: string,
  topic: string,
  payload: Record<string, unknown>,
  opts?: { lossy?: boolean }
): Promise<void> {
  const data = new TextEncoder().encode(JSON.stringify(payload));
  await roomService().sendData(
    roomName,
    data,
    opts?.lossy ? DataPacket_Kind.LOSSY : DataPacket_Kind.RELIABLE,
    { topic }
  );
}

/** Remove one participant from the room (kick, ban). */
export async function removeFromRoom(
  roomName: string,
  identity: string
): Promise<void> {
  await roomService().removeParticipant(roomName, identity);
}

/** Delete the room itself, disconnecting everyone still inside. */
export async function deleteRoom(roomName: string): Promise<void> {
  await roomService().deleteRoom(roomName);
}

/**
 * Replace a connected participant's permissions in place (Phase 3
 * guests). This is how a guest starts and stops publishing on the
 * connection she is already watching through: no token re-mint, no
 * reconnect. LiveKit applies permission updates atomically, so
 * callers pass the FULL desired permission set every time.
 */
export async function updateParticipantPermission(
  roomName: string,
  identity: string,
  permission: Partial<ParticipantPermission>
): Promise<void> {
  await roomService().updateParticipant(roomName, identity, { permission });
}

/** Everyone currently connected to the room, with their tracks. */
export async function listRoomParticipants(
  roomName: string
): Promise<ParticipantInfo[]> {
  return roomService().listParticipants(roomName);
}

/** Mute or unmute one already-published track (a guest's microphone). */
export async function muteParticipantTrack(
  roomName: string,
  identity: string,
  trackSid: string,
  muted: boolean
): Promise<void> {
  await roomService().mutePublishedTrack(roomName, identity, trackSid, muted);
}
