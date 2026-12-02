-- 094: Live reminders for scheduled streams.
--
-- A signed-in member taps Remind me on a companion's next
-- scheduled live (today that surface is the viewer end screen).
-- The row is created here. When the host goes live through
-- POST /api/live/go-live, the fanout reads this table: reminded
-- members get the same live_started notification as followers,
-- and their rows are deleted once the alert has been sent, so a
-- reminder is a one-shot promise, never a subscription.
--
-- This sits beside live_interests (migration 054, the Notify me
-- toggle on Upcoming cards) rather than replacing it: interests
-- are a count the cards display, reminders are the end screen's
-- per-member promise with delivery cleanup.
--
-- HOW TO APPLY: open the Supabase dashboard for this project, go
-- to the SQL editor, paste this entire file, and run it. Safe to
-- run more than once.

create table if not exists public.live_reminders (
  id uuid primary key default gen_random_uuid(),
  scheduled_session_id uuid not null references public.live_sessions(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (scheduled_session_id, user_id)
);

create index if not exists live_reminders_session_idx
  on public.live_reminders (scheduled_session_id);
create index if not exists live_reminders_user_idx
  on public.live_reminders (user_id);

alter table public.live_reminders enable row level security;

-- A member reads, sets and clears only their own reminders.
drop policy if exists "live_reminders_select_own" on public.live_reminders;
create policy "live_reminders_select_own"
  on public.live_reminders for select to authenticated
  using (user_id = auth.uid());

drop policy if exists "live_reminders_insert_own" on public.live_reminders;
create policy "live_reminders_insert_own"
  on public.live_reminders for insert to authenticated
  with check (user_id = auth.uid());

drop policy if exists "live_reminders_delete_own" on public.live_reminders;
create policy "live_reminders_delete_own"
  on public.live_reminders for delete to authenticated
  using (user_id = auth.uid());

grant select, insert, delete on public.live_reminders to authenticated;
grant select, insert, update, delete on public.live_reminders to service_role;
