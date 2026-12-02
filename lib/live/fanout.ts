import type { SupabaseClient } from '@supabase/supabase-js';
import { notifyUsers } from '@/lib/push-server';

/**
 * The one live fanout (pack 5.1). Until now the start of a live
 * was announced from two places that had drifted apart: the
 * scheduled go-live route fanned out on the server (connections,
 * followers, Notify me, Remind me), while an instant start was
 * announced from the host studio in the browser and only ever
 * reached her active connections. Both routes now call
 * notifyLiveStarted, and the audience is the union of every
 * source, deduped so each person gets exactly one notification
 * per start:
 *
 *   1. clients with an active connection to the host
 *   2. broadcast followers (broadcast_follows)
 *   3. fan club members (effective subscriptions: active, or
 *      cancelled with the paid period still running)
 *   4. Notify me taps on this session (live_interests)
 *   5. Remind me promises on this session (live_reminders)
 *   6. recent gifters: anyone who sent her a gift in the last
 *      7 days (the rankings week window)
 *
 * Remind me is a one-shot promise: the fanout records a 'start'
 * row in live_reminders_sent for each reminded member and then
 * deletes the reminder rows, exactly as the go-live route did
 * inline before. Copy is the go-live route's wording, neutral,
 * with the naira sign written out where a price appears.
 */

export interface FanoutSession {
  id: string;
  provider_id: string;
  title: string;
  access_mode?: string | null;
  ticket_coins?: number | null;
  price_ngn?: number | null;
}

/** Recent gifters window: the rankings week, 7 days. */
const GIFTER_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

type Db = SupabaseClient;

async function hostDisplayName(db: Db, hostId: string): Promise<string> {
  const { data } = await db
    .from('profiles')
    .select('display_name')
    .eq('id', hostId)
    .maybeSingle();
  return (data as { display_name?: string } | null)?.display_name ?? 'A companion';
}

/**
 * Announce a live that has just started. Best effort in the same
 * way notifyUsers is: a failed audience read narrows the send,
 * it never throws back into the start that triggered it.
 * Returns how many people were notified.
 */
export async function notifyLiveStarted(
  db: Db,
  session: FanoutSession
): Promise<{ notified: number }> {
  const hostId = session.provider_id;
  const since = new Date(Date.now() - GIFTER_WINDOW_MS).toISOString();

  const [conns, follows, subs, interests, reminders, gifts, hostName] =
    await Promise.all([
      db
        .from('connections')
        .select('client_id')
        .eq('provider_id', hostId)
        .eq('status', 'active'),
      db.from('broadcast_follows').select('follower_id').eq('provider_id', hostId),
      db
        .from('subscriptions')
        .select('subscriber_id, status, current_period_end')
        .eq('provider_id', hostId),
      db.from('live_interests').select('user_id').eq('session_id', session.id),
      db
        .from('live_reminders')
        .select('id, user_id')
        .eq('scheduled_session_id', session.id),
      db
        .from('gift_transactions')
        .select('sender_id')
        .eq('recipient_id', hostId)
        .gte('created_at', since)
        .order('created_at', { ascending: false })
        .limit(2000),
      hostDisplayName(db, hostId),
    ]);

  // The union, in source order, one entry per person, the host
  // never notifies herself.
  const seen = new Set<string>([hostId]);
  const ids: string[] = [];
  const add = (id: string | null | undefined) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    ids.push(id);
  };
  for (const c of (conns.data ?? []) as { client_id: string }[]) add(c.client_id);
  for (const f of (follows.data ?? []) as { follower_id: string }[]) add(f.follower_id);
  const nowMs = Date.now();
  for (const s of (subs.data ?? []) as {
    subscriber_id: string;
    status: string;
    current_period_end: string;
  }[]) {
    const effective =
      s.status === 'active' ||
      (s.status === 'cancelled' &&
        new Date(s.current_period_end).getTime() > nowMs);
    if (effective) add(s.subscriber_id);
  }
  for (const r of (interests.data ?? []) as { user_id: string }[]) add(r.user_id);
  const reminderRows = (reminders.data ?? []) as { id: string; user_id: string }[];
  for (const r of reminderRows) add(r.user_id);
  for (const g of (gifts.data ?? []) as { sender_id: string }[]) add(g.sender_id);

  if (ids.length > 0) {
    await notifyUsers({
      userIds: ids,
      type: 'live_started',
      title: `${hostName} is live`,
      body:
        session.access_mode === 'fans'
          ? `${session.title}. Fans only: join her fan club to watch.`
          : (session.ticket_coins ?? 0) > 0
            ? `${session.title}. Join with a ${(session.ticket_coins ?? 0).toLocaleString()} coin ticket.`
            : (session.price_ngn ?? 0) > 0
              ? `${session.title}. Join for ₦${(session.price_ngn ?? 0).toLocaleString()}`
              : `${session.title}. Join free now`,
      link: `/live/${session.id}`,
    });
  }

  // Remind me bookkeeping: a 'start' delivery row per reminded
  // member (so the reminder cron can never re-send a start), then
  // the promise rows are deleted, sent or not, as they were when
  // this lived inline in the go-live route.
  if (reminderRows.length > 0) {
    await db.from('live_reminders_sent').upsert(
      reminderRows.map((r) => ({
        reminder_id: r.id,
        user_id: r.user_id,
        session_id: session.id,
        kind: 'start' as const,
      })),
      { onConflict: 'user_id,session_id,kind', ignoreDuplicates: true }
    );
    await db
      .from('live_reminders')
      .delete()
      .eq('scheduled_session_id', session.id);
  }

  return { notified: ids.length };
}

