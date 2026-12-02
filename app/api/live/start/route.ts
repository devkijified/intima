import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createClient as createServiceClient } from '@supabase/supabase-js';
import { getPremiumEligibility, unmetChecks } from '@/lib/live/premium';
import { readTicketBounds, cleanTeaserUrl } from '@/lib/live/access';
import { notifyLiveStarted } from '@/lib/live/fanout';
import {
  parseReplayMode,
  readGuestPolicyDefault,
  readReplayDefault,
} from '@/lib/live/hostSettings';
import { startReplayEgress, startSafetyRecording } from '@/lib/live/egress';
import { scanForLeaksV2 } from '@/lib/moderation/contactCheck';
import { LIVE_COPY } from '@/lib/live/copy';

/**
 * POST /api/live/start
 * Creates a live session for the immediate go-live flow in the host
 * studio. This lives server-side (the studio used to insert the row
 * from the browser) because access mode needs a server judgement:
 * a fans (Premium) stream may only be created by a companion who
 * clears the eligibility bar in lib/live/premium.ts. Public and
 * ticketed are never gated by that bar.
 *
 * Body: { title?, accessMode?: 'public' | 'paid' | 'fans' |
 * 'ticket', priceNgn?, ticketCoins?, fansFree?, teaserUrl?,
 * replayMode?, replayCoins? }.
 * 'ticket' is a Ticketed Room: the price is in coins, stored on
 * ticket_coins with access_mode 'paid' (the database constraint
 * predates coin tickets) and price_ngn 0. The legacy 'paid' body,
 * a naira price with a connection gate, is still accepted for old
 * clients; new sessions are never gated on a connection.
 * Without accessMode the mode is derived from the price, as before:
 * a price means paid, no price means public.
 */
