-- 102: Live reminder sends, the delivery ledger behind the
-- scheduled-live reminder cron (pack 5.1).
--
-- live_reminders (migration 094) is the promise: a member taps
-- Remind me on a scheduled live. This table is the proof of
-- delivery: one row per member per session per reminder kind
-- (about 30 minutes out, about 5 minutes out, and the start
-- itself). The cron route and the go-live fanout insert a row
-- BEFORE sending and only send when their insert landed, so two
-- overlapping runs, or a run racing the start fanout, can never
-- notify the same person twice for the same moment. The unique
-- pair-plus-kind is the whole idempotency mechanism.
--
-- The same file teaches the notifications type check the new
-- 'live_reminder' type (the drop-and-rebuild pattern of
-- migration 066), and enables pg_cron and pg_net for the
-- schedule block at the end of the file.
--
-- Safe to run more than once. The schedule block at the end is
-- self-contained: the job reads its Bearer token from
-- platform_settings at call time, so no secret ever sits in this
-- file or in the cron definition beyond the settings row itself.

create table if not exists public.live_reminders_sent (
  id uuid primary key default gen_random_uuid(),
  reminder_id uuid references public.live_reminders(id) on delete set null,
  user_id uuid not null references public.profiles(id) on delete cascade,
  session_id uuid not null references public.live_sessions(id) on delete cascade,
  kind text not null check (kind in ('t30', 't5', 'start')),
  sent_at timestamptz not null default now(),
  unique (user_id, session_id, kind)
);

create index if not exists live_reminders_sent_session_idx
  on public.live_reminders_sent (session_id, kind);

alter table public.live_reminders_sent enable row level security;

-- No policies: only the service role reads or writes this table
-- (the cron route and the fanout), and service role bypasses RLS.
-- Members never see the delivery ledger.
grant select, insert, update, delete on public.live_reminders_sent to service_role;

-- ---------- Notification type: live_reminder ----------
-- The full list from migration 066 plus 'live_reminder', so the
-- reminder sends can write their in-app rows through notifyUsers.
do $$
declare c record;
begin
  for c in
    select conname from pg_constraint
    where conrelid = 'public.notifications'::regclass and contype = 'c'
      and conname = 'notifications_type_check'
  loop
    execute format('alter table public.notifications drop constraint %I', c.conname);
  end loop;
  alter table public.notifications
    add constraint notifications_type_check
    check (type in (
      'live_started', 'booking_request', 'booking_accepted',
      'booking_message', 'new_review', 'system',
      'dispute_opened', 'dispute_resolved', 'provider_hidden',
      'incoming_call',
      'new_connection', 'connection_accepted', 'connection_deFlintd',
      'connection_expired',
      'subscription_started', 'subscription_renewed',
      'subscription_lapsed', 'subscription_paused',
      'cashout_requested', 'cashout_approved', 'cashout_rejected',
      'cashout_paid',
      'verification_approved', 'verification_rejected',
      'contest_won', 'referral_reward',
      'board_request_new', 'board_response', 'board_filled',
      'board_expired',
      'contest_new', 'ticket_update',
      'live_reminder'
    ));
end $$;

-- ---------- Scheduler extensions ----------
-- Enabled here so the schedule block below can run in the same
-- pass. IF NOT EXISTS makes this a no-op where the project
-- already has them (Supabase ships pg_net on most projects).
create extension if not exists pg_cron;
create extension if not exists pg_net;

-- ============================================================
-- The every-minute schedule. The job reads its Bearer token
-- from platform_settings (key reminder_cron_secret, seeded just
-- below with a random value on first run and never rotated by
-- re-running this file) and the route accepts that token
-- alongside CRON_SECRET. pg_net sends the token in the
-- Authorization header, never in the URL, and the body is an
-- empty JSON object: the route takes no input.
-- ============================================================
create extension if not exists pgcrypto;

insert into public.platform_settings (key, value)
values ('reminder_cron_secret', to_jsonb(encode(extensions.gen_random_bytes(24), 'hex')))
on conflict (key) do nothing;
do $$
begin
  if exists (select 1 from cron.job where jobname = 'live-reminders-every-minute') then
    perform cron.unschedule('live-reminders-every-minute');
  end if;
end $$;

select cron.schedule(
  'live-reminders-every-minute',
  '* * * * *',
  $job$
    select net.http_post(
      url := 'https://www.intimahub.app/api/cron/live-reminders',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || coalesce(
          (select value #>> '{}' from public.platform_settings where key = 'reminder_cron_secret'),
          ''
        )
      ),
      body := '{}'::jsonb
    );
  $job$
);
