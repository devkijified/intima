import { NextRequest, NextResponse } from 'next/server';
import { AccessToken } from 'livekit-server-sdk';
import { createClient } from '@/lib/supabase/server';
import { MEETUP_COPY } from '@/lib/meetups/copy';

/**
 * POST /api/calls/token
 * Mints a LiveKit access token for a 1:1 call. Body: { peerId, kind: 'voice' | 'video' }.
 *
 * Room name is deterministic: `call-{sorted(userId, peerId).join('-')}` so both
 * sides land in the same room. Both participants can publish and subscribe.
 *
 * Gate (meetups rebuild, Phase 2): on a meetup thread, a call
 * needs a meetup between the pair in confirmed or active state.
 * On a legacy thread, the pair needs an active connection, and
 * once that thread's grace window (legacy_chat_until) has
 * passed, both people must be Verified. The API secret never
 * leaves the server.
 */
export async function POST(req: NextRequest) {
  try {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }

    const { peerId, kind } = await req.json();
    if (!peerId || typeof peerId !== 'string' || peerId === user.id) {
      return NextResponse.json({ error: 'Valid peerId required' }, { status: 400 });
    }
    if (kind !== 'voice' && kind !== 'video') {
      return NextResponse.json({ error: 'kind must be voice or video' }, { status: 400 });
    }

    // Peer must exist.
    const { data: peer } = await supabase
      .from('profiles')
      .select('id')
      .eq('id', peerId)
      .maybeSingle();
    if (!peer) {
      return NextResponse.json({ error: 'Peer not found' }, { status: 404 });
    }

    // Meetup thread between the pair? Then the call gate is the
    // meetup itself: confirmed or active, nothing else opens a
    // call on a meetup thread.
    const pairFilter =
      `and(client_id.eq.${user.id},provider_id.eq.${peerId}),and(client_id.eq.${peerId},provider_id.eq.${user.id})`;
    const { data: meetupThread } = await supabase
      .from('connections')
      .select('id')
      .eq('kind', 'meetup')
      .or(pairFilter)
      .limit(1)
      .maybeSingle();
    if (meetupThread) {
      const { data: meetup } = await supabase
        .from('meetups')
        .select('id')
        .in('status', ['confirmed', 'active'])
        .or(
          `and(person_a.eq.${user.id},person_b.eq.${peerId}),and(person_a.eq.${peerId},person_b.eq.${user.id})`
        )
        .limit(1)
        .maybeSingle();
      if (!meetup) {
        return NextResponse.json(
          { error: MEETUP_COPY.callNeedsPlan },
          { status: 403 }
        );
      }
    } else {
      // Legacy thread: an active connection, and after its
      // grace window both people Verified.
      const { data: conn } = await supabase
        .from('connections')
        .select('id, legacy_chat_until')
        .eq('status', 'active')
        .eq('kind', 'legacy')
        .or(pairFilter)
        .limit(1)
        .maybeSingle();
      if (!conn) {
        return NextResponse.json(
          { error: 'An active connection is required to call' },
          { status: 403 }
        );
      }
      const graceUntil = (conn as { legacy_chat_until: string | null }).legacy_chat_until;
      if (graceUntil && new Date(graceUntil).getTime() <= Date.now()) {
        const [{ data: meVetted }, { data: peerVetted }] = await Promise.all([
          supabase.rpc('is_vetted', { p_user: user.id }),
          supabase.rpc('is_vetted', { p_user: peerId }),
        ]);
        if (meVetted !== true || peerVetted !== true) {
          return NextResponse.json(
            { error: MEETUP_COPY.callNeedsPlan },
            { status: 403 }
          );
        }
      }
    }

    const roomName = `call-${[user.id, peerId].sort().join('-')}`;

    const at = new AccessToken(
      process.env.LIVEKIT_API_KEY!,
      process.env.LIVEKIT_API_SECRET!,
      {
        identity: user.id,
        name: user.id.slice(0, 8),
        ttl: '1h',
      }
    );
    at.addGrant({
      roomJoin: true,
      room: roomName,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
    });

    return NextResponse.json({
      token: await at.toJwt(),
      url: process.env.LIVEKIT_URL,
      room: roomName,
    });
  } catch (e) {
    console.error('[calls/token]', e);
    return NextResponse.json({ error: 'Token mint failed' }, { status: 500 });
  }
}
