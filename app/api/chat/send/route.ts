import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { serviceDb } from '@/lib/supabase/service';
import { MEETUP_COPY } from '@/lib/meetups/copy';
import { scanMeetupText } from '@/lib/meetups/scan';
import { CHAT_COPY } from '@/lib/content/copy';
import { notifyNewMessage, type NewMessageKind } from '@/lib/chat/server';

const MSG_COLS =
  'id, sender_id, body, created_at, media_url, media_type, ppv_price_coins, unlocked_by, view_once, read_at, delivered_at, edited_at, deleted_at, reply_to_id, reply_snapshot, media_duration_seconds, client_id, waveform';

/**
 * POST /api/chat/send
 * The server send path for thread messages. Meetup threads send
 * ONLY through here: migration 110 narrowed the messages insert
 * policy to legacy threads, so a direct client insert into a
 * meetup thread is refused by the database.
 *
 * Checks, in order: session, thread membership, the thread
 * writable rule (an active thread; a legacy thread inside its
 * grace window; a meetup thread whose meetup is confirmed or
 * active), the per member rate limit (8 messages per 10
 * seconds), the meetup restrictions (no locked media, no
 * disappearing or view once messages, so the evidence survives
 * for safety reports), then the contact and solicitation scans.
 * Legacy threads run the same scans through the V2 scanner
 * (scanMeetupText wraps it); the meetup-only restrictions and
 * the solicitation incident record stay meetup-only. After the
 * write, the other side is notified by notifyNewMessage with
 * fixed push copy only.
 *
 * Phase 6: a send may carry a client_id from the offline
 * outbox. An id that already landed returns its stored row
 * instead of inserting a copy, so retries and outbox flushes
 * (meetup threads included, through this same route) can never
 * duplicate a message. Voice sends may also carry the waveform
 * peaks the voice-finalize route computed.
 */
