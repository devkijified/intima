-- 095: Moderator permissions (Phase 3, item 3.3), and the guest
-- policy column Phase 3 wave 2 builds on.
--
-- Moderators used to be appointed per session in stream_moderators
-- (migration 040: session_id, moderator_id). A host rebuilds that
-- list on every live, and there is nowhere to keep what each
-- moderator is allowed to do. This migration moves the store to
-- live_moderators, one row per (host, moderator), persistent
-- across her sessions, with a perms jsonb carrying exactly six
-- keys: mute, delete, kick, ban_session, pin, guests.
--
-- Every existing stream_moderators appointment is copied across
-- with all permissions true, so nobody loses powers they hold
-- today. stream_moderators itself is left untouched in the
-- database; the app stops reading it for authority, and
-- send_live_gift is re-created at the end of this file with its
-- one moderator check pointed at the new table (the only change
-- to that function).
--
-- guest_policy is added to live_sessions for the wave 2 guest
-- work: who may ask to join the stage ('off', 'audio', 'video').
-- Nothing reads it yet.
--
-- Safe to run more than once.

-- ---------- Live moderators (per host, with permissions) ----------
create table if not exists public.live_moderators (
  id uuid primary key default gen_random_uuid(),
  host_id uuid not null references public.profiles(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  perms jsonb not null default '{"mute":true,"delete":true,"kick":true,"ban_session":true,"pin":true,"guests":true}'::jsonb,
  appointed_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (host_id, user_id)
);

create index if not exists live_moderators_host_idx
  on public.live_moderators (host_id, created_at desc);

alter table public.live_moderators enable row level security;

-- Reads follow the old table's pattern: any signed-in client may
-- read rows (the room shows moderator standing), writes belong
-- to the host the row is about.
drop policy if exists "live_moderators_read" on public.live_moderators;
create policy "live_moderators_read"
  on public.live_moderators for select
  using (true);

drop policy if exists "live_moderators_host_insert" on public.live_moderators;
create policy "live_moderators_host_insert"
  on public.live_moderators for insert
  with check (host_id = auth.uid());

drop policy if exists "live_moderators_host_update" on public.live_moderators;
create policy "live_moderators_host_update"
  on public.live_moderators for update
  using (host_id = auth.uid())
  with check (host_id = auth.uid());

drop policy if exists "live_moderators_host_delete" on public.live_moderators;
create policy "live_moderators_host_delete"
  on public.live_moderators for delete
  using (host_id = auth.uid());

grant select on public.live_moderators to anon;
grant select, insert, update, delete on public.live_moderators to authenticated;
grant select, insert, update, delete on public.live_moderators to service_role;

-- ---------- Copy today's appointments across, all powers on ----------
insert into public.live_moderators (host_id, user_id, perms, appointed_by, created_at)
select
  s.provider_id,
  m.moderator_id,
  '{"mute":true,"delete":true,"kick":true,"ban_session":true,"pin":true,"guests":true}'::jsonb,
  m.appointed_by,
  m.created_at
from public.stream_moderators m
join public.live_sessions s on s.id = m.session_id
on conflict (host_id, user_id) do nothing;

-- ---------- Guest policy on sessions (wave 2 reads this) ----------
alter table public.live_sessions
  add column if not exists guest_policy text not null default 'off';

do $$ begin
  alter table public.live_sessions
    add constraint live_sessions_guest_policy_check
    check (guest_policy in ('off', 'audio', 'video'));
exception when duplicate_object then null;
end $$;

-- ---------- send_live_gift: moderator check reads live_moderators ----------
-- Re-created verbatim from migration 093 with exactly one change:
-- the fans-room moderator check now reads live_moderators by host
-- instead of stream_moderators by session.

create or replace function public.send_live_gift(
  p_session uuid,
  p_gift text,
  p_qty int,
  p_recipient uuid,
  p_key text,
  p_anonymous boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_session public.live_sessions%rowtype;
  v_gift public.gift_catalog%rowtype;
  v_existing public.gift_transactions%rowtype;
  v_goal public.live_goals%rowtype;
  v_goal_after public.live_goals%rowtype;
  v_qty int := coalesce(p_qty, 1);
  v_anonymous boolean := coalesce(p_anonymous, false);
  v_total int;
  v_cut int;
  v_host_coins int;
  v_platform_coins int;
  v_recipient uuid;
  v_tx_id uuid;
  v_combo uuid;
  v_balance int;
  v_lifetime int;
  v_level int;
  v_tier_name text;
  v_tiers jsonb;
  v_points int;
  v_fp_level int;
  v_is_host boolean;
  v_is_cohost boolean;
  v_is_mod boolean;
  v_is_sub boolean;
  v_result jsonb;
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;

  -- (a) Idempotency first: a replayed key returns the stored
  -- result for that row and never charges again.
  if p_key is not null then
    select * into v_existing
      from public.gift_transactions
      where idempotency_key = p_key and sender_id = v_uid
      limit 1;
    if found then
      select balance into v_balance
        from public.coin_balances where user_id = v_uid;
      select lifetime_coins, level into v_lifetime, v_level
        from public.gifter_stats where user_id = v_uid;
      select points, level into v_points, v_fp_level
        from public.fan_points
        where host_id = v_existing.host_id and user_id = v_uid;
      v_tiers := coalesce(
        (select value from public.platform_settings where key = 'vip_tiers'),
        '[{"name":"Silk","min_coins":0},{"name":"Velvet","min_coins":500},{"name":"Noir","min_coins":5000},{"name":"Obsidian","min_coins":25000},{"name":"Black Label","min_coins":100000}]'::jsonb
      );
      if jsonb_typeof(v_tiers) <> 'array' then
        v_tiers := '[{"name":"Silk","min_coins":0},{"name":"Velvet","min_coins":500},{"name":"Noir","min_coins":5000},{"name":"Obsidian","min_coins":25000},{"name":"Black Label","min_coins":100000}]'::jsonb;
      end if;
      select elem ->> 'name' into v_tier_name
        from jsonb_array_elements(v_tiers) with ordinality as t(elem, ord)
        where ord = coalesce(v_level, 1);
      return jsonb_build_object(
        'transaction_id', v_existing.id,
        'gift_id', v_existing.gift_id,
        'qty', v_existing.quantity,
        'total_coins', v_existing.coin_cost,
        'platform_coins', coalesce(v_existing.platform_coins, v_existing.coin_cost - v_existing.host_earnings_coins),
        'host_coins', v_existing.host_earnings_coins,
        'recipient_id', v_existing.recipient_id,
        'combo_id', v_existing.combo_id,
        'anonymous', v_existing.anonymous,
        'sender_balance', v_balance,
        'gifter_lifetime_coins', v_lifetime,
        'gifter_level', v_level,
        'gifter_tier', v_tier_name,
        'fan_points', v_points,
        'fan_level', v_fp_level,
        'idempotent_replay', true
      );
    end if;
  end if;

  -- (b) Session must be live and not on safety hold.
  select * into v_session from public.live_sessions where id = p_session;
  if not found or v_session.status <> 'live' then
    raise exception 'session_not_live';
  end if;
  if coalesce(v_session.safety_hold, false) then
    raise exception 'safety_hold';
  end if;

  -- (c) The host must not have banned this caller.
  if exists (
    select 1 from public.live_bans b
    where b.host_id = v_session.provider_id
      and b.user_id = v_uid
      and (b.scope = 'all' or (b.scope = 'session' and b.session_id = p_session))
  ) then
    raise exception 'banned';
  end if;

  -- (d) Room access, mirroring the token route gates.
  v_is_host := v_session.provider_id = v_uid;
  v_is_cohost := exists (
    select 1 from public.live_cohosts c
    where c.session_id = p_session and c.cohost_id = v_uid and c.status = 'accepted'
  );
  v_is_sub := exists (
    select 1 from public.subscriptions s
    where s.subscriber_id = v_uid
      and s.provider_id = v_session.provider_id
      and (s.status = 'active'
        or (s.status = 'cancelled' and s.current_period_end > now()))
  );
  if v_session.access_mode = 'fans' then
    v_is_mod := exists (
      select 1 from public.live_moderators m
      where m.host_id = v_session.provider_id and m.user_id = v_uid
    );
    if not (v_is_host or v_is_cohost or v_is_mod or v_is_sub) then
      raise exception 'no_access';
    end if;
  else
    if not (
      v_is_host
      or v_is_cohost
      or v_is_sub
      or exists (
        select 1 from public.live_tickets t
        where t.session_id = p_session and t.user_id = v_uid
      )
      or coalesce(v_session.is_public, false)
      or coalesce(v_session.price_ngn, 0) <= 0
      or exists (
        select 1 from public.connections cn
        where cn.client_id = v_uid
          and cn.provider_id = v_session.provider_id
          and cn.status = 'active'
      )
    ) then
      raise exception 'no_access';
    end if;
  end if;

  -- (e) Gift must exist and be active; quantity 1 to 99.
  select * into v_gift
    from public.gift_catalog
    where id = p_gift and is_active = true;
  if not found then
    raise exception 'gift_unavailable';
  end if;
  if v_qty < 1 or v_qty > 99 then
    raise exception 'bad_qty';
  end if;
  v_total := v_gift.coin_cost * v_qty;

  -- (f) Recipient: the host, or an accepted co-host of the session.
  v_recipient := coalesce(p_recipient, v_session.provider_id);
  if v_recipient <> v_session.provider_id and not exists (
    select 1 from public.live_cohosts c
    where c.session_id = p_session and c.cohost_id = v_recipient and c.status = 'accepted'
  ) then
    raise exception 'bad_recipient';
  end if;
  if v_recipient = v_uid then
    raise exception 'cannot_gift_self';
  end if;

  -- (g) Split on the total, same rounding as the old route:
  -- host share is floor(total * (100 - cut) / 100).
  v_cut := coalesce(
    (select (value #>> '{}')::int from public.platform_settings where key = 'gift_platform_cut_pct'),
    50
  );
  v_cut := least(greatest(v_cut, 0), 100);
  v_host_coins := (v_total * (100 - v_cut)) / 100;
  v_platform_coins := v_total - v_host_coins;

  -- Combo: reuse the combo id of the caller's previous gift of the
  -- same kind in this session inside the last 10 seconds.
  select combo_id into v_combo
    from public.gift_transactions
    where session_id = p_session
      and sender_id = v_uid
      and gift_id = p_gift
      and combo_id is not null
      and created_at > now() - interval '10 seconds'
    order by created_at desc
    limit 1;
  v_combo := coalesce(v_combo, gen_random_uuid());
  v_tx_id := gen_random_uuid();

  -- (h) and (i): debit, ledger row, host credit. One inner block so
  -- a lost idempotency race rolls the whole attempt back and the
  -- winning row is returned instead.
  begin
    select new_balance into v_balance
      from public.spend_coins(
        v_uid, v_total, 'gift_send', null,
        jsonb_build_object('session_id', p_session, 'gift_id', p_gift)
      );

    insert into public.gift_transactions (
      id, session_id, sender_id, host_id, recipient_id, gift_id,
      coin_cost, host_earnings_coins, quantity, combo_id,
      platform_coins, idempotency_key, anonymous
    ) values (
      v_tx_id, p_session, v_uid, v_session.provider_id, v_recipient, p_gift,
      v_total, v_host_coins, v_qty, v_combo,
      v_platform_coins, p_key, v_anonymous
    );

    if v_host_coins > 0 then
      perform public.credit_coins(
        v_recipient, v_host_coins, 'gift_receive', v_tx_id::text,
        jsonb_build_object('session_id', p_session, 'gift_id', p_gift)
      );
    end if;
  exception when unique_violation then
    select * into v_existing
      from public.gift_transactions
      where idempotency_key = p_key and sender_id = v_uid
      limit 1;
    if found then
      select balance into v_balance
        from public.coin_balances where user_id = v_uid;
      select lifetime_coins, level into v_lifetime, v_level
        from public.gifter_stats where user_id = v_uid;
      return jsonb_build_object(
        'transaction_id', v_existing.id,
        'gift_id', v_existing.gift_id,
        'qty', v_existing.quantity,
        'total_coins', v_existing.coin_cost,
        'platform_coins', coalesce(v_existing.platform_coins, v_existing.coin_cost - v_existing.host_earnings_coins),
        'host_coins', v_existing.host_earnings_coins,
        'recipient_id', v_existing.recipient_id,
        'combo_id', v_existing.combo_id,
        'anonymous', v_existing.anonymous,
        'sender_balance', v_balance,
        'gifter_lifetime_coins', v_lifetime,
        'gifter_level', v_level,
        'idempotent_replay', true
      );
    end if;
    raise;
  end;

  -- (j) Gifter stats: lifetime coins and the VIP tier level.
  insert into public.gifter_stats (user_id, lifetime_coins, level, updated_at)
  values (v_uid, v_total, 1, now())
  on conflict (user_id) do update
    set lifetime_coins = public.gifter_stats.lifetime_coins + excluded.lifetime_coins,
        updated_at = now()
  returning lifetime_coins into v_lifetime;

  v_tiers := coalesce(
    (select value from public.platform_settings where key = 'vip_tiers'),
    '[{"name":"Silk","min_coins":0},{"name":"Velvet","min_coins":500},{"name":"Noir","min_coins":5000},{"name":"Obsidian","min_coins":25000},{"name":"Black Label","min_coins":100000}]'::jsonb
  );
  if jsonb_typeof(v_tiers) <> 'array' or jsonb_array_length(v_tiers) = 0 then
    v_tiers := '[{"name":"Silk","min_coins":0},{"name":"Velvet","min_coins":500},{"name":"Noir","min_coins":5000},{"name":"Obsidian","min_coins":25000},{"name":"Black Label","min_coins":100000}]'::jsonb;
  end if;
  select coalesce(max(ord), 1) into v_level
    from jsonb_array_elements(v_tiers) with ordinality as t(elem, ord)
    where coalesce((elem ->> 'min_coins')::int, 0) <= v_lifetime;
  select elem ->> 'name' into v_tier_name
    from jsonb_array_elements(v_tiers) with ordinality as t(elem, ord)
    where ord = v_level;
  update public.gifter_stats set level = v_level where user_id = v_uid;

  -- (k) Goal progress for the session's active goals.
  for v_goal in
    select * from public.live_goals
    where session_id = p_session and status = 'active'
    order by created_at asc
  loop
    if v_goal.gift_id is null or v_goal.gift_id = p_gift then
      update public.live_goals
        set progress_coins = progress_coins + v_total,
            progress_qty = progress_qty + v_qty,
            status = case
              when (target_coins is not null and progress_coins + v_total >= target_coins)
                or (target_qty is not null and progress_qty + v_qty >= target_qty)
              then 'done'
              else status
            end
        where id = v_goal.id
        returning * into v_goal_after;
    end if;
  end loop;

  -- (l) Fan points with the host: 1 point per coin, ladder levels,
  -- and the subscriber floor of level 10.
  insert into public.fan_points (host_id, user_id, points, level, updated_at)
  values (v_session.provider_id, v_uid, v_total, 1, now())
  on conflict (host_id, user_id) do update
    set points = public.fan_points.points + excluded.points,
        updated_at = now()
  returning points into v_points;

  select count(*)::int into v_fp_level
    from unnest(array[0, 100, 500, 2000, 5000, 15000, 40000, 100000, 250000, 500000]) as t(threshold)
    where v_points >= t.threshold;
  if v_is_sub then
    v_fp_level := greatest(v_fp_level, 10);
  end if;
  update public.fan_points
    set level = v_fp_level
    where host_id = v_session.provider_id and user_id = v_uid;

  v_result := jsonb_build_object(
    'transaction_id', v_tx_id,
    'gift_id', p_gift,
    'qty', v_qty,
    'total_coins', v_total,
    'platform_coins', v_platform_coins,
    'host_coins', v_host_coins,
    'recipient_id', v_recipient,
    'combo_id', v_combo,
    'anonymous', v_anonymous,
    'sender_balance', v_balance,
    'gifter_lifetime_coins', v_lifetime,
    'gifter_level', v_level,
    'gifter_tier', v_tier_name,
    'fan_points', v_points,
    'fan_level', v_fp_level
  );
  if v_goal_after.id is not null then
    v_result := v_result || jsonb_build_object(
      'goal', jsonb_build_object(
        'id', v_goal_after.id,
        'gift_id', v_goal_after.gift_id,
        'progress_coins', v_goal_after.progress_coins,
        'progress_qty', v_goal_after.progress_qty,
        'target_coins', v_goal_after.target_coins,
        'target_qty', v_goal_after.target_qty,
        'status', v_goal_after.status
      )
    );
  end if;
  return v_result;
end;
$$;

revoke execute on function public.send_live_gift(uuid, text, int, uuid, text, boolean) from public, anon;
grant execute on function public.send_live_gift(uuid, text, int, uuid, text, boolean) to authenticated, service_role;
