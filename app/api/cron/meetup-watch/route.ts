import { NextRequest, NextResponse } from 'next/server';
import { withCronRun } from '@/lib/cron/runs';
import { createClient as createServiceClient, type SupabaseClient } from '@supabase/supabase-js';
import { notifyUsers } from '@/lib/push-server';
import type { MeetupRow } from '@/lib/meetups/server';
import {
  effectiveEnd,
  emailConfirmedContacts,
  getSettingNumber,
  notifyAdminsSafety,
  raiseIncident,
  type ParticipantRow,
} from '@/lib/meetups/safety';

/**
 * /api/cron/meetup-watch
 * The meetup safety watch (Phase 3). A pg_cron job (migration
 * 111) posts here every 5 minutes. Each run walks the live
 * meetups and, per participant, walks the prompt ladder using
 * meetup_participants.last_prompt as the stage marker:
 *
 *   reminder_2h: about 2 hours before the start
 *   checkin:     at the start, if they have not arrived
 *   safe_prompt: 15 minutes after their end (plan end plus
 *                their own extension), if they are not safe
 *   escalation:  at their end plus meetup_checkin_grace_minutes
 *                with no safe confirmation: a high severity
 *                missed_checkin incident, an email to their
 *                confirmed trusted contacts, a safety alert to
 *                every admin, and a notice to the member.
 *                escalated_at is stamped first, so it fires
 *                exactly once.
 *
 * The same run re-notifies admins about high incidents open
 * past safety_sla_minutes, completes meetups whose safety
 * window has fully closed, and deletes shared plan links a
 * week past their expiry (links already read as expired by
 * their expires_at long before that).
 *
 * Every alert has a non-push path: an in-app notification row
 * always, and email for the types in the mailer's EMAIL_TYPES
 * (safety_alert, meetup_reminder, meetup_checkin,
 * meetup_safe_prompt all qualify).
 *
 * Auth: Bearer CRON_SECRET or the platform_settings
 * reminder_cron_secret, same as the other cron routes.
 */

const STAGE_RANK: Record<string, number> = {
  reminder_2h: 1,
  checkin: 2,
  safe_prompt: 3,
};

function stageOf(part: ParticipantRow): number {
  return part.last_prompt ? (STAGE_RANK[part.last_prompt] ?? 0) : 0;
}

