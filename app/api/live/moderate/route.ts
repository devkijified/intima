import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createClient as createServiceClient } from '@supabase/supabase-js';
import { scanForLeaksV2 } from '@/lib/moderation/contactCheck';
import { LIVE_COPY } from '@/lib/live/copy';
import { publishToRoom, removeFromRoom, roomNameFor } from '@/lib/live/server';
import {
  normalizeModPerms,
  parseModPerms,
  ALL_MOD_PERMS,
  type ModPerm,
} from '@/lib/live/modPerms';
import { resolveSenderDisplay } from '@/lib/live/access';

/**
 * POST /api/live/moderate
 * Moderation and stream settings for a live session.
 * Body: { sessionId, action, targetUserId?, targetUsername?, messageId?,
 *         pinnedText?, slowModeSeconds?, blockedWords?, chatMode?, perms? }.
 *
 * Authorization: the host (live_sessions.provider_id) can do
 * everything. Appointed moderators (live_moderators, one row per
 * host and moderator, migration 095) hold six permissions, and
 * each action they may call needs its own: mute_viewer needs
 * 'mute', delete_message needs 'delete', kick needs 'kick',
 * ban_session needs 'ban_session', set_pin needs 'pin'. A
 * moderator missing the permission gets a 403 with a plain
 * sentence. Host-only actions: appoint_mod, remove_mod,
 * set_mod_perms, set_slow, set_blocked_words, set_chat_mode,
 * ban_all, unban. The 'guests' permission is enforced by the
 * guest actions (Phase 3 wave 2) through hasModPerm in
 * lib/live/access.ts.
 *
 * Deleting a message: chat travels as server-published LiveKit
 * data packets, so no server can pull a packet back. Deletion
 * writes a row to live_chat_deletions and every client subscribed
 * via Realtime hides that message id; the live_chat_log row is
 * flagged deleted so history never serves it again, and a 'system'
 * delete packet goes out for clients listening on the data channel.
 *
 * Kick and bans write live_bans rows (the same table the token
 * route and chat route enforce) and remove the participant from
 * the room through the room service, so a ban takes effect at
 * once instead of at the next join.
 */
const HOST_ONLY = new Set([
  'appoint_mod',
  'remove_mod',
  'set_mod_perms',
  'set_slow',
  'set_blocked_words',
  'set_chat_mode',
  'ban_all',
  'unban',
]);
const MOD_ALLOWED = new Set([
  'mute_viewer',
  'delete_message',
  'kick',
  'ban_session',
  'set_pin',
  'pin_message',
  'unpin_message',
]);
/** The permission a moderator caller needs for each action. */
const ACTION_PERMS: Record<string, ModPerm> = {
  mute_viewer: 'mute',
  delete_message: 'delete',
  kick: 'kick',
  ban_session: 'ban_session',
  set_pin: 'pin',
  // Pinning a viewer's comment rides the same pin permission as
  // the host's own pinned note (Phase 2, item 2.3).
  pin_message: 'pin',
  unpin_message: 'pin',
};

