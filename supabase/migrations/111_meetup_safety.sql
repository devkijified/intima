-- 111_meetup_safety.sql
-- Phase 3 of the meetups rebuild: the safety layer. Trusted
-- contacts, plan sharing, check-ins, panic, the watch job,
-- private feedback and the incident queue.
--
-- (The work order numbered this file 110; 110 is the meetups
-- core migration, so the safety layer lands as 111.)
--
-- What lands here:
--   1. trusted_contacts: up to 3 people a member names to
--      receive their plan summary and safety alerts. A contact
--      must confirm once through an emailed link before they
--      can ever receive anything. The 3 contact cap is a
--      trigger, so no write path can slip past it.
--   2. meetup_shares: one row per shared plan. Only the token
--      hash is stored; the raw token travels in the email link
--      and nowhere else. Service role only.
--   3. safety_incidents: the admin safety queue. Kinds panic,
--      missed_checkin, felt_unsafe, report, solicitation,
--      no_show, identity_mismatch. Admins read and update;
--      writes happen on the service role (routes and the
--      raise_incident function).
--   4. meetup_feedback: the private two-way check after a
--      meetup. One row per meetup per author. The author reads
--      their own row and admins read all; the person the
--      feedback is about can NEVER read it, there is no policy
--      that lets them.
--   5. meetup_participants gains extensions_used, the counter
--      meetup_extend enforces its two extension limit against.
--   6. The state functions: meetup_check_in,
--      meetup_confirm_safe, meetup_extend, raise_incident.
--      SECURITY DEFINER, service role only, named exceptions
--      the routes map to copy kit sentences.
--   7. The meetup-watch schedule: pg_cron plus pg_net every 5
--      minutes to /api/cron/meetup-watch, Bearer token read
--      from platform_settings.reminder_cron_secret, the
--      migration 102 pattern, with a 90 second pg_net timeout.
--   8. Settings seeds: emergency_number 112 plus the safety
--      knobs, on conflict do nothing.
--
-- Nothing here reads meetups_launched: the safety functions
-- work while the flag stays false, so the whole layer can be
-- proven with fixtures before launch.
--
-- Safe to run more than once.

-- ---------- 1. trusted_contacts ----------
create table if not exists public.trusted_contacts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) <= 60),
  channel text not null check (channel in ('email', 'whatsapp')),
  value text not null,
  confirm_token_hash text,
  confirmed_at timestamptz,
  declined_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists trusted_contacts_user_idx
  on public.trusted_contacts (user_id, created_at);
create index if not exists trusted_contacts_token_idx
  on public.trusted_contacts (confirm_token_hash)
  where confirm_token_hash is not null;

alter table public.trusted_contacts enable row level security;

-- The owner reads and removes their own contacts. Inserts and
-- updates (the confirm flow, resends) run through the API
-- routes on the service role, which validates the value as an
-- email or a phone number shape first.
drop policy if exists trusted_contacts_select_own on public.trusted_contacts;
create policy trusted_contacts_select_own on public.trusted_contacts
  for select using (auth.uid() = user_id or public.is_admin());
drop policy if exists trusted_contacts_delete_own on public.trusted_contacts;
create policy trusted_contacts_delete_own on public.trusted_contacts
  for delete using (auth.uid() = user_id);

grant select, delete on public.trusted_contacts to authenticated;
grant select, insert, update, delete on public.trusted_contacts to service_role;

-- The cap: at most 3 live contacts per member. A contact who
-- declined frees their slot, so the count skips declined rows.
create or replace function public.enforce_trusted_contact_cap()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if (select count(*) from public.trusted_contacts
       where user_id = new.user_id and declined_at is null) >= 3 then
    raise exception 'contact_limit';
  end if;
  return new;
end $$;

drop trigger if exists trusted_contacts_cap on public.trusted_contacts;
create trigger trusted_contacts_cap
  before insert on public.trusted_contacts
  for each row execute function public.enforce_trusted_contact_cap();

