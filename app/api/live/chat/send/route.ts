import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { serviceDb } from '@/lib/supabase/service';
import { scanForLeaksV2 } from '@/lib/moderation/contactCheck';
import { LIVE_COPY } from '@/lib/live/copy';
import {
  awardFanPoints,
  isBannedFromLive,
  resolveLiveAccess,
  resolveSenderDisplay,
} from '@/lib/live/access';
import { publishToRoom, roomNameFor } from '@/lib/live/server';
import {
  EMOTE_UNLOCK_LEVEL,
  emoteTokensIn,
  getApprovedEmotes,
} from '@/lib/live/emotes';

/**
 * POST /api/live/chat/send
 * The server-authoritative chat path. Body: { sessionId, body }.
 *
 * Chat used to ride client-to-client LiveKit data packets behind a
 * gate check (the old /api/live/chat/check). Now the server is the
 * only author: this route validates the sender, the room, and the
 * message, writes live_chat_log, and publishes the chat packet
 * itself through the room service. Viewer tokens no longer carry
 * data publish permission, so a client cannot speak in the room
 * except through here. The packet's name, avatar, tier, and fan
 * badge are resolved from the database, never trusted from the
 * request.
 *
 * Checks, in order: session live, ban, room access, mute or block,
 * chat_mode, leak scan (contact leaks and solicitation), host
 * blocked words, hard rate cap, slow mode. On a pass the message
 * is recorded, broadcast, and returned so the sender's own client
 * can render it at once.
 */
