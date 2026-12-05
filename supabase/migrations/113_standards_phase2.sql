-- 113: Standards pass, Phase 2 (Live to TikTok standard).
--
-- One file for the whole phase:
-- 1. Viewer count safety net: live_sessions.count_synced_at stamps
--    the last time the count was written from room truth (the
--    LiveKit webhook, or the reminders sweep's one-off sync when
--    the stamp goes stale). No client polling is added.
-- 2. Pinned viewer comment: live_sessions.pinned_message jsonb
--    ({ id, name, text }) beside the host's own pinned_text, which
--    keeps working exactly as before.
-- 3. Per-viewer ranking: viewer_signals holds the raw signals for
--    a (viewer, host) pair (follows, trailing 30 day watch seconds,
--    trailing 30 day gift coins, club membership, trailing 30 day
--    comments, not interested, language), and live_affinity holds
--    the scored result the feed orders by. Scores decay with a
--    14 day half life, applied when the feed reads them.
-- 4. Likes at scale: live_like_keys is the per user, per session
--    token bucket the like route's batch RPC checks (replacing the
--    per-instance memory map), live_like_broadcasts holds the one
--    coalesced broadcast state per session, and live_like_batch is
--    the single entry point: bucket check, atomic count, and the
--    once per second broadcast decision in one transaction.
-- 5. Settings: live_captions_enabled (off; the captions spike is a
--    document, not a build) and live_participant_limit (the room
--    size the admin monitor warns at 80 percent of; the value is a
--    placeholder until the owner confirms the LiveKit plan, see
--    docs/live-load-test.md).

-- 1. Count sync stamp.
alter table public.live_sessions
  add column if not exists count_synced_at timestamptz;

-- 2. Pinned viewer comment.
alter table public.live_sessions
  add column if not exists pinned_message jsonb;

-- 3. Affinity signals and scores.
create table if not exists public.viewer_signals (
  viewer_id uuid not null references auth.users(id) on delete cascade,
  host_id uuid not null references auth.users(id) on delete cascade,
  follows boolean not null default false,
  watch_seconds integer not null default 0,
  gift_coins integer not null default 0,
  club_member boolean not null default false,
  comments integer not null default 0,
  not_interested boolean not null default false,
  language text,
  language_match boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (viewer_id, host_id)
);

alter table public.viewer_signals enable row level security;
drop policy if exists "viewer_signals_read_own" on public.viewer_signals;
create policy "viewer_signals_read_own" on public.viewer_signals
  for select using (viewer_id = auth.uid());
grant select on public.viewer_signals to authenticated;
grant select, insert, update, delete on public.viewer_signals to service_role;

create table if not exists public.live_affinity (
  viewer_id uuid not null references auth.users(id) on delete cascade,
  host_id uuid not null references auth.users(id) on delete cascade,
  score double precision not null default 0,
  not_interested boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (viewer_id, host_id)
);

alter table public.live_affinity enable row level security;
drop policy if exists "live_affinity_read_own" on public.live_affinity;
create policy "live_affinity_read_own" on public.live_affinity
  for select using (viewer_id = auth.uid());
grant select on public.live_affinity to authenticated;
grant select, insert, update, delete on public.live_affinity to service_role;

create index if not exists live_affinity_viewer_idx
  on public.live_affinity (viewer_id, score desc);

-- 4. Like batching: token bucket plus broadcast coalescing state.
create table if not exists public.live_like_keys (
  user_id uuid not null references auth.users(id) on delete cascade,
  session_id uuid not null references public.live_sessions(id) on delete cascade,
  last_batch_at timestamptz not null default now(),
  primary key (user_id, session_id)
);

alter table public.live_like_keys enable row level security;
-- No client policies at all: only the security definer batch
-- function and the service role touch this table.
grant select, insert, update, delete on public.live_like_keys to service_role;

create table if not exists public.live_like_broadcasts (
  session_id uuid primary key references public.live_sessions(id) on delete cascade,
  last_broadcast_at timestamptz
);

alter table public.live_like_broadcasts enable row level security;
grant select, insert, update, delete on public.live_like_broadcasts to service_role;

-- One like batch: token bucket (one accepted batch per user per
-- session per 2 seconds, matching the client's batching), the
-- atomic count (same clamp and live check as live_add_likes), and
-- the broadcast decision (due at most once per second per session;
-- the caller broadcasts the returned total only when due).
-- Returns jsonb: { accepted, throttled, total, broadcast_due }.
create or replace function public.live_like_batch(
  p_session uuid,
  p_n int
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_n int := least(greatest(coalesce(p_n, 1), 1), 15);
  v_last timestamptz;
  v_total bigint;
  v_bcast timestamptz;
  v_due boolean := false;
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;

  select last_batch_at into v_last
    from public.live_like_keys
    where user_id = v_uid and session_id = p_session
    for update;

  if v_last is not null and v_last > now() - interval '2 seconds' then
    select like_count into v_total
      from public.live_sessions where id = p_session;
    return jsonb_build_object(
      'accepted', false,
      'throttled', true,
      'total', v_total,
      'broadcast_due', false
    );
  end if;

  insert into public.live_like_keys (user_id, session_id, last_batch_at)
  values (v_uid, p_session, now())
  on conflict (user_id, session_id)
  do update set last_batch_at = now();

  update public.live_sessions
    set like_count = like_count + v_n
    where id = p_session and status = 'live'
    returning like_count into v_total;
  if not found then
    raise exception 'session_not_live';
  end if;

  insert into public.live_like_broadcasts (session_id, last_broadcast_at)
  values (p_session, null)
  on conflict (session_id) do nothing;

  select last_broadcast_at into v_bcast
    from public.live_like_broadcasts
    where session_id = p_session
    for update;

  if v_bcast is null or v_bcast <= now() - interval '1 second' then
    v_due := true;
    update public.live_like_broadcasts
      set last_broadcast_at = now()
      where session_id = p_session;
  end if;

  return jsonb_build_object(
    'accepted', true,
    'throttled', false,
    'total', v_total,
    'broadcast_due', v_due
  );
end;
$$;

revoke execute on function public.live_like_batch(uuid, int) from public, anon;
grant execute on function public.live_like_batch(uuid, int) to authenticated, service_role;

-- 5. Settings.
insert into public.platform_settings (key, value, description)
values (
  'live_captions_enabled',
  'false',
  'Live captions master switch. Off: the captions spike (docs/live-captions-spike.md) is a cost study only, nothing is built or billed until the owner approves.'
)
on conflict (key) do nothing;

insert into public.platform_settings (key, value, description)
values (
  'live_participant_limit',
  '1000',
  'Participants per LiveKit room used by the admin live monitor warning at 80 percent. PLACEHOLDER, unverified against the current LiveKit Cloud plan; correct it when the plan is confirmed (see docs/live-load-test.md).'
)
on conflict (key) do nothing;
