-- 092: live server authority foundation.
--
-- Additive schema for the LIVE rebuild. Nothing here changes how
-- the current app behaves; it lays the columns and tables the
-- server-authoritative room will read and write:
--  1. live_sessions gains counters and settings the room needs:
--     peak viewers, likes, ticket coins, fans and chat controls,
--     replay settings, a teaser, an ended reason, a safety hold
--     flag, the host heartbeat, and an age rating.
--  2. live_viewers: one row per viewer join, so watch time and
--     peak counts come from the server, not from client claims.
--  3. live_bans: host bans scoped to one session or all sessions.
--  4. live_reports: viewer reports, plus a trigger that puts a
--     session on safety hold at once for the gravest reasons, or
--     when 3 distinct reporters report the same session within
--     5 minutes. Admin notification arrives with the admin
--     monitor in a later phase.
--  5. gift_transactions gains quantity, combo, recipient,
--     platform split, idempotency, and anonymity columns for the
--     atomic gift rework. Its read policy is NOT changed here.
--  6. live_chat_log gains a deleted flag; profiles gain the age
--     confirmation stamp and the anonymous gifting preference;
--     age_confirmations records each age confirmation.

-- ---------- live_sessions counters and settings ----------
alter table public.live_sessions
  add column if not exists peak_viewers int not null default 0,
  add column if not exists like_count bigint not null default 0,
  add column if not exists ticket_coins int not null default 0,
  add column if not exists fans_free boolean not null default true,
  add column if not exists chat_mode text not null default 'all',
  add column if not exists teaser_url text,
  add column if not exists replay_mode text not null default 'off',
  add column if not exists replay_coins int not null default 0,
  add column if not exists ended_reason text,
  add column if not exists safety_hold boolean not null default false,
  add column if not exists host_last_seen timestamptz,
  add column if not exists age_rating text not null default '18+';

do $$ begin
  alter table public.live_sessions
    add constraint live_sessions_chat_mode_check
    check (chat_mode in ('all', 'followers', 'fans', 'off'));
exception when duplicate_object then null;
end $$;

do $$ begin
  alter table public.live_sessions
    add constraint live_sessions_replay_mode_check
    check (replay_mode in ('off', 'free', 'coins', 'fans'));
exception when duplicate_object then null;
end $$;

