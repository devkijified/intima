import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createMeetupsDb } from '@/lib/meetups/server';
import { MEETUP_COPY } from '@/lib/meetups/copy';
import {
  emailConfirmedContacts,
  emergencyNumber,
  loadMeetup,
  notifyAdminsSafety,
  planSummary,
  raiseIncident,
} from '@/lib/meetups/safety';

/**
 * POST /api/meetups/panic  { meetupId }
 * The Get help now action. raise_incident makes it idempotent
 * per meetup per member per minute: a second press inside the
 * same minute returns the same incident flagged created=false,
 * and no second alert goes out. A fresh incident notifies
 * every admin (in-app, push and email through safety_alert)
 * and emails the member's confirmed trusted contacts the plan
 * summary with needs-help wording. It never shares location.
 * A block between the two people can never disable this: the
 * route checks only that the caller is one of the two people
 * on the plan.
 */
export async function POST(req: NextRequest) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

  const body = (await req.json().catch(() => null)) as { meetupId?: string } | null;
  if (!body?.meetupId) {
    return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 400 });
  }

  const svc = createMeetupsDb();
  const meetup = await loadMeetup(svc, body.meetupId);
  if (!meetup || (meetup.person_a !== user.id && meetup.person_b !== user.id)) {
    return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 404 });
  }
  if (meetup.status === 'cancelled' || meetup.status === 'completed') {
    return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 400 });
  }
  const otherId = meetup.person_a === user.id ? meetup.person_b : meetup.person_a;

  let incident;
  try {
    incident = await raiseIncident(svc, {
      kind: 'panic',
      severity: 'high',
      meetupId: meetup.id,
      subjectId: otherId,
      reporterId: user.id,
      details: 'A member pressed Get help now on a meetup plan.',
    });
  } catch {
    return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 500 });
  }

  const number = await emergencyNumber(svc);
  if (incident.created === false) {
    return NextResponse.json({
      ok: true,
      already: true,
      emergencyNumber: number,
      message: MEETUP_COPY.panicAlready,
    });
  }

  const summary = await planSummary(svc, meetup, user.id);
  await notifyAdminsSafety(svc, {
    title: 'Safety alert: a member needs help',
    body: `${summary.memberFirstName} pressed Get help now on a meetup at ${summary.venueName}. Open the safety queue now.`,
    link: '/admin/meetups',
  });
  await emailConfirmedContacts(
    svc,
    user.id,
    (s) => ({
      subject: `${s.memberFirstName} needs help`,
      title: `${s.memberFirstName} needs help`,
      lines: [
        `${s.memberFirstName} pressed the help button during a meetup and may need you.`,
        `Place: ${s.venueName}${s.venueAddress ? `, ${s.venueAddress}` : ''}`,
        `When: ${s.whenLine}`,
        'Intima never shares live location. If you cannot reach them and you are worried, call the emergency number 112.',
      ],
    }),
    meetup
  ).catch(() => 0);

  return NextResponse.json({
    ok: true,
    already: false,
    emergencyNumber: number,
    message: MEETUP_COPY.panicSent.replace('{number}', number),
  });
}
