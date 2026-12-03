import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { serviceDb } from '@/lib/supabase/service';
import { LIVE_COPY } from '@/lib/live/copy';
import {
  isBannedFromLive,
  resolveLiveAccess,
} from '@/lib/live/access';
import { publishToRoom, roomNameFor } from '@/lib/live/server';

/**
 * POST /api/live/report
 * A viewer reports the live she is watching. Body:
 * { sessionId, reason, detail? }.
 *
 * Reports used to be inserted from the room page straight into
 * live_reports with the reason always 'other'. They flow through
 * this route now, so the reason is one of the seven the trust
 * team triages by, the reporter provably belongs in the room
 * (the same access gate as chat: a user the host banned cannot
 * report, and a gated room cannot be reported from outside it),
 * and the room hears about a safety hold the moment one lands.
 *
 * The hold itself is the database's work: the trigger from
 * migration 092 sets live_sessions.safety_hold when a grave
 * reason lands or when 3 distinct reporters report within 5
 * minutes. This route only re-reads the session after the
 * insert and, when the hold is on, publishes the 'system'
 * safetyhold packet so every viewer screen covers at once.
 *
 * Reason mapping: the API speaks in the short pack vocabulary
 * and stores the values the live_reports check constraint (and
 * the 092 trigger's grave list) already use.
 */
const REASON_MAP: Record<string, string> = {
  under_18: 'underage',
  no_consent: 'non_consensual',
  harassment: 'harassment',
  contact: 'contact_or_solicitation',
  violence: 'violence_or_self_harm',
  spam: 'spam',
  other: 'other',
};

export async function POST(req: NextRequest) {
  try {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }

    const body = await req.json().catch(() => ({}));
    const sessionId = body.sessionId as string | undefined;
    const storedReason =
      typeof body.reason === 'string' ? REASON_MAP[body.reason] : undefined;
    if (!sessionId || !storedReason) {
      return NextResponse.json(
        { error: 'sessionId and a valid reason required' },
        { status: 400 }
      );
    }
    const details =
      typeof body.detail === 'string' && body.detail.trim()
        ? body.detail.trim().slice(0, 500)
        : null;

    const service = serviceDb();
    const { data: session } = await service
      .from('live_sessions')
      .select(
        'id, provider_id, status, is_public, price_ngn, ticket_coins, fans_free, access_mode, livekit_room, safety_hold'
      )
      .eq('id', sessionId)
      .single();
    if (!session) {
      return NextResponse.json({ error: 'Stream not found' }, { status: 404 });
    }
    if (session.status !== 'live') {
      return NextResponse.json({ error: 'Stream is not live' }, { status: 400 });
    }

    // A user the host banned is out of the room entirely,
    // reporting included.
    if (await isBannedFromLive(service, session.provider_id, user.id, sessionId)) {
      return NextResponse.json({ error: LIVE_COPY.banned }, { status: 403 });
    }

    // The room access gate, mirroring the token route and chat.
    const access = await resolveLiveAccess(service, session, user.id);
    if (!access.allowed) {
      return NextResponse.json(
        { error: 'You do not have access to this live.' },
        { status: 403 }
      );
    }

    const { error } = await service.from('live_reports').insert({
      session_id: sessionId,
      reporter_id: user.id,
      target_user_id: session.provider_id,
      reason: storedReason,
      details,
    });
    if (error) throw error;

    // The report opens a case against this live, so its safety
    // recording (migration 105, hold columns in 106) is held
    // out of the 14 day retention sweep until an admin releases
    // it. Best effort in its own try/catch: a missing row (the
    // storage keys are absent, or this is a Fans Lounge room,
    // which is never recorded) simply means there is nothing to
    // hold, and a failure here must never fail the report.
    try {
      await service
        .from('live_safety_recordings')
        .update({
          hold: true,
          held_at: new Date().toISOString(),
          hold_reason: 'report',
        })
        .eq('session_id', sessionId);
    } catch (e) {
      console.error('[live/report] safety recording hold failed', e);
    }

    // The 092 trigger may have put the session on hold with
    // that insert (grave reason, or the third reporter inside
    // 5 minutes). Re-read and tell the room when it did, so
    // the cover lands on every screen within the same moment.
    const { data: after } = await service
      .from('live_sessions')
      .select('safety_hold')
      .eq('id', sessionId)
      .single();
    if (after?.safety_hold && !session.safety_hold) {
      try {
        await publishToRoom(roomNameFor(session), 'system', {
          topic: 'system',
          type: 'safetyhold',
        });
      } catch (e) {
        // The hold is on the session row either way; a missed
        // packet only means screens pick it up on the realtime
        // session update instead of instantly.
        console.error('[live/report] safetyhold packet failed', e);
      }
    }

    return NextResponse.json({ ok: true, message: LIVE_COPY.reportReceived });
  } catch (e) {
    console.error('[live/report]', e);
    return NextResponse.json(
      { error: LIVE_COPY.genericFailure },
      { status: 500 }
    );
  }
}