-- ---------- Live viewers (one row per join) ----------
create table if not exists public.live_viewers (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.live_sessions(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  joined_at timestamptz not null default now(),
  left_at timestamptz,
  watch_seconds int not null default 0,
  unique (session_id, user_id, joined_at)
);

create index if not exists live_viewers_session_idx
  on public.live_viewers (session_id);

alter table public.live_viewers enable row level security;

drop policy if exists live_viewers_select_own_or_host on public.live_viewers;
create policy live_viewers_select_own_or_host on public.live_viewers
  for select using (
    user_id = auth.uid()
    or session_id in (
      select id from public.live_sessions where provider_id = auth.uid()
    )
  );

grant select on public.live_viewers to authenticated;
grant select, insert, update, delete on public.live_viewers to service_role;

-- ---------- Live bans (host bans, session or everywhere) ----------
create table if not exists public.live_bans (
  id uuid primary key default gen_random_uuid(),
  host_id uuid not null references auth.users(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  scope text not null check (scope in ('session', 'all')),
  session_id uuid references public.live_sessions(id) on delete cascade,
  reason text,
  created_at timestamptz not null default now(),
  unique (host_id, user_id, scope, session_id)
);

create index if not exists live_bans_host_idx
  on public.live_bans (host_id, created_at desc);

alter table public.live_bans enable row level security;

drop policy if exists live_bans_host_all on public.live_bans;
create policy live_bans_host_all on public.live_bans
  for all using (host_id = auth.uid()) with check (host_id = auth.uid());

grant select, insert, update, delete on public.live_bans to authenticated;
grant select, insert, update, delete on public.live_bans to service_role;

-- ---------- Live reports and the safety hold trigger ----------
create table if not exists public.live_reports (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.live_sessions(id) on delete cascade,
  reporter_id uuid not null references auth.users(id) on delete cascade,
  target_user_id uuid references auth.users(id) on delete set null,
  reason text not null
    check (reason in (
      'underage', 'non_consensual', 'harassment',
      'contact_or_solicitation', 'violence_or_self_harm', 'spam', 'other'
    )),
  details text,
  status text not null default 'open',
  created_at timestamptz not null default now(),
  handled_by uuid references auth.users(id),
  handled_at timestamptz
);

create index if not exists live_reports_session_idx
  on public.live_reports (session_id, created_at desc);

alter table public.live_reports enable row level security;

drop policy if exists live_reports_insert_own on public.live_reports;
create policy live_reports_insert_own on public.live_reports
  for insert with check (reporter_id = auth.uid());
drop policy if exists live_reports_select_own on public.live_reports;
create policy live_reports_select_own on public.live_reports
  for select using (reporter_id = auth.uid());
drop policy if exists live_reports_select_admin on public.live_reports;
create policy live_reports_select_admin on public.live_reports
  for select using (public.is_admin());
drop policy if exists live_reports_update_admin on public.live_reports;
create policy live_reports_update_admin on public.live_reports
  for update using (public.is_admin()) with check (public.is_admin());

grant select, insert, update on public.live_reports to authenticated;
grant select, insert, update, delete on public.live_reports to service_role;

-- Safety hold: the gravest reasons hold the session at once; any
-- reason holds it when 3 distinct reporters report the same
-- session within 5 minutes. Security definer so the hold lands
-- no matter who filed the report.
create or replace function public.live_report_safety_hold()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.reason in ('underage', 'non_consensual') then
    update public.live_sessions
      set safety_hold = true
      where id = new.session_id;
  elsif (
    select count(distinct reporter_id)
    from public.live_reports
    where session_id = new.session_id
      and created_at > now() - interval '5 minutes'
  ) >= 3 then
    update public.live_sessions
      set safety_hold = true
      where id = new.session_id;
  end if;
  return new;
end;
$$;

drop trigger if exists live_reports_safety_hold on public.live_reports;
create trigger live_reports_safety_hold
  after insert on public.live_reports
  for each row execute function public.live_report_safety_hold();

-- ---------- Gift transactions: atomic rework columns ----------
alter table public.gift_transactions
  add column if not exists quantity int not null default 1,
  add column if not exists combo_id uuid,
  add column if not exists recipient_id uuid references auth.users(id),
  add column if not exists platform_coins int,
  add column if not exists idempotency_key text,
  add column if not exists anonymous boolean not null default false;

create unique index if not exists gift_transactions_idempotency_key_idx
  on public.gift_transactions (idempotency_key)
  where idempotency_key is not null;

-- ---------- Chat log deletion flag ----------
alter table public.live_chat_log
  add column if not exists deleted boolean not null default false;

-- ---------- Profiles: age stamp and gift anonymity ----------
alter table public.profiles
  add column if not exists age_confirmed_at timestamptz,
  add column if not exists gift_anonymous boolean not null default false;

-- ---------- Age confirmations ----------
create table if not exists public.age_confirmations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  confirmed_at timestamptz not null default now(),
  ip_hash text,
  user_agent text
);

create index if not exists age_confirmations_user_idx
  on public.age_confirmations (user_id, confirmed_at desc);

alter table public.age_confirmations enable row level security;

drop policy if exists age_confirmations_select_own on public.age_confirmations;
create policy age_confirmations_select_own on public.age_confirmations
  for select using (user_id = auth.uid());
drop policy if exists age_confirmations_insert_own on public.age_confirmations;
create policy age_confirmations_insert_own on public.age_confirmations
  for insert with check (user_id = auth.uid());

grant select, insert on public.age_confirmations to authenticated;
grant select, insert, update, delete on public.age_confirmations to service_role;
