import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createMeetupsDb } from '@/lib/meetups/server';
import { MEETUP_COPY } from '@/lib/meetups/copy';
import {
  emailShareLink,
  getSettingNumber,
  hashToken,
  loadContact,
  loadMeetup,
  loadParticipant,
  newRawToken,
  planSummary,
} from '@/lib/meetups/safety';

/**
 * POST /api/meetups/share  { meetupId, contactId }
 * Share one plan with one of the member's confirmed trusted
 * contacts. Only the token hash is stored; the raw token goes
 * into the emailed link and nowhere else. The link stays live
 * until trusted_link_ttl_hours after the meetup ends. Only
 * email contacts can receive a share today: WhatsApp is stored
 * as a channel but is not configured, so it is refused with a
 * plain sentence.
 */
export async function POST(req: NextRequest) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

  const body = (await req.json().catch(() => null)) as {
    meetupId?: string;
    contactId?: string;
  } | null;
  if (!body?.meetupId || !body?.contactId) {
    return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 400 });
  }

  const svc = createMeetupsDb();
  const meetup = await loadMeetup(svc, body.meetupId);
  if (!meetup || (meetup.person_a !== user.id && meetup.person_b !== user.id)) {
    return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 404 });
  }
  if (meetup.status === 'cancelled') {
    return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 400 });
  }

  const contact = await loadContact(svc, body.contactId);
  if (!contact || contact.user_id !== user.id || !contact.confirmed_at || contact.declined_at) {
    return NextResponse.json({ error: MEETUP_COPY.shareNoContacts }, { status: 400 });
  }
  if (contact.channel !== 'email') {
    return NextResponse.json({ error: MEETUP_COPY.shareWhatsappUnavailable }, { status: 400 });
  }

  const participant = await loadParticipant(svc, meetup.id, user.id);
  const ownEnd = participant?.extended_until
    ? new Date(participant.extended_until).getTime()
    : new Date(meetup.ends_at).getTime();
  const ttlHours = await getSettingNumber(svc, 'trusted_link_ttl_hours', 24);
  const expiresAt = new Date(ownEnd + ttlHours * 3_600_000).toISOString();

  const rawToken = newRawToken();
  const { error } = await svc.from('meetup_shares').insert({
    meetup_id: meetup.id,
    user_id: user.id,
    contact_id: contact.id,
    token_hash: hashToken(rawToken),
    expires_at: expiresAt,
    sent_at: new Date().toISOString(),
  });
  if (error) {
    return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 500 });
  }

  const summary = await planSummary(svc, meetup, user.id);
  await emailShareLink(contact, summary, rawToken).catch(() => {});

  return NextResponse.json({
    ok: true,
    message: MEETUP_COPY.shareSent.replace('{name}', contact.name),
  });
}
