-- 093: live money functions.
--
-- Atomic money for the live room, replacing the old route-side
-- chain (spend, insert, credit as separate calls from
-- /api/live/gift, where a crash between steps could take coins
-- without crediting the host):
--  1. live_tickets: one row per viewer who bought entry to a
--     ticketed live. Created here because send_live_gift reads it
--     for room access and buy_live_ticket writes it.
--  2. live_goals: a host goal for one session (gift counts or coin
--     totals), advanced inside send_live_gift.
--  3. fan_points: per (host, fan) points and level, advanced by
--     gifts here and by other fan activity later.
--  4. send_live_gift: the whole gift in one transaction: replay
--     check, session and ban and access gates, catalog price,
--     platform split, debit, ledger row, host credit, gifter
--     stats, goal progress, fan points.
--  5. buy_live_ticket and live_add_likes.
--  6. The 027 gifter stats trigger is dropped: send_live_gift now
--     owns the gifter_stats upsert (with VIP tier levels), and the
--     trigger would double count every gift.
--  7. gift_transactions reads close down: the world-readable
--     gift_tx_read_room policy goes, replaced by a parties-only
--     policy (sender, host, recipient). Everyone else sees gifts
--     through the room data channel and /api/live/leaders.
--  8. Catalog seed: heart-me, the 1 coin fan gift. Note: the host
--     share of 1 coin rounds to 0 at the standard cut, so the
--     platform keeps the coin. That is intended and the UI says
--     so honestly.