async function run() {
  const svc = createServiceClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  ) as SupabaseClient;

  const now = Date.now();
  const graceMinutes = await getSettingNumber(svc, 'meetup_checkin_grace_minutes', 30);
  const slaMinutes = await getSettingNumber(svc, 'safety_sla_minutes', 10);
  const summary = {
    meetups: 0,
    reminders: 0,
    checkinPrompts: 0,
    safePrompts: 0,
    escalations: 0,
    completed: 0,
    slaRenotified: 0,
    sharesExpired: 0,
    sharesDeleted: 0,
  };

  const { data: meetupData } = await svc
    .from('meetups')
    .select('*')
    .in('status', ['confirmed', 'active'])
    .lte('starts_at', new Date(now + 125 * 60_000).toISOString())
    .gte('ends_at', new Date(now - 2 * 86_400_000).toISOString())
    .order('starts_at', { ascending: true })
    .limit(100);
  const meetups = (meetupData as MeetupRow[] | null) ?? [];
  summary.meetups = meetups.length;

  for (const meetup of meetups) {
    const { data: partData } = await svc
      .from('meetup_participants')
      .select('*')
      .eq('meetup_id', meetup.id);
    const parts = (partData as ParticipantRow[] | null) ?? [];
    const startsAt = new Date(meetup.starts_at).getTime();

    for (const part of parts) {
      const stage = stageOf(part);
      const end = effectiveEnd(meetup, part).getTime();
      const setStage = async (next: string) => {
        await svc
          .from('meetup_participants')
          .update({ last_prompt: next })
          .eq('meetup_id', meetup.id)
          .eq('user_id', part.user_id);
      };

      // Reminder, about 2 hours before the start.
      if (stage < 1 && startsAt > now && startsAt - now <= 125 * 60_000) {
        await notifyUsers({
          userIds: [part.user_id],
          type: 'meetup_reminder',
          title: 'Your meetup is coming up',
          body: 'Your meetup starts in about 2 hours. Open your plan to see the place and time.',
          link: `/meetups/${meetup.id}`,
        }).catch(() => {});
        await setStage('reminder_2h');
        summary.reminders += 1;
        continue;
      }

      // Check-in prompt at the start.
      if (stage < 2 && now >= startsAt && !part.arrived_at && !part.safe_confirmed_at) {
        await notifyUsers({
          userIds: [part.user_id],
          type: 'meetup_checkin',
          title: 'Time to check in',
          body: 'Your meetup is starting. Tap I have arrived on your plan when you get there.',
          link: `/meetups/${meetup.id}`,
        }).catch(() => {});
        await setStage('checkin');
        summary.checkinPrompts += 1;
        continue;
      }

      // Safe prompt 15 minutes after their end.
      if (stage < 3 && now >= end + 15 * 60_000 && !part.safe_confirmed_at) {
        await notifyUsers({
          userIds: [part.user_id],
          type: 'meetup_safe_prompt',
          title: 'Are you safe?',
          body: 'Your meetup has ended. Tap I am safe on your plan, or give yourself more time.',
          link: `/meetups/${meetup.id}`,
        }).catch(() => {});
        await setStage('safe_prompt');
        summary.safePrompts += 1;
        continue;
      }

      // Escalation at their end plus the grace window.
      if (!part.safe_confirmed_at && !part.escalated_at && now >= end + graceMinutes * 60_000) {
        // Stamp first: the escalation fires exactly once even
        // if two runs overlap.
        const { data: claimed } = await svc
          .from('meetup_participants')
          .update({ escalated_at: new Date().toISOString() })
          .eq('meetup_id', meetup.id)
          .eq('user_id', part.user_id)
          .is('escalated_at', null)
          .select('user_id');
        if (!claimed || claimed.length === 0) continue;

        await raiseIncident(svc, {
          kind: 'missed_checkin',
          severity: 'high',
          meetupId: meetup.id,
          subjectId: part.user_id,
          details: 'A member did not confirm they were safe after a meetup ended.',
        }).catch(() => null);
        await emailConfirmedContacts(
          svc,
          part.user_id,
          (s) => ({
            subject: `We have not heard that ${s.memberFirstName} is safe`,
            title: `We have not heard that ${s.memberFirstName} is safe`,
            lines: [
              `${s.memberFirstName} had a meetup on Intima and has not confirmed they are safe after it ended.`,
              `Place: ${s.venueName}${s.venueAddress ? `, ${s.venueAddress}` : ''}`,
              `When: ${s.whenLine}`,
              'Please try to reach them. Intima never shares live location. If you are worried, call the emergency number 112.',
            ],
          }),
          meetup
        ).catch(() => 0);
        await notifyAdminsSafety(svc, {
          title: 'Safety: a member has not confirmed safe',
          body: 'A meetup ended and a member did not confirm they are safe. Open the safety queue now.',
          link: '/admin/meetups',
        });
        await notifyUsers({
          userIds: [part.user_id],
          type: 'safety_alert',
          title: 'We have not heard that you are safe',
          body: 'Your meetup ended a while ago. Open your plan and tap I am safe, or give yourself more time.',
          link: `/meetups/${meetup.id}`,
        }).catch(() => {});
        summary.escalations += 1;
      }
    }

    // Completion: the plan end plus grace has passed and every
    // participant is accounted for (safe, or escalated).
    const allAccounted =
      parts.length > 0 &&
      parts.every((p) => p.safe_confirmed_at || p.escalated_at);
    if (allAccounted && now >= new Date(meetup.ends_at).getTime() + graceMinutes * 60_000) {
      const { error } = await svc
        .from('meetups')
        .update({ status: 'completed' })
        .eq('id', meetup.id)
        .in('status', ['confirmed', 'active']);
      if (!error) summary.completed += 1;
    }
  }

  // SLA re-notify: high incidents open past the SLA whose last
  // alert is also older than the SLA get one more admin alert.
  const slaCutoff = new Date(now - slaMinutes * 60_000).toISOString();
  const { data: staleData } = await svc
    .from('safety_incidents')
    .select('id, kind')
    .eq('status', 'open')
    .eq('severity', 'high')
    .lt('created_at', slaCutoff)
    .or(`last_alerted_at.is.null,last_alerted_at.lt.${slaCutoff}`)
    .limit(20);
  const stale = (staleData as { id: string; kind: string }[] | null) ?? [];
  for (const incident of stale) {
    await notifyAdminsSafety(svc, {
      title: 'Safety queue reminder',
      body: `A high severity incident (${incident.kind.replace(/_/g, ' ')}) is still open past the response time. Open the safety queue.`,
      link: '/admin/meetups',
    });
    await svc
      .from('safety_incidents')
      .update({ last_alerted_at: new Date().toISOString() })
      .eq('id', incident.id);
    summary.slaRenotified += 1;
  }

  // Shared plan links: count the ones past their window, and
  // delete rows a week past expiry (they already read as
  // expired at resolution time).
  const { count: expiredCount } = await svc
    .from('meetup_shares')
    .select('id', { count: 'exact', head: true })
    .lt('expires_at', new Date(now).toISOString());
  summary.sharesExpired = expiredCount ?? 0;
  const { data: deleted } = await svc
    .from('meetup_shares')
    .delete()
    .lt('expires_at', new Date(now - 7 * 86_400_000).toISOString())
    .select('id');
  summary.sharesDeleted = (deleted as { id: string }[] | null)?.length ?? 0;

  return NextResponse.json({ ok: true, ...summary });
}

async function authorized(req: NextRequest): Promise<boolean> {
  const auth = req.headers.get('authorization');
  if (!auth || !auth.startsWith('Bearer ')) return false;
  const token = auth.slice('Bearer '.length);
  if (process.env.CRON_SECRET && token === process.env.CRON_SECRET) return true;
  try {
    const svc = createServiceClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );
    const { data } = await svc
      .from('platform_settings')
      .select('value')
      .eq('key', 'reminder_cron_secret')
      .maybeSingle();
    const stored = (data as { value?: unknown } | null)?.value;
    return typeof stored === 'string' && stored.length >= 16 && token === stored;
  } catch {
    return false;
  }
}

async function handlePOST(req: NextRequest) {
  if (!(await authorized(req))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }
  try {
    return await run();
  } catch (e) {
    console.error('[cron/meetup-watch]', e);
    return NextResponse.json({ error: 'Meetup watch run failed' }, { status: 500 });
  }
}

async function handleGET(req: NextRequest) {
  if (!(await authorized(req))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }
  try {
    return await run();
  } catch (e) {
    console.error('[cron/meetup-watch]', e);
    return NextResponse.json({ error: 'Meetup watch run failed' }, { status: 500 });
  }
}

// Cron health: every run is recorded in cron_runs (migration 112).
export const GET = (req: NextRequest) =>
  withCronRun('meetup-watch', req, () => handleGET(req));
export const POST = (req: NextRequest) =>
  withCronRun('meetup-watch', req, () => handlePOST(req));
