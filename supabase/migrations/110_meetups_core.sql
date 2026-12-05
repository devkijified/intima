-- 110_meetups_core.sql
-- Phase 2 of the meetups rebuild: the consent engine. Requests,
-- plans and the meetup thread container.
--
-- What lands here:
--   1. meetup_settings: one row per person, no row means off.
--      Only the owner can read or write their own row; the
--      request function reads it as definer, so nobody can probe
--      another person's settings.
--   2. safe_venues: admin curated public places. Seeded with
--      NOTHING on purpose: venues are entered by an admin, never
--      invented here.
--   3. meetup_requests, meetups, meetup_participants.
--   4. connections gains kind ('legacy' or 'meetup'), meetup_id
--      and legacy_chat_until; the fee_state check learns 'none';
--      the one-active-pair index is scoped to legacy threads and
--      meetup threads get their own unique index on meetup_id.
--   5. The Phase 0 freeze guard learns that a connections insert
--      with kind = 'meetup' is the new system, not the frozen
--      legacy one, and passes.
--   6. The messages insert policy now covers legacy threads
--      only: meetup thread messages are written by
--      POST /api/chat/send through the service role, so a direct
--      client insert into a meetup thread is refused.
--   7. reports gains meetup_id.
--   8. The notifications type check learns the meetup types
--      (and vetting_failed, which Phase 1 named but never added).
--   9. The meetup settings seeds from migration 107, repeated
--      with on conflict do nothing so this file is self contained.
--  10. The state functions: create_meetup_request,
--      respond_meetup_request, propose_meetup_change,
--      respond_meetup_change, cancel_meetup. SECURITY DEFINER,
--      service role only: the API routes check the session and
--      pass the caller's id in. Every recipient-side refusal
--      raises the single exception 'unavailable', so no caller
--      can tell whether the person has meetups off, blocked
--      them, is paused, is suspended, or set a condition the
--      requester does not meet.
--
-- Nothing here reads the meetups_launched setting: the flag
-- gates discoverability in the UI only, so the whole engine can
-- be proven with fixtures while the flag stays false.
--
-- Safe to run more than once.

-- ---------- 1. meetup_settings ----------
create table if not exists public.meetup_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  enabled boolean not null default false,
  who text not null default 'vetted' check (who in ('vetted', 'vetted_with_history')),
  min_account_days int not null default 0 check (min_account_days between 0 and 365),
  min_completed_meetups int not null default 0 check (min_completed_meetups between 0 and 20),
  max_pending int not null default 5 check (max_pending between 1 and 10),
  paused_until timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.meetup_settings enable row level security;

drop policy if exists meetup_settings_select_own on public.meetup_settings;
create policy meetup_settings_select_own on public.meetup_settings
  for select using (auth.uid() = user_id);
drop policy if exists meetup_settings_insert_own on public.meetup_settings;
create policy meetup_settings_insert_own on public.meetup_settings
  for insert with check (auth.uid() = user_id);
drop policy if exists meetup_settings_update_own on public.meetup_settings;
create policy meetup_settings_update_own on public.meetup_settings
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);

grant select, insert, update on public.meetup_settings to authenticated;
grant select, insert, update, delete on public.meetup_settings to service_role;

-- ---------- 2. safe_venues ----------
create table if not exists public.safe_venues (
  id uuid primary key default gen_random_uuid(),
  city text not null,
  name text not null,
  kind text not null check (kind in (
    'cafe', 'restaurant', 'mall', 'park_daytime',
    'public_event', 'other_public', 'hotel_public_area'
  )),
  area text,
  address text not null,
  active boolean not null default true,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (city, name)
);

alter table public.safe_venues enable row level security;

-- Signed-in members read active venues; admins read all. Writes
-- happen through admin routes on the service role.
drop policy if exists safe_venues_select on public.safe_venues;
create policy safe_venues_select on public.safe_venues
  for select to authenticated
  using (active = true or public.is_admin());

grant select on public.safe_venues to authenticated;
grant select, insert, update, delete on public.safe_venues to service_role;

