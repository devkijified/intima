import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createMeetupsDb, meetupErrorMessage, MeetupError } from '@/lib/meetups/server';
import { MEETUP_COPY } from '@/lib/meetups/copy';
import { checkIn, confirmSafe, extendMeetup } from '@/lib/meetups/safety';

/**
 * POST /api/meetups/checkin  { meetupId, action, minutes? }
 * The plan screen's safety actions, one route: 'arrive' runs
 * meetup_check_in, 'safe' runs meetup_confirm_safe, 'extend'
 * runs meetup_extend (30 or 60 minutes, at most twice). The
 * database functions own the windows and the limits; their
 * named exceptions become the copy kit sentences here.
 */
export async function POST(req: NextRequest) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

  const body = (await req.json().catch(() => null)) as {
    meetupId?: string;
    action?: string;
    minutes?: number;
  } | null;
  if (!body?.meetupId || !body?.action) {
    return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 400 });
  }

  const svc = createMeetupsDb();
  try {
    if (body.action === 'arrive') {
      const part = await checkIn(svc, user.id, body.meetupId);
      return NextResponse.json({ participant: part, message: MEETUP_COPY.arrivedState });
    }
    if (body.action === 'safe') {
      const part = await confirmSafe(svc, user.id, body.meetupId);
      return NextResponse.json({ participant: part, message: MEETUP_COPY.safeState });
    }
    if (body.action === 'extend') {
      const minutes = body.minutes === 60 ? 60 : 30;
      const part = await extendMeetup(svc, user.id, body.meetupId, minutes);
      const until = part.extended_until
        ? new Date(part.extended_until).toLocaleTimeString('en-NG', {
            hour: 'numeric',
            minute: '2-digit',
            hour12: true,
            timeZone: 'Africa/Lagos',
          })
        : '';
      return NextResponse.json({
        participant: part,
        message: MEETUP_COPY.extendedNote.replace('{time}', until),
      });
    }
    return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 400 });
  } catch (e) {
    if (e instanceof MeetupError) {
      const status = e.code === 'not_participant' ? 404 : 400;
      return NextResponse.json({ error: meetupErrorMessage(e.code) }, { status });
    }
    return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 500 });
  }
}
