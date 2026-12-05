-- 117: Chat to WhatsApp standard (Standards Phase 6).
--
-- What lands here:
-- 1. messages.client_id: the sender's own uuid for a message,
--    minted in the composer before the send is attempted. A
--    partial unique index on (connection_id, sender_id,
--    client_id) makes a retried or offline-flushed send land
--    exactly once: the server upserts on it, so a retry after a
--    lost response returns the stored row instead of a copy.
-- 2. messages.waveform: the voice note peak heights (0 to 100),
--    computed on the server when a note is finalised, so every
--    device draws the same real waveform instead of a guess.
-- 3. A trigram index on messages.body so chat search (by words
--    in the member's own threads) stays fast.
-- 4. thread_prefs: per member, per thread pin, mute and
--    archive. Pins are capped at 3 per member by a trigger.
-- 5. Presence and push settings on profiles: show_last_active
--    (default on; hiding yours also hides everyone else's from
--    you, the WhatsApp rule) and quiet hours for push (default
--    off, 22:00 to 07:00 Africa/Lagos when on).
-- 6. thread_list(): the one query behind the chat list, with
--    keyset pagination, replacing the per-thread query loop.
-- 7. chat_search(): name and message text search across the
--    caller's own threads only. Deleted messages never match,
--    and no other member's thread can ever appear, because both
--    branches filter on the caller being a party. Meetup
--    threads are covered by this same server-side function;
--    there is no client-side meetup search path.

-- 1 and 2: message columns.
alter table public.messages
  add column if not exists client_id uuid,
  add column if not exists waveform integer[];

create unique index if not exists messages_client_id_unique
  on public.messages (connection_id, sender_id, client_id)
  where client_id is not null;

-- 3: trigram search support.
create extension if not exists pg_trgm;

create index if not exists messages_body_trgm_idx
  on public.messages using gin (body gin_trgm_ops);

-- 4: thread preferences.
create table if not exists public.thread_prefs (
  user_id uuid not null references public.profiles(id) on delete cascade,
  connection_id uuid not null references public.connections(id) on delete cascade,
  pinned boolean not null default false,
  muted boolean not null default false,
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, connection_id)
);

alter table public.thread_prefs enable row level security;

drop policy if exists thread_prefs_own on public.thread_prefs;
create policy thread_prefs_own on public.thread_prefs
  for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

grant select, insert, update, delete on public.thread_prefs to authenticated;
grant select, insert, update, delete on public.thread_prefs to service_role;

-- The pin cap: a member can pin at most 3 chats. Enforced in
-- the database so no client can talk its way past it.
create or replace function public.thread_prefs_pin_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.pinned and (tg_op = 'INSERT' or old.pinned is distinct from new.pinned) then
    if (
      select count(*)
      from public.thread_prefs
      where user_id = new.user_id
        and pinned
        and connection_id <> new.connection_id
    ) >= 3 then
      raise exception 'pin_limit_reached' using errcode = 'check_violation';
    end if;
  end if;
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists thread_prefs_pin_guard on public.thread_prefs;
create trigger thread_prefs_pin_guard
  before insert or update on public.thread_prefs
  for each row execute function public.thread_prefs_pin_guard();

-- 5: presence privacy and push quiet hours on profiles.
alter table public.profiles
  add column if not exists show_last_active boolean not null default true,
  add column if not exists push_quiet_enabled boolean not null default false,
  add column if not exists push_quiet_start time not null default '22:00',
  add column if not exists push_quiet_end time not null default '07:00';

