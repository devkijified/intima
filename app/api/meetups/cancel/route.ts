import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import {
  createMeetupsDb,
  cancelMeetup,
  MeetupError,
  meetupErrorMessage,
} from '@/lib/meetups/server';
import { MEETUP_COPY } from '@/lib/meetups/copy';

const REASONS = ['plans_changed', 'not_comfortable', 'unavailable', 'other'];

/**
 * POST /api/meetups/cancel
 * Body: { meetupId, reason }
 * Either person can cancel at any time with a one tap reason.
 * No fees, no penalties. The reason is never shown to the other
 * person.
 */
export async function POST(req: NextRequest) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

  const body = (await req.json().catch(() => null)) as {
    meetupId?: string;
    reason?: string;
  } | null;
  if (!body?.meetupId || !body.reason || !REASONS.includes(body.reason)) {
    return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 400 });
  }

  const svc = createMeetupsDb();
  try {
    const meetup = await cancelMeetup(svc, user.id, body.meetupId, body.reason);
    return NextResponse.json({ meetup });
  } catch (e) {
    if (e instanceof MeetupError) {
      return NextResponse.json(
        { error: meetupErrorMessage(e.code) },
        { status: e.code === 'bad_plan' ? 400 : 500 }
      );
    }
    return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 500 });
  }
}
