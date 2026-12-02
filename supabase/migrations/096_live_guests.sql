-- 096_live_guests.sql
-- Phase 3 wave 2 (pack item 3.1): guests and co-hosts join a live through a
-- permission grant on their existing LiveKit connection, never a re-mint.
-- live_guest_requests is the durable record behind that grant:
--   a viewer (or an invited Companion) holds a row per session; the host (or
--   a moderator holding the guests perm) accepts it, and the guests route
--   then calls RoomServiceClient.updateParticipant to flip canPublish on the
--   connection the guest is already watching through. Removing the guest
--   flips canPublish back off and ends the row.
-- kind 'audio' = voice guest, kind 'video' = camera co-host (verified
-- Companions only, enforced in the guests route). source records whether the
-- row began as the viewer's own request or the host's invite by username.
-- live_sessions.guest_policy (migration 095) decides which kinds a room
-- takes: 'off' takes none, 'audio' takes voice, 'video' takes both.
-- Additive only; nothing existing changes shape.

create table if not exists public.live_guest_requests (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.live_sessions(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  kind text not null check (kind in ('audio', 'video')),
  source text not null default 'request' check (source in ('request', 'invite')),
  status text not null default 'pending'
    check (status in ('pending', 'accepted', 'declined', 'ended')),
  created_at timestamptz not null default now(),
  decided_at timestamptz
);

-- At most one open (pending or accepted) request per user per session.
create unique index if not exists live_guest_requests_one_open_idx
  on public.live_guest_requests (session_id, user_id)
  where status in ('pending', 'accepted');

-- Host panel lists read by session and status, newest first.
create index if not exists live_guest_requests_session_status_idx
  on public.live_guest_requests (session_id, status, created_at desc);

alter table public.live_guest_requests enable row level security;

-- A user reads her own rows; the host reads the rows for her sessions.
drop policy if exists live_guest_requests_read on public.live_guest_requests;
create policy live_guest_requests_read on public.live_guest_requests
  for select using (
    user_id = auth.uid()
    or session_id in (select id from public.live_sessions where provider_id = auth.uid())
  );

-- A user creates her own rows (the guests route writes with the service
-- client after the access, ban, policy and limit checks; this policy covers
-- any direct client insert of one's own row).
drop policy if exists live_guest_requests_insert_own on public.live_guest_requests;
create policy live_guest_requests_insert_own on public.live_guest_requests
  for insert with check (user_id = auth.uid());

-- Updates by the host of the session (accept, decline, end). Service role
-- bypasses RLS and is what the guests route uses.
drop policy if exists live_guest_requests_update_host on public.live_guest_requests;
create policy live_guest_requests_update_host on public.live_guest_requests
  for update using (
    session_id in (select id from public.live_sessions where provider_id = auth.uid())
  ) with check (
    session_id in (select id from public.live_sessions where provider_id = auth.uid())
  );

grant select on public.live_guest_requests to anon;
grant select, insert, update, delete on public.live_guest_requests to authenticated;
grant select, insert, update, delete on public.live_guest_requests to service_role;
