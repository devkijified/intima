import { NextRequest, NextResponse } from 'next/server';
import { AccessToken, TrackSource } from 'livekit-server-sdk';
import { createClient } from '@/lib/supabase/server';
import { createClient as createServiceClient } from '@supabase/supabase-js';
import { LIVE_COPY } from '@/lib/live/copy';

/**
 * POST /api/live/token
 * Mints a LiveKit access token. Body: { sessionId, role: 'publisher' | 'viewer' | 'host' }.
 *
 * - Host: the session's own host presenting from the room page.
 *   Camera and microphone publish only, four hour token.
 * - Publisher: must own the live session and be a provider, or be an
 *   accepted co-host.
 * - Viewer: session must be live, then the access mode decides:
 *   - fans (Premium): only the host, an accepted co-host, an appointed
 *     moderator, or an effective fan club subscriber gets in. Anyone
 *     else is refused with 403 { error: 'fans_only' }, never a token.
 *   - ticketed (ticket_coins > 0): the viewer must hold a
 *     live_tickets row for this session, be an accepted co-host or
 *     an appointed moderator, or be an effective fan club subscriber
 *     when the host set fans_free. Anyone else is refused with
 *     402 { error: 'ticket_required' }, never a token. No connection
 *     is asked for anywhere in live: the old naira paid gate, which
 *     demanded a paid connection, is retired, and a legacy session
 *     priced in naira with no ticket price is simply an open room.
 *   - public: anyone signed in.
 * A live_bans row for this host and caller (scope 'all', or scope
 * 'session' for this session) refuses every role with the banned
 * sentence. A viewer who has not confirmed 18 or over server
 * side is refused with 403 { error: 'age_required' } before any
 * access mode gate runs; previews are viewer tokens, so they are
 * refused too. The API secret never leaves the server.
 */

type ServerClient = ReturnType<typeof createClient>;

/**
 * Effective fan club subscription: same rule as /api/subscriptions,
 * 'active', or 'cancelled' with the paid period still running.
 */