export async function POST(req: NextRequest) {
  try {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }

    const reqBody = await req.json().catch(() => ({}));
    const sessionId = reqBody.sessionId as string | undefined;
    const text = typeof reqBody.body === 'string' ? reqBody.body.trim() : '';
    if (!sessionId || !text) {
      return NextResponse.json(
        { error: 'sessionId and body required' },
        { status: 400 }
      );
    }
    if (text.length > 200) {
      return NextResponse.json({ error: 'Message is too long' }, { status: 400 });
    }

    const service = serviceDb();

    const { data: session } = await service
      .from('live_sessions')
      .select(
        'id, provider_id, status, is_public, price_ngn, ticket_coins, fans_free, access_mode, chat_mode, slow_mode_seconds, blocked_words, livekit_room'
      )
      .eq('id', sessionId)
      .single();
    if (!session) {
      return NextResponse.json({ error: 'Stream not found' }, { status: 404 });
    }
    if (session.status !== 'live') {
      return NextResponse.json({ error: 'Stream is not live' }, { status: 400 });
    }

    // Ban: a host ban bars chat just as it bars joining.
    if (await isBannedFromLive(service, session.provider_id, user.id, sessionId)) {
      return NextResponse.json({ error: LIVE_COPY.banned }, { status: 403 });
    }

    // Room access, mirroring the token route.
    const access = await resolveLiveAccess(service, session, user.id);
    if (!access.allowed) {
      return NextResponse.json(
        { error: 'You do not have access to this live.' },
        { status: 403 }
      );
    }

    // Mute or block rows in stream_moderation.
    const { data: mod } = await service
      .from('stream_moderation')
      .select('action')
      .eq('session_id', sessionId)
      .eq('user_id', user.id)
      .maybeSingle();
    if (mod?.action === 'block') {
      return NextResponse.json(
        { error: 'You are blocked from this stream' },
        { status: 403 }
      );
    }
    if (mod?.action === 'mute') {
      return NextResponse.json({ error: LIVE_COPY.muted }, { status: 403 });
    }

    // Chat mode set by the host. 'followers' is read as the
    // audiences a host can actually have here: her followers,
    // fan club subscribers and ticket holders (the meetups
    // rebuild retired the old connection tie from live).
    const chatMode = (session.chat_mode as string | null) ?? 'all';
    const staff = access.isHost || access.isCohost || access.isModerator;
    if (chatMode === 'off' && !staff) {
      return NextResponse.json(
        { error: 'Chat is turned off for this live.' },
        { status: 403 }
      );
    }
    if (chatMode === 'fans' && !staff && !access.isSubscriber) {
      return NextResponse.json(
        { error: 'Only fan club members can chat in this live.' },
        { status: 403 }
      );
    }
    if (
      chatMode === 'followers' &&
      !staff &&
      !access.isSubscriber &&
      !access.isFollower &&
      !access.hasTicket
    ) {
      return NextResponse.json(
        { error: 'Only followers and fan club members can chat in this live.' },
        { status: 403 }
      );
    }

    // Leak scan: contact leak and solicitation scan (V2). There is no
    // live_flags table, so a solicitation hit is simply blocked,
    // with the same sentence the old gate returned.
    const scan = scanForLeaksV2(text);
    if (scan.leaks.length > 0) {
      return NextResponse.json({ error: LIVE_COPY.contactBlocked }, { status: 400 });
    }
    if (scan.solicitation) {
      return NextResponse.json(
        { error: LIVE_COPY.solicitationBlocked },
        { status: 400 }
      );
    }

    // Host blocked words for this stream.
    const words: string[] = Array.isArray(session.blocked_words)
      ? session.blocked_words
      : [];
    if (words.length > 0) {
      const lower = text.toLowerCase();
      const hit = words.some(
        (w) => typeof w === 'string' && w.trim() !== '' && lower.includes(w.toLowerCase())
      );
      if (hit) {
        return NextResponse.json(
          { error: 'That message contains a blocked word for this stream.' },
          { status: 400 }
        );
      }
    }

    // Club emotes (Phase 3, item 3.3): a :name: token that names
    // an approved emote of this club is a member perk from club
    // level 3. Host, cohost, and moderators may always use them;
    // anyone else needs an effective subscription and the level.
    // Tokens that name no approved emote stay plain text.
    {
      const emotes = await getApprovedEmotes(service, session.provider_id);
      if (emotes.length > 0 && emoteTokensIn(text, emotes).length > 0) {
        const staff =
          access.isHost || access.isCohost || access.isModerator;
        if (!staff) {
          let allowed = false;
          if (access.isSubscriber) {
            const { data: fanRow } = await service
              .from('fan_points')
              .select('level')
              .eq('host_id', session.provider_id)
              .eq('user_id', user.id)
              .maybeSingle();
            allowed =
              ((fanRow?.level as number | undefined) ?? 1) >=
              EMOTE_UNLOCK_LEVEL;
          }
          if (!allowed) {
            return NextResponse.json(
              { error: LIVE_COPY.emoteLockedSend },
              { status: 403 }
            );
          }
        }
      }
    }

    // Hard rate cap: at most 8 accepted messages per 10 seconds,
    // counted on live_chat_log (only accepted sends are recorded).
    const { count: recentCount } = await service
      .from('live_chat_log')
      .select('id', { count: 'exact', head: true })
      .eq('session_id', sessionId)
      .eq('sender_id', user.id)
      .gte('created_at', new Date(Date.now() - 10_000).toISOString());
    if ((recentCount ?? 0) >= 8) {
      return NextResponse.json(
        { error: 'You are sending messages too fast. Please slow down.' },
        { status: 429 }
      );
    }

    // Slow mode. Host and appointed moderators are exempt, as the
    // old gate had it.
    const slow = Number(session.slow_mode_seconds ?? 0);
    if (slow > 0 && !access.isHost && !access.isModerator) {
      const { data: last } = await service
        .from('live_chat_log')
        .select('created_at')
        .eq('session_id', sessionId)
        .eq('sender_id', user.id)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (last?.created_at) {
        const elapsed = (Date.now() - new Date(last.created_at).getTime()) / 1000;
        if (elapsed < slow) {
          const retry = Math.ceil(slow - elapsed);
          return NextResponse.json(
            { error: LIVE_COPY.slowMode(retry), retryAfterSeconds: retry },
            { status: 429 }
          );
        }
      }
    }

    // Display identity resolved on the server, before the
    // insert now (Phase 2, item 2.7c): the room cap below needs
    // the gifter tier and fan level to decide priority. tier is
    // the VIP tier number from gifter_stats; level is the fan
    // level with this host, which is what the room renders as
    // the FAN chip; fan is the fan club badge.
    const display = await resolveSenderDisplay(
      service,
      session.provider_id,
      user.id
    );

    // Per-room outbound cap (Phase 2, item 2.7c): a room carries
    // at most 20 chat lines per second. Host, cohost, moderator,
    // gifter and fan lines always pass; ordinary lines above the
    // cap are sampled, accepted with probability 20 / count, so a
    // busy room stays readable instead of flooding every screen.
    const { count: roomLineCount } = await service
      .from('live_chat_log')
      .select('id', { count: 'exact', head: true })
      .eq('session_id', sessionId)
      .gte('created_at', new Date(Date.now() - 1000).toISOString());
    const linesLastSecond = roomLineCount ?? 0;
    if (linesLastSecond >= 20) {
      const priority =
        access.isHost ||
        access.isCohost ||
        access.isModerator ||
        access.isSubscriber ||
        !!display.tier ||
        display.fan != null;
      if (!priority && Math.random() >= 20 / linesLastSecond) {
        return NextResponse.json(
          { error: LIVE_COPY.chatBusy },
          { status: 429 }
        );
      }
    }

    // Accepted: record the send. The message id is minted here so
    // the log row, the broadcast packet, and server-recorded
    // deletions all carry the same id.
    const messageId = crypto.randomUUID();
    const { error: logErr } = await service.from('live_chat_log').insert({
      session_id: sessionId,
      sender_id: user.id,
      message_id: messageId,
      body: text,
    });
    if (logErr) throw logErr;

    const packet = {
      topic: 'chat',
      id: messageId,
      uid: user.id,
      name: display.name,
      avatar: display.avatar,
      tier: display.tier,
      level: display.fanLevel,
      fan: display.fan,
      // Appointed moderator of this host (live_moderators): the
      // room renders the MOD badge from this flag. The host's own
      // messages derive their badge from the sender id instead.
      mod: access.isModerator,
      body: text,
      ts: Date.now(),
    };

    // Broadcast. A failed packet never un-sends a recorded
    // message: late joiners still see it in history.
    try {
      await publishToRoom(roomNameFor(session), 'chat', packet);
    } catch (e) {
      console.error('[live/chat/send] broadcast failed', e);
    }

    // One fan point per comment for everyone but the host, capped
    // at 20 points a day. Best effort: points never fail a send.
    if (!access.isHost) {
      try {
        await awardFanPoints(service, session.provider_id, user.id, 'comments', 1);
      } catch (e) {
        console.error('[live/chat/send] fan point failed', e);
      }
    }

    return NextResponse.json({ success: true, message: packet });
  } catch (e) {
    console.error('[live/chat/send]', e);
    return NextResponse.json({ error: 'Message could not be sent' }, { status: 500 });
  }
}