-- ---------- 3. Requests, meetups, participants ----------
create table if not exists public.meetup_requests (
  id uuid primary key default gen_random_uuid(),
  requester_id uuid not null references auth.users(id) on delete cascade,
  recipient_id uuid not null references auth.users(id) on delete cascade,
  venue_id uuid not null references public.safe_venues(id),
  starts_at timestamptz not null,
  duration_minutes int not null check (duration_minutes in (60, 120, 180)),
  intro text check (intro is null or char_length(intro) <= 140),
  status text not null default 'pending'
    check (status in ('pending', 'accepted', 'declined', 'cancelled', 'expired')),
  created_at timestamptz not null default now(),
  responded_at timestamptz,
  expires_at timestamptz not null,
  meetup_id uuid,
  check (requester_id <> recipient_id)
);

create index if not exists meetup_requests_recipient_idx
  on public.meetup_requests (recipient_id, status, created_at desc);
create index if not exists meetup_requests_requester_idx
  on public.meetup_requests (requester_id, created_at desc);
create unique index if not exists meetup_requests_one_pending_per_pair_idx
  on public.meetup_requests (requester_id, recipient_id)
  where status = 'pending';

alter table public.meetup_requests enable row level security;

-- The two people read their own requests. All writes go through
-- the definer functions below, so there are no write policies.
drop policy if exists meetup_requests_select_parties on public.meetup_requests;
create policy meetup_requests_select_parties on public.meetup_requests
  for select using (
    auth.uid() = requester_id or auth.uid() = recipient_id or public.is_admin()
  );

grant select on public.meetup_requests to authenticated;
grant select, insert, update, delete on public.meetup_requests to service_role;

create table if not exists public.meetups (
  id uuid primary key default gen_random_uuid(),
  request_id uuid unique references public.meetup_requests(id) on delete set null,
  person_a uuid not null references auth.users(id) on delete cascade,
  person_b uuid not null references auth.users(id) on delete cascade,
  venue_id uuid not null references public.safe_venues(id),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  status text not null default 'confirmed'
    check (status in ('confirmed', 'active', 'completed', 'cancelled', 'safety_hold')),
  thread_id uuid references public.connections(id) on delete set null,
  changes_used int not null default 0,
  pending_change jsonb,
  cancelled_by uuid,
  cancel_reason text check (cancel_reason is null or cancel_reason in (
    'plans_changed', 'not_comfortable', 'unavailable', 'other'
  )),
  created_at timestamptz not null default now()
);

create index if not exists meetups_person_a_idx
  on public.meetups (person_a, starts_at desc);
create index if not exists meetups_person_b_idx
  on public.meetups (person_b, starts_at desc);

alter table public.meetups enable row level security;

drop policy if exists meetups_select_parties on public.meetups;
create policy meetups_select_parties on public.meetups
  for select using (
    auth.uid() = person_a or auth.uid() = person_b or public.is_admin()
  );

grant select on public.meetups to authenticated;
grant select, insert, update, delete on public.meetups to service_role;

-- The request row points back at the meetup it created.
alter table public.meetup_requests
  drop constraint if exists meetup_requests_meetup_id_fkey;
alter table public.meetup_requests
  add constraint meetup_requests_meetup_id_fkey
  foreign key (meetup_id) references public.meetups(id) on delete set null;

