import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createClient as createServiceClient } from '@supabase/supabase-js';
import { getPremiumEligibility, unmetChecks } from '@/lib/live/premium';
import { readTicketBounds, cleanTeaserUrl } from '@/lib/live/access';
import {
  parseReplayMode,
  readGuestPolicyDefault,
  readReplayDefault,
} from '@/lib/live/hostSettings';
import { scanForLeaksV2 } from '@/lib/moderation/contactCheck';
import { LIVE_COPY } from '@/lib/live/copy';

/**
 * POST /api/live/schedule
 * A provider creates a scheduled stream. Body: { title, scheduledFor,
 * priceNgn?, isPublic?, accessMode?, ticketCoins?, fansFree?,
 * teaserUrl?, replayMode?, replayCoins? }. The session is inserted with status 'scheduled' and
 * a pre-generated LiveKit room name matching the token route
 * convention, intima-live-<session id>. Going live later flips the
 * status through POST /api/live/go-live.
 *
 * accessMode is 'public' (free, the default), 'ticket' (a Ticketed
 * Room: the price is coins, stored on ticket_coins with
 * access_mode 'paid'), 'paid' (the legacy naira price, still
 * accepted for old clients), or 'fans' (Premium, fan club
 * subscribers only). A fans stream is only accepted from a
 * companion who clears the eligibility bar in lib/live/premium.ts;
 * anyone else gets a 403 with the unmet checks. Without accessMode
 * the mode is derived from the price, as before.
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
      .select('role')
      .eq('id', user.id)
      .maybeSingle();
    if (!['model', 'admin', 'super_admin'].includes(profile?.role ?? '')) {
      return NextResponse.json({ error: 'Only companions can schedule streams' }, { status: 403 });
    }

    const { title, scheduledFor, priceNgn, isPublic, accessMode, ticketCoins, fansFree, teaserUrl, replayMode, replayCoins } = await req.json();
    const cleanTitle =
      typeof title === 'string' && title.trim()
        ? title.trim().slice(0, 80)
        : 'Live';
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
    const when = typeof scheduledFor === 'string' ? new Date(scheduledFor) : null;
    if (!when || Number.isNaN(when.getTime())) {
      return NextResponse.json({ error: 'scheduledFor must be a valid date' }, { status: 400 });
    }
    if (when.getTime() <= Date.now()) {
      return NextResponse.json({ error: 'Pick a time in the future' }, { status: 400 });
    }
    const rawPrice = Math.max(0, Math.round(Number(priceNgn ?? 0)) || 0);
    const mode =
      accessMode === 'public' || accessMode === 'paid' || accessMode === 'fans' || accessMode === 'ticket'
        ? accessMode
        : rawPrice > 0
          ? 'paid'
          : 'public';
    const price = mode === 'paid' ? rawPrice : 0;

    const service = createServiceClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );

    // Ticketed Room: the price is coins, bounded by the platform
    // settings, validated here as well as in the studio.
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

    // A ticketed room stores access_mode 'paid' (the constraint
    // predates coin tickets) with the price on ticket_coins and
    // price_ngn 0; the gates tell the two apart by ticket_coins.
    const dbMode = mode === 'ticket' ? 'paid' : mode;
    // Her standing guest default (Live Center, migration 103)
    // seeds the scheduled room, same as an instant start.
    const guestPolicy = await readGuestPolicyDefault(service, user.id);
    // Her standing replay default seeds the session the same
    // way; an explicit replay choice in this body wins over it.
    // Recording itself opens later, at the go-live flip.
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
        guest_policy: guestPolicy,
        replay_mode: sessionReplayMode,
        replay_coins: sessionReplayCoins,
        // With an explicit mode the mode decides listing: paid and
        // ticketed hide until entry is granted, public and fans
        // list openly (entry is gated by the token route). Without
        // one, the old isPublic and price behaviour stands.
        is_public:
          accessMode === 'public' || accessMode === 'paid' || accessMode === 'fans' || accessMode === 'ticket'
            ? dbMode !== 'paid'
            : isPublic === undefined
              ? price === 0
              : !!isPublic,
        price_ngn: price,
        ticket_coins: ticket,
        fans_free: typeof fansFree === 'boolean' ? fansFree : true,
        teaser_url: teaser,
        status: 'scheduled',
        scheduled_for: when.toISOString(),
        access_mode: dbMode,
      })
      .select('id, provider_id, title, scheduled_for, price_ngn, ticket_coins, access_mode')
      .single();
    if (error) throw error;

    // Pre-generate the room name now so every later step can rely on it.
    const room = `intima-live-${session.id}`;
    await service.from('live_sessions').update({ livekit_room: room }).eq('id', session.id);

    return NextResponse.json({ ok: true, session: { ...session, livekit_room: room } });
  } catch (e) {
    console.error('[live/schedule]', e);
    return NextResponse.json({ error: 'Could not schedule stream' }, { status: 500 });
  }
}

/**
 * DELETE /api/live/schedule
 * A Companion cancels one of her own scheduled lives. Body:
 * { sessionId } (the same shape the remind route takes). Only
 * the session's own provider may cancel, and only while the
 * session is still 'scheduled'.
 *
 * The row is NOT deleted: the live_sessions status check
 * (migration 046) already allows 'cancelled', so the session
 * flips to status 'cancelled' with ended_reason 'cancelled'
 * and stays as history. Nothing else is touched: reminder rows
 * keep pointing at a session that will never go live, and both
 * the reminder cron and the start fanout only ever look at
 * 'scheduled' or live sessions, so a cancelled live sends
 * nothing and starts nothing.
 */
export async function DELETE(req: NextRequest) {
  try {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }

    const body = await req.json().catch(() => ({}));
    const sessionId = body.sessionId as string | undefined;
    if (!sessionId) {
      return NextResponse.json({ error: 'sessionId required' }, { status: 400 });
    }

    const service = createServiceClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );
    const { data: session } = await service
      .from('live_sessions')
      .select('id, provider_id, status')
      .eq('id', sessionId)
      .maybeSingle();
    if (!session) {
      return NextResponse.json({ error: 'Stream not found' }, { status: 404 });
    }
    if (session.provider_id !== user.id) {
      return NextResponse.json(
        { error: 'You can only cancel your own scheduled lives.' },
        { status: 403 }
      );
    }
    if (session.status !== 'scheduled') {
      return NextResponse.json(
        { error: 'This live is no longer scheduled, so it cannot be cancelled.' },
        { status: 409 }
      );
    }

    const { error } = await service
      .from('live_sessions')
      .update({ status: 'cancelled', ended_reason: 'cancelled' })
      .eq('id', sessionId)
      .eq('status', 'scheduled');
    if (error) throw error;

    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error('[live/schedule] cancel', e);
    return NextResponse.json({ error: 'Could not cancel this live' }, { status: 500 });
  }
}
