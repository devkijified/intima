-- Migration 100: private show debit ref carries its minute
--
-- The first version of bill_private_show_minute debited every
-- minute under the same ledger ref (the show id). coin_ledger
-- has a unique index on (kind, ref), so minute two's insert
-- violated it and no show could ever bill past its first
-- minute. The host credit already carried ':m<minute>'; the
-- debit now does the same. Function body otherwise identical
-- to migration 099.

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
      v_show.client_id, v_rate, 'private_show', p_show_id::text || ':m' || v_minute,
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
