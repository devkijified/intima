import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createClient as createServiceClient } from '@supabase/supabase-js';
import { notifyLiveStarted } from '@/lib/live/fanout';
import { startReplayEgress, startSafetyRecording } from '@/lib/live/egress';
import { getPremiumEligibility, unmetChecks } from '@/lib/live/premium';
import { LIVE_COPY } from '@/lib/live/copy';

/**
 * POST /api/live/go-live
 * Flips one of the caller's scheduled sessions to live and announces
 * it through the one shared fanout (lib/live/fanout), the same call
 * the immediate start route makes: connections, followers, fan club
 * members, Notify me, Remind me and recent gifters, one
 * notification per person. Body: { sessionId }. Idempotent: an
 * already live session returns ok.
 */
export async function POST(req: NextRequest) {
  try {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }

    const { sessionId } = await req.json();
    if (!sessionId) {
      return NextResponse.json({ error: 'sessionId required' }, { status: 400 });
    }

    const service = createServiceClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );

    const { data: session } = await service
      .from('live_sessions')
      .select('id, provider_id, status, title, price_ngn, ticket_coins, access_mode, livekit_room, replay_mode, replay_coins')
      .eq('id', sessionId)
      .single();
    if (!session) {
      return NextResponse.json({ error: 'Stream not found' }, { status: 404 });
    }
    if (session.provider_id !== user.id) {
      return NextResponse.json({ error: 'Only the host can go live' }, { status: 403 });
    }
    // Companion live ban (migration 101): a scheduled stream is
    // still a start, so the admin's bar applies at this flip
    // too, not only at immediate start.
    const { data: banProfile } = await service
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
    if (session.status === 'live') {
      return NextResponse.json({ ok: true, alreadyLive: true });
    }
    if (session.status !== 'scheduled') {
      return NextResponse.json({ error: 'This stream cannot go live' }, { status: 400 });
    }

    // A fans (Premium) stream was checked when it was scheduled, but
    // the bar is judged again at the door: if she no longer clears it
    // (for example her account was hidden), it cannot start as fans.
    if (session.access_mode === 'fans') {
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

    const { error } = await service
      .from('live_sessions')
      .update({ status: 'live', started_at: new Date().toISOString() })
      .eq('id', sessionId);
    if (error) throw error;

    // The one fanout (lib/live/fanout): the same audience and
    // wording an instant start announces, Remind me rows closed
    // out inside it.
    const { notified } = await notifyLiveStarted(service, session);

    // Replay recording (wave 3): best effort, wrapped apart so
    // an egress failure never fails a flip that already worked.
    // The session row carries the replay standing seeded at
    // schedule time; replay off or missing storage keys log one
    // line inside startReplayEgress and change nothing.
    try {
      await startReplayEgress(service, session);
    } catch (egressError) {
      console.error('[live/go-live] replay egress failed', egressError);
    }

    // Safety recording (migration 105): public and ticketed
    // lives record an admin-only copy, in its own try/catch
    // apart from the replay call, so a safety failure can
    // never touch a live either.
    try {
      await startSafetyRecording(service, session);
    } catch (safetyError) {
      console.error('[live/go-live] safety recording failed', safetyError);
    }

    return NextResponse.json({ ok: true, notified });
  } catch (e) {
    console.error('[live/go-live]', e);
    return NextResponse.json({ error: 'Could not go live' }, { status: 500 });
  }
}
