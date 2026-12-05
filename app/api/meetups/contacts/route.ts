import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createMeetupsDb, meetupErrorMessage, MeetupError } from '@/lib/meetups/server';
import { MEETUP_COPY } from '@/lib/meetups/copy';
import {
  addContact,
  contactValueError,
  listContacts,
  loadContact,
  resendContactConfirm,
} from '@/lib/meetups/safety';

/**
 * /api/meetups/contacts
 * A member's own trusted contacts (Phase 3). GET lists them,
 * POST adds one ({ name, channel, value }) or resends a
 * confirmation ({ action: 'resend', id }), DELETE ?id= removes
 * one. Adding validates the value as an email or a phone
 * number shape here, and the database trigger enforces the
 * 3 contact cap on every write path. A new contact receives
 * nothing until they confirm through the emailed link.
 */
export async function GET() {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

  const svc = createMeetupsDb();
  const contacts = await listContacts(svc, user.id);
  return NextResponse.json({ contacts });
}

export async function POST(req: NextRequest) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

  const body = (await req.json().catch(() => null)) as {
    action?: string;
    id?: string;
    name?: string;
    channel?: string;
    value?: string;
  } | null;
  if (!body) return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 400 });

  const svc = createMeetupsDb();

  if (body.action === 'resend') {
    if (!body.id) return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 400 });
    const contact = await loadContact(svc, body.id);
    if (!contact || contact.user_id !== user.id || contact.confirmed_at) {
      return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 404 });
    }
    try {
      const row = await resendContactConfirm(svc, contact);
      return NextResponse.json({ contact: row, message: MEETUP_COPY.contactResent });
    } catch {
      return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 500 });
    }
  }

  const name = (body.name ?? '').trim().slice(0, 60);
  const channel = body.channel === 'whatsapp' ? 'whatsapp' : 'email';
  const value = (body.value ?? '').trim().slice(0, 120);
  if (!name) {
    return NextResponse.json({ error: MEETUP_COPY.contactNameNeeded }, { status: 400 });
  }
  const valueError = contactValueError(channel, value);
  if (valueError) {
    return NextResponse.json({ error: valueError }, { status: 400 });
  }

  try {
    const row = await addContact(svc, user.id, { name, channel, value });
    return NextResponse.json({ contact: row, message: MEETUP_COPY.contactAdded });
  } catch (e) {
    if (e instanceof Error && e.message === 'contact_limit') {
      return NextResponse.json({ error: MEETUP_COPY.contactLimit }, { status: 400 });
    }
    if (e instanceof MeetupError) {
      return NextResponse.json({ error: meetupErrorMessage(e.code) }, { status: 400 });
    }
    return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

  const id = req.nextUrl.searchParams.get('id');
  if (!id) return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 400 });

  const svc = createMeetupsDb();
  const { error } = await svc
    .from('trusted_contacts')
    .delete()
    .eq('id', id)
    .eq('user_id', user.id);
  if (error) return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 500 });
  return NextResponse.json({ ok: true, message: MEETUP_COPY.contactRemoved });
}
