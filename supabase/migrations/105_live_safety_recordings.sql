-- 105: Live safety recordings (owner approved follow-up to
-- Phase 5 wave 3).
--
-- Public and ticketed lives are recorded for safety whether or
-- not the Companion opted into replays: a second room composite
-- egress writes to the private bucket below, and one
-- live_safety_recordings row follows it. Fans Lounge rooms are
-- never safety recorded, and private shows never reach the code
-- paths that start these egresses at all.
--
-- Dedupe: when the host DID opt in, the opt-in replay egress
-- already records the room, so the safety row points at the
-- SAME file (shared_with_replay true, the replay's storage_path
-- in the live-replays bucket) and no second egress runs. The
-- retention job (POST /api/cron/safety-retention, scheduled at
-- the end of this file) deletes a row once its expires_at
-- passes, and deletes the file only when the row is not shared
-- and no live_replays row references the same path: retention
-- must never pull a file from under a replay.
--
-- These recordings are admin-only evidence. The table carries
-- NO member policies at all: RLS is on, every grant goes to
-- service_role, and the only doors are the admin routes. Nothing
-- about them appears on any member-facing surface. Rows are
-- kept 14 days from creation (expires_at), then the retention
-- job removes them.
--
-- HOW TO APPLY: run the whole file once through the Management
-- API. Safe to run more than once. The schedule block at the
-- end is self-contained: the job reads its Bearer token from
-- platform_settings at call time (the reminder_cron_secret row
-- seeded by migration 102), so no secret sits in this file.

-- ---------- storage bucket ----------
insert into storage.buckets (id, name, public)
values ('live-safety', 'live-safety', false)
on conflict (id) do nothing;

-- ---------- live_safety_recordings ----------
create table if not exists public.live_safety_recordings (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null unique references public.live_sessions(id) on delete cascade,
  host_id uuid not null references public.profiles(id) on delete cascade,
  egress_id text,
  storage_path text,
  status text not null default 'recording'
    check (status in ('recording', 'ready', 'failed')),
  shared_with_replay boolean not null default false,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '14 days')
);

create index if not exists live_safety_recordings_created_idx
  on public.live_safety_recordings (created_at desc);
create index if not exists live_safety_recordings_egress_idx
  on public.live_safety_recordings (egress_id);
create index if not exists live_safety_recordings_expires_idx
  on public.live_safety_recordings (expires_at);

alter table public.live_safety_recordings enable row level security;

-- No policies, deliberately: with RLS on and no policy, only
-- the service role (which bypasses RLS) can read or write this
-- table. Admins reach it through the admin routes, which check
-- the caller's role before touching the service client.
grant select, insert, update, delete on public.live_safety_recordings to service_role;

-- ---------- Retention schedule ----------
-- Enabled by migration 102 already; repeated here so this file
-- stands alone on a project where 102 has not run yet.
create extension if not exists pg_cron;
create extension if not exists pg_net;

-- ============================================================
-- The daily retention sweep. The job reads its Bearer token
-- from platform_settings (key reminder_cron_secret, seeded by
-- migration 102) and the route accepts that token alongside
-- CRON_SECRET. pg_net sends the token in the Authorization
-- header, never in the URL, and the body is an empty JSON
-- object: the route takes no input.
-- ============================================================
do $$
begin
  if exists (select 1 from cron.job where jobname = 'live-safety-retention-daily') then
    perform cron.unschedule('live-safety-retention-daily');
  end if;
end $$;

select cron.schedule(
  'live-safety-retention-daily',
  '17 3 * * *',
  $job$
    select net.http_post(
      url := 'https://www.intimahub.app/api/cron/safety-retention',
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
