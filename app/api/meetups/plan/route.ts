import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import {
  createMeetupsDb,
  loadPublicPerson,
  loadVenue,
  type MeetupRow,
} from '@/lib/meetups/server';
import { MEETUP_COPY } from '@/lib/meetups/copy';

/**
 * GET /api/meetups/plan?id=<meetup id>
 * One meetup plan for one of its two people: the meetup, the
 * venue, the other person's display facts, and the change
 * limit. Anyone else gets the plain failure sentence, never
 * the plan.
 */
export async function GET(req: NextRequest) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

  const id = req.nextUrl.searchParams.get('id');
  if (!id) return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 400 });

  const svc = createMeetupsDb();
  const { data } = await svc.from('meetups').select('*').eq('id', id).maybeSingle();
  const meetup = data as MeetupRow | null;
  if (!meetup || (meetup.person_a !== user.id && meetup.person_b !== user.id)) {
    return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 404 });
  }

  const otherId = meetup.person_a === user.id ? meetup.person_b : meetup.person_a;
  const [other, venue, settingsRes] = await Promise.all([
    loadPublicPerson(svc, otherId),
    loadVenue(svc, meetup.venue_id),
    svc.from('platform_settings').select('value').eq('key', 'meetup_max_changes').maybeSingle(),
  ]);
  const maxChangesRaw = Number(
    (settingsRes.data as { value?: unknown } | null)?.value
  );
  const maxChanges = Number.isFinite(maxChangesRaw) && maxChangesRaw > 0 ? maxChangesRaw : 2;

  let pendingVenue = null;
  if (meetup.pending_change) {
    pendingVenue = await loadVenue(svc, meetup.pending_change.venue_id);
  }

  return NextResponse.json({ meetup, other, venue, pendingVenue, maxChanges, me: user.id });
}
