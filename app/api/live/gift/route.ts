import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createClient as createServiceClient } from '@supabase/supabase-js';
import { LIVE_COPY } from '@/lib/live/copy';
import { serviceDb } from '@/lib/supabase/service';
import { ANON_PATRON_NAME, stampHeartMeMission } from '@/lib/live/access';
import { touchAffinityAfterGift } from '@/lib/live/affinity';
import { broadcastGiftPacket } from '@/lib/live/giftBroadcast';

/** The gift id of the 1 coin fan gift (gift_catalog, migration 093). */
const HEART_ME_GIFT_ID = 'heart-me';

/**
 * POST /api/live/gift
 * Sends a gift during a live stream. Body:
 * { sessionId, giftId, qty?, recipientId?, idempotencyKey, anonymous? }.
 *
 * The money moves inside public.send_live_gift (migration 093):
 * one Postgres transaction debits the sender, writes the
 * gift_transactions row, credits the recipient, and updates
 * gifter stats, goals, and fan points. This route authenticates,
 * calls the function with the USER client (so auth.uid() inside
 * the function is the sender, never a body field), maps its error
 * codes to friendly sentences, then broadcasts the gift packet to
 * the room over the LiveKit data channel, topic 'gift'. The
 * broadcast is best effort: the money has already moved, so a
 * failed packet never fails the request.
 */

interface GiftResult {
  transaction_id: string;
  gift_id: string;
  qty: number;
  total_coins: number;
  platform_coins: number;
  host_coins: number;
  recipient_id: string;
  combo_id: string | null;
  anonymous: boolean;
  sender_balance: number | null;
  gifter_lifetime_coins: number | null;
  gifter_level: number | null;
  gifter_tier: string | null;
  fan_points: number | null;
  fan_level: number | null;
  goal?: unknown;
  match?: { id: string; scoreA: number; scoreB: number; endsAt: string | null } | null;
  idempotent_replay?: boolean;
}

function mapGiftError(message: string): { status: number; error: string } {
  if (message.includes('insufficient_balance')) {
    return { status: 402, error: LIVE_COPY.notEnoughCoins };
  }
  if (message.includes('banned')) {
    return { status: 403, error: LIVE_COPY.banned };
  }
  if (message.includes('safety_hold')) {
    return { status: 403, error: LIVE_COPY.safetyHold };
  }
  if (message.includes('session_not_live')) {
    return { status: 404, error: 'Stream is not live' };
  }
  if (message.includes('gift_unavailable')) {
    return { status: 404, error: 'Gift not found' };
  }
  if (message.includes('no_access')) {
    return { status: 403, error: 'You do not have access to this live.' };
  }
  if (message.includes('cannot_gift_self')) {
    return { status: 400, error: 'You cannot send a gift to yourself.' };
  }
  if (message.includes('bad_recipient')) {
    return { status: 400, error: 'That Companion is not presenting in this live.' };
  }
  if (message.includes('bad_qty')) {
    return { status: 400, error: 'Quantity must be between 1 and 99.' };
  }
  if (message.includes('not_signed_in')) {
    return { status: 401, error: 'Sign in required' };
  }
  return { status: 500, error: 'Gift failed' };
}