async function hasEffectiveSubscription(
  supabase: ServerClient,
  userId: string,
  providerId: string
): Promise<boolean> {
  const { data: subs } = await supabase
    .from('subscriptions')
    .select('status, current_period_end')
    .eq('subscriber_id', userId)
    .eq('provider_id', providerId)
    .order('created_at', { ascending: false })
    .limit(5);
  const nowMs = Date.now();
  return (subs ?? []).some(
    (s: { status: string; current_period_end: string }) =>
      s.status === 'active' ||
      (s.status === 'cancelled' &&
        new Date(s.current_period_end).getTime() > nowMs)
  );
}
export async function POST(req: NextRequest) {
  try {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }

    const { sessionId, role, preview } = await req.json();
    if (!sessionId || !['publisher', 'viewer', 'host'].includes(role)) {
      return NextResponse.json({ error: 'sessionId and role required' }, { status: 400 });
    }
    // A pre-join preview is still a viewer, and every gate below
    // applies to it exactly the same: no free peek into a fans
    // only or paid room. It just mints a quieter token.
    const isPreview = preview === true && role === 'viewer';

    const { data: session } = await supabase
      .from('live_sessions')
      .select('id, provider_id, status, is_public, price_ngn, livekit_room, access_mode, ticket_coins, fans_free')
      .eq('id', sessionId)
      .single();

    if (!session || session.status !== 'live') {
      return NextResponse.json({ error: 'Stream is not live' }, { status: 404 });
    }

    const roomName = session.livekit_room || `intima-live-${session.id}`;
    const isHost = session.provider_id === user.id;

    // Ban check (migration 092): a host can bar a viewer from one
    // session or from every live she runs. The ban rows are only
    // readable by the host herself under RLS, so this reads with
    // the service client. Fail open on any error: a broken ban
    // lookup must never lock the whole audience out.
    try {
      const service = createServiceClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL!,
        process.env.SUPABASE_SERVICE_ROLE_KEY!
      );
      const { data: bans, error: banError } = await service
        .from('live_bans')
        .select('id')
        .eq('host_id', session.provider_id)
        .eq('user_id', user.id)
        .or(`scope.eq.all,and(scope.eq.session,session_id.eq.${sessionId})`)
        .limit(1);
      if (!banError && bans && bans.length > 0) {
        return NextResponse.json({ error: LIVE_COPY.banned }, { status: 403 });
      }
    } catch (e) {
      console.error('[live/token] ban check failed, allowing mint', e);
    }

    // Companion live ban (migration 101): an admin can bar a
    // companion from live altogether. The ban is enforced where
    // she presents, here on the host and publisher paths when
    // the caller is this session's host, alongside the start
    // and go-live routes. Her viewer path is untouched: being
    // banned from presenting does not bar her from watching.
    if (isHost && role !== 'viewer') {
      const { data: banProfile } = await supabase
        .from('profiles')
        .select('live_banned')
        .eq('id', user.id)
        .maybeSingle();
      if ((banProfile as { live_banned?: boolean } | null)?.live_banned) {
        return NextResponse.json(
          { error: LIVE_COPY.liveUnavailable },
          { status: 403 }
        );
      }
    }

    // Age assurance (Phase 4.2): a signed-in viewer must have
    // confirmed 18 or over server side (POST /api/live/age
    // stamps profiles.age_confirmed_at) before any viewer token
    // is minted. Previews ride this same viewer path, so an
    // unconfirmed caller gets no moving peek either, and the
    // feed marks her rooms locked to match. The host path and
    // the publisher path are untouched: the session's own host
    // never passes through here, and a host's Didit identity
    // verification already stands as her age proof.
    if (role === 'viewer' && !isHost) {
      const { data: ageProfile } = await supabase
        .from('profiles')
        .select('age_confirmed_at')
        .eq('id', user.id)
        .maybeSingle();
      if (
        !(ageProfile as { age_confirmed_at?: string | null } | null)
          ?.age_confirmed_at
      ) {
        return NextResponse.json(
          { error: 'age_required', message: LIVE_COPY.ageRequired },
          { status: 403 }
        );
      }
    }

    if (role === 'host') {
      // Presenting from the room page is the host's alone: no
      // access mode gate ever stands between a host and her own
      // room.
      if (!isHost) {
        return NextResponse.json({ error: 'Only the host can present this live' }, { status: 403 });
      }
    } else if (role === 'publisher') {
      if (!isHost) {
        // An accepted co-host may publish into the host's room.
        const { data: cohost } = await supabase
          .from('live_cohosts')
          .select('id')
          .eq('session_id', sessionId)
          .eq('cohost_id', user.id)
          .eq('status', 'accepted')
          .maybeSingle();
        if (!cohost) {
          return NextResponse.json({ error: 'Only the host can publish' }, { status: 403 });
        }
      }
    } else if (session.access_mode === 'fans' && !isHost) {
      // Premium room gate, checked before any paid logic: fans only.
      // The host is already in. An accepted co-host or an appointed
      // moderator keeps their working access. Everyone else needs an
      // effective fan club subscription with the host; without one
      // there is no token, whatever else they hold.
      let allowed = false;
      const { data: cohost } = await supabase
        .from('live_cohosts')
        .select('id')
        .eq('session_id', sessionId)
        .eq('cohost_id', user.id)
        .eq('status', 'accepted')
        .maybeSingle();
      if (cohost) allowed = true;
      if (!allowed) {
        const { data: mod } = await supabase
          .from('live_moderators')
          .select('id')
          .eq('host_id', session.provider_id)
          .eq('user_id', user.id)
          .maybeSingle();
        if (mod) allowed = true;
      }
      if (!allowed) {
        allowed = await hasEffectiveSubscription(
          supabase,
          user.id,
          session.provider_id
        );
      }
      if (!allowed) {
        return NextResponse.json({ error: 'fans_only' }, { status: 403 });
      }
    } else if (!isHost && (session.ticket_coins ?? 0) > 0) {
      // Ticketed room gate: a live_tickets row lets the viewer in.
      // Fan club members enter free when the host set fans_free
      // (the column default): their subscription already paid the
      // platform its cut, so no ticket is sold to them. An accepted
      // co-host or an appointed moderator keeps their working
      // access. Everyone else buys through /api/live/ticket; no
      // connection fee is requested anywhere in live.
      let allowed = false;
      const { data: cohost } = await supabase
        .from('live_cohosts')
        .select('id')
        .eq('session_id', sessionId)
        .eq('cohost_id', user.id)
        .eq('status', 'accepted')
        .maybeSingle();
      if (cohost) allowed = true;
      if (!allowed) {
        const { data: mod } = await supabase
          .from('live_moderators')
          .select('id')
          .eq('host_id', session.provider_id)
          .eq('user_id', user.id)
          .maybeSingle();
        if (mod) allowed = true;
      }
      if (!allowed) {
        const { data: ticket } = await supabase
          .from('live_tickets')
          .select('id')
          .eq('session_id', sessionId)
          .eq('user_id', user.id)
          .maybeSingle();
        if (ticket) allowed = true;
      }
      if (!allowed && session.fans_free !== false) {
        allowed = await hasEffectiveSubscription(
          supabase,
          user.id,
          session.provider_id
        );
      }
      if (!allowed) {
        return NextResponse.json({ error: 'ticket_required' }, { status: 402 });
      }
    }

    const isHostToken = role === 'host';
    const at = new AccessToken(
      process.env.LIVEKIT_API_KEY!,
      process.env.LIVEKIT_API_SECRET!,
      {
        // Preview connections carry a marked identity so every
        // other client can leave them out of join announcements,
        // the audience list and the viewer count: they are
        // watching the shop window, not in the room yet.
        identity: isPreview ? `${user.id}#preview` : user.id,
        name: user.id.slice(0, 8),
        ttl: isHostToken || role === 'publisher' ? '4h' : isPreview ? '30m' : '2h',
      }
    );
    if (isPreview) at.metadata = JSON.stringify({ preview: true });
    at.addGrant({
      roomJoin: true,
      room: roomName,
      canPublish: isHostToken || role === 'publisher',
      canSubscribe: true,
      // Settled: the server relay is authoritative. Only the host
      // and publishers (co-hosts) may publish data at all (the
      // host pin); viewers send chat and likes through the API
      // routes, which validate and broadcast server-side.
      canPublishData: isHostToken || role === 'publisher',
      // The host presents with camera and microphone only: no
      // screen share source on a phone-first stage.
      ...(isHostToken
        ? { canPublishSources: [TrackSource.CAMERA, TrackSource.MICROPHONE] }
        : {}),
    });

    return NextResponse.json({
      token: await at.toJwt(),
      url: process.env.LIVEKIT_URL,
      room: roomName,
    });
  } catch (e) {
    console.error('[live/token]', e);
    return NextResponse.json({ error: 'Token mint failed' }, { status: 500 });
  }
}
