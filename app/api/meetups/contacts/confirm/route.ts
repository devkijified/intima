import { NextRequest, NextResponse } from 'next/server';
import { createMeetupsDb } from '@/lib/meetups/server';
import { MEETUP_COPY } from '@/lib/meetups/copy';
import { contactByToken, firstNameOf, loadProfileBasics } from '@/lib/meetups/safety';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

/**
 * /api/meetups/contacts/confirm
 * The public end of the trusted contact email link. No session:
 * the raw token in the link is the credential, and only its
 * hash is stored. GET reports who added the contact and the
 * current state; POST records accept or decline. Accepting is
 * what allows the contact to ever receive a plan or an alert.
 */
export async function GET(req: NextRequest) {
  const token = req.nextUrl.searchParams.get('token') ?? '';
  const svc = createMeetupsDb();
  const contact = await contactByToken(svc, token);
  if (!contact) {
    return NextResponse.json({ error: MEETUP_COPY.confirmInvalid }, { status: 404 });
  }
  const member = await loadProfileBasics(svc, contact.user_id);
  const memberFirstName = firstNameOf(member?.display_name ?? null, member?.full_name ?? null);
  return NextResponse.json({
    memberFirstName,
    contactName: contact.name,
    state: contact.declined_at ? 'declined' : contact.confirmed_at ? 'confirmed' : 'pending',
  });
}

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as {
    token?: string;
    decision?: string;
  } | null;
  if (!body?.token || (body.decision !== 'accept' && body.decision !== 'decline')) {
    return NextResponse.json({ error: MEETUP_COPY.confirmInvalid }, { status: 400 });
  }
  const svc = createMeetupsDb();
  const contact = await contactByToken(svc, body.token);
  if (!contact) {
    return NextResponse.json({ error: MEETUP_COPY.confirmInvalid }, { status: 404 });
  }
  const nowIso = new Date().toISOString();
  const patch =
    body.decision === 'accept'
      ? { confirmed_at: contact.confirmed_at ?? nowIso, declined_at: null }
      : { declined_at: contact.declined_at ?? nowIso, confirmed_at: null };
  const { error } = await svc.from('trusted_contacts').update(patch).eq('id', contact.id);
  if (error) {
    return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 500 });
  }
  return NextResponse.json({ ok: true, state: body.decision === 'accept' ? 'confirmed' : 'declined' });
}
