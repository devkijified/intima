import { DataPacket_Kind, RoomServiceClient } from 'livekit-server-sdk';
import { livekitHttpUrl } from '@/lib/live/server';

/**
 * Gift packet broadcast with combo coalescing (Phase 2, item
 * 2.7b), server only.
 *
 * A combo is one sender tapping the same gift again and again:
 * every tap is its own money row (send_live_gift, one transaction
 * per send, untouched by this module), but the room does not need
 * one data packet per tap. Combo packets from one sender are
 * held in a short buffer and flushed at most every 250ms, so a
 * 30 tap combo rides at most 4 packets per second; the flushed
 * packet carries the summed quantity and coin total under the
 * latest transaction id, which is exactly the burst shape the FX
 * engine already merges on (combo id, sender, gift). One-off
 * gifts (no combo id) broadcast at once, as they always have.
 *
 * The buffer is module memory, like the coalescing it replaces in
 * spirit: if an instance dies mid-window a cosmetic packet can be
 * lost, but no money row ever rides on it, and the sender's own
 * screen renders from the send response.
 */

export interface GiftPacket {
  topic: 'gift';
  id: string;
  combo: string | null;
  qty: number;
  giftId: string;
  coins: number;
  fromId: string;
  fromName: string;
  fromTier: string | null;
  fromLevel: number | null;
  anon: boolean;
  to: string;
  totals: {
    total: number;
    hostCoins: number;
    platformCoins: number;
    lifetimeCoins: number | null;
    level: number | null;
  };
  goal: unknown;
  match: { id: string; scoreA: number; scoreB: number; endsAt: string | null } | null;
}

const FLUSH_MS = 250;

interface PendingCombo {
  roomName: string;
  packet: GiftPacket;
  timer: ReturnType<typeof setTimeout> | null;
}

const pending = new Map<string, PendingCombo>();

let svc: RoomServiceClient | null = null;
function roomService(): RoomServiceClient {
  if (!svc) {
    svc = new RoomServiceClient(
      livekitHttpUrl(),
      process.env.LIVEKIT_API_KEY!,
      process.env.LIVEKIT_API_SECRET!
    );
  }
  return svc;
}

async function sendPacket(roomName: string, packet: GiftPacket): Promise<void> {
  await roomService().sendData(
    roomName,
    new TextEncoder().encode(JSON.stringify(packet)),
    DataPacket_Kind.RELIABLE,
    { topic: 'gift' }
  );
}

function flushCombo(key: string): void {
  const entry = pending.get(key);
  if (!entry) return;
  pending.delete(key);
  void sendPacket(entry.roomName, entry.packet).catch((e) => {
    console.error('[giftBroadcast] flush failed', e);
  });
}

/**
 * Broadcast one gift packet. Combo packets coalesce per (room,
 * sender, gift, combo); everything else sends immediately.
 * Resolves true when a packet was sent now, false when it was
 * folded into a pending combo flush (still a successful send:
 * the flush carries it within 250ms).
 */
export async function broadcastGiftPacket(
  roomName: string,
  packet: GiftPacket
): Promise<boolean> {
  if (!packet.combo) {
    await sendPacket(roomName, packet);
    return true;
  }
  const key = `${roomName}:${packet.fromId}:${packet.giftId}:${packet.combo}`;
  const existing = pending.get(key);
  if (existing) {
    // Fold this tap into the pending packet: quantities and coin
    // totals sum, the newest transaction id and match state win.
    existing.packet = {
      ...existing.packet,
      id: packet.id,
      qty: existing.packet.qty + packet.qty,
      coins: existing.packet.coins + packet.coins,
      totals: {
        total: existing.packet.totals.total + packet.totals.total,
        hostCoins: existing.packet.totals.hostCoins + packet.totals.hostCoins,
        platformCoins:
          existing.packet.totals.platformCoins + packet.totals.platformCoins,
        lifetimeCoins: packet.totals.lifetimeCoins,
        level: packet.totals.level,
      },
      goal: packet.goal,
      match: packet.match,
    };
    return false;
  }
  const entry: PendingCombo = { roomName, packet, timer: null };
  entry.timer = setTimeout(() => flushCombo(key), FLUSH_MS);
  pending.set(key, entry);
  return false;
}
