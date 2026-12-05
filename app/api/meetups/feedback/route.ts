import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createMeetupsDb } from '@/lib/meetups/server';
import { MEETUP_COPY } from '@/lib/meetups/copy';
import { scanMeetupText } from '@/lib/meetups/scan';
import {
  loadMeetup,
  notifyAdminsSafety,
  raiseIncident,
  type MeetupFeedbackRow,
} from '@/lib/meetups/safety';

const OUTCOMES = ['met_safe', 'did_not_meet', 'felt_unsafe', 'behaved_badly'];

/**
 * POST /api/meetups/feedback  { meetupId, outcome, note? }
 * The private two-way check after a meetup. One row per
 * meetup per author (the table's unique pair enforces it);
 * the person it is about can never read it, there is no read
 * path for them. The note is contact scanned like chat text.
 *
 * Side effects: felt_unsafe raises a high severity incident
 * and pauses the other person's meetups for 14 days pending
 * admin review (an admin can lift it from the queue);
 * behaved_badly raises a normal severity incident. Neither is
 * ever shown to the other person.
 */
export async function POST(req: NextRequest) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

  const body = (await req.json().catch(() => null)) as {
    meetupId?: string;
    outcome?: string;
    note?: string;
  } | null;
  if (!body?.meetupId || !body.outcome || !OUTCOMES.includes(body.outcome)) {
    return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 400 });
  }
  const outcome = body.outcome as MeetupFeedbackRow['outcome'];
  const note = (body.note ?? '').trim().slice(0, 300);
  if (note && !scanMeetupText(note).clean) {
    return NextResponse.json({ error: MEETUP_COPY.blockedContact }, { status: 400 });
  }

  const svc = createMeetupsDb();
  const meetup = await loadMeetup(svc, body.meetupId);
  if (!meetup || (meetup.person_a !== user.id && meetup.person_b !== user.id)) {
    return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 404 });
  }
  const ended =
    meetup.status === 'completed' ||
    meetup.status === 'cancelled' ||
    new Date(meetup.ends_at).getTime() <= Date.now();
  if (!ended) {
    return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 400 });
  }
  const otherId = meetup.person_a === user.id ? meetup.person_b : meetup.person_a;

  const { data: existing } = await svc
    .from('meetup_feedback')
    .select('*')
    .eq('meetup_id', meetup.id)
    .eq('author_id', user.id)
    .maybeSingle();
  if (existing) {
    return NextResponse.json({ feedback: existing, message: MEETUP_COPY.feedbackDone });
  }

  const { data, error } = await svc
    .from('meetup_feedback')
    .insert({
      meetup_id: meetup.id,
      author_id: user.id,
      about_id: otherId,
      outcome,
      note: note || null,
    })
    .select('*')
    .single();
  if (error || !data) {
    return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 500 });
  }

  if (outcome === 'felt_unsafe' || outcome === 'behaved_badly') {
    const feltUnsafe = outcome === 'felt_unsafe';
    await raiseIncident(svc, {
      kind: feltUnsafe ? 'felt_unsafe' : 'report',
      severity: feltUnsafe ? 'high' : 'normal',
      meetupId: meetup.id,
      subjectId: otherId,
      reporterId: user.id,
      details: feltUnsafe
        ? 'A member said they felt unsafe at this meetup (private feedback).'
        : 'A member said the other person behaved badly at this meetup (private feedback).',
    }).catch(() => null);
    if (feltUnsafe) {
      const until = new Date(Date.now() + 14 * 86_400_000).toISOString();
      const { data: profile } = await svc
        .from('profiles')
        .select('meetup_suspended_until')
        .eq('id', otherId)
        .maybeSingle();
      const current = (profile as { meetup_suspended_until?: string | null } | null)
        ?.meetup_suspended_until;
      if (!current || new Date(current).getTime() < new Date(until).getTime()) {
        await svc
          .from('profiles')
          .update({ meetup_suspended_until: until })
          .eq('id', otherId);
      }
      await notifyAdminsSafety(svc, {
        title: 'Safety: a member felt unsafe',
        body: 'Private feedback on a meetup says a member felt unsafe. The other person\u2019s meetups are paused for 14 days pending review.',
        link: '/admin/meetups',
      });
    }
  }

  return NextResponse.json({ feedback: data, message: MEETUP_COPY.feedbackThanks });
}