-- ---------- 2. meetup_shares ----------
create table if not exists public.meetup_shares (
  id uuid primary key default gen_random_uuid(),
  meetup_id uuid not null references public.meetups(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  contact_id uuid not null references public.trusted_contacts(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  sent_at timestamptz,
  last_viewed_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists meetup_shares_meetup_idx
  on public.meetup_shares (meetup_id, created_at desc);

alter table public.meetup_shares enable row level security;

-- No member policies at all: only the service role reads or
-- writes shares. The /safe/[token] page resolves through a
-- server route on the service role, by token hash.
grant select, insert, update, delete on public.meetup_shares to service_role;

-- ---------- 3. safety_incidents ----------
create table if not exists public.safety_incidents (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in (
    'panic', 'missed_checkin', 'felt_unsafe', 'report',
    'solicitation', 'no_show', 'identity_mismatch'
  )),
  severity text not null check (severity in ('high', 'normal')),
  meetup_id uuid references public.meetups(id) on delete set null,
  subject_id uuid references auth.users(id) on delete set null,
  reporter_id uuid references auth.users(id) on delete set null,
  message_id uuid,
  details text,
  status text not null default 'open'
    check (status in ('open', 'acknowledged', 'resolved')),
  assigned_to uuid references auth.users(id) on delete set null,
  resolution text,
  created_at timestamptz not null default now(),
  acknowledged_at timestamptz,
  resolved_at timestamptz,
  last_alerted_at timestamptz
);

create index if not exists safety_incidents_queue_idx
  on public.safety_incidents (status, severity, created_at);
create index if not exists safety_incidents_subject_idx
  on public.safety_incidents (subject_id, created_at desc);
create index if not exists safety_incidents_meetup_idx
  on public.safety_incidents (meetup_id, created_at desc);

alter table public.safety_incidents enable row level security;

-- Admins read and work the queue. Nobody else can read an
-- incident: the subject of an incident never sees it here.
-- Writes arrive on the service role only.
drop policy if exists safety_incidents_admin_select on public.safety_incidents;
create policy safety_incidents_admin_select on public.safety_incidents
  for select using (public.is_admin());
drop policy if exists safety_incidents_admin_update on public.safety_incidents;
create policy safety_incidents_admin_update on public.safety_incidents
  for update using (public.is_admin()) with check (public.is_admin());

grant select, update on public.safety_incidents to authenticated;
grant select, insert, update, delete on public.safety_incidents to service_role;

-- ---------- 4. meetup_feedback ----------
create table if not exists public.meetup_feedback (
  id uuid primary key default gen_random_uuid(),
  meetup_id uuid not null references public.meetups(id) on delete cascade,
  author_id uuid not null references auth.users(id) on delete cascade,
  about_id uuid not null references auth.users(id) on delete cascade,
  outcome text not null check (outcome in (
    'met_safe', 'did_not_meet', 'felt_unsafe', 'behaved_badly'
  )),
  note text check (note is null or char_length(note) <= 300),
  created_at timestamptz not null default now(),
  unique (meetup_id, author_id)
);

create index if not exists meetup_feedback_about_idx
  on public.meetup_feedback (about_id, created_at desc);

alter table public.meetup_feedback enable row level security;

-- The author reads their own feedback; admins read all of it
-- for review. There is deliberately no policy for about_id:
-- the person the feedback is about can never read it.
drop policy if exists meetup_feedback_read on public.meetup_feedback;
create policy meetup_feedback_read on public.meetup_feedback
  for select using (auth.uid() = author_id or public.is_admin());

grant select on public.meetup_feedback to authenticated;
grant select, insert, update, delete on public.meetup_feedback to service_role;

-- ---------- 5. Participant extension counter ----------
alter table public.meetup_participants
  add column if not exists extensions_used int not null default 0;

-- ---------- 6. Settings seeds ----------
insert into public.platform_settings (key, value, description)
values
  ('emergency_number', '"112"'::jsonb,
   'The emergency number shown on the meetup safety card and the panic sheet. Edited in Admin, Settings.'),
  ('meetup_checkin_grace_minutes', '30'::jsonb,
   'Minutes after a meetup ends (plus any extension) before a missing safe confirmation escalates to trusted contacts and admins.'),
  ('trusted_link_ttl_hours', '24'::jsonb,
   'Hours a shared plan link stays live after the meetup ends.'),
  ('safety_sla_minutes', '10'::jsonb,
   'Minutes a high severity safety incident may sit open before admins are reminded about it.'),
  ('meetup_solicitation_strikes', '2'::jsonb,
   'Solicitation scan hits in 30 days that pause a member out of meetups.')
on conflict (key) do nothing;

-- ---------- 7. raise_incident ----------
-- One writer for the queue. Panic is idempotent per meetup per
-- member per minute: a second press inside the same minute
-- returns the incident the first press created, flagged
-- created = false, so the route can skip re-alerting.
create or replace function public.raise_incident(
  p_kind text,
  p_severity text,
  p_meetup_id uuid,
  p_subject_id uuid,
  p_reporter_id uuid,
  p_message_id uuid,
  p_details text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.safety_incidents;
begin
  if p_kind = 'panic' and p_meetup_id is not null and p_reporter_id is not null then
    select * into v_row
      from public.safety_incidents
     where kind = 'panic'
       and meetup_id = p_meetup_id
       and reporter_id = p_reporter_id
       and created_at >= date_trunc('minute', now())
     order by created_at desc
     limit 1;
    if found then
      return to_jsonb(v_row) || jsonb_build_object('created', false);
    end if;
  end if;

  insert into public.safety_incidents (
    kind, severity, meetup_id, subject_id, reporter_id,
    message_id, details, last_alerted_at
  ) values (
    p_kind, p_severity, p_meetup_id, p_subject_id, p_reporter_id,
    p_message_id, p_details, now()
  )
  returning * into v_row;

  return to_jsonb(v_row) || jsonb_build_object('created', true);
end $$;

-- ---------- 8. meetup_check_in ----------
-- From 30 minutes before the start until the end of the plan,
-- a participant marks themselves arrived. Repeating the tap is
-- a no-op that returns the same row. Once the start has passed
-- a confirmed meetup reads as active.
create or replace function public.meetup_check_in(
  p_user uuid,
  p_meetup_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_meetup public.meetups;
  v_part public.meetup_participants;
begin
  select * into v_meetup from public.meetups where id = p_meetup_id;
  if not found or v_meetup.status not in ('confirmed', 'active') then
    raise exception 'bad_state';
  end if;
  select * into v_part from public.meetup_participants
   where meetup_id = p_meetup_id and user_id = p_user;
  if not found then
    raise exception 'not_participant';
  end if;
  if now() < v_meetup.starts_at - interval '30 minutes' then
    raise exception 'too_early';
  end if;
  if now() > coalesce(v_part.extended_until, v_meetup.ends_at) then
    raise exception 'too_late';
  end if;

  if v_part.arrived_at is null then
    update public.meetup_participants
       set arrived_at = now()
     where meetup_id = p_meetup_id and user_id = p_user
     returning * into v_part;
  end if;
  if v_meetup.status = 'confirmed' and now() >= v_meetup.starts_at then
    update public.meetups set status = 'active' where id = p_meetup_id;
  end if;

  return to_jsonb(v_part);
end $$;

-- ---------- 9. meetup_confirm_safe ----------
-- The member says they are safe. Idempotent: the first tap
-- stamps the time, later taps return the same row. A safe
-- confirmation before the watch deadline cancels that
-- member's escalation, because the watch checks this column.
create or replace function public.meetup_confirm_safe(
  p_user uuid,
  p_meetup_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_meetup public.meetups;
  v_part public.meetup_participants;
begin
  select * into v_meetup from public.meetups where id = p_meetup_id;
  if not found or v_meetup.status = 'cancelled' then
    raise exception 'bad_state';
  end if;
  select * into v_part from public.meetup_participants
   where meetup_id = p_meetup_id and user_id = p_user;
  if not found then
    raise exception 'not_participant';
  end if;

  if v_part.safe_confirmed_at is null then
    update public.meetup_participants
       set safe_confirmed_at = now()
     where meetup_id = p_meetup_id and user_id = p_user
     returning * into v_part;
  end if;

  return to_jsonb(v_part);
end $$;

-- ---------- 10. meetup_extend ----------
-- Give me more time: 30 or 60 minutes on the member's own
-- deadline, at most twice. The extension moves the member's
-- effective end, which is what the watch escalates against.
create or replace function public.meetup_extend(
  p_user uuid,
  p_meetup_id uuid,
  p_minutes int
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_meetup public.meetups;
  v_part public.meetup_participants;
  v_grace int := public.meetup_setting_num('meetup_checkin_grace_minutes', 30)::int;
  v_base timestamptz;
begin
  if p_minutes is null or p_minutes not in (30, 60) then
    raise exception 'bad_plan';
  end if;
  select * into v_meetup from public.meetups where id = p_meetup_id;
  if not found or v_meetup.status not in ('confirmed', 'active') then
    raise exception 'bad_state';
  end if;
  select * into v_part from public.meetup_participants
   where meetup_id = p_meetup_id and user_id = p_user;
  if not found then
    raise exception 'not_participant';
  end if;
  if v_part.safe_confirmed_at is not null then
    raise exception 'bad_state';
  end if;
  if v_part.extensions_used >= 2 then
    raise exception 'extension_limit';
  end if;
  v_base := coalesce(v_part.extended_until, v_meetup.ends_at);
  if now() > v_base + make_interval(mins => v_grace) then
    raise exception 'too_late';
  end if;

  update public.meetup_participants
     set extended_until = v_base + make_interval(mins => p_minutes),
         extensions_used = extensions_used + 1
   where meetup_id = p_meetup_id and user_id = p_user
   returning * into v_part;

  return to_jsonb(v_part);
end $$;

revoke execute on function public.raise_incident(text, text, uuid, uuid, uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.meetup_check_in(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.meetup_confirm_safe(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.meetup_extend(uuid, uuid, int) from public, anon, authenticated;
revoke execute on function public.enforce_trusted_contact_cap() from public, anon, authenticated;
grant execute on function public.raise_incident(text, text, uuid, uuid, uuid, uuid, text) to service_role;
grant execute on function public.meetup_check_in(uuid, uuid) to service_role;
grant execute on function public.meetup_confirm_safe(uuid, uuid) to service_role;
grant execute on function public.meetup_extend(uuid, uuid, int) to service_role;

-- ---------- 11. The meetup watch schedule ----------
-- The migration 102 pattern: pg_cron posts every 5 minutes,
-- the Bearer token is read from platform_settings at call
-- time, and pg_net gets a 90 second timeout because one run
-- may send several emails.
create extension if not exists pg_cron;
create extension if not exists pg_net;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'meetup-watch-every-5-min') then
    perform cron.unschedule('meetup-watch-every-5-min');
  end if;
end $$;

select cron.schedule(
  'meetup-watch-every-5-min',
  '*/5 * * * *',
  $job$
    select net.http_post(
      url := 'https://www.intimahub.app/api/cron/meetup-watch',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || coalesce(
          (select value #>> '{}' from public.platform_settings where key = 'reminder_cron_secret'),
          ''
        )
      ),
      body := '{}'::jsonb,
      timeout_milliseconds := 90000
    );
  $job$
);
