-- 108_vetting_and_bans.sql
-- Phase 1 of the meetups rebuild: Verification, the only fee.
--
-- What lands here:
--   1. The provider_presence SELECT policies (owner decision,
--      2026-12-04). These two statements were run live on
--      2026-12-04 ahead of this file, by owner decision, and are
--      kept idempotent so this file matches production exactly:
--      a Companion reads her own presence row, admins read all,
--      anon and other members read nothing.
--   2. member_vetting: one row per Verification attempt, with
--      the state machine the routes drive (awaiting_payment,
--      paid, verifying, verified, failed, expired, revoked,
--      refunded). match_result holds only booleans and coarse
--      reasons, never a number or a photo.
--   3. profiles.vetted_until and meetup_suspended_until.
--   4. verifications gains purpose and member_vetting_id so a
--      vetting check writes the same row shape as the older
--      identity flow.
--   5. identity_hashes: the HMAC of a checked ID number, its
--      type and last 4. The number itself is never stored.
--   6. account_bans and user_blocks.
--   7. The coin_ledger kind check and the spend_coins and
--      credit_coins whitelists learn 'verification_fee' (the
--      migration 099 pattern: without the whitelist the
--      functions would record the movement as admin_adjust).
--   8. card_payments and crypto_payments kind checks learn
--      'verification_fee'.
--   9. The notifications type check learns 'vetting_verified'
--      and 'vetting_expiring'.
--  10. is_vetted and is_blocked_between.
--  11. The vetting-daily pg_cron schedule (migration 102
--      pattern).
--
-- Safe to run more than once.

-- ---------- 1. provider_presence SELECT policies ----------
drop policy if exists "Owners read their own presence" on public.provider_presence;
create policy "Owners read their own presence" on public.provider_presence
  for select to authenticated
  using (auth.uid() = provider_id);
drop policy if exists "Admins read all presence" on public.provider_presence;
create policy "Admins read all presence" on public.provider_presence
  for select to authenticated
  using (public.is_admin());

-- ---------- 2. member_vetting ----------
create table if not exists public.member_vetting (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('paid', 'companion', 'credit', 'grandfathered')),
  status text not null check (status in (
    'awaiting_payment', 'paid', 'verifying', 'verified',
    'failed', 'expired', 'revoked', 'refunded'
  )),
  fee_ngn int not null default 0,
  rail text check (rail is null or rail in ('card', 'coins', 'none')),
  payment_ref text unique,
  verification_id uuid references public.verifications(id),
  id_type text check (id_type is null or id_type in ('nin', 'bvn', 'dl')),
  id_last4 text,
  match_result jsonb not null default '{}',
  failure_reason text,
  valid_from timestamptz,
  valid_until timestamptz,
  refund_state text not null default 'none'
    check (refund_state in ('none', 'pending', 'refunded', 'failed')),
  retry_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- One open row per member: a second start returns the open row
-- instead of stacking a second charge.
create unique index if not exists member_vetting_one_open_per_user_idx
  on public.member_vetting (user_id)
  where status in ('awaiting_payment', 'paid', 'verifying', 'verified');

create index if not exists member_vetting_user_created_idx
  on public.member_vetting (user_id, created_at desc);
create index if not exists member_vetting_status_idx
  on public.member_vetting (status, created_at desc);

alter table public.member_vetting enable row level security;

-- Members read their own row; admins read all. Writes are
-- service role only (the vetting routes check the session and
-- the row state before writing).
drop policy if exists member_vetting_select_own on public.member_vetting;
create policy member_vetting_select_own on public.member_vetting
  for select using (auth.uid() = user_id or public.is_admin());

grant select on public.member_vetting to authenticated;
grant select, insert, update, delete on public.member_vetting to service_role;

-- ---------- 3. profiles columns ----------
alter table public.profiles
  add column if not exists vetted_until timestamptz;
alter table public.profiles
  add column if not exists meetup_suspended_until timestamptz;

-- ---------- 4. verifications columns ----------
alter table public.verifications
  add column if not exists purpose text not null default 'identity'
    check (purpose in ('identity', 'member_vetting'));
alter table public.verifications
  add column if not exists member_vetting_id uuid references public.member_vetting(id);

-- ---------- 5. identity_hashes ----------
-- Service role only: no policies at all, so no signed-in user
-- can read a hash, a type or a last 4 for anyone.
create table if not exists public.identity_hashes (
  user_id uuid primary key references auth.users(id) on delete cascade,
  id_type text not null check (id_type in ('nin', 'bvn', 'dl')),
  id_last4 text not null,
  id_hash text not null unique,
  created_at timestamptz not null default now()
);

alter table public.identity_hashes enable row level security;

grant select, insert, update, delete on public.identity_hashes to service_role;

-- ---------- 6. account_bans and user_blocks ----------
create table if not exists public.account_bans (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null,
  id_hash text,
  reason text not null,
  scope text not null default 'meetups' check (scope in ('meetups', 'platform')),
  created_by uuid,
  created_at timestamptz not null default now(),
  lifted_at timestamptz,
  lifted_by uuid
);

