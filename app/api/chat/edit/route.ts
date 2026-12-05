import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { serviceDb } from '@/lib/supabase/service';
import { MEETUP_COPY } from '@/lib/meetups/copy';
import { CHAT_COPY } from '@/lib/content/copy';
import { scanMeetupText } from '@/lib/meetups/scan';
import { scanForLeaksV2 } from '@/lib/moderation/contactCheck';

const MSG_COLS =
  'id, sender_id, body, created_at, media_url, media_type, ppv_price_coins, unlocked_by, view_once, read_at, delivered_at, edited_at, deleted_at, reply_to_id, reply_snapshot, media_duration_seconds';

const EDIT_WINDOW_MS = 15 * 60_000;

/**
 * POST /api/chat/edit
 * The server edit path for thread messages. Migration 112 took
 * the direct client update grant on messages.body and edited_at
 * away, so an edit lands only through here: session, ownership
 * (only the sender edits), the 15 minute window, the same
 * writable rule as /api/chat/send for the thread, the same rate
 * limit, then the scans (scanMeetupText in meetup threads,
 * scanForLeaksV2 everywhere else). The write runs on the service
 * role and stamps edited_at. Refusals carry the same plain
 * sentences chat/send uses.
 */
export async function POST(req: NextRequest) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

  const body = (await req.json().catch(() => null)) as {
    messageId?: string;
    body?: string;
  } | null;
  const text = (body?.body ?? '').trim().slice(0, 1000);
  if (!body?.messageId || !text) {
    return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 400 });
  }

  const svc = serviceDb();
  const { data: msg } = await svc
    .from('messages')
    .select('id, connection_id, sender_id, created_at, deleted_at')
    .eq('id', body.messageId)
    .maybeSingle();
  if (!msg || (msg as { deleted_at?: string | null }).deleted_at) {
    return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 404 });
  }
  const message = msg as {
    id: string;
    connection_id: string;
    sender_id: string;
    created_at: string;
  };
  if (message.sender_id !== user.id) {
    return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 403 });
  }
  if (Date.now() - new Date(message.created_at).getTime() > EDIT_WINDOW_MS) {
    return NextResponse.json({ error: CHAT_COPY.editWindowClosed }, { status: 400 });
  }

  const { data: conn } = await svc
    .from('connections')
    .select('id, client_id, provider_id, status, kind, meetup_id, legacy_chat_until')
    .eq('id', message.connection_id)
    .maybeSingle();
  if (
    !conn ||
    ((conn as { client_id: string }).client_id !== user.id &&
      (conn as { provider_id: string }).provider_id !== user.id)
  ) {
    return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 403 });
  }
  const thread = conn as {
    id: string;
    client_id: string;
    provider_id: string;
    status: string;
    kind: string;
    meetup_id: string | null;
    legacy_chat_until: string | null;
  };
  const otherId = thread.client_id === user.id ? thread.provider_id : thread.client_id;
  const isMeetup = thread.kind === 'meetup';

  // The thread writable rule, identical to chat/send.
  if (thread.status !== 'active') {
    return NextResponse.json({ error: MEETUP_COPY.chatClosed }, { status: 403 });
  }
  if (!isMeetup && thread.legacy_chat_until) {
    if (new Date(thread.legacy_chat_until).getTime() <= Date.now()) {
      return NextResponse.json({ error: MEETUP_COPY.chatClosed }, { status: 403 });
    }
  }
  if (isMeetup) {
    if (!thread.meetup_id) {
      return NextResponse.json({ error: MEETUP_COPY.chatClosed }, { status: 403 });
    }
    const { data: meetup } = await svc
      .from('meetups')
      .select('status')
      .eq('id', thread.meetup_id)
      .maybeSingle();
    const meetupStatus = (meetup as { status?: string } | null)?.status;
    if (meetupStatus !== 'confirmed' && meetupStatus !== 'active') {
      return NextResponse.json({ error: MEETUP_COPY.chatClosed }, { status: 403 });
    }
    const { data: blocked } = await svc.rpc('is_blocked_between', {
      a: user.id,
      b: otherId,
    });
    if (blocked === true) {
      return NextResponse.json({ error: MEETUP_COPY.chatClosed }, { status: 403 });
    }
  }

  // Rate limit: 8 messages per 10 seconds per member per thread,
  // the same rule a fresh send is held to.
  const since = new Date(Date.now() - 10_000).toISOString();
  const { count } = await svc
    .from('messages')
    .select('id', { count: 'exact', head: true })
    .eq('connection_id', thread.id)
    .eq('sender_id', user.id)
    .gte('created_at', since);
  if ((count ?? 0) >= 8) {
    return NextResponse.json({ error: MEETUP_COPY.tooFast }, { status: 429 });
  }

  // Scans: the meetup scanner in meetup threads, the V2 scanner
  // in the rest. Both refuse with the sentences chat/send uses.
  if (isMeetup) {
    const scan = scanMeetupText(text);
    if (!scan.clean) {
      if (scan.kind === 'solicitation') {
        const { error: incidentError } = await svc.from('safety_incidents').insert({
          kind: 'solicitation',
          severity: 'normal',
          meetup_id: thread.meetup_id,
          subject_id: user.id,
          reporter_id: otherId,
          details: 'Solicitation scan hit in a meetup thread message edit.',
        });
        if (incidentError) {
          console.error('[chat/edit] solicitation hit (incident insert failed)', {
            connectionId: thread.id,
            senderId: user.id,
          });
        }
        return NextResponse.json({ error: MEETUP_COPY.blockedMoney }, { status: 400 });
      }
      return NextResponse.json({ error: MEETUP_COPY.blockedContact }, { status: 400 });
    }
  } else {
    const scan = scanForLeaksV2(text);
    if (scan.leaks.length > 0) {
      return NextResponse.json({ error: MEETUP_COPY.blockedContact }, { status: 400 });
    }
    if (scan.solicitation) {
      return NextResponse.json({ error: MEETUP_COPY.blockedMoney }, { status: 400 });
    }
  }

  const { data: row, error } = await svc
    .from('messages')
    .update({ body: text, edited_at: new Date().toISOString() })
    .eq('id', message.id)
    .select(MSG_COLS)
    .single();
  if (error || !row) {
    return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 500 });
  }
  return NextResponse.json({ message: row });
}
