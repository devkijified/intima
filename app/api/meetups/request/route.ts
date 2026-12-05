import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import {
  createMeetupsDb,
  createRequest,
  MeetupError,
  meetupErrorMessage,
} from '@/lib/meetups/server';
import { MEETUP_COPY } from '@/lib/meetups/copy';
import { scanMeetupText } from '@/lib/meetups/scan';

function statusFor(code: MeetupError['code']): number {
  switch (code) {
    case 'not_vetted':
    case 'unavailable':
      return 403;
    case 'rate_limited':
    case 'cooling_down':
      return 429;
    case 'already_pending':
      return 409;
    case 'expired':
      return 410;
    case 'bad_plan':
      return 400;
    default:
      return 500;
  }
}

/**
 * POST /api/meetups/request
 * Body: { recipientId, venueId, startsAt, durationMinutes, intro? }
 * The intro passes the contact and solicitation scans here;
 * every eligibility rule runs inside create_meetup_request, and
 * every recipient-side refusal comes back as the one neutral
 * sentence. No fee exists anywhere in this flow.
 */
export async function POST(req: NextRequest) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

  const body = (await req.json().catch(() => null)) as {
    recipientId?: string;
    venueId?: string;
    startsAt?: string;
    durationMinutes?: number;
    intro?: string;
  } | null;
  if (
    !body?.recipientId ||
    !body?.venueId ||
    !body?.startsAt ||
    typeof body.durationMinutes !== 'number'
  ) {
    return NextResponse.json({ error: MEETUP_COPY.badPlan }, { status: 400 });
  }

  const intro = (body.intro ?? '').trim() || null;
  if (intro) {
    const scan = scanMeetupText(intro);
    if (!scan.clean) {
      return NextResponse.json(
        {
          error:
            scan.kind === 'solicitation'
              ? MEETUP_COPY.blockedMoney
              : MEETUP_COPY.blockedContact,
        },
        { status: 400 }
      );
    }
  }

  const svc = createMeetupsDb();
  try {
    const request = await createRequest(svc, {
      requesterId: user.id,
      recipientId: body.recipientId,
      venueId: body.venueId,
      startsAt: body.startsAt,
      durationMinutes: body.durationMinutes,
      intro,
    });
    return NextResponse.json({ request, message: MEETUP_COPY.sent });
  } catch (e) {
    if (e instanceof MeetupError) {
      return NextResponse.json(
        { error: meetupErrorMessage(e.code) },
        { status: statusFor(e.code) }
      );
    }
    return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 500 });
  }
}