-- ---------- live_tickets ----------
create table if not exists public.live_tickets (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.live_sessions(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  coins int not null check (coins >= 0),
  platform_coins int not null default 0,
  host_coins int not null default 0,
  idempotency_key text unique,
  created_at timestamptz not null default now(),
  unique (session_id, user_id)
);

alter table public.live_tickets
  add column if not exists idempotency_key text unique;

create index if not exists live_tickets_session_idx
  on public.live_tickets (session_id);

alter table public.live_tickets enable row level security;

drop policy if exists live_tickets_select_own_or_host on public.live_tickets;
create policy live_tickets_select_own_or_host on public.live_tickets
  for select using (
    user_id = auth.uid()
    or session_id in (
      select id from public.live_sessions where provider_id = auth.uid()
    )
  );

grant select on public.live_tickets to authenticated;
grant select, insert, update, delete on public.live_tickets to service_role;

-- ---------- live_goals ----------
create table if not exists public.live_goals (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.live_sessions(id) on delete cascade,
  gift_id text,
  target_qty int,
  target_coins int,
  progress_qty int not null default 0,
  progress_coins int not null default 0,
  reward_text text,
  status text not null default 'active'
    check (status in ('active', 'done', 'cancelled')),
  created_at timestamptz not null default now()
);

create index if not exists live_goals_session_idx
  on public.live_goals (session_id, status);

alter table public.live_goals enable row level security;

drop policy if exists live_goals_select_live on public.live_goals;
create policy live_goals_select_live on public.live_goals
  for select using (
    session_id in (
      select id from public.live_sessions where status = 'live'
    )
  );

grant select on public.live_goals to anon, authenticated;
grant select, insert, update, delete on public.live_goals to service_role;

-- ---------- fan_points ----------
create table if not exists public.fan_points (
  host_id uuid not null references auth.users(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  points int not null default 0,
  level int not null default 1,
  daily_missions jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (host_id, user_id)
);

alter table public.fan_points enable row level security;

drop policy if exists fan_points_select_own on public.fan_points;
create policy fan_points_select_own on public.fan_points
  for select using (user_id = auth.uid() or host_id = auth.uid());

grant select on public.fan_points to authenticated;
grant select, insert, update, delete on public.fan_points to service_role;

-- ---------- gifter stats: the function owns the upsert now ----------
drop trigger if exists trg_bump_gifter_stats on public.gift_transactions;
drop function if exists public.bump_gifter_stats();

-- ---------- send_live_gift ----------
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
      select 1 from public.stream_moderators m
      where m.session_id = p_session and m.moderator_id = v_uid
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

-- ---------- buy_live_ticket ----------
create or replace function public.buy_live_ticket(
  p_session uuid,
  p_key text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_session public.live_sessions%rowtype;
  v_existing public.live_tickets%rowtype;
  v_cut int;
  v_host_coins int;
  v_platform_coins int;
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;

  if p_key is not null then
    select * into v_existing
      from public.live_tickets
      where idempotency_key = p_key and user_id = v_uid
      limit 1;
    if found then
      return jsonb_build_object(
        'ticket_id', v_existing.id,
        'session_id', v_existing.session_id,
        'user_id', v_existing.user_id,
        'coins', v_existing.coins,
        'platform_coins', v_existing.platform_coins,
        'host_coins', v_existing.host_coins,
        'idempotent_replay', true
      );
    end if;
  end if;

  select * into v_existing
    from public.live_tickets
    where session_id = p_session and user_id = v_uid
    limit 1;
  if found then
    return jsonb_build_object(
      'ticket_id', v_existing.id,
      'session_id', v_existing.session_id,
      'user_id', v_existing.user_id,
      'coins', v_existing.coins,
      'platform_coins', v_existing.platform_coins,
      'host_coins', v_existing.host_coins,
      'already_held', true
    );
  end if;

  select * into v_session from public.live_sessions where id = p_session;
  if not found or v_session.status <> 'live' then
    raise exception 'session_not_live';
  end if;
  if coalesce(v_session.ticket_coins, 0) <= 0 then
    raise exception 'ticket_not_required';
  end if;

  v_cut := coalesce(
    (select (value #>> '{}')::int from public.platform_settings where key = 'gift_platform_cut_pct'),
    50
  );
  v_cut := least(greatest(v_cut, 0), 100);
  v_host_coins := (v_session.ticket_coins * (100 - v_cut)) / 100;
  v_platform_coins := v_session.ticket_coins - v_host_coins;
  v_id := gen_random_uuid();

  begin
    perform public.spend_coins(
      v_uid, v_session.ticket_coins, 'ppv_unlock', null,
      jsonb_build_object('session_id', p_session, 'kind', 'live_ticket')
    );

    insert into public.live_tickets (
      id, session_id, user_id, coins, platform_coins, host_coins, idempotency_key
    ) values (
      v_id, p_session, v_uid, v_session.ticket_coins,
      v_platform_coins, v_host_coins, p_key
    );

    if v_host_coins > 0 then
      perform public.credit_coins(
        v_session.provider_id, v_host_coins, 'ppv_receive', v_id::text,
        jsonb_build_object('session_id', p_session, 'kind', 'live_ticket')
      );
    end if;
  exception when unique_violation then
    select * into v_existing
      from public.live_tickets
      where user_id = v_uid
        and (session_id = p_session or (p_key is not null and idempotency_key = p_key))
      limit 1;
    if found then
      return jsonb_build_object(
        'ticket_id', v_existing.id,
        'session_id', v_existing.session_id,
        'user_id', v_existing.user_id,
        'coins', v_existing.coins,
        'platform_coins', v_existing.platform_coins,
        'host_coins', v_existing.host_coins,
        'idempotent_replay', true
      );
    end if;
    raise;
  end;

  return jsonb_build_object(
    'ticket_id', v_id,
    'session_id', p_session,
    'user_id', v_uid,
    'coins', v_session.ticket_coins,
    'platform_coins', v_platform_coins,
    'host_coins', v_host_coins
  );
end;
$$;

revoke execute on function public.buy_live_ticket(uuid, text) from public, anon;
grant execute on function public.buy_live_ticket(uuid, text) to authenticated, service_role;

-- ---------- live_add_likes ----------
create or replace function public.live_add_likes(
  p_session uuid,
  p_n int
)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_total bigint;
  v_n int := least(greatest(coalesce(p_n, 1), 1), 15);
begin
  if auth.uid() is null then
    raise exception 'not_signed_in';
  end if;
  update public.live_sessions
    set like_count = like_count + v_n
    where id = p_session and status = 'live'
    returning like_count into v_total;
  if not found then
    raise exception 'session_not_live';
  end if;
  return v_total;
end;
$$;

revoke execute on function public.live_add_likes(uuid, int) from public, anon;
grant execute on function public.live_add_likes(uuid, int) to authenticated, service_role;

-- ---------- gift_transactions read policy swap ----------
drop policy if exists "gift_tx_read_room" on public.gift_transactions;
drop policy if exists "gift_tx_read_parties" on public.gift_transactions;
create policy "gift_tx_read_parties" on public.gift_transactions
  for select using (
    sender_id = auth.uid()
    or host_id = auth.uid()
    or recipient_id = auth.uid()
  );

-- ---------- Catalog seed: Heart Me ----------
-- Host share of 1 coin rounds to 0 at the standard cut, so the
-- platform keeps the coin; the UI shows that honestly.
insert into public.gift_catalog (id, name, emoji, coin_cost, tier, is_active, sort_order, anim_tier)
values ('heart-me', 'Heart Me', '💗', 1, 'basic', true, 0, 'float')
on conflict (id) do nothing;