export async function POST(req: NextRequest) {
  try {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }

    const { data: profile } = await supabase
      .from('profiles')
      .select('role, live_banned')
      .eq('id', user.id)
      .maybeSingle();
    // Companions host streams; admins and super admins may also
    // host, so the team can test the live experience first-hand.
    if (!['model', 'admin', 'super_admin'].includes(profile?.role ?? '')) {
      return NextResponse.json(
        { error: 'Only companions can go live' },
        { status: 403 }
      );
    }
    // Companion live ban (migration 101): an admin has barred
    // this account from live. Enforced here, at the scheduled
    // go-live flip, and on the token route's host path.
    if ((profile as { live_banned?: boolean } | null)?.live_banned) {
      return NextResponse.json(
        { error: LIVE_COPY.liveUnavailable },
        { status: 403 }
      );
    }

    const { title, accessMode, priceNgn, ticketCoins, fansFree, teaserUrl, replayMode, replayCoins } = await req.json();
    const cleanTitle =
      typeof title === 'string' && title.trim()
        ? title.trim().slice(0, 80)
        : 'Live now';
    // The title is public stream text, so the fence scan applies
    // before anything is created.
    const titleScan = scanForLeaksV2(cleanTitle);
    if (titleScan.leaks.length > 0) {
      return NextResponse.json(
        { error: LIVE_COPY.contactBlocked },
        { status: 400 }
      );
    }
    if (titleScan.solicitation) {
      return NextResponse.json(
        { error: LIVE_COPY.solicitationBlocked },
        { status: 400 }
      );
    }
    const rawPrice = Math.max(0, Math.round(Number(priceNgn ?? 0)) || 0);
    const mode =
      accessMode === 'public' || accessMode === 'paid' || accessMode === 'fans' || accessMode === 'ticket'
        ? accessMode
        : rawPrice > 0
          ? 'paid'
          : 'public';
    const price = mode === 'paid' ? rawPrice : 0;
    if (mode === 'paid' && price <= 0) {
      return NextResponse.json(
        { error: 'Set a join price, or choose Public or Premium' },
        { status: 400 }
      );
    }

    const service = createServiceClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );

    // Ticketed Room: the price is coins, bounded by the platform
    // settings. Validated here as well as in the studio, so no
    // client can set a ticket outside the allowed range.
    let ticket = 0;
    if (mode === 'ticket') {
      ticket = Math.round(Number(ticketCoins ?? 0)) || 0;
      const bounds = await readTicketBounds(service);
      if (ticket < bounds.min || ticket > bounds.max) {
        return NextResponse.json(
          {
            error: `Ticket price must be between ${bounds.min.toLocaleString()} and ${bounds.max.toLocaleString()} coins.`,
          },
          { status: 400 }
        );
      }
    }
    const teaser = cleanTeaserUrl(teaserUrl);

    if (mode === 'fans') {
      const result = await getPremiumEligibility(service, user.id);
      if (!result.eligible) {
        return NextResponse.json(
          {
            error: 'Premium streams are not unlocked yet',
            checks: unmetChecks(result),
          },
          { status: 403 }
        );
      }
    }

    // One live stream per companion: end anything she still has open.
    await service
      .from('live_sessions')
      .update({ status: 'ended', ended_at: new Date().toISOString() })
      .eq('provider_id', user.id)
      .eq('status', 'live');

    const roomName = `intima-${user.id.slice(0, 8)}-${Date.now().toString(36)}`;
    // A ticketed room stores access_mode 'paid' (the constraint
    // predates coin tickets) with the price on ticket_coins and
    // price_ngn 0; the gates tell the two apart by ticket_coins.
    const dbMode = mode === 'ticket' ? 'paid' : mode;
    // Her standing guest default (Live Center, migration 103)
    // seeds the new room; the room can still change it for this
    // one live.
    const guestPolicy = await readGuestPolicyDefault(service, user.id);
    // Her standing replay default seeds the session the same
    // way; an explicit replay choice in this body wins over it.
    const replayStanding = await readReplayDefault(service, user.id);
    const explicitReplayMode = parseReplayMode(replayMode);
    const sessionReplayMode = explicitReplayMode ?? replayStanding.replayMode;
    const explicitReplayCoins =
      typeof replayCoins === 'number' && Number.isFinite(replayCoins)
        ? Math.max(0, Math.round(replayCoins))
        : null;
    const sessionReplayCoins = explicitReplayCoins ?? replayStanding.replayCoins;
    const { data: session, error } = await service
      .from('live_sessions')
      .insert({
        provider_id: user.id,
        title: cleanTitle,
        // Paid and ticketed stay unlisted until entry is granted;
        // public and fans list openly (entry is gated by the
        // token route and the feed's locked posters).
        is_public: dbMode !== 'paid',
        price_ngn: price,
        ticket_coins: ticket,
        fans_free: typeof fansFree === 'boolean' ? fansFree : true,
        teaser_url: teaser,
        status: 'live',
        livekit_room: roomName,
        access_mode: dbMode,
        guest_policy: guestPolicy,
        replay_mode: sessionReplayMode,
        replay_coins: sessionReplayCoins,
        started_at: new Date().toISOString(),
      })
      .select('id')
      .single();
    if (error) throw error;

    // The one fanout (lib/live/fanout): an instant start announces
    // to the same union a scheduled go-live does. Best effort: a
    // fanout failure must never fail a start that already worked,
    // so it is logged and left behind.
    try {
      await notifyLiveStarted(service, {
        id: session.id,
        provider_id: user.id,
        title: cleanTitle,
        access_mode: dbMode,
        ticket_coins: ticket,
        price_ngn: price,
      });
    } catch (fanoutError) {
      console.error('[live/start] fanout failed', fanoutError);
    }

    // Replay recording (wave 3): best effort like the fanout.
    // With replay off or no storage keys this logs one line and
    // returns; it never fails a start that already worked.
    try {
      await startReplayEgress(service, {
        id: session.id,
        provider_id: user.id,
        livekit_room: roomName,
        replay_mode: sessionReplayMode,
        replay_coins: sessionReplayCoins,
      });
    } catch (egressError) {
      console.error('[live/start] replay egress failed', egressError);
    }

    // Safety recording (migration 105): public and ticketed
    // lives record an admin-only copy, in its own try/catch
    // apart from the replay call, so a safety failure can
    // never touch a live either.
    try {
      await startSafetyRecording(service, {
        id: session.id,
        provider_id: user.id,
        livekit_room: roomName,
        access_mode: dbMode,
        ticket_coins: ticket,
      });
    } catch (safetyError) {
      console.error('[live/start] safety recording failed', safetyError);
    }

    return NextResponse.json({
      ok: true,
      session: {
        id: session.id,
        access_mode: mode,
        price_ngn: price,
        ticket_coins: ticket,
        livekit_room: roomName,
      },
    });
  } catch (e) {
    console.error('[live/start]', e);
    return NextResponse.json(
      { error: 'Could not start stream' },
      { status: 500 }
    );
  }
}
