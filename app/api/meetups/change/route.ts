import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import {
  createMeetupsDb,
  proposeChange,
  respondChange,
  MeetupError,
  meetupErrorMessage,
} from '@/lib/meetups/server';
import { MEETUP_COPY } from '@/lib/meetups/copy';

/**
 * POST /api/meetups/change
 * Body: { action: 'propose', meetupId, venueId, startsAt, durationMinutes }
 *    or { action: 'respond', meetupId, accept }
 * A change is a suggestion until the other person agrees; only
 * an agreed change counts against the plan's change limit.
 */
export async function POST(req: NextRequest) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

  const body = (await req.json().catch(() => null)) as {
    action?: string;
    meetupId?: string;
    venueId?: string;
    startsAt?: string;
    durationMinutes?: number;
    accept?: boolean;
  } | null;
  if (!body?.meetupId || (body.action !== 'propose' && body.action !== 'respond')) {
    return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 400 });
  }

  const svc = createMeetupsDb();
  try {
    if (body.action === 'propose') {
      if (!body.venueId || !body.startsAt || typeof body.durationMinutes !== 'number') {
        return NextResponse.json({ error: MEETUP_COPY.badPlan }, { status: 400 });
      }
      const meetup = await proposeChange(
        svc,
        user.id,
        body.meetupId,
        body.venueId,
        body.startsAt,
        body.durationMinutes
      );
      return NextResponse.json({ meetup, message: MEETUP_COPY.changeSent });
    }
    if (typeof body.accept !== 'boolean') {
      return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 400 });
    }
    const meetup = await respondChange(svc, user.id, body.meetupId, body.accept);
    return NextResponse.json({ meetup });
  } catch (e) {
    if (e instanceof MeetupError) {
      const status =
        e.code === 'already_pending'
          ? 409
          : e.code === 'bad_plan'
            ? 400
            : e.code === 'expired'
              ? 410
              : 500;
      return NextResponse.json(
        { error: meetupErrorMessage(e.code) },
        { status }
      );
    }
    return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 500 });
  }
}
