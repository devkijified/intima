import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createMeetupsDb } from '@/lib/meetups/server';
import { MEETUP_COPY } from '@/lib/meetups/copy';
import {
  effectiveEnd,
  emergencyNumber,
  listContacts,
  loadMeetup,
  loadParticipant,
  type MeetupFeedbackRow,
} from '@/lib/meetups/safety';

/**
 * GET /api/meetups/safety-state?meetupId=
 * Everything the plan screen's safety card needs, for one of
 * the meetup's two people: both check-in states (each side
 * sees the other's arrived and safe state, never more), the
 * caller's extension count and deadline, the emergency number,
 * the caller's confirmed contacts for the share picker, and
 * the caller's own feedback if they already gave it. Anyone
 * else gets the plain failure sentence.
 */
export async function GET(req: NextRequest) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

  const meetupId = req.nextUrl.searchParams.get('meetupId');
  if (!meetupId) return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 400 });

  const svc = createMeetupsDb();
  const meetup = await loadMeetup(svc, meetupId);
  if (!meetup || (meetup.person_a !== user.id && meetup.person_b !== user.id)) {
    return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 404 });
  }
  const otherId = meetup.person_a === user.id ? meetup.person_b : meetup.person_a;

  const [mine, theirs, contacts, number, feedbackRes] = await Promise.all([
    loadParticipant(svc, meetup.id, user.id),
    loadParticipant(svc, meetup.id, otherId),
    listContacts(svc, user.id),
    emergencyNumber(svc),
    svc
      .from('meetup_feedback')
      .select('*')
      .eq('meetup_id', meetup.id)
      .eq('author_id', user.id)
      .maybeSingle(),
  ]);

  const now = Date.now();
  const startsAt = new Date(meetup.starts_at).getTime();
  const myEnd = effectiveEnd(meetup, mine).getTime();
  const live = meetup.status === 'confirmed' || meetup.status === 'active';

  return NextResponse.json({
    meetupStatus: meetup.status,
    emergencyNumber: number,
    mine: mine
      ? {
          arrivedAt: mine.arrived_at,
          safeConfirmedAt: mine.safe_confirmed_at,
          extendedUntil: mine.extended_until,
          extensionsUsed: mine.extensions_used,
        }
      : null,
    theirs: theirs
      ? { arrivedAt: theirs.arrived_at, safeConfirmedAt: theirs.safe_confirmed_at }
      : null,
    canCheckIn: live && !mine?.arrived_at && now >= startsAt - 30 * 60_000 && now <= myEnd,
    canConfirmSafe: live && !mine?.safe_confirmed_at,
    canExtend:
      live &&
      !mine?.safe_confirmed_at &&
      (mine?.extensions_used ?? 0) < 2 &&
      now <= myEnd + 30 * 60_000,
    canGiveFeedback:
      meetup.status === 'completed' ||
      meetup.status === 'cancelled' ||
      new Date(meetup.ends_at).getTime() <= now,
    contacts: contacts
      .filter((c) => c.confirmed_at && !c.declined_at)
      .map((c) => ({ id: c.id, name: c.name, channel: c.channel })),
    myFeedback: (feedbackRes.data as MeetupFeedbackRow | null) ?? null,
  });
}