-- 6: the chat list, one query. Pinned and unpinned threads are
-- fetched as two groups (pins are capped at 3, so the pinned
-- group always fits on the first screen); inside a group the
-- order is newest activity first, and the keyset cursor is
-- (activity_at, connection_id) so pages never overlap or skip.
create or replace function public.thread_list(
  p_limit integer default 20,
  p_group text default 'unpinned',
  p_before_at timestamptz default null,
  p_before_id uuid default null,
  p_archived boolean default false
)
returns table (
  connection_id uuid,
  counterpart_id uuid,
  counterpart_name text,
  counterpart_avatar text,
  thread_kind text,
  last_body text,
  last_at timestamptz,
  last_mine boolean,
  last_deleted boolean,
  last_read_at timestamptz,
  last_delivered_at timestamptz,
  unread_count integer,
  pinned boolean,
  muted boolean,
  activity_at timestamptz
)
language sql
security definer
set search_path = public
stable
as $$
  with mine as (
    select
      c.id,
      c.kind,
      c.created_at,
      case when c.client_id = auth.uid() then c.provider_id else c.client_id end as other_id
    from public.connections c
    where c.status = 'active'
      and (c.client_id = auth.uid() or c.provider_id = auth.uid())
  )
  select
    m.id,
    m.other_id,
    p.display_name,
    p.avatar_url,
    m.kind,
    last.body,
    last.created_at,
    coalesce(last.sender_id = auth.uid(), false),
    coalesce(last.deleted_at is not null, false),
    last.read_at,
    last.delivered_at,
    coalesce(unread.n, 0),
    coalesce(tp.pinned, false),
    coalesce(tp.muted, false),
    coalesce(last.created_at, m.created_at)
  from mine m
  join public.profiles p on p.id = m.other_id
  left join public.thread_prefs tp
    on tp.user_id = auth.uid() and tp.connection_id = m.id
  left join lateral (
    select msg.body, msg.created_at, msg.sender_id, msg.deleted_at, msg.read_at, msg.delivered_at
    from public.messages msg
    where msg.connection_id = m.id
    order by msg.created_at desc
    limit 1
  ) last on true
  left join lateral (
    select count(*)::integer as n
    from public.messages msg
    where msg.connection_id = m.id
      and msg.sender_id <> auth.uid()
      and msg.read_at is null
  ) unread on true
  where coalesce(tp.archived, false) = p_archived
    and (
      case
        when p_group = 'pinned' then coalesce(tp.pinned, false)
        else not coalesce(tp.pinned, false)
      end
    )
    and (
      p_before_at is null
      or (coalesce(last.created_at, m.created_at), m.id) < (p_before_at, p_before_id)
    )
  order by coalesce(last.created_at, m.created_at) desc, m.id desc
  limit greatest(1, least(coalesce(p_limit, 20), 50));
$$;

revoke all on function public.thread_list(integer, text, timestamptz, uuid, boolean) from public, anon;
grant execute on function public.thread_list(integer, text, timestamptz, uuid, boolean) to authenticated;

-- 7: search across the caller's own threads. People matches
-- (the other side's display name) come first, then message
-- matches, newest first. Deleted and expired messages never
-- match. Scoped to one thread when p_connection_id is given
-- (the in-thread search uses the same door).
create or replace function public.chat_search(
  p_query text,
  p_connection_id uuid default null,
  p_limit integer default 30
)
returns table (
  connection_id uuid,
  message_id uuid,
  body text,
  created_at timestamptz,
  sender_id uuid,
  counterpart_id uuid,
  counterpart_name text,
  match_kind text
)
language plpgsql
security definer
set search_path = public
stable
as $$
declare
  v_q text := trim(coalesce(p_query, ''));
  v_like text;
begin
  if char_length(v_q) < 2 then
    return;
  end if;
  v_like := '%' || v_q || '%';

  if p_connection_id is null then
    return query
      select
        c.id,
        null::uuid,
        null::text,
        null::timestamptz,
        null::uuid,
        case when c.client_id = auth.uid() then c.provider_id else c.client_id end,
        p.display_name,
        'person'::text
      from public.connections c
      join public.profiles p
        on p.id = case when c.client_id = auth.uid() then c.provider_id else c.client_id end
      where c.status = 'active'
        and (c.client_id = auth.uid() or c.provider_id = auth.uid())
        and p.display_name ilike v_like
      order by p.display_name
      limit 10;
  end if;

  return query
    select
      m.connection_id,
      m.id,
      m.body,
      m.created_at,
      m.sender_id,
      case when c.client_id = auth.uid() then c.provider_id else c.client_id end,
      p.display_name,
      'message'::text
    from public.messages m
    join public.connections c on c.id = m.connection_id
    join public.profiles p
      on p.id = case when c.client_id = auth.uid() then c.provider_id else c.client_id end
    where (c.client_id = auth.uid() or c.provider_id = auth.uid())
      and (p_connection_id is null or m.connection_id = p_connection_id)
      and m.deleted_at is null
      and (m.expires_at is null or m.expires_at > now())
      and m.body ilike v_like
    order by m.created_at desc
    limit greatest(1, least(coalesce(p_limit, 30), 50));
end;
$$;

revoke all on function public.chat_search(text, uuid, integer) from public, anon;
grant execute on function public.chat_search(text, uuid, integer) to authenticated;