create table if not exists public.meetup_participants (
  meetup_id uuid not null references public.meetups(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  arrived_at timestamptz,
  safe_confirmed_at timestamptz,
  extended_until timestamptz,
  last_prompt text,
  escalated_at timestamptz,
  primary key (meetup_id, user_id)
);

alter table public.meetup_participants enable row level security;

-- A person reads only their own participant row. The other
-- person's check-in state is never readable here; the plan
-- screen learns it through the server, in Phase 3.
drop policy if exists meetup_participants_select_own on public.meetup_participants;
create policy meetup_participants_select_own on public.meetup_participants
  for select using (auth.uid() = user_id or public.is_admin());

grant select on public.meetup_participants to authenticated;
grant select, insert, update, delete on public.meetup_participants to service_role;

-- ---------- 4. connections: the meetup thread container ----------
alter table public.connections
  add column if not exists kind text not null default 'legacy'
    check (kind in ('legacy', 'meetup'));
alter table public.connections
  add column if not exists meetup_id uuid references public.meetups(id) on delete set null;
alter table public.connections
  add column if not exists legacy_chat_until timestamptz;

-- fee_state learns 'none': a meetup thread holds no money, ever.
do $$
declare c record;
begin
  for c in
    select conname from pg_constraint
    where conrelid = 'public.connections'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%fee_state%'
  loop
    execute format('alter table public.connections drop constraint %I', c.conname);
  end loop;
  alter table public.connections
    add constraint connections_fee_state_check
    check (fee_state in ('held', 'released', 'disputed', 'refunded', 'none'));
end $$;

-- One active LEGACY connection per pair (the historical rule).
-- Scoping the index to legacy threads is what lets a pair hold
-- a meetup thread beside an older legacy thread.
drop index if exists public.connections_one_active_per_pair;
create unique index connections_one_active_per_pair
  on public.connections (client_id, provider_id)
  where status = 'active' and kind = 'legacy';

-- One thread per meetup.
create unique index if not exists connections_one_thread_per_meetup_idx
  on public.connections (meetup_id)
  where kind = 'meetup' and meetup_id is not null;

-- ---------- 5. The freeze guard learns meetup threads ----------
-- Recreated from migration 107 with one addition: a connections
-- insert whose kind is 'meetup' is the new system and passes,
-- even while the legacy freeze is on.
create or replace function public.guard_legacy_insert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_frozen boolean;
begin
  if tg_table_name = 'connections' and new.kind = 'meetup' then
    return new;
  end if;

  if tg_table_name in ('card_payments', 'crypto_payments') then
    if new.kind is distinct from 'connection_fee' then
      return new;
    end if;
  end if;

  select (value #>> '{}')::boolean
    into v_frozen
    from public.platform_settings
   where key = 'legacy_connect_frozen';

  if coalesce(v_frozen, false) then
    raise exception 'legacy_frozen';
  end if;
  return new;
end $$;

-- ---------- 6. Meetup thread messages are server written ----------
-- The legacy policy from migration 015, narrowed to legacy
-- threads. Meetup thread inserts arrive only through
-- POST /api/chat/send on the service role, which runs the
-- contact and solicitation scans first.
drop policy if exists "messages_write_parties" on public.messages;
create policy "messages_write_parties" on public.messages
  for insert with check (
    sender_id = auth.uid()
    and exists (
      select 1 from public.connections c
      where c.id = messages.connection_id
        and c.status = 'active'
        and c.kind = 'legacy'
        and (c.client_id = auth.uid() or c.provider_id = auth.uid())
    )
  );

-- ---------- 7. reports gains meetup_id ----------
-- Reports are allowed against any member, not only Companions;
-- the column keeps its old name reported_provider_id.
alter table public.reports
  add column if not exists meetup_id uuid references public.meetups(id) on delete set null;

-- ---------- 8. Notification types: meetups ----------
-- The full list from migration 108 plus vetting_failed and the
-- meetup types from the rebuild's notification plan, so the
-- meetup routes (and Phase 3's safety routes) can write their
-- in-app rows through notifyUsers.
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
      'live_reminder',
      'vetting_verified', 'vetting_expiring', 'vetting_failed',
      'meetup_request', 'meetup_accepted', 'meetup_change',
      'meetup_reminder', 'meetup_checkin', 'meetup_safe_prompt',
      'safety_alert'
    ));
end $$;

-- ---------- 9. Settings seeds (already in 107; kept complete) ----------
insert into public.platform_settings (key, value, description)
values
  ('meetup_requests_per_day', '3'::jsonb,
   'How many meetup requests one member can send per day. Enforced in the database.'),
  ('meetup_requests_per_week', '10'::jsonb,
   'How many meetup requests one member can send per week. Enforced in the database.'),
  ('meetup_decline_cooldown_hours', '48'::jsonb,
   'Hours a requester waits after too many declines or expiries in a row before sending another meetup request.'),
  ('meetup_decline_cooldown_after', '3'::jsonb,
   'How many declines or expiries in a row start the meetup request cool down.'),
  ('meetup_request_ttl_hours', '72'::jsonb,
   'Hours a meetup request waits for an answer before it expires. An expiry looks the same as a decline to the requester.'),
  ('meetup_earliest_hour', '9'::jsonb,
   'Earliest hour of day (platform timezone) a meetup may start. Edited in Admin, Settings.'),
  ('meetup_latest_end_hour', '21'::jsonb,
   'Latest hour of day (platform timezone) a meetup may end. Edited in Admin, Settings.'),
  ('meetup_max_duration_minutes', '180'::jsonb,
   'Longest allowed meetup length in minutes. Allowed lengths are 60, 120 and 180. Edited in Admin, Settings.'),
  ('meetup_min_lead_hours', '2'::jsonb,
   'A meetup must be requested at least this many hours ahead.'),
  ('meetup_max_lead_days', '14'::jsonb,
   'A meetup can be planned at most this many days ahead.'),
  ('meetup_max_changes', '2'::jsonb,
   'How many changes to the venue or time the two people can agree on one meetup.'),
  ('meetup_allow_hotel_public_areas', 'false'::jsonb,
   'When true, hotel lobbies and hotel restaurants may be added as meetup venues. Default false.'),
  ('platform_timezone', '"Africa/Lagos"'::jsonb,
   'The timezone meetup windows, reminders and check-ins are calculated in.')
on conflict (key) do nothing;

-- ---------- 10. Internal helpers ----------
-- Numeric platform setting with a fallback. Internal only: the
-- definer functions below read through it.
create or replace function public.meetup_setting_num(p_key text, p_fallback numeric)
returns numeric
language sql
security definer
set search_path = public
stable
as $$
  select coalesce(
    (select (value #>> '{}')::numeric
       from public.platform_settings where key = p_key),
    p_fallback
  );
$$;

-- Text platform setting with a fallback (the timezone name).
create or replace function public.meetup_setting_text(p_key text, p_fallback text)
returns text
language sql
security definer
set search_path = public
stable
as $$
  select coalesce(
    (select value #>> '{}' from public.platform_settings where key = p_key),
    p_fallback
  );
$$;

-- True when the account is paused out of meetups right now.
create or replace function public.meetup_suspended(p_user uuid)
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select coalesce(
    (select meetup_suspended_until > now()
       from public.profiles where id = p_user),
    false
  );
$$;

-- Completed meetups for a person (either side of the plan).
create or replace function public.meetup_completed_count(p_user uuid)
returns int
language sql
security definer
set search_path = public
stable
as $$
  select count(*)::int from public.meetups m
  where m.status = 'completed'
    and (m.person_a = p_user or m.person_b = p_user);
$$;

-- Plan validation shared by create and propose-change. Returns
-- null when the plan is allowed, or 'bad_plan'. The window math
-- runs in the platform timezone: the start must fall at or
-- after the earliest hour, the end must fall on the same local
-- day at or before the latest end hour, the lead must sit
-- between the minimum hours and the maximum days, and the
-- duration must be one of the allowed lengths.
create or replace function public.meetup_plan_error(
  p_venue_id uuid,
  p_starts_at timestamptz,
  p_duration_minutes int
)
returns text
language plpgsql
security definer
set search_path = public
stable
as $$
declare
  v_tz text := public.meetup_setting_text('platform_timezone', 'Africa/Lagos');
  v_venue record;
  v_start_local timestamp;
  v_end_local timestamp;
  v_earliest int := public.meetup_setting_num('meetup_earliest_hour', 9)::int;
  v_latest_end int := public.meetup_setting_num('meetup_latest_end_hour', 21)::int;
  v_min_lead numeric := public.meetup_setting_num('meetup_min_lead_hours', 2);
  v_max_lead numeric := public.meetup_setting_num('meetup_max_lead_days', 14);
  v_max_duration int := public.meetup_setting_num('meetup_max_duration_minutes', 180)::int;
  v_hotel_ok boolean;
begin
  if p_duration_minutes is null
     or p_duration_minutes not in (60, 120, 180)
     or p_duration_minutes > v_max_duration then
    return 'bad_plan';
  end if;
  if p_starts_at is null then
    return 'bad_plan';
  end if;
  if p_starts_at < now() + make_interval(hours => v_min_lead::double precision) then
    return 'bad_plan';
  end if;
  if p_starts_at > now() + make_interval(days => v_max_lead::double precision) then
    return 'bad_plan';
  end if;

  select id, kind, active into v_venue
    from public.safe_venues where id = p_venue_id;
  if not found or v_venue.active is not true then
    return 'bad_plan';
  end if;
  if v_venue.kind = 'hotel_public_area' then
    select (value #>> '{}')::boolean into v_hotel_ok
      from public.platform_settings
     where key = 'meetup_allow_hotel_public_areas';
    if coalesce(v_hotel_ok, false) is not true then
      return 'bad_plan';
    end if;
  end if;

  v_start_local := p_starts_at at time zone v_tz;
  v_end_local := (p_starts_at + make_interval(mins => p_duration_minutes)) at time zone v_tz;
  if v_start_local < date_trunc('day', v_start_local) + make_interval(hours => v_earliest) then
    return 'bad_plan';
  end if;
  if v_end_local::date <> v_start_local::date
     or v_end_local > date_trunc('day', v_start_local) + make_interval(hours => v_latest_end) then
    return 'bad_plan';
  end if;
  return null;
end $$;

revoke execute on function public.meetup_setting_num(text, numeric) from public, anon, authenticated;
revoke execute on function public.meetup_setting_text(text, text) from public, anon, authenticated;
revoke execute on function public.meetup_suspended(uuid) from public, anon, authenticated;
revoke execute on function public.meetup_completed_count(uuid) from public, anon, authenticated;
revoke execute on function public.meetup_plan_error(uuid, timestamptz, int) from public, anon, authenticated;
grant execute on function public.meetup_setting_num(text, numeric) to service_role;
grant execute on function public.meetup_setting_text(text, text) to service_role;
grant execute on function public.meetup_suspended(uuid) to service_role;
grant execute on function public.meetup_completed_count(uuid) to service_role;
grant execute on function public.meetup_plan_error(uuid, timestamptz, int) to service_role;

-- ---------- 11. create_meetup_request ----------
-- Check order: the requester's own state first (not_vetted,
-- cooling_down, rate_limited, already_pending), then the plan
-- (bad_plan), then every recipient-side condition folded into
-- the single neutral 'unavailable'. A stale pending request
-- between the pair expires lazily here, so it can never wedge
-- the pair forever.
create or replace function public.create_meetup_request(
  p_requester uuid,
  p_recipient uuid,
  p_venue_id uuid,
  p_starts_at timestamptz,
  p_duration_minutes int,
  p_intro text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := now();
  v_settings record;
  v_tz text := public.meetup_setting_text('platform_timezone', 'Africa/Lagos');
  v_per_day int := public.meetup_setting_num('meetup_requests_per_day', 3)::int;
  v_per_week int := public.meetup_setting_num('meetup_requests_per_week', 10)::int;
  v_cooldown_hours numeric := public.meetup_setting_num('meetup_decline_cooldown_hours', 48);
  v_cooldown_after int := public.meetup_setting_num('meetup_decline_cooldown_after', 3)::int;
  v_ttl_hours numeric := public.meetup_setting_num('meetup_request_ttl_hours', 72);
  v_sent_today int;
  v_sent_week int;
  v_streak int;
  v_streak_last timestamptz;
  v_cutoff timestamptz;
  v_requester_created timestamptz;
  v_row public.meetup_requests;
begin
  if p_requester is null or p_recipient is null or p_requester = p_recipient then
    raise exception 'bad_plan';
  end if;
  if p_intro is not null and char_length(p_intro) > 140 then
    raise exception 'bad_plan';
  end if;

  -- Lazy expiry for this requester's stale outgoing requests,
  -- so an unanswered request past its TTL counts as expired
  -- everywhere below (streaks, pair uniqueness).
  update public.meetup_requests
     set status = 'expired'
   where requester_id = p_requester
     and status = 'pending'
     and expires_at <= v_now;

  -- The requester must be Verified and not paused out of
  -- meetups. is_vetted already excludes banned accounts.
  if not public.is_vetted(p_requester) or public.meetup_suspended(p_requester) then
    raise exception 'not_vetted';
  end if;

  -- Cool down: a run of declines or expiries with no accept or
  -- other outcome in between. The streak counts back from the
  -- newest request to the first one that ended any other way.
  select created_at into v_cutoff
    from public.meetup_requests
   where requester_id = p_requester
     and status not in ('declined', 'expired')
   order by created_at desc
   limit 1;
  select count(*), max(coalesce(responded_at, expires_at))
    into v_streak, v_streak_last
    from public.meetup_requests
   where requester_id = p_requester
     and status in ('declined', 'expired')
     and (v_cutoff is null or created_at > v_cutoff);
  if v_streak >= v_cooldown_after
     and v_streak_last is not null
     and v_streak_last + make_interval(hours => v_cooldown_hours::double precision) > v_now then
    raise exception 'cooling_down';
  end if;

  -- Per requester limits: the platform day in the platform
  -- timezone, and a rolling seven days.
  select count(*) into v_sent_today
    from public.meetup_requests
   where requester_id = p_requester
     and created_at >= (date_trunc('day', v_now at time zone v_tz) at time zone v_tz);
  select count(*) into v_sent_week
    from public.meetup_requests
   where requester_id = p_requester
     and created_at >= v_now - interval '7 days';
  if v_sent_today >= v_per_day or v_sent_week >= v_per_week then
    raise exception 'rate_limited';
  end if;

  -- One pending request per pair, in either direction.
  if exists (
    select 1 from public.meetup_requests
     where status = 'pending'
       and expires_at > v_now
       and (
         (requester_id = p_requester and recipient_id = p_recipient)
         or (requester_id = p_recipient and recipient_id = p_requester)
       )
  ) then
    raise exception 'already_pending';
  end if;

  -- The plan itself.
  if public.meetup_plan_error(p_venue_id, p_starts_at, p_duration_minutes) is not null then
    raise exception 'bad_plan';
  end if;

  -- Every recipient-side condition is the same refusal.
  select * into v_settings
    from public.meetup_settings where user_id = p_recipient;
  if not found
     or v_settings.enabled is not true
     or (v_settings.paused_until is not null and v_settings.paused_until > v_now)
     or not public.is_vetted(p_recipient)
     or public.meetup_suspended(p_recipient)
     or public.is_blocked_between(p_requester, p_recipient) then
    raise exception 'unavailable';
  end if;

  -- The recipient's own conditions on who may ask.
  select created_at into v_requester_created
    from public.profiles where id = p_requester;
  if v_requester_created is null
     or v_requester_created > v_now - make_interval(days => v_settings.min_account_days::double precision) then
    raise exception 'unavailable';
  end if;
  if v_settings.who = 'vetted_with_history'
     and public.meetup_completed_count(p_requester) < 1 then
    raise exception 'unavailable';
  end if;
  if public.meetup_completed_count(p_requester) < v_settings.min_completed_meetups then
    raise exception 'unavailable';
  end if;
  if (
    select count(*) from public.meetup_requests
     where recipient_id = p_recipient
       and status = 'pending'
       and expires_at > v_now
  ) >= v_settings.max_pending then
    raise exception 'unavailable';
  end if;

  insert into public.meetup_requests (
    requester_id, recipient_id, venue_id, starts_at,
    duration_minutes, intro, status, expires_at
  ) values (
    p_requester, p_recipient, p_venue_id, p_starts_at,
    p_duration_minutes, nullif(trim(p_intro), ''), 'pending',
    v_now + make_interval(hours => v_ttl_hours::double precision)
  )
  returning * into v_row;

  return to_jsonb(v_row);
end $$;

-- ---------- 12. respond_meetup_request ----------
-- Accept creates the meetup, both participant rows and the
-- chat thread in one transaction. Decline stores no reason and
-- tells the requester nothing: a decline and an expiry read
-- identically on the requester's side.
create or replace function public.respond_meetup_request(
  p_user uuid,
  p_request_id uuid,
  p_accept boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := now();
  v_req public.meetup_requests;
  v_meetup public.meetups;
  v_thread_id uuid;
begin
  select * into v_req from public.meetup_requests where id = p_request_id;
  if not found or v_req.recipient_id <> p_user then
    raise exception 'bad_plan';
  end if;
  if v_req.status <> 'pending' then
    raise exception 'bad_plan';
  end if;
  if v_req.expires_at <= v_now or v_req.starts_at <= v_now then
    update public.meetup_requests
       set status = 'expired', responded_at = v_now
     where id = p_request_id;
    raise exception 'expired';
  end if;

  if not p_accept then
    update public.meetup_requests
       set status = 'declined', responded_at = v_now
     where id = p_request_id
     returning * into v_req;
    return jsonb_build_object('request', to_jsonb(v_req));
  end if;

  -- Accepting is a fresh consent check: the requester must
  -- still be Verified, and no block may have appeared since.
  if not public.is_vetted(v_req.requester_id)
     or public.meetup_suspended(v_req.requester_id)
     or public.is_blocked_between(v_req.requester_id, v_req.recipient_id) then
    raise exception 'unavailable';
  end if;

  insert into public.meetups (
    request_id, person_a, person_b, venue_id, starts_at, ends_at, status
  ) values (
    v_req.id, v_req.requester_id, v_req.recipient_id, v_req.venue_id,
    v_req.starts_at,
    v_req.starts_at + make_interval(mins => v_req.duration_minutes),
    'confirmed'
  )
  returning * into v_meetup;

  insert into public.meetup_participants (meetup_id, user_id)
  values (v_meetup.id, v_meetup.person_a), (v_meetup.id, v_meetup.person_b)
  on conflict do nothing;

  insert into public.connections (
    client_id, provider_id, fee_ngn, status, fee_state, kind, meetup_id
  ) values (
    v_req.requester_id, v_req.recipient_id, 0, 'active', 'none', 'meetup', v_meetup.id
  )
  returning id into v_thread_id;

  update public.meetups set thread_id = v_thread_id where id = v_meetup.id
  returning * into v_meetup;

  update public.meetup_requests
     set status = 'accepted', responded_at = v_now, meetup_id = v_meetup.id
   where id = p_request_id
   returning * into v_req;

  return jsonb_build_object(
    'request', to_jsonb(v_req),
    'meetup', to_jsonb(v_meetup),
    'thread_id', v_thread_id
  );
end $$;

-- ---------- 13. propose_meetup_change and respond_meetup_change ----------
-- Either person may propose a new venue or time; the other
-- accepts or declines. Only an agreed change counts against
-- meetup_max_changes.
create or replace function public.propose_meetup_change(
  p_user uuid,
  p_meetup_id uuid,
  p_venue_id uuid,
  p_starts_at timestamptz,
  p_duration_minutes int
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_meetup public.meetups;
  v_max_changes int := public.meetup_setting_num('meetup_max_changes', 2)::int;
begin
  select * into v_meetup from public.meetups where id = p_meetup_id;
  if not found
     or (v_meetup.person_a <> p_user and v_meetup.person_b <> p_user)
     or v_meetup.status <> 'confirmed' then
    raise exception 'bad_plan';
  end if;
  if v_meetup.pending_change is not null then
    raise exception 'already_pending';
  end if;
  if v_meetup.changes_used >= v_max_changes then
    raise exception 'bad_plan';
  end if;
  if public.meetup_plan_error(p_venue_id, p_starts_at, p_duration_minutes) is not null then
    raise exception 'bad_plan';
  end if;

  update public.meetups
     set pending_change = jsonb_build_object(
       'venue_id', p_venue_id,
       'starts_at', p_starts_at,
       'duration_minutes', p_duration_minutes,
       'proposed_by', p_user,
       'proposed_at', now()
     )
   where id = p_meetup_id
   returning * into v_meetup;

  return to_jsonb(v_meetup);
end $$;

create or replace function public.respond_meetup_change(
  p_user uuid,
  p_meetup_id uuid,
  p_accept boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_meetup public.meetups;
  v_change jsonb;
  v_venue_id uuid;
  v_starts_at timestamptz;
  v_duration int;
begin
  select * into v_meetup from public.meetups where id = p_meetup_id;
  if not found
     or (v_meetup.person_a <> p_user and v_meetup.person_b <> p_user)
     or v_meetup.status <> 'confirmed' then
    raise exception 'bad_plan';
  end if;
  v_change := v_meetup.pending_change;
  if v_change is null or (v_change ->> 'proposed_by')::uuid = p_user then
    raise exception 'bad_plan';
  end if;

  if not p_accept then
    update public.meetups set pending_change = null
     where id = p_meetup_id
     returning * into v_meetup;
    return to_jsonb(v_meetup);
  end if;

  v_venue_id := (v_change ->> 'venue_id')::uuid;
  v_starts_at := (v_change ->> 'starts_at')::timestamptz;
  v_duration := (v_change ->> 'duration_minutes')::int;
  if public.meetup_plan_error(v_venue_id, v_starts_at, v_duration) is not null then
    raise exception 'bad_plan';
  end if;

  update public.meetups
     set venue_id = v_venue_id,
         starts_at = v_starts_at,
         ends_at = v_starts_at + make_interval(mins => v_duration),
         changes_used = changes_used + 1,
         pending_change = null
   where id = p_meetup_id
   returning * into v_meetup;

  return to_jsonb(v_meetup);
end $$;

-- ---------- 14. cancel_meetup ----------
-- Either person can cancel at any time, with a one tap reason.
-- No fees, no penalties. The thread stays readable; the chat
-- send route treats a cancelled meetup's thread as closed.
create or replace function public.cancel_meetup(
  p_user uuid,
  p_meetup_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_meetup public.meetups;
begin
  if p_reason is null
     or p_reason not in ('plans_changed', 'not_comfortable', 'unavailable', 'other') then
    raise exception 'bad_plan';
  end if;
  select * into v_meetup from public.meetups where id = p_meetup_id;
  if not found
     or (v_meetup.person_a <> p_user and v_meetup.person_b <> p_user)
     or v_meetup.status not in ('confirmed', 'active') then
    raise exception 'bad_plan';
  end if;

  update public.meetups
     set status = 'cancelled',
         cancelled_by = p_user,
         cancel_reason = p_reason,
         pending_change = null
   where id = p_meetup_id
   returning * into v_meetup;

  return to_jsonb(v_meetup);
end $$;

revoke execute on function public.create_meetup_request(uuid, uuid, uuid, timestamptz, int, text) from public, anon, authenticated;
revoke execute on function public.respond_meetup_request(uuid, uuid, boolean) from public, anon, authenticated;
revoke execute on function public.propose_meetup_change(uuid, uuid, uuid, timestamptz, int) from public, anon, authenticated;
revoke execute on function public.respond_meetup_change(uuid, uuid, boolean) from public, anon, authenticated;
revoke execute on function public.cancel_meetup(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.create_meetup_request(uuid, uuid, uuid, timestamptz, int, text) to service_role;
grant execute on function public.respond_meetup_request(uuid, uuid, boolean) to service_role;
grant execute on function public.propose_meetup_change(uuid, uuid, uuid, timestamptz, int) to service_role;
grant execute on function public.respond_meetup_change(uuid, uuid, boolean) to service_role;
grant execute on function public.cancel_meetup(uuid, uuid, text) to service_role;
