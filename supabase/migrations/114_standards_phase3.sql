-- 114: Standards Phase 3: Gifting and Fan Club.
--
-- 3.1 Club-specific levels: the ladder thresholds move into
--     platform_settings ('fan_level_thresholds'), one shared SQL
--     rule (club_level_for_points) joins send_live_gift, and the
--     subscriber floor of level 10 is removed. Existing members
--     are re-levelled from their current fan_points, so the level
--     a member holds after this migration is the level their
--     earned points buy under the shared rule.
-- 3.2 Club identity: profiles gain club_name and club_badge_color
--     (one of the six keys in lib/content/club.ts).
-- 3.3 Club emotes: club_emotes table plus the public club-emotes
--     storage bucket. Rows start 'pending'; only 'approved' rows
--     can be used in chat.
-- 3.5 Streaks: fan_streaks per (member, host).
-- 3.6 Renewals: subscriptions gain auto_renew, the grace window
--     fields, and the 'grace' status; earning_retry_jobs queues
--     failed Companion credits keyed on the ledger (kind, ref).
-- 3.8 Gift windows: gift_catalog gains available_from and
--     available_until; send_live_gift refuses a gift outside its
--     window (its body is restated below with that check, the
--     club level rule, and 'grace' counting as a subscription).
--
-- Idempotent throughout: safe to run twice.

-- ---------- 1. Settings seeds ----------

insert into public.platform_settings (key, value, description)
values
  ('fan_level_thresholds', '[0, 100, 500, 2000, 5000, 15000, 40000, 100000, 250000, 500000]',
   'Fan club level thresholds: the points floors for club levels 1 to 10, per Companion club.'),
  ('fan_comment_daily_cap', '20', 'Daily cap on fan points earned from comments, per club.'),
  ('fan_watch_daily_cap', '30', 'Daily cap on fan points earned from watching live, per club.'),
  ('fan_watch_seconds_per_point', '120', 'Seconds of live watching that earn one fan point.'),
  ('fan_checkin_points', '2', 'Fan points a daily club check-in awards.'),
  ('fan_weekly_task_points', '10', 'Fan points one completed weekly task awards.'),
  ('fan_weekly_points_cap', '30', 'Weekly cap on fan points earned from weekly task claims, per club.')
on conflict (key) do nothing;

-- ---------- 2. The shared club level rule ----------

create or replace function public.club_level_thresholds()
returns jsonb
language sql
stable
as $$
  select case
    when value is not null
      and jsonb_typeof(value) = 'array'
      and jsonb_array_length(value) > 0
    then value
    else '[0, 100, 500, 2000, 5000, 15000, 40000, 100000, 250000, 500000]'::jsonb
  end
  from (select (select value from public.platform_settings
                where key = 'fan_level_thresholds') as value) s;
$$;

create or replace function public.club_level_for_points(p_points int)
returns int
language sql
stable
as $$
  select least(10, greatest(1, (
    select count(*)::int
    from jsonb_array_elements_text(public.club_level_thresholds()) as t(threshold)
    where coalesce(p_points, 0) >= t.threshold::int
  )));
$$;

-- ---------- 3. Gift catalogue windows (3.8) ----------

alter table public.gift_catalog
  add column if not exists available_from timestamptz,
  add column if not exists available_until timestamptz;

-- ---------- 4. Club identity on profiles (3.2) ----------

alter table public.profiles
  add column if not exists club_name text,
  add column if not exists club_badge_color text;

do $$ begin
  if not exists (
    select 1 from pg_constraint where conname = 'profiles_club_badge_color_check'
  ) then
    alter table public.profiles
      add constraint profiles_club_badge_color_check
      check (
        club_badge_color is null
        or club_badge_color in ('gold', 'burgundy', 'violet', 'teal', 'ocean', 'rose')
      );
  end if;
end $$;

-- ---------- 5. Club emotes (3.3) ----------

create table if not exists public.club_emotes (
  id uuid primary key default gen_random_uuid(),
  host_id uuid not null references public.profiles(id) on delete cascade,
  name text not null,
  image_url text not null,
  storage_path text not null,
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected')),
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references public.profiles(id) on delete set null
);

create unique index if not exists club_emotes_host_name_uidx
  on public.club_emotes (host_id, lower(name))
  where status <> 'rejected';

create index if not exists club_emotes_status_idx
  on public.club_emotes (status, created_at);

alter table public.club_emotes enable row level security;

drop policy if exists club_emotes_select_visible on public.club_emotes;
create policy club_emotes_select_visible on public.club_emotes
  for select using (
    status = 'approved'
    or host_id = auth.uid()
    or public.is_admin()
  );

grant select on public.club_emotes to authenticated;
grant select, insert, update, delete on public.club_emotes to service_role;

insert into storage.buckets (id, name, public)
values ('club-emotes', 'club-emotes', true)
on conflict (id) do nothing;

drop policy if exists club_emotes_storage_read on storage.objects;
create policy club_emotes_storage_read on storage.objects
  for select using (bucket_id = 'club-emotes');

-- ---------- 6. Fan streaks (3.5) ----------

create table if not exists public.fan_streaks (
  user_id uuid not null references public.profiles(id) on delete cascade,
  host_id uuid not null references public.profiles(id) on delete cascade,
  current_streak int not null default 0,
  longest_streak int not null default 0,
  last_checkin_date date,
  freeze_used_week text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, host_id)
);

alter table public.fan_streaks enable row level security;