export type ReminderKind = 't30' | 't5';

const REMINDER_COPY: Record<ReminderKind, (hostName: string) => string> = {
  t30: (hostName) => `Live soon: ${hostName} starts in about 30 minutes.`,
  t5: (hostName) => `Live in 5 minutes: ${hostName} is about to start.`,
};

/**
 * Send one scheduled reminder kind to a session's Remind me
 * members. Insert-first idempotency: each member's delivery row
 * is claimed in live_reminders_sent before anyone is notified,
 * and only members whose claim landed are sent to. A second run
 * inside the same window therefore sends nothing, and if a send
 * fails after its claim, the member is skipped this once rather
 * than retried forever (the start fanout still reaches them).
 */
export async function notifyLiveReminder(
  db: Db,
  session: FanoutSession,
  kind: ReminderKind
): Promise<{ sent: number; skipped: number }> {
  const [{ data: reminderData }, hostName] = await Promise.all([
    db
      .from('live_reminders')
      .select('id, user_id')
      .eq('scheduled_session_id', session.id),
    hostDisplayName(db, session.provider_id),
  ]);
  const rows = (reminderData ?? []) as { id: string; user_id: string }[];

  const claimed: string[] = [];
  let skipped = 0;
  for (const r of rows) {
    if (r.user_id === session.provider_id) {
      skipped += 1;
      continue;
    }
    const { data: inserted } = await db
      .from('live_reminders_sent')
      .upsert(
        {
          reminder_id: r.id,
          user_id: r.user_id,
          session_id: session.id,
          kind,
        },
        { onConflict: 'user_id,session_id,kind', ignoreDuplicates: true }
      )
      .select('id');
    if (inserted && inserted.length > 0) {
      claimed.push(r.user_id);
    } else {
      skipped += 1;
    }
  }

  if (claimed.length > 0) {
    try {
      await notifyUsers({
        userIds: [...new Set(claimed)],
        type: 'live_reminder',
        title: REMINDER_COPY[kind](hostName),
        body: session.title,
        link: `/live/${session.id}`,
      });
    } catch (e) {
      // The claims stand, so a failed send is logged, never
      // retried by a later run. The start fanout is the backstop.
      console.error('[live/fanout] reminder send failed', kind, session.id, e);
    }
  }

  return { sent: claimed.length, skipped };
}