export async function POST(req: NextRequest) {
  try {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }

    const body = await req.json().catch(() => ({}));
    const sessionId = body.sessionId as string | undefined;
    const giftId = body.giftId as string | undefined;
    if (!sessionId || !giftId) {
      return NextResponse.json({ error: 'sessionId and giftId required' }, { status: 400 });
    }
    const qtyRaw = Number(body.qty ?? 1);
    const qty = Number.isFinite(qtyRaw) ? Math.floor(qtyRaw) : NaN;
    if (!Number.isInteger(qty) || qty < 1 || qty > 99) {
      return NextResponse.json({ error: 'Quantity must be between 1 and 99.' }, { status: 400 });
    }
    const recipientId =
      typeof body.recipientId === 'string' && body.recipientId ? body.recipientId : null;
    // One key per tap from the client; a server fallback keeps
    // older clients safe (their retries just are not deduplicated).
    const idempotencyKey =
      typeof body.idempotencyKey === 'string' && body.idempotencyKey
        ? body.idempotencyKey
        : crypto.randomUUID();

    // Anonymous: the body's choice wins; when the client does not
    // send one, the sender's saved gift_anonymous preference is
    // the default.
    let anonymous: boolean;
    if (typeof body.anonymous === 'boolean') {
      anonymous = body.anonymous;
    } else {
      const { data: prof } = await supabase
        .from('profiles')
        .select('gift_anonymous')
        .eq('id', user.id)
        .maybeSingle();
      anonymous = (prof as { gift_anonymous?: boolean } | null)?.gift_anonymous ?? false;
    }

    const { data: rpcData, error: rpcErr } = await supabase.rpc('send_live_gift', {
      p_session: sessionId,
      p_gift: giftId,
      p_qty: qty,
      p_recipient: recipientId,
      p_key: idempotencyKey,
      p_anonymous: anonymous,
    });
    if (rpcErr) {
      const mapped = mapGiftError(String(rpcErr.message ?? ''));
      if (mapped.status === 500) console.error('[live/gift]', rpcErr);
      return NextResponse.json({ error: mapped.error }, { status: mapped.status });
    }
    const result = rpcData as unknown as GiftResult;

    const service = createServiceClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );

    // Display data for the packet and the response: resolved on
    // the server, never trusted from the request body.
    const [{ data: gift }, { data: sender }, { data: session }] = await Promise.all([
      service
        .from('gift_catalog')
        .select('id, name, emoji, tier')
        .eq('id', giftId)
        .maybeSingle(),
      service
        .from('profiles')
        .select('display_name')
        .eq('id', user.id)
        .maybeSingle(),
      service
        .from('live_sessions')
        .select('livekit_room, provider_id')
        .eq('id', sessionId)
        .maybeSingle(),
    ]);
    const senderName =
      (sender as { display_name?: string } | null)?.display_name ?? 'Someone';
    // Anonymous patron: the identity is masked in the packet
    // itself, so every surface the packet drives (FX, floating
    // gift lines) shows "A Patron" and never the real name. The
    // sender id stays: it is the LiveKit identity every client
    // already sees, and the sender's own screen uses it to mark
    // the gift as theirs.
    const packetName = result.anonymous ? ANON_PATRON_NAME : senderName;

    // A Heart Me joins the sender to the host's fan team: stamp
    // today's mission on the fan row. Best effort only, the gift
    // has already landed and must never fail on the stamp.
    if (giftId === HEART_ME_GIFT_ID) {
      const hostId =
        (session as { provider_id?: string } | null)?.provider_id ?? null;
      if (hostId) {
        try {
          await stampHeartMeMission(serviceDb(), hostId, user.id);
        } catch (e) {
          console.error('[live/gift] heart-me stamp failed', e);
        }
      }
    }

    // Ranking signal (Phase 2, item 2.2): a gift refreshes the
    // sender's affinity with this host. Best effort only, the
    // gift has already landed and must never fail on it.
    const hostIdForAffinity =
      (session as { provider_id?: string } | null)?.provider_id ?? null;
    if (hostIdForAffinity) {
      try {
        await touchAffinityAfterGift(serviceDb(), user.id, hostIdForAffinity);
      } catch (e) {
        console.error('[live/gift] affinity touch failed', e);
      }
    }

    // Broadcast the gift to the room. Server-sent data packets
    // arrive with no participant, which is how clients know the
    // packet is authoritative. Combo packets coalesce in
    // lib/live/giftBroadcast (at most 4 packets per second for a
    // combo); the money rows stay one per send either way.
    let broadcast = false;
    try {
      const roomName =
        (session as { livekit_room?: string | null } | null)?.livekit_room ||
        `intima-live-${sessionId}`;
      const packet = {
        topic: 'gift' as const,
        id: result.transaction_id,
        combo: result.combo_id,
        qty: result.qty,
        giftId,
        coins: result.total_coins,
        fromId: user.id,
        fromName: packetName,
        fromTier: result.gifter_tier,
        fromLevel: result.gifter_level,
        anon: result.anonymous,
        to: result.recipient_id,
        totals: {
          total: result.total_coins,
          hostCoins: result.host_coins,
          platformCoins: result.platform_coins,
          lifetimeCoins: result.gifter_lifetime_coins,
          level: result.gifter_level,
        },
        goal: result.goal ?? null,
        // Match scores ride the gift packet too (migration 097
        // returns them from the money function), so the match
        // bar moves with the gift that scored, no polling.
        match: result.match ?? null,
      };
      broadcast = await broadcastGiftPacket(roomName, packet);
      // A combo packet folded into a pending flush still counts
      // as broadcast: the flush carries it within 250ms.
      if (!broadcast && result.combo_id) broadcast = true;
    } catch (e) {
      console.error('[live/gift] broadcast failed', e);
    }

    return NextResponse.json({
      success: true,
      transactionId: result.transaction_id,
      gift: gift
        ? { id: gift.id, name: gift.name, emoji: gift.emoji, tier: gift.tier }
        : { id: giftId, name: giftId, emoji: '', tier: 'basic' },
      qty: result.qty,
      totalCoins: result.total_coins,
      senderName,
      newBalance: result.sender_balance ?? null,
      broadcast,
    });
  } catch (e) {
    console.error('[live/gift]', e);
    return NextResponse.json({ error: 'Gift failed' }, { status: 500 });
  }
}