drop policy if exists fan_streaks_select_own on public.fan_streaks;
create policy fan_streaks_select_own on public.fan_streaks
  for select using (user_id = auth.uid());

grant select on public.fan_streaks to authenticated;
grant select, insert, update, delete on public.fan_streaks to service_role;

-- ---------- 7. Subscription renewal: grace + auto renew (3.6) ----------

alter table public.subscriptions
  add column if not exists auto_renew boolean not null default true,
  add column if not exists grace_started_at timestamptz,
  add column if not exists grace_retry_count int not null default 0,
  add column if not exists renewal_reminded_at timestamptz;

do $$ begin
  if exists (
    select 1 from pg_constraint where conname = 'subscriptions_status_check'
  ) then
    alter table public.subscriptions drop constraint subscriptions_status_check;
  end if;
  if not exists (
    select 1 from pg_constraint where conname = 'subscriptions_status_check'
  ) then
    alter table public.subscriptions
      add constraint subscriptions_status_check
      check (status in ('active', 'lapsed', 'cancelled', 'grace'));
  end if;
end $$;

-- One live subscription per pair, now counting grace rows too:
-- a member inside the grace window still holds her place.
drop index if exists public.subscriptions_active_pair_uidx;
create unique index if not exists subscriptions_active_pair_uidx
  on public.subscriptions (subscriber_id, provider_id)
  where status in ('active', 'grace');

create index if not exists subscriptions_grace_idx
  on public.subscriptions (status, grace_started_at)
  where status = 'grace';

-- ---------- 8. Earning credit retry queue (3.6) ----------

create table if not exists public.earning_retry_jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  amount int not null,
  kind text not null,
  ref text not null,
  attempts int not null default 0,
  next_attempt_at timestamptz not null default now(),
  status text not null default 'pending'
    check (status in ('pending', 'done', 'dead')),
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (kind, ref)
);

create index if not exists earning_retry_jobs_due_idx
  on public.earning_retry_jobs (status, next_attempt_at);

alter table public.earning_retry_jobs enable row level security;

drop policy if exists earning_retry_jobs_select_admin on public.earning_retry_jobs;
create policy earning_retry_jobs_select_admin on public.earning_retry_jobs
  for select using (public.is_admin());

grant select on public.earning_retry_jobs to authenticated;
grant select, insert, update, delete on public.earning_retry_jobs to service_role;

-- ---------- 9. Re-level existing members from their points (3.1) ----------

update public.fan_points
set level = public.club_level_for_points(points)
where level is distinct from public.club_level_for_points(points);

-- ---------- 10. send_live_gift, restated ----------
-- Identical to migration 097 except: the subscription check also
-- counts a 'grace' subscription (3.6); the gift must be inside
-- its availability window (3.8); the fan level comes from the
-- shared club rule with no subscriber floor (3.1).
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
  v_match public.live_matches%rowtype;
  v_match_points bigint;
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
        or s.status = 'grace'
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
    where id = p_gift and is_active = true
      and (available_from is null or available_from <= now())
      and (available_until is null or available_until > now());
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

  -- (l) Fan points with the host: 1 point per coin, club ladder
  -- levels from the shared settings rule (migration 114).
  insert into public.fan_points (host_id, user_id, points, level, updated_at)
  values (v_session.provider_id, v_uid, v_total, 1, now())
  on conflict (host_id, user_id) do update
    set points = public.fan_points.points + excluded.points,
        updated_at = now()
  returning points into v_points;

  -- Club level (standards Phase 3, item 3.1): the shared rule
  -- reads its thresholds from platform_settings, and membership
  -- no longer floors the level at the top of the ladder.
  v_fp_level := public.club_level_for_points(v_points);
  update public.fan_points
    set level = v_fp_level
    where host_id = v_session.provider_id and user_id = v_uid;

  -- (m) Live Match scoring (migration 097, the one addition):
  -- a gift to either host of an active match running in this
  -- session scores for that side. Points per coin come from
  -- platform_settings (match_points_per_coin, default 1, read
  -- the same defensive way as the platform cut above), and
  -- scoring stops at the match end time by this same check: a
  -- gift landing after ends_at finds no scoring match.
  select * into v_match
    from public.live_matches
    where session_id = p_session
      and status = 'active'
      and ends_at is not null
      and ends_at > now()
    limit 1;
  if found and (v_recipient = v_match.host_a or v_recipient = v_match.host_b) then
    v_match_points := coalesce(
      (select (value #>> '{}')::bigint from public.platform_settings where key = 'match_points_per_coin'),
      1
    );
    v_match_points := greatest(v_match_points, 0);
    if v_recipient = v_match.host_a then
      update public.live_matches
        set score_a = score_a + v_total * v_match_points
        where id = v_match.id
        returning * into v_match;
    else
      update public.live_matches
        set score_b = score_b + v_total * v_match_points
        where id = v_match.id
        returning * into v_match;
    end if;
  end if;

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
  if v_match.id is not null then
    v_result := v_result || jsonb_build_object(
      'match', jsonb_build_object(
        'id', v_match.id,
        'scoreA', v_match.score_a,
        'scoreB', v_match.score_b,
        'endsAt', v_match.ends_at
      )
    );
  end if;
  return v_result;
end;
$$;

revoke execute on function public.send_live_gift(uuid, text, int, uuid, text, boolean) from public, anon;
grant execute on function public.send_live_gift(uuid, text, int, uuid, text, boolean) to authenticated, service_role;