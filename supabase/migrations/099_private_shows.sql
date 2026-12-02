-- 099_private_shows.sql
-- Phase 4 wave 2 (pack item 4.1): private 1:1 paid shows.
--
-- A private show is a two-person LiveKit room (name ps-<id>)
-- billed per minute in coins, entirely separate from live
-- sessions and from the calls feature: nothing here reads or
-- writes connections, and no connection is needed to book one.
--
-- Money moves only inside bill_private_show_minute below, a
-- SECURITY DEFINER function modelled on send_live_gift: it
-- charges exactly one minute at the rate stored on the show
-- row, splits it at the platform cut read from
-- platform_settings (gift_platform_cut_pct, the same key the
-- gift and ticket functions use), debits the client through
-- spend_coins and credits the host her floor share through
-- credit_coins. The route settles whole minutes from the
-- heartbeat; the function itself knows nothing about clocks.
--
-- The ledger kinds 'private_show' (the client's minute debit)
-- and 'private_show_receive' (the host's credit) are new, so
-- the coin_ledger kind check is rebuilt with them added (the
-- migration 066 pattern) and spend_coins / credit_coins are
-- re-created from their migration 036 text with the kind
-- whitelist widened to match the check: without that, the
-- functions' own fallback would record these movements as
-- 'admin_adjust' and the audit trail would lie. The 066 kinds
-- (contest_prize, connection_fee, board_fee) join the function
-- whitelist in the same pass, which is what 066 intended.
--
-- account_flags gains the 'private_show_report' flag type: a
-- report inside a private show flags BOTH accounts for review.
--
-- Additive only.

-- ---------- Companion rate card columns ----------
alter table public.profiles
  add column if not exists private_shows_enabled boolean not null default false;
alter table public.profiles
  add column if not exists private_show_rate_coins int;

-- ---------- Ledger kinds for private show minutes ----------
do $$
declare c record;
begin
  for c in
    select conname from pg_constraint
    where conrelid = 'public.coin_ledger'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%kind%'
  loop
    execute format('alter table public.coin_ledger drop constraint %I', c.conname);
  end loop;
  alter table public.coin_ledger
    add constraint coin_ledger_kind_check
    check (kind in (
      'topup_card', 'topup_crypto', 'topup_transfer',
      'gift_send', 'gift_receive',
      'ppv_unlock', 'ppv_receive',
      'cashout_request', 'cashout_refund',
      'boost',
      'subscription_charge', 'subscription_earning',
      'referral', 'admin_adjust', 'contest_prize',
      'connection_fee', 'board_fee',
      'private_show', 'private_show_receive'
    ));
end $$;

-- spend_coins re-created from migration 036, identical except
-- the kind whitelist now matches the ledger check above.
create or replace function public.spend_coins(
  p_user_id uuid,
  p_amount integer,
  p_kind text default 'spend',
  p_ref text default null,
  p_meta jsonb default '{}'
)
returns table (new_balance integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_new integer;
  v_kind text;
begin
  if p_amount <= 0 then
    raise exception 'amount must be positive';
  end if;

  v_kind := case when p_kind in (
    'topup_card',
    'topup_crypto',
    'topup_transfer',
    'gift_send',
    'gift_receive',
    'ppv_unlock',
    'ppv_receive',
    'cashout_request',
    'cashout_refund',
    'boost',
    'subscription_charge',
    'subscription_earning',
    'referral',
    'admin_adjust',
    'contest_prize',
    'connection_fee',
    'board_fee',
    'private_show',
    'private_show_receive'
  ) then p_kind else 'admin_adjust' end;

  update public.coin_balances
  set balance = balance - p_amount,
      updated_at = now()
  where user_id = p_user_id
    and balance >= p_amount
  returning balance into v_new;

  if not found then
    raise exception 'insufficient_balance';
  end if;

  insert into public.coin_ledger (user_id, delta, balance_after, kind, ref, meta)
  values (p_user_id, -p_amount, v_new, v_kind, p_ref, coalesce(p_meta, '{}'::jsonb));

  new_balance := v_new;
  return next;
end;
$$;

-- credit_coins re-created from migration 036, same one change.
create or replace function public.credit_coins(
  p_user_id uuid,
  p_amount integer,
  p_kind text,
  p_ref text default null,
  p_meta jsonb default '{}'
)
returns table (new_balance integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_new integer;
  v_kind text;
begin
  if p_amount <= 0 then
    raise exception 'amount must be positive';
  end if;

  v_kind := case when p_kind in (
    'topup_card',
    'topup_crypto',
    'topup_transfer',
    'gift_send',
    'gift_receive',
    'ppv_unlock',
    'ppv_receive',
    'cashout_request',
    'cashout_refund',
    'boost',
    'subscription_charge',
    'subscription_earning',
    'referral',
    'admin_adjust',
    'contest_prize',
    'connection_fee',
    'board_fee',
    'private_show',
    'private_show_receive'
  ) then p_kind else 'admin_adjust' end;

  if p_ref is not null and exists (
    select 1 from public.coin_ledger where kind = v_kind and ref = p_ref
  ) then
    select balance into v_new from public.coin_balances where user_id = p_user_id;
    new_balance := coalesce(v_new, 0);
    return next;
    return;
  end if;

  insert into public.coin_balances (user_id, balance, updated_at)
  values (p_user_id, p_amount, now())
  on conflict (user_id) do update
    set balance = public.coin_balances.balance + excluded.balance,
        updated_at = now()
  returning balance into v_new;

  insert into public.coin_ledger (user_id, delta, balance_after, kind, ref, meta)
  values (p_user_id, p_amount, v_new, v_kind, p_ref, coalesce(p_meta, '{}'::jsonb));

  new_balance := v_new;
  return next;
end;
$$;

-- ---------- Report flags for private shows ----------
do $$
declare c record;
begin
  for c in
    select conname from pg_constraint
    where conrelid = 'public.account_flags'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%flag_type%'
  loop
    execute format('alter table public.account_flags drop constraint %I', c.conname);
  end loop;
  alter table public.account_flags
    add constraint account_flags_flag_type_check
    check (flag_type in (
      'shared_payout_account', 'shared_phone', 'shared_device', 'shared_ip',
      'private_show_report'
    ));
end $$;

-- ---------- The show record ----------
create table if not exists public.private_shows (
  id uuid primary key default gen_random_uuid(),
  host_id uuid not null references public.profiles(id) on delete cascade,
  client_id uuid not null references public.profiles(id) on delete cascade,
  rate_coins int not null,
  status text not null default 'pending'
    check (status in ('pending', 'active', 'declined', 'expired', 'ended')),
  minutes_billed int not null default 0,
  coins_charged bigint not null default 0,
  host_coins bigint not null default 0,
  platform_coins bigint not null default 0,
  started_at timestamptz,
  ended_at timestamptz,
  end_reason text,
  client_last_seen timestamptz,
  host_last_seen timestamptz,
  created_at timestamptz not null default now()
);

-- One open (pending or active) show per host and client pair:
-- a second request while one is open reuses or conflicts,
-- never stacks.
create unique index if not exists private_shows_one_open_per_pair_idx
  on public.private_shows (host_id, client_id)
  where status in ('pending', 'active');

-- A Companion runs one private show at a time.
create unique index if not exists private_shows_one_active_per_host_idx
  on public.private_shows (host_id)
  where status = 'active';

create index if not exists private_shows_host_status_idx
  on public.private_shows (host_id, status, created_at desc);
create index if not exists private_shows_client_status_idx
  on public.private_shows (client_id, status, created_at desc);

alter table public.private_shows enable row level security;

-- The two parties read their own shows. Every write runs
-- through the private-show route on the service client after
-- its own checks, so there are no client write policies.
drop policy if exists private_shows_read on public.private_shows;
create policy private_shows_read on public.private_shows
  for select using (host_id = auth.uid() or client_id = auth.uid());

grant select on public.private_shows to anon;
grant select on public.private_shows to authenticated;
grant select, insert, update, delete on public.private_shows to service_role;

-- ---------- In-show chat ----------
-- Chat rides the same server relay as live chat (the route
-- scans, stores, and broadcasts; show tokens cannot publish
-- data). The rows are the durable record of a show's chat.
create table if not exists public.private_show_messages (
  id uuid primary key default gen_random_uuid(),
  show_id uuid not null references public.private_shows(id) on delete cascade,
  sender_id uuid not null references public.profiles(id) on delete cascade,
  body text not null,
  created_at timestamptz not null default now()
);

create index if not exists private_show_messages_show_idx
  on public.private_show_messages (show_id, created_at desc);

alter table public.private_show_messages enable row level security;

drop policy if exists private_show_messages_read on public.private_show_messages;
create policy private_show_messages_read on public.private_show_messages
  for select using (
    exists (
      select 1 from public.private_shows s
      where s.id = show_id
        and (s.host_id = auth.uid() or s.client_id = auth.uid())
    )
  );

grant select on public.private_show_messages to authenticated;
grant select, insert, update, delete on public.private_show_messages to service_role;

-- ---------- bill_private_show_minute ----------
-- Charges exactly one minute of an active show at the rate
-- stored on the row. Caller discipline mirrors send_live_gift:
-- a signed-in caller (auth.uid() present) must be one of the
-- two parties; the service role (auth.uid() null) is trusted
-- because the route has already checked party standing.
--
-- Insufficient balance NEVER charges a partial minute and never
-- raises out of the function: the balance is checked first and
-- the function returns { ok: false, error:
-- 'insufficient_balance', ... } so the route can end the show
-- with reason 'balance' on a clean marker. spend_coins still
-- re-checks atomically underneath, so a race can only turn the
-- marker into its raised twin, which the route maps the same
-- way.
create or replace function public.bill_private_show_minute(
  p_show_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_show public.private_shows%rowtype;
  v_rate int;
  v_cut int;
  v_host_coins int;
  v_platform_coins int;
  v_balance int;
  v_minute int;
begin
  select * into v_show from public.private_shows where id = p_show_id;
  if not found then
    raise exception 'show_not_found';
  end if;
  if v_uid is not null and v_uid <> v_show.host_id and v_uid <> v_show.client_id then
    raise exception 'not_a_party';
  end if;
  if v_show.status <> 'active' then
    raise exception 'show_not_active';
  end if;

  v_rate := v_show.rate_coins;
  v_minute := v_show.minutes_billed + 1;

  -- Balance first: a minute the client cannot cover is not
  -- charged at all, and the marker tells the route to end.
  select balance into v_balance
    from public.coin_balances where user_id = v_show.client_id;
  if coalesce(v_balance, 0) < v_rate then
    return jsonb_build_object(
      'ok', false,
      'error', 'insufficient_balance',
      'minutes_billed', v_show.minutes_billed,
      'coins_charged', v_show.coins_charged,
      'client_balance', coalesce(v_balance, 0)
    );
  end if;

  -- Split on the minute, same rounding as gifts: the host
  -- share is floor(rate * (100 - cut) / 100), the platform
  -- keeps the remainder.
  v_cut := coalesce(
    (select (value #>> '{}')::int from public.platform_settings where key = 'gift_platform_cut_pct'),
    50
  );
  v_cut := least(greatest(v_cut, 0), 100);
  v_host_coins := (v_rate * (100 - v_cut)) / 100;
  v_platform_coins := v_rate - v_host_coins;

  select new_balance into v_balance
    from public.spend_coins(
      v_show.client_id, v_rate, 'private_show', p_show_id::text,
      jsonb_build_object('show_id', p_show_id, 'minute', v_minute)
    );

  if v_host_coins > 0 then
    perform public.credit_coins(
      v_show.host_id, v_host_coins, 'private_show_receive',
      p_show_id::text || ':m' || v_minute,
      jsonb_build_object('show_id', p_show_id, 'minute', v_minute)
    );
  end if;

  update public.private_shows
    set minutes_billed = minutes_billed + 1,
        coins_charged = coins_charged + v_rate,
        host_coins = host_coins + v_host_coins,
        platform_coins = platform_coins + v_platform_coins
    where id = p_show_id
    returning * into v_show;

  return jsonb_build_object(
    'ok', true,
    'minutes_billed', v_show.minutes_billed,
    'coins_charged', v_show.coins_charged,
    'host_coins', v_show.host_coins,
    'platform_coins', v_show.platform_coins,
    'client_balance', v_balance
  );
end;
$$;

revoke execute on function public.bill_private_show_minute(uuid) from public, anon;
grant execute on function public.bill_private_show_minute(uuid) to authenticated, service_role;