create index if not exists account_bans_id_hash_idx
  on public.account_bans (id_hash);
create index if not exists account_bans_user_idx
  on public.account_bans (user_id);

alter table public.account_bans enable row level security;

-- Admins read bans; the service role writes them. The policy
-- gates the grant below.
drop policy if exists account_bans_select_admin on public.account_bans;
create policy account_bans_select_admin on public.account_bans
  for select using (public.is_admin());

grant select on public.account_bans to authenticated;
grant select, insert, update, delete on public.account_bans to service_role;

create table if not exists public.user_blocks (
  blocker_id uuid not null references auth.users(id) on delete cascade,
  blocked_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);

alter table public.user_blocks enable row level security;

-- A member manages only their own block list. The blocked
-- person gets no policy and can never read that they are
-- blocked; the meetup functions check both directions as
-- definer.
drop policy if exists user_blocks_insert_own on public.user_blocks;
create policy user_blocks_insert_own on public.user_blocks
  for insert with check (auth.uid() = blocker_id);
drop policy if exists user_blocks_select_own on public.user_blocks;
create policy user_blocks_select_own on public.user_blocks
  for select using (auth.uid() = blocker_id);
drop policy if exists user_blocks_delete_own on public.user_blocks;
create policy user_blocks_delete_own on public.user_blocks
  for delete using (auth.uid() = blocker_id);

grant select, insert, delete on public.user_blocks to authenticated;
grant select, insert, update, delete on public.user_blocks to service_role;

-- ---------- 7. Ledger kind: verification_fee ----------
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
      'private_show', 'private_show_receive',
      'verification_fee'
    ));
end $$;

-- spend_coins re-created from migration 099, identical except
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
    'private_show_receive',
    'verification_fee'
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

-- credit_coins re-created from migration 099, same one change.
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
    'private_show_receive',
    'verification_fee'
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

-- ---------- 8. Payment kind checks ----------
do $$
declare c record;
begin
  for c in
    select conname from pg_constraint
    where conrelid = 'public.card_payments'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%kind%'
  loop
    execute format('alter table public.card_payments drop constraint %I', c.conname);
  end loop;
  alter table public.card_payments
    add constraint card_payments_kind_check
    check (kind in ('connection_fee', 'verification_fee'));
end $$;

do $$
declare c record;
begin
  for c in
    select conname from pg_constraint
    where conrelid = 'public.crypto_payments'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%kind%'
  loop
    execute format('alter table public.crypto_payments drop constraint %I', c.conname);
  end loop;
  alter table public.crypto_payments
    add constraint crypto_payments_kind_check
    check (kind in ('coins', 'connection_fee', 'verification_fee'));
end $$;

-- ---------- 9. Notification types: vetting ----------
-- The full list from migration 102 plus the two vetting types,
-- so the vetting routes can write their in-app rows through
-- notifyUsers.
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
      'vetting_verified', 'vetting_expiring'
    ));
end $$;

-- ---------- 10. Functions ----------
-- Verified means: a member_vetting row in verified standing
-- inside its validity window, and no active ban on the account
-- or on the identity hash the account verified with.
create or replace function public.is_vetted(p_user uuid)
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select exists (
    select 1 from public.member_vetting mv
    where mv.user_id = p_user
      and mv.status = 'verified'
      and mv.valid_until > now()
  ) and not exists (
    select 1 from public.account_bans b
    where b.lifted_at is null
      and (
        b.user_id = p_user
        or (
          b.id_hash is not null
          and b.id_hash = (
            select ih.id_hash from public.identity_hashes ih
            where ih.user_id = p_user
          )
        )
      )
  );
$$;

-- True when either person has blocked the other. The blocked
-- person learns nothing from this; it only gates meetup flows.
create or replace function public.is_blocked_between(a uuid, b uuid)
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select exists (
    select 1 from public.user_blocks ub
    where (ub.blocker_id = a and ub.blocked_id = b)
       or (ub.blocker_id = b and ub.blocked_id = a)
  );
$$;

revoke execute on function public.is_vetted(uuid) from public, anon;
revoke execute on function public.is_blocked_between(uuid, uuid) from public, anon;
grant execute on function public.is_vetted(uuid) to authenticated, service_role;
grant execute on function public.is_blocked_between(uuid, uuid) to authenticated, service_role;

-- ---------- 11. The vetting-daily schedule ----------
-- Same shape as migration 102: the job reads its Bearer token
-- from platform_settings at call time, so no secret sits in
-- this file or in the cron definition.
do $$
begin
  if exists (select 1 from cron.job where jobname = 'vetting-daily') then
    perform cron.unschedule('vetting-daily');
  end if;
end $$;

select cron.schedule(
  'vetting-daily',
  '23 2 * * *',
  $job$
    select net.http_post(
      url := 'https://www.intimahub.app/api/cron/vetting',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || coalesce(
          (select value #>> '{}' from public.platform_settings where key = 'reminder_cron_secret'),
          ''
        )
      ),
      body := '{}'::jsonb
    );
  $job$
);
