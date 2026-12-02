-- 104: Live replays (Phase 5 wave 3, pack 5.3).
--
-- When a Companion's live carries a replay mode (live_sessions
-- .replay_mode from migration 092, seeded from her standing
-- default in live_host_settings, migration 103), the start paths
-- open a LiveKit room composite egress that records the room to
-- the private Supabase Storage bucket below. One live_replays
-- row follows the recording from 'recording' to 'ready' (or
-- 'failed'); the row is finalized lazily by the replay route or,
-- when the webhook is registered, by its egress_ended event.
--
-- Playback is served only by /api/live/replay, which resolves
-- the caller's standing (host, free, fan club, or a purchase)
-- and hands out short lived signed URLs. The tables here stay
-- closed: the host reads her own replay rows, a buyer reads her
-- own purchase rows, and everything else moves through the
-- service role inside the routes.
--
-- buy_live_replay mirrors buy_live_ticket (migration 093): the
-- money moves in one transaction, the split follows the gift
-- platform cut, and the unique (replay_id, user_id) pair is the
-- idempotency mechanism, so a replayed purchase returns the
-- existing row instead of charging twice. Following the ticket
-- function's ledger shape, the debit passes a null ref (the
-- coin_ledger unique index on (kind, ref) would collide across
-- buyers) with the replay id in the metadata, and the host
-- credit refs the purchase row id, unique per purchase.
--
-- HOW TO APPLY: run the whole file once through the Management
-- API. Safe to run more than once.

-- ---------- storage bucket ----------
insert into storage.buckets (id, name, public)
values ('live-replays', 'live-replays', false)
on conflict (id) do nothing;

-- ---------- live_replays ----------
create table if not exists public.live_replays (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null unique references public.live_sessions(id) on delete cascade,
  host_id uuid not null references public.profiles(id) on delete cascade,
  egress_id text,
  storage_path text,
  status text not null default 'recording'
    check (status in ('recording', 'ready', 'failed')),
  duration_seconds int,
  mode text not null default 'free'
    check (mode in ('free', 'coins', 'fans')),
  coins int not null default 0 check (coins >= 0),
  created_at timestamptz not null default now(),
  ready_at timestamptz
);

create index if not exists live_replays_host_idx
  on public.live_replays (host_id, created_at desc);
create index if not exists live_replays_egress_idx
  on public.live_replays (egress_id);

alter table public.live_replays enable row level security;

drop policy if exists live_replays_select_own on public.live_replays;
create policy live_replays_select_own on public.live_replays
  for select using (host_id = auth.uid());

grant select on public.live_replays to authenticated;
grant select, insert, update, delete on public.live_replays to service_role;

-- ---------- live_replay_purchases ----------
create table if not exists public.live_replay_purchases (
  id uuid primary key default gen_random_uuid(),
  replay_id uuid not null references public.live_replays(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  coins int not null check (coins >= 0),
  created_at timestamptz not null default now(),
  unique (replay_id, user_id)
);

create index if not exists live_replay_purchases_user_idx
  on public.live_replay_purchases (user_id, created_at desc);

alter table public.live_replay_purchases enable row level security;

drop policy if exists live_replay_purchases_select_own on public.live_replay_purchases;
create policy live_replay_purchases_select_own on public.live_replay_purchases
  for select using (user_id = auth.uid());

grant select on public.live_replay_purchases to authenticated;
grant select, insert, update, delete on public.live_replay_purchases to service_role;

-- ---------- buy_live_replay ----------
create or replace function public.buy_live_replay(
  p_replay_id uuid,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_replay public.live_replays%rowtype;
  v_existing public.live_replay_purchases%rowtype;
  v_cut int;
  v_host_coins int;
  v_platform_coins int;
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;

  select * into v_replay from public.live_replays where id = p_replay_id;
  if not found then
    raise exception 'replay_not_found';
  end if;

  -- The host never buys her own replay; she already has it.
  if v_replay.host_id = v_uid then
    return jsonb_build_object(
      'purchase_id', null,
      'replay_id', v_replay.id,
      'user_id', v_uid,
      'coins', 0,
      'platform_coins', 0,
      'host_coins', 0,
      'already_held', true
    );
  end if;

  -- A purchase that already landed is the answer to every
  -- retry: the unique (replay_id, user_id) pair is the
  -- idempotency mechanism (p_idempotency_key is accepted for
  -- symmetry with buy_live_ticket; the pair does the work).
  select * into v_existing
    from public.live_replay_purchases
    where replay_id = p_replay_id and user_id = v_uid
    limit 1;
  if found then
    return jsonb_build_object(
      'purchase_id', v_existing.id,
      'replay_id', v_existing.replay_id,
      'user_id', v_existing.user_id,
      'coins', v_existing.coins,
      'already_held', true
    );
  end if;

  if v_replay.status <> 'ready' then
    raise exception 'replay_not_ready';
  end if;
  if v_replay.mode <> 'coins' then
    raise exception 'replay_not_for_sale';
  end if;

  v_cut := coalesce(
    (select (value #>> '{}')::int from public.platform_settings where key = 'gift_platform_cut_pct'),
    50
  );
  v_cut := least(greatest(v_cut, 0), 100);
  v_host_coins := (v_replay.coins * (100 - v_cut)) / 100;
  v_platform_coins := v_replay.coins - v_host_coins;
  v_id := gen_random_uuid();

  begin
    if v_replay.coins > 0 then
      perform public.spend_coins(
        v_uid, v_replay.coins, 'ppv_unlock', null,
        jsonb_build_object('replay_id', p_replay_id, 'kind', 'live_replay')
      );
    end if;

    insert into public.live_replay_purchases (
      id, replay_id, user_id, coins
    ) values (
      v_id, p_replay_id, v_uid, v_replay.coins
    );

    if v_host_coins > 0 then
      perform public.credit_coins(
        v_replay.host_id, v_host_coins, 'ppv_receive', v_id::text,
        jsonb_build_object('replay_id', p_replay_id, 'kind', 'live_replay')
      );
    end if;
  exception when unique_violation then
    select * into v_existing
      from public.live_replay_purchases
      where replay_id = p_replay_id and user_id = v_uid
      limit 1;
    if found then
      return jsonb_build_object(
        'purchase_id', v_existing.id,
        'replay_id', v_existing.replay_id,
        'user_id', v_existing.user_id,
        'coins', v_existing.coins,
        'idempotent_replay', true
      );
    end if;
    raise;
  end;

  return jsonb_build_object(
    'purchase_id', v_id,
    'replay_id', p_replay_id,
    'user_id', v_uid,
    'coins', v_replay.coins,
    'platform_coins', v_platform_coins,
    'host_coins', v_host_coins
  );
end;
$$;

revoke execute on function public.buy_live_replay(uuid, text) from public, anon;
grant execute on function public.buy_live_replay(uuid, text) to authenticated, service_role;
