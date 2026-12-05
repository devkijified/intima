-- 116: Standards pass, Phase 5 (creator business, protection
-- and compliance).
--
-- One file for the whole phase:
--  1. Settings: the payout hold window and the creator referral
--     percent and window.
--  2. Ledger kinds for creator referral payouts and dispute
--     clawbacks, with spend_coins and credit_coins restated from
--     migration 115 with only the kind whitelists widened, the
--     kind check rebuilt to match, and a new clawback_coins that
--     can take a balance below zero (a lost card dispute is owed
--     back even when the coins are already spent; spend_coins
--     then refuses every new spend until top-ups clear it).
--  3. creator_earnings_daily: one row per Companion, Lagos day
--     and earning source, from the coin ledger.
--  4. The creator referral: an after-insert trigger on the
--     ledger pays the referring Companion a settings percent of
--     the platform share on a referred Companion's earnings for
--     her first months, always from the platform share, never
--     from the referred Companion's share.
--  5. Paystack disputes: payment_disputes (one row per dispute,
--     evidence kept as jsonb) and member_payment_freezes (the
--     cash-out and card top-up freeze an open dispute puts on a
--     member).
--  6. content_reports: one report path for posts, vault items,
--     stories and comments, fed by the in-app report actions and
--     the public takedown page.
--  7. Co-performer consent: content_performers (one row per
--     named performer on one post, vault item or story), the
--     features_another_person flags, the private performer-docs
--     bucket, the content_performers_ready helper the publish
--     gates read, and live_guest_acceptances, the stored record
--     a verified member leaves when she joins a live stage with
--     video as a guest or co-host.

-- ---------- 1. Settings ----------
insert into public.platform_settings (key, value, description)
values
  ('payout_hold_days', '3',
   'Days a new earning stays pending before it counts as available to cash out. Applies to earnings from card-funded coins.'),
  ('creator_referral_pct', '5',
   'Percent of the platform share paid to a Companion who referred another Companion, on the referred Companion''s earnings. Paid from the platform share only.'),
  ('creator_referral_months', '6',
   'Months a creator referral pays for, counted from the day the referred Companion joined.')
on conflict (key) do nothing;

-- ---------- 2. Ledger kinds, spend and credit restated ----------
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
      'verification_fee',
      'post_unlock', 'post_receive',
      'tip_send', 'tip_receive',
      'creator_referral', 'dispute_clawback'
    ));
end $$;

-- spend_coins restated from migration 115, kind whitelist widened.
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
    'verification_fee',
    'post_unlock',
    'post_receive',
    'tip_send',
    'tip_receive',
    'creator_referral',
    'dispute_clawback'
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

-- credit_coins restated from migration 115, kind whitelist widened.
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
    'verification_fee',
    'post_unlock',
    'post_receive',
    'tip_send',
    'tip_receive',
    'creator_referral',
    'dispute_clawback'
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

