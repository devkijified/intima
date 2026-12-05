import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import {
  createMeetupsDb,
  respondRequest,
  MeetupError,
  meetupErrorMessage,
} from '@/lib/meetups/server';
import { MEETUP_COPY } from '@/lib/meetups/copy';

/**
 * POST /api/meetups/respond
 * Body: { requestId, accept }
 * Accept creates the meetup and its chat thread inside
 * respond_meetup_request. Decline stores no reason and sends
 * the requester nothing: a decline and an expiry read
 * identically on their side.
 */
export async function POST(req: NextRequest) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

  const body = (await req.json().catch(() => null)) as {
    requestId?: string;
    accept?: boolean;
  } | null;
  if (!body?.requestId || typeof body.accept !== 'boolean') {
    return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 400 });
  }

  const svc = createMeetupsDb();
  try {
    const result = await respondRequest(svc, user.id, body.requestId, body.accept);
    return NextResponse.json(result);
  } catch (e) {
    if (e instanceof MeetupError) {
      const status =
        e.code === 'expired'
          ? 410
          : e.code === 'unavailable'
            ? 403
            : e.code === 'bad_plan'
              ? 400
              : 500;
      return NextResponse.json(
        { error: meetupErrorMessage(e.code) },
        { status }
      );
    }
    return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 500 });
  }
}