export async function POST(req: NextRequest) {
  try {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }

    const body = await req.json();
    const { sessionId, action } = body as { sessionId?: string; action?: string };
    if (!sessionId || !action) {
      return NextResponse.json({ error: 'sessionId and action required' }, { status: 400 });
    }
    if (!HOST_ONLY.has(action) && !MOD_ALLOWED.has(action)) {
      return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
    }

    const service = createServiceClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );

    const { data: session } = await service
      .from('live_sessions')
      .select('id, provider_id, livekit_room')
      .eq('id', sessionId)
      .single();
    if (!session) {
      return NextResponse.json({ error: 'Stream not found' }, { status: 404 });
    }
    const roomName = roomNameFor(session);

    const isHost = session.provider_id === user.id;
    let isMod = false;
    let modPerms = ALL_MOD_PERMS;
    if (!isHost) {
      const { data: modRow } = await service
        .from('live_moderators')
        .select('id, perms')
        .eq('host_id', session.provider_id)
        .eq('user_id', user.id)
        .maybeSingle();
      isMod = !!modRow;
      if (modRow) {
        modPerms = normalizeModPerms(
          (modRow as { perms?: unknown }).perms
        );
      }
    }
    if (!isHost && !isMod) {
      return NextResponse.json({ error: 'Not allowed in this stream' }, { status: 403 });
    }
    if (HOST_ONLY.has(action) && !isHost) {
      return NextResponse.json({ error: 'Only the host can do that' }, { status: 403 });
    }
    if (!isHost) {
      const needed = ACTION_PERMS[action];
      if (needed && !modPerms[needed]) {
        return NextResponse.json(
          { error: 'You do not have permission to do that in this room.' },
          { status: 403 }
        );
      }
    }

    // Resolve a target user from an id or a profiles username.
    const resolveTarget = async (): Promise<string | null> => {
      if (typeof body.targetUserId === 'string' && body.targetUserId) {
        return body.targetUserId;
      }
      if (typeof body.targetUsername === 'string' && body.targetUsername.trim()) {
        const { data: prof } = await service
          .from('profiles')
          .select('id')
          .eq('username', body.targetUsername.trim().toLowerCase())
          .maybeSingle();
        return prof?.id ?? null;
      }
      return null;
    };

    if (action === 'delete_message') {
      if (!body.messageId) {
        return NextResponse.json({ error: 'messageId required' }, { status: 400 });
      }
      const messageId = String(body.messageId);
      const { error } = await service.from('live_chat_deletions').upsert(
        { session_id: sessionId, message_id: messageId, created_by: user.id },
        { onConflict: 'session_id,message_id' }
      );
      if (error) throw error;
      // Flag the recorded message so chat history never serves it
      // again, and tell the room on the data channel too.
      await service
        .from('live_chat_log')
        .update({ deleted: true })
        .eq('session_id', sessionId)
        .eq('message_id', messageId);
      try {
        await publishToRoom(roomName, 'system', {
          topic: 'system',
          type: 'delete',
          messageId,
        });
      } catch (e) {
        console.error('[live/moderate] delete packet failed', e);
      }
      return NextResponse.json({ ok: true });
    }

    if (action === 'kick' || action === 'ban_session' || action === 'ban_all') {
      const target = await resolveTarget();
      if (!target) {
        return NextResponse.json({ error: 'Target user not found' }, { status: 400 });
      }
      if (target === session.provider_id) {
        return NextResponse.json({ error: 'The host cannot be removed' }, { status: 400 });
      }
      const scope = action === 'ban_all' ? 'all' : 'session';
      const reason =
        action === 'kick' ? 'kick' : action === 'ban_all' ? 'ban_all' : 'ban_session';
      if (scope === 'session') {
        const { error } = await service.from('live_bans').upsert(
          {
            host_id: session.provider_id,
            user_id: target,
            scope,
            session_id: sessionId,
            reason,
          },
          { onConflict: 'host_id,user_id,scope,session_id' }
        );
        if (error) throw error;
      } else {
        // scope 'all' rows carry a null session_id, which the
        // unique index treats as distinct, so check first instead
        // of upserting.
        const { data: existing } = await service
          .from('live_bans')
          .select('id')
          .eq('host_id', session.provider_id)
          .eq('user_id', target)
          .eq('scope', 'all')
          .limit(1);
        if (!existing || existing.length === 0) {
          const { error } = await service.from('live_bans').insert({
            host_id: session.provider_id,
            user_id: target,
            scope: 'all',
            session_id: null,
            reason,
          });
          if (error) throw error;
        }
      }
      // Eject them now; the ban row keeps them out at the token
      // and chat gates. A failed removal never fails the ban: the
      // row is already written.
      try {
        await removeFromRoom(roomName, target);
      } catch (e) {
        console.error('[live/moderate] removeParticipant failed', e);
      }
      return NextResponse.json({ ok: true });
    }

    if (action === 'unban') {
      const target = await resolveTarget();
      if (!target) {
        return NextResponse.json({ error: 'Target user not found' }, { status: 400 });
      }
      let query = service
        .from('live_bans')
        .delete()
        .eq('host_id', session.provider_id)
        .eq('user_id', target);
      if (body.scope === 'session') {
        query = query.eq('scope', 'session').eq('session_id', sessionId);
      } else if (body.scope === 'all') {
        query = query.eq('scope', 'all');
      }
      const { error } = await query;
      if (error) throw error;
      return NextResponse.json({ ok: true });
    }

    if (action === 'mute_viewer') {
      const target = await resolveTarget();
      if (!target) {
        return NextResponse.json({ error: 'Target user not found' }, { status: 400 });
      }
      if (target === session.provider_id) {
        return NextResponse.json({ error: 'The host cannot be muted' }, { status: 400 });
      }
      const { error } = await service.from('stream_moderation').upsert(
        { session_id: sessionId, user_id: target, action: 'mute' },
        { onConflict: 'session_id,user_id' }
      );
      if (error) throw error;
      return NextResponse.json({ ok: true });
    }

    if (action === 'appoint_mod') {
      const target = await resolveTarget();
      if (!target) {
        return NextResponse.json({ error: 'Target user not found' }, { status: 400 });
      }
      if (target === session.provider_id) {
        return NextResponse.json({ error: 'The host is already in charge' }, { status: 400 });
      }
      // A fresh appointment starts with every permission on. An
      // appointment that already exists keeps the permissions the
      // host tuned for it, so ignoreDuplicates leaves it alone.
      const { error } = await service.from('live_moderators').upsert(
        {
          host_id: session.provider_id,
          user_id: target,
          perms: ALL_MOD_PERMS,
          appointed_by: user.id,
        },
        { onConflict: 'host_id,user_id', ignoreDuplicates: true }
      );
      if (error) throw error;
      return NextResponse.json({ ok: true });
    }

    if (action === 'remove_mod') {
      const target = await resolveTarget();
      if (!target) {
        return NextResponse.json({ error: 'Target user not found' }, { status: 400 });
      }
      const { error } = await service
        .from('live_moderators')
        .delete()
        .eq('host_id', session.provider_id)
        .eq('user_id', target);
      if (error) throw error;
      return NextResponse.json({ ok: true });
    }

    if (action === 'set_mod_perms') {
      const target = await resolveTarget();
      if (!target) {
        return NextResponse.json({ error: 'Target user not found' }, { status: 400 });
      }
      // Exactly the six boolean permission keys, nothing else.
      const perms = parseModPerms(body.perms);
      if (!perms) {
        return NextResponse.json(
          { error: 'perms must carry the six permission switches, on or off' },
          { status: 400 }
        );
      }
      const { data: updated, error } = await service
        .from('live_moderators')
        .update({ perms })
        .eq('host_id', session.provider_id)
        .eq('user_id', target)
        .select('id');
      if (error) throw error;
      if (!updated || updated.length === 0) {
        return NextResponse.json(
          { error: 'That viewer is not a moderator.' },
          { status: 404 }
        );
      }
      return NextResponse.json({ ok: true, perms });
    }

    if (action === 'set_pin') {
      const text =
        typeof body.pinnedText === 'string' ? body.pinnedText.trim().slice(0, 200) : '';
      if (text) {
        // The pin is public stream text, so the leak scan applies.
        const scan = scanForLeaksV2(text);
        if (scan.leaks.length > 0) {
          return NextResponse.json(
            { error: LIVE_COPY.contactBlocked },
            { status: 400 }
          );
        }
        if (scan.solicitation) {
          return NextResponse.json(
            { error: LIVE_COPY.solicitationBlocked },
            { status: 400 }
          );
        }
      }
      const { error } = await service
        .from('live_sessions')
        .update({ pinned_text: text || null })
        .eq('id', sessionId);
      if (error) throw error;
      return NextResponse.json({ ok: true, pinnedText: text || null });
    }

    if (action === 'pin_message') {
      // Pin a viewer's chat line (Phase 2, item 2.3). The client
      // sends only the message id: the text and the sender are
      // read back from the chat log, so nobody can pin words that
      // were never said. The line already passed the chat send
      // scan when it was sent, which is the scan the brief asks
      // for.
      const messageId =
        typeof body.messageId === 'string' ? body.messageId : '';
      if (!messageId) {
        return NextResponse.json(
          { error: 'messageId required' },
          { status: 400 }
        );
      }
      const { data: line } = await service
        .from('live_chat_log')
        .select('sender_id, body')
        .eq('session_id', sessionId)
        .eq('message_id', messageId)
        .maybeSingle();
      if (!line) {
        return NextResponse.json(
          { error: 'That message is not in this room anymore.' },
          { status: 404 }
        );
      }
      const display = await resolveSenderDisplay(
        service,
        session.provider_id,
        line.sender_id as string
      );
      const pinnedMessage = {
        id: messageId,
        name: display.name,
        text: String(line.body ?? '').slice(0, 300),
      };
      const { error } = await service
        .from('live_sessions')
        .update({ pinned_message: pinnedMessage })
        .eq('id', sessionId);
      if (error) throw error;
      return NextResponse.json({ ok: true, pinnedMessage });
    }

    if (action === 'unpin_message') {
      const { error } = await service
        .from('live_sessions')
        .update({ pinned_message: null })
        .eq('id', sessionId);
      if (error) throw error;
      return NextResponse.json({ ok: true, pinnedMessage: null });
    }

    if (action === 'set_slow') {
      const secs = Number(body.slowModeSeconds);
      if (!Number.isFinite(secs) || secs < 0 || secs > 300) {
        return NextResponse.json(
          { error: 'slowModeSeconds must be between 0 and 300' },
          { status: 400 }
        );
      }
      const { error } = await service
        .from('live_sessions')
        .update({ slow_mode_seconds: Math.round(secs) })
        .eq('id', sessionId);
      if (error) throw error;
      return NextResponse.json({ ok: true, slowModeSeconds: Math.round(secs) });
    }

    if (action === 'set_chat_mode') {
      // The allowed values mirror the check constraint on
      // live_sessions.chat_mode (migration 092). The chat send
      // route enforces the mode on every message.
      const mode = body.chatMode;
      if (mode !== 'all' && mode !== 'followers' && mode !== 'fans' && mode !== 'off') {
        return NextResponse.json(
          { error: 'chatMode must be one of all, followers, fans, off' },
          { status: 400 }
        );
      }
      const { error } = await service
        .from('live_sessions')
        .update({ chat_mode: mode })
        .eq('id', sessionId);
      if (error) throw error;
      return NextResponse.json({ ok: true, chatMode: mode });
    }

    if (action === 'set_blocked_words') {
      if (!Array.isArray(body.blockedWords)) {
        return NextResponse.json({ error: 'blockedWords must be an array' }, { status: 400 });
      }
      const words = [...new Set(
        body.blockedWords
          .filter((w: unknown): w is string => typeof w === 'string')
          .map((w: string) => w.trim().toLowerCase())
          .filter((w: string) => w.length > 0 && w.length <= 40)
      )].slice(0, 50);
      const { error } = await service
        .from('live_sessions')
        .update({ blocked_words: words })
        .eq('id', sessionId);
      if (error) throw error;
      return NextResponse.json({ ok: true, blockedWords: words });
    }

    return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
  } catch (e) {
    console.error('[live/moderate]', e);
    return NextResponse.json({ error: 'Moderation failed' }, { status: 500 });
  }
}
