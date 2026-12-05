import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createMeetupsDb, blockPerson, MeetupError } from '@/lib/meetups/server';
import { MEETUP_COPY } from '@/lib/meetups/copy';

/**
 * POST /api/meetups/block
 * Body: { userId }
 * Blocking from a meetup surface: waiting requests between the
 * pair are cancelled silently and upcoming meetups between the
 * pair are cancelled. The blocked person is never told.
 */
export async function POST(req: NextRequest) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

  const body = (await req.json().catch(() => null)) as { userId?: string } | null;
  if (!body?.userId || body.userId === user.id) {
    return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 400 });
  }

  const svc = createMeetupsDb();
  try {
    await blockPerson(svc, user.id, body.userId);
    return NextResponse.json({ ok: true, message: MEETUP_COPY.blockedNote });
  } catch (e) {
    if (e instanceof MeetupError) {
      return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 500 });
    }
    return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 500 });
  }
}
