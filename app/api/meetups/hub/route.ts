import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import {
  createMeetupsDb,
  loadPublicPerson,
  loadVenue,
  type MeetupRequestRow,
  type MeetupRow,
  type PublicPerson,
  type SafeVenueRow,
} from '@/lib/meetups/server';

/**
 * GET /api/meetups/hub
 * Everything the /meetups hub renders, assembled on the service
 * client after the session check: incoming waiting requests,
 * outgoing requests, upcoming meetups and past meetups, each
 * with the other person's display facts and the venue. A
 * request whose answer window has passed is shown as expired
 * here (the row itself flips lazily in the database the next
 * time a function touches it); a decline and an expiry are
 * returned in the same shape, because they must read
 * identically to the requester.
 */
export async function GET() {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

  const svc = createMeetupsDb();
  const nowIso = new Date().toISOString();

  const [incomingRes, outgoingRes, meetupsRes] = await Promise.all([
    svc
      .from('meetup_requests')
      .select('*')
      .eq('recipient_id', user.id)
      .eq('status', 'pending')
      .order('created_at', { ascending: false }),
    svc
      .from('meetup_requests')
      .select('*')
      .eq('requester_id', user.id)
      .in('status', ['pending', 'accepted', 'declined', 'expired', 'cancelled'])
      .order('created_at', { ascending: false })
      .limit(50),
    svc
      .from('meetups')
      .select('*')
      .or(`person_a.eq.${user.id},person_b.eq.${user.id}`)
      .order('starts_at', { ascending: false })
      .limit(100),
  ]);

  const personCache = new Map<string, PublicPerson | null>();
  const venueCache = new Map<string, SafeVenueRow | null>();
  const person = async (id: string) => {
    if (!personCache.has(id)) personCache.set(id, await loadPublicPerson(svc, id));
    return personCache.get(id) ?? null;
  };
  const venue = async (id: string) => {
    if (!venueCache.has(id)) venueCache.set(id, await loadVenue(svc, id));
    return venueCache.get(id) ?? null;
  };

  const decorateRequest = async (row: MeetupRequestRow, otherId: string) => ({
    request: row,
    displayStatus:
      row.status === 'pending' && row.expires_at <= nowIso ? 'expired' : row.status,
    other: await person(otherId),
    venue: await venue(row.venue_id),
  });

  const incoming = [];
  for (const row of (incomingRes.data as MeetupRequestRow[] | null) ?? []) {
    if (row.expires_at <= nowIso) continue;
    incoming.push(await decorateRequest(row, row.requester_id));
  }
  const outgoing = [];
  for (const row of (outgoingRes.data as MeetupRequestRow[] | null) ?? []) {
    outgoing.push(await decorateRequest(row, row.recipient_id));
  }

  const upcoming = [];
  const past = [];
  for (const row of (meetupsRes.data as MeetupRow[] | null) ?? []) {
    const otherId = row.person_a === user.id ? row.person_b : row.person_a;
    const item = {
      meetup: row,
      other: await person(otherId),
      venue: await venue(row.venue_id),
    };
    const isPast =
      row.status === 'completed' ||
      row.status === 'cancelled' ||
      row.ends_at <= nowIso;
    if (isPast) past.push(item);
    else upcoming.push(item);
  }
  upcoming.reverse();

  return NextResponse.json({ incoming, outgoing, upcoming, past });
}
