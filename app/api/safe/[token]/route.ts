import { NextRequest, NextResponse } from 'next/server';
import { createMeetupsDb, type MeetupRow } from '@/lib/meetups/server';
import { MEETUP_COPY } from '@/lib/meetups/copy';
import { hashToken, planSummary } from '@/lib/meetups/safety';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

/**
 * GET /api/safe/[token]
 * The public resolver behind the shared plan page. No session:
 * the raw token is the credential and only its hash is stored.
 * A live link returns only the plan basics (venue name and
 * address, the date and time window, the member's first name)
 * and stamps last_viewed_at. An expired link and an unknown
 * token each answer with one plain sentence.
 */
export async function GET(
  _req: NextRequest,
  { params }: { params: { token: string } }
) {
  const token = params.token ?? '';
  if (!token || token.length < 16) {
    return NextResponse.json({ error: MEETUP_COPY.safeInvalid }, { status: 404 });
  }
  const svc = createMeetupsDb();
  const { data } = await svc
    .from('meetup_shares')
    .select('id, meetup_id, user_id, expires_at')
    .eq('token_hash', hashToken(token))
    .maybeSingle();
  const share = data as {
    id: string;
    meetup_id: string;
    user_id: string;
    expires_at: string;
  } | null;
  if (!share) {
    return NextResponse.json({ error: MEETUP_COPY.safeInvalid }, { status: 404 });
  }
  if (new Date(share.expires_at).getTime() <= Date.now()) {
    return NextResponse.json({ error: MEETUP_COPY.safeExpired }, { status: 410 });
  }

  const { data: meetupData } = await svc
    .from('meetups')
    .select('*')
    .eq('id', share.meetup_id)
    .maybeSingle();
  if (!meetupData) {
    return NextResponse.json({ error: MEETUP_COPY.safeInvalid }, { status: 404 });
  }
  const meetup = meetupData as MeetupRow;
  if (meetup.status === 'cancelled') {
    return NextResponse.json({ error: MEETUP_COPY.safeExpired }, { status: 410 });
  }

  await svc
    .from('meetup_shares')
    .update({ last_viewed_at: new Date().toISOString() })
    .eq('id', share.id);

  const summary = await planSummary(svc, meetup, share.user_id);
  return NextResponse.json({
    venueName: summary.venueName,
    venueAddress: summary.venueAddress,
    whenLine: summary.whenLine,
    memberFirstName: summary.memberFirstName,
  });
}