export async function POST(req: NextRequest) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

  const body = (await req.json().catch(() => null)) as {
    connectionId?: string;
    body?: string;
    mediaUrl?: string | null;
    mediaType?: string | null;
    mediaDurationSeconds?: number | null;
    replyToId?: string | null;
    replySnapshot?: Record<string, unknown> | null;
    viewOnce?: boolean;
    expiresAt?: string | null;
    ppvPriceCoins?: number | null;
    clientId?: string | null;
    waveform?: number[] | null;
  } | null;
  if (!body?.connectionId) {
    return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 400 });
  }

  const text = (body.body ?? '').slice(0, 1000);
  const hasMedia = typeof body.mediaUrl === 'string' && body.mediaUrl.length > 0;
  if (!text && !hasMedia) {
    return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 400 });
  }
  // Chat media lives in the private bucket under the sender's
  // own folder (see the thread page upload helpers). A path
  // outside that folder is not the sender's upload.
  if (hasMedia && !(body.mediaUrl as string).startsWith(`${user.id}/`)) {
    return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 400 });
  }

  const svc = serviceDb();
  const { data: conn } = await svc
    .from('connections')
    .select('id, client_id, provider_id, status, kind, meetup_id, legacy_chat_until')
    .eq('id', body.connectionId)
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

  // The thread writable rule.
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
    // Locked media is never part of a meetup chat.
    if (body.ppvPriceCoins != null) {
      return NextResponse.json({ error: MEETUP_COPY.lockedNotAllowed }, { status: 400 });
    }
    // Neither are disappearing or view once messages: what is
    // said in a meetup thread must survive for safety reports.
    if (body.expiresAt || body.viewOnce) {
      return NextResponse.json({ error: CHAT_COPY.meetupEphemeral }, { status: 400 });
    }
  }

  // Blocks close a meetup thread to both sides.
  if (isMeetup) {
    const { data: blocked } = await svc.rpc('is_blocked_between', {
      a: user.id,
      b: otherId,
    });
    if (blocked === true) {
      return NextResponse.json({ error: MEETUP_COPY.chatClosed }, { status: 403 });
    }
  }

  // Offline outbox dedupe (Phase 6): a send carries the
  // client_id the composer minted for it. If that id already
  // landed (the first attempt succeeded but its response was
  // lost, or the outbox flushed twice), return the stored row
  // and stop: no second copy, no second push, no rate limit
  // charge. The partial unique index on (connection_id,
  // sender_id, client_id) in migration 117 backs this.
  const clientId =
    typeof body.clientId === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.clientId)
      ? body.clientId
      : null;
  if (clientId) {
    const { data: existing } = await svc
      .from('messages')
      .select(MSG_COLS)
      .eq('connection_id', thread.id)
      .eq('sender_id', user.id)
      .eq('client_id', clientId)
      .maybeSingle();
    if (existing) {
      return NextResponse.json({ message: existing });
    }
  }
  // Voice note peaks, computed server-side at finalize time.
  // Sanitised hard: at most 64 entries, whole numbers 0 to 100.
  const waveform = Array.isArray(body.waveform)
    ? body.waveform
        .slice(0, 64)
        .map((v) => Math.max(0, Math.min(100, Math.round(Number(v) || 0))))
    : null;

  // Rate limit: 8 messages per 10 seconds per member per thread.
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

  // Scans run on the text of the message. Media labels (Photo,
  // Voice note) scan clean by construction.
  if (text) {
    const scan = scanMeetupText(text);
    if (!scan.clean) {
      if (scan.kind === 'solicitation') {
        if (isMeetup) {
          // Phase 3's safety_incidents table records the hit;
          // either way the message is refused and nothing is
          // stored in the thread.
          const { error: incidentError } = await svc.from('safety_incidents').insert({
            kind: 'solicitation',
            severity: 'normal',
            meetup_id: thread.meetup_id,
            subject_id: user.id,
            reporter_id: otherId,
            details: 'Solicitation scan hit in a meetup thread message.',
          });
          if (incidentError) {
            console.error('[chat/send] solicitation hit (incident table pending)', {
              connectionId: thread.id,
              senderId: user.id,
            });
          }
        }
        return NextResponse.json({ error: MEETUP_COPY.blockedMoney }, { status: 400 });
      }
      return NextResponse.json({ error: MEETUP_COPY.blockedContact }, { status: 400 });
    }
  }

  const { data: row, error } = await svc
    .from('messages')
    .insert({
      connection_id: thread.id,
      sender_id: user.id,
      body: text || (body.mediaType === 'audio' ? 'Voice note' : 'Photo'),
      ...(hasMedia ? { media_url: body.mediaUrl, media_type: body.mediaType ?? null } : {}),
      ...(typeof body.mediaDurationSeconds === 'number'
        ? { media_duration_seconds: body.mediaDurationSeconds }
        : {}),
      ...(body.replyToId
        ? { reply_to_id: body.replyToId, reply_snapshot: body.replySnapshot ?? null }
        : {}),
      ...(body.viewOnce ? { view_once: true } : {}),
      ...(body.expiresAt ? { expires_at: body.expiresAt } : {}),
      ...(clientId ? { client_id: clientId } : {}),
      ...(waveform && waveform.length > 0 ? { waveform } : {}),
      ...(!isMeetup && body.ppvPriceCoins != null
        ? { ppv_price_coins: body.ppvPriceCoins }
        : {}),
    })
    .select(MSG_COLS)
    .single();
  if (error || !row) {
    // A concurrent flush of the same outbox entry can lose the
    // race to the unique index; the winner's row is the answer.
    if (clientId && (error as { code?: string } | null)?.code === '23505') {
      const { data: winner } = await svc
        .from('messages')
        .select(MSG_COLS)
        .eq('connection_id', thread.id)
        .eq('sender_id', user.id)
        .eq('client_id', clientId)
        .maybeSingle();
      if (winner) {
        return NextResponse.json({ message: winner });
      }
    }
    return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 500 });
  }

  // The push goes from here, never from the sender's tab, and
  // carries fixed copy only (see notifyNewMessage).
  const kind: NewMessageKind =
    body.mediaType === 'audio' ? 'voice' : hasMedia ? 'photo' : 'text';
  await notifyNewMessage(thread, user.id, kind);

  return NextResponse.json({ message: row });
}