-- clawback_coins: the one mover allowed to take a balance below
-- zero. A lost card dispute is owed back even when the member has
-- already spent the coins; the negative balance then blocks every
-- new spend (spend_coins requires balance >= amount) until top-ups
-- clear it. Idempotent on (kind, ref), like credit_coins.
-- Service role only: no client ever calls this directly.
create or replace function public.clawback_coins(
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
    'verification_fee',
    'post_unlock',
    'post_receive',
    'tip_send',
    'tip_receive',
    'creator_referral',
    'dispute_clawback'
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
  values (p_user_id, -p_amount, now())
  on conflict (user_id) do update
    set balance = public.coin_balances.balance - p_amount,
        updated_at = now()
  returning balance into v_new;

  insert into public.coin_ledger (user_id, delta, balance_after, kind, ref, meta)
  values (p_user_id, -p_amount, v_new, v_kind, p_ref, coalesce(p_meta, '{}'::jsonb));

  new_balance := v_new;
  return next;
end;
$$;

revoke execute on function public.clawback_coins(uuid, integer, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.clawback_coins(uuid, integer, text, text, jsonb) to service_role;

-- ---------- 3. Earnings by source, daily ----------
-- One row per Companion, Lagos day and source. Ticket earnings
-- ride the ppv_receive kind with meta kind 'live_ticket' (the
-- migration 093 ticket function), so they split out by that meta.
-- Read by the earnings API with the service role only.
create or replace view public.creator_earnings_daily as
select
  l.user_id as user_id,
  (l.created_at at time zone 'Africa/Lagos')::date as day,
  case
    when l.kind = 'gift_receive' then 'gifts'
    when l.kind = 'ppv_receive' and l.meta ->> 'kind' = 'live_ticket' then 'tickets'
    when l.kind in ('ppv_receive', 'post_receive') then 'ppv'
    when l.kind = 'subscription_earning' then 'subscriptions'
    when l.kind = 'tip_receive' then 'tips'
    when l.kind = 'private_show_receive' then 'private_shows'
    when l.kind = 'contest_prize' then 'contest_prizes'
    when l.kind = 'creator_referral' then 'creator_referral'
  end as source,
  sum(l.delta)::int as coins,
  count(*)::int as events
from public.coin_ledger l
where l.delta > 0
  and l.kind in (
    'gift_receive', 'ppv_receive', 'post_receive',
    'subscription_earning', 'tip_receive', 'private_show_receive',
    'contest_prize', 'creator_referral'
  )
group by l.user_id, (l.created_at at time zone 'Africa/Lagos')::date, 3;

revoke all on public.creator_earnings_daily from public, anon, authenticated;
grant select on public.creator_earnings_daily to service_role;

-- ---------- 4. Creator referral ----------
-- After an earning credit lands for a Companion who was referred
-- by another Companion, pay the referrer a settings percent of
-- the platform share of that earning. The platform share is
-- derived from the credited (net) amount and the cut setting for
-- the source, so on odd amounts it can differ from the original
-- split by a coin; the referred Companion's share is never
-- touched. The window counts from the day the referred Companion
-- joined. The payout rides credit_coins with kind
-- creator_referral and a ref built from the source ledger row,
-- so a replayed trigger can never pay twice, and the payout row
-- itself is not an earning kind, so it cannot recurse.
create or replace function public.creator_referral_on_earning()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cut_key text;
  v_cut int;
  v_pct numeric;
  v_months int;
  v_referee record;
  v_referrer record;
  v_referred_by text;
  v_share int;
  v_payout int;
begin
  if NEW.delta <= 0 then
    return NEW;
  end if;

  v_cut_key := case NEW.kind
    when 'gift_receive' then 'gift_platform_cut_pct'
    when 'ppv_receive' then
      case when NEW.meta ->> 'kind' = 'live_ticket'
        then 'gift_platform_cut_pct' else 'ppv_platform_cut_pct' end
    when 'post_receive' then 'ppv_platform_cut_pct'
    when 'tip_receive' then 'tip_platform_cut_pct'
    when 'subscription_earning' then 'subscription_platform_cut_pct'
    when 'private_show_receive' then 'gift_platform_cut_pct'
    else null
  end;
  if v_cut_key is null then
    return NEW;
  end if;

  select id, role, referred_by, created_at into v_referee
    from public.profiles where id = NEW.user_id;
  if not found or v_referee.role <> 'model' then
    return NEW;
  end if;

  v_referred_by := nullif(trim(coalesce(v_referee.referred_by, '')), '');
  if v_referred_by is null then
    return NEW;
  end if;

  v_months := coalesce(
    (select (value #>> '{}')::int from public.platform_settings
      where key = 'creator_referral_months'),
    6
  );
  if v_referee.created_at + make_interval(months => v_months) < NEW.created_at then
    return NEW;
  end if;

  -- referred_by stores a username from the share link (migration
  -- 043); accept a raw profile uuid too. Same resolution as the
  -- member referral reward.
  if v_referred_by ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
    select id, role into v_referrer
      from public.profiles where id = v_referred_by::uuid;
  else
    select id, role into v_referrer
      from public.profiles where username = lower(v_referred_by);
  end if;
  if not found or v_referrer.role <> 'model' or v_referrer.id = v_referee.id then
    return NEW;
  end if;

  v_cut := coalesce(
    (select (value #>> '{}')::int from public.platform_settings
      where key = v_cut_key),
    50
  );
  if v_cut <= 0 or v_cut >= 100 then
    return NEW;
  end if;

  v_pct := coalesce(
    (select (value #>> '{}')::numeric from public.platform_settings
      where key = 'creator_referral_pct'),
    5
  );
  if v_pct <= 0 then
    return NEW;
  end if;

  v_share := round(NEW.delta * v_cut / (100 - v_cut)::numeric)::int;
  v_payout := floor(v_share * v_pct / 100)::int;
  if v_payout <= 0 then
    return NEW;
  end if;

  perform public.credit_coins(
    v_referrer.id,
    v_payout,
    'creator_referral',
    'creator-referral-' || NEW.id::text,
    jsonb_build_object(
      'referee_id', v_referee.id,
      'source_kind', NEW.kind,
      'source_ledger_id', NEW.id
    )
  );
  return NEW;
end;
$$;

drop trigger if exists coin_ledger_creator_referral on public.coin_ledger;
create trigger coin_ledger_creator_referral
  after insert on public.coin_ledger
  for each row
  when (NEW.kind in (
    'gift_receive', 'ppv_receive', 'post_receive',
    'tip_receive', 'subscription_earning', 'private_show_receive'
  ))
  execute function public.creator_referral_on_earning();

-- ---------- 5. Paystack disputes ----------
create table if not exists public.payment_disputes (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique,
  transaction_reference text,
  user_id uuid references public.profiles(id) on delete set null,
  coins integer not null default 0,
  amount_ngn integer not null default 0,
  status text not null default 'open'
    check (status in ('open', 'won', 'lost')),
  resolution text,
  evidence jsonb not null default '{}'::jsonb,
  ticket_id uuid references public.support_tickets(id) on delete set null,
  needs_admin_review boolean not null default false,
  review_note text,
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);

create index if not exists payment_disputes_user_idx
  on public.payment_disputes (user_id, created_at desc);
create index if not exists payment_disputes_status_idx
  on public.payment_disputes (status, created_at desc);

alter table public.payment_disputes enable row level security;

-- Admins read disputes; members never see the table (their own
-- dispute state reaches them through notifications and the coins
-- page policy). Writes are service role only.
drop policy if exists payment_disputes_select_admin on public.payment_disputes;
create policy payment_disputes_select_admin on public.payment_disputes
  for select using (public.is_admin());

grant select, insert, update, delete on public.payment_disputes to authenticated;
grant select, insert, update, delete on public.payment_disputes to service_role;

create table if not exists public.member_payment_freezes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  reason text not null default 'dispute',
  dispute_id uuid references public.payment_disputes(id) on delete set null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  lifted_at timestamptz,
  lifted_by uuid references public.profiles(id) on delete set null
);

create unique index if not exists member_payment_freezes_one_active
  on public.member_payment_freezes (user_id) where active;

create index if not exists member_payment_freezes_user_idx
  on public.member_payment_freezes (user_id, created_at desc);

alter table public.member_payment_freezes enable row level security;

-- A member can see her own freeze (the cash-out and top-up errors
-- name it), admins can see all. Writes are service role only.
drop policy if exists member_payment_freezes_select_own on public.member_payment_freezes;
create policy member_payment_freezes_select_own on public.member_payment_freezes
  for select using (user_id = auth.uid() or public.is_admin());

grant select, insert, update, delete on public.member_payment_freezes to authenticated;
grant select, insert, update, delete on public.member_payment_freezes to service_role;

-- ---------- 6. Content reports ----------
create table if not exists public.content_reports (
  id uuid primary key default gen_random_uuid(),
  reporter_id uuid references public.profiles(id) on delete set null,
  target_type text not null
    check (target_type in ('post', 'vault_item', 'story', 'comment')),
  -- The exact content id when the report came from an in-app
  -- report action. Public takedown reports may only have a
  -- locator (a pasted link or a Companion username), kept in
  -- target_ref, so target_id is nullable.
  target_id uuid,
  target_ref text,
  provider_id uuid references public.profiles(id) on delete set null,
  reason text not null,
  details text,
  contact_email text,
  status text not null default 'open'
    check (status in ('open', 'actioned', 'dismissed')),
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references public.profiles(id) on delete set null
);

create index if not exists content_reports_status_idx
  on public.content_reports (status, created_at desc);
create index if not exists content_reports_target_idx
  on public.content_reports (target_type, target_id);

alter table public.content_reports enable row level security;

-- Admins read the queue. Reports are written through the API
-- with the service role (signed-in members and the public
-- takedown page alike), so there is no client insert policy.
drop policy if exists content_reports_select_admin on public.content_reports;
create policy content_reports_select_admin on public.content_reports
  for select using (public.is_admin());

grant select, insert, update, delete on public.content_reports to authenticated;
grant select, insert, update, delete on public.content_reports to service_role;

-- ---------- 7. Co-performer consent ----------
alter table public.posts
  add column if not exists features_another_person boolean not null default false;
alter table public.vault_items
  add column if not exists features_another_person boolean not null default false;
alter table public.stories
  add column if not exists features_another_person boolean not null default false;

create table if not exists public.content_performers (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles(id) on delete cascade,
  target_type text not null
    check (target_type in ('post', 'vault_item', 'story')),
  target_id uuid not null,
  performer_user_id uuid references public.profiles(id) on delete set null,
  performer_name text,
  id_doc_path text,
  release_path text,
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected')),
  review_note text,
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references public.profiles(id) on delete set null,
  constraint content_performers_named
    check (performer_user_id is not null or performer_name is not null)
);

create index if not exists content_performers_target_idx
  on public.content_performers (target_type, target_id);
create index if not exists content_performers_owner_status_idx
  on public.content_performers (owner_id, status, created_at desc);

alter table public.content_performers enable row level security;

-- The owning Companion reads her own records and their review
-- state; admins read the queue. Performer records and documents
-- are never exposed to members at large, and a named performer
-- gets no window into the record either: consent paperwork is
-- between the Companion and the review team. Writes go through
-- the API with the service role.
drop policy if exists content_performers_select_owner on public.content_performers;
create policy content_performers_select_owner on public.content_performers
  for select using (owner_id = auth.uid() or public.is_admin());

grant select, insert, update, delete on public.content_performers to authenticated;
grant select, insert, update, delete on public.content_performers to service_role;

-- Ready means: at least one performer is named for the target
-- and every named performer holds an approved record. The
-- publish gates (post review approval, the scheduled post
-- publisher, story posting) read this one helper.
create or replace function public.content_performers_ready(
  p_target_type text,
  p_target_id uuid
)
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select exists (
    select 1 from public.content_performers
    where target_type = p_target_type and target_id = p_target_id
  ) and not exists (
    select 1 from public.content_performers
    where target_type = p_target_type and target_id = p_target_id
      and status <> 'approved'
  );
$$;

revoke execute on function public.content_performers_ready(text, uuid) from public, anon;
grant execute on function public.content_performers_ready(text, uuid) to authenticated, service_role;

-- Performer ID documents and signed releases live in their own
-- private bucket. No public access, no anon policies: the owning
-- Companion uploads and reads inside her own folder, reviewers
-- read through the admin API with the service role.
insert into storage.buckets (id, name, public)
values ('performer-docs', 'performer-docs', false)
on conflict (id) do nothing;

drop policy if exists "perfdocs_insert_own" on storage.objects;
create policy "perfdocs_insert_own" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'performer-docs'
    and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "perfdocs_select_own" on storage.objects;
create policy "perfdocs_select_own" on storage.objects
  for select to authenticated
  using (bucket_id = 'performer-docs'
    and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "perfdocs_delete_own" on storage.objects;
create policy "perfdocs_delete_own" on storage.objects
  for delete to authenticated
  using (bucket_id = 'performer-docs'
    and (storage.foldername(name))[1] = auth.uid()::text);

-- The stored acceptance a verified member leaves when she joins
-- a live stage with video, as a guest or as a co-host. One row
-- per member, session and role; the join routes upsert it at the
-- moment the video stage opens to her.
create table if not exists public.live_guest_acceptances (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  session_id uuid not null references public.live_sessions(id) on delete cascade,
  role text not null check (role in ('guest', 'cohost')),
  created_at timestamptz not null default now(),
  unique (user_id, session_id, role)
);

create index if not exists live_guest_acceptances_user_idx
  on public.live_guest_acceptances (user_id, created_at desc);

alter table public.live_guest_acceptances enable row level security;

drop policy if exists live_guest_acceptances_select_own on public.live_guest_acceptances;
create policy live_guest_acceptances_select_own on public.live_guest_acceptances
  for select using (user_id = auth.uid() or public.is_admin());

grant select, insert, update, delete on public.live_guest_acceptances to authenticated;
grant select, insert, update, delete on public.live_guest_acceptances to service_role;

-- ---------- 8. Weekly payout opt-in ----------
-- The Companion-side opt-in for a weekly payout request. The
-- weekly cron route reads the flag and, for each opted-in
-- Companion at or above the cash-out minimum with bank details
-- on file from an earlier request, files the week's request
-- into the same admin queue a manual request lands in.
alter table public.profiles
  add column if not exists weekly_payout_opt_in boolean not null default false;

create extension if not exists pg_cron;
create extension if not exists pg_net;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'weekly-payouts-monday') then
    perform cron.unschedule('weekly-payouts-monday');
  end if;
end $$;

-- Mondays 08:00 UTC, which is 09:00 in Lagos.
select cron.schedule(
  'weekly-payouts-monday',
  '0 8 * * 1',
  $job$
    select net.http_post(
      url := 'https://www.intimahub.app/api/cron/weekly-payouts',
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
