-- 115: Standards pass, Phase 4 (paid content core).
--
-- One file for the whole phase:
--  1. Settings: the tip cut, the tip minimum and the tip presets.
--  2. Notification types: Phase 4 types, plus the two Phase 3
--     types the renewal cron already sends (subscription
--     renewal reminder and subscription grace), which the check
--     from migration 110 never learned.
--  3. Ledger kinds for post unlocks and tips, with spend_coins
--     and credit_coins restated from migration 108 with only the
--     kind whitelists widened.
--  4. The vault: private_snaps is renamed to vault_items (owner,
--     storage_path, kind, duration, review_status, tags, folder)
--     and a compatibility view keeps the private_snaps name,
--     columns and write paths working exactly as before. Storage
--     paths and the bucket do not change, so no URL changes and
--     no review state or collection is lost.
--  5. Posts: posts, post_media, post_unlocks, post_likes,
--     post_comments, post_comment_reports, post_comment_blocks.
--     unlock_post mirrors unlock_ppv_message from migration 112.
--  6. Tiers, bundles and promos: sub_tiers (rank 1 to 3, tier 1
--     seeded from profiles.sub_price_coins), sub_bundles,
--     promo_codes, promo_redemptions, and the subscriptions
--     columns for tiers, bundles and trials.
--  7. Tips: the tips table and send_tip.
--  8. Mass messages: connections learns the 'fan' thread kind,
--     plus fan_mutes, mass_messages and mass_message_recipients.
--  9. The posts publish schedule: pg_cron plus pg_net every 5
--     minutes to /api/cron/posts, the migration 111 pattern.

-- ---------- 1. Settings ----------
insert into public.platform_settings (key, value, description)
values
  ('tip_platform_cut_pct', '50',
   'Platform cut % on tips; the Companion keeps the rest.'),
  ('tip_min_coins', '10',
   'Smallest tip a member can send, in coins.'),
  ('tip_preset_coins', '[25, 50, 100, 250, 500]',
   'Preset tip amounts in coins, shown on posts and in chat.')
on conflict (key) do nothing;

-- ---------- 2. Notification types ----------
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
      'subscription_renewal_reminder', 'subscription_grace',
      'cashout_requested', 'cashout_approved', 'cashout_rejected',
      'cashout_paid',
      'verification_approved', 'verification_rejected',
      'contest_won', 'referral_reward',
      'board_request_new', 'board_response', 'board_filled',
      'board_expired',
      'contest_new', 'ticket_update',
      'live_reminder',
      'vetting_verified', 'vetting_expiring', 'vetting_failed',
      'meetup_request', 'meetup_accepted', 'meetup_change',
      'meetup_reminder', 'meetup_checkin', 'meetup_safe_prompt',
      'safety_alert',
      'post_review', 'post_published', 'tip_received',
      'trial_reminder'
    ));
end $$;

-- ---------- 3. Ledger kinds, spend_coins, credit_coins ----------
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
      'tip_send', 'tip_receive'
    ));
end $$;

-- spend_coins restated from migration 108, kind whitelist widened.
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
    'tip_receive'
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

-- credit_coins restated from migration 108, kind whitelist widened.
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
    'tip_receive'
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

-- ---------- 4. The vault: private_snaps becomes vault_items ----------
-- The rename carries rows, review state, collections (now called
-- folders) and storage paths across untouched. Columns are renamed
-- to the vault vocabulary: provider_id to owner_id, media_type to
-- kind, collection to folder. Two columns are new: bucket (every
-- existing row lives in the private-snaps bucket) and tags. The
-- renames sit behind existence checks so the file can run again.
do $$
begin
  if exists (
    select 1 from pg_tables
    where schemaname = 'public' and tablename = 'private_snaps'
  ) then
    alter table public.private_snaps rename to vault_items;
  end if;
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'vault_items'
      and column_name = 'provider_id'
  ) then
    alter table public.vault_items rename column provider_id to owner_id;
  end if;
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'vault_items'
      and column_name = 'media_type'
  ) then
    alter table public.vault_items rename column media_type to kind;
  end if;
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'vault_items'
      and column_name = 'collection'
  ) then
    alter table public.vault_items rename column collection to folder;
  end if;
end $$;
alter table public.vault_items
  add column if not exists bucket text not null default 'private-snaps',
  add column if not exists tags text[] not null default '{}';

create index if not exists vault_items_owner_folder_idx
  on public.vault_items (owner_id, folder, created_at desc);
create index if not exists vault_items_review_queue_idx
  on public.vault_items (review_status, created_at);
create index if not exists vault_items_storage_path_idx
  on public.vault_items (storage_path);

-- The vault keeps the snaps access rule: the owner reads and
-- manages her own items, admins read all, fans never read the
-- table directly (the API answers with signed URLs after its own
-- checks). The renamed table kept the migration 047 policies,
-- which now speak of owner_id; the grants are restated here so
-- the table carries them explicitly.
grant select, insert, update, delete on public.vault_items to authenticated;
grant select, insert, update, delete on public.vault_items to service_role;

-- The compatibility view: existing code that reads or writes
-- private_snaps keeps working with the old column names.
-- security_invoker makes the view answer under the caller's own
-- rights, so the vault policies above still gate every read.
create or replace view public.private_snaps
  with (security_invoker = true) as
  select
    id,
    owner_id as provider_id,
    storage_path,
    kind as media_type,
    caption,
    folder as collection,
    created_at,
    review_status,
    duration_seconds,
    reviewed_by,
    reviewed_at,
    reject_reason
  from public.vault_items;

create or replace function public.private_snaps_view_insert()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_id uuid;
begin
  insert into public.vault_items (
    owner_id, storage_path, kind, caption, folder,
    duration_seconds, review_status, reject_reason
  ) values (
    new.provider_id, new.storage_path, new.media_type, new.caption,
    coalesce(new.collection, 'Private snaps'), new.duration_seconds,
    coalesce(new.review_status, 'pending'), new.reject_reason
  )
  returning id, created_at into v_id, new.created_at;
  new.id := v_id;
  return new;
end;
$$;

create or replace function public.private_snaps_view_update()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  update public.vault_items set
    caption = new.caption,
    folder = new.collection,
    duration_seconds = new.duration_seconds,
    review_status = new.review_status,
    reviewed_by = new.reviewed_by,
    reviewed_at = new.reviewed_at,
    reject_reason = new.reject_reason
  where id = old.id;
  return new;
end;
$$;

create or replace function public.private_snaps_view_delete()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  delete from public.vault_items where id = old.id;
  return old;
end;
$$;

drop trigger if exists private_snaps_view_insert_trg on public.private_snaps;
create trigger private_snaps_view_insert_trg
  instead of insert on public.private_snaps
  for each row execute function public.private_snaps_view_insert();
drop trigger if exists private_snaps_view_update_trg on public.private_snaps;
create trigger private_snaps_view_update_trg
  instead of update on public.private_snaps
  for each row execute function public.private_snaps_view_update();
drop trigger if exists private_snaps_view_delete_trg on public.private_snaps;
create trigger private_snaps_view_delete_trg
  instead of delete on public.private_snaps
  for each row execute function public.private_snaps_view_delete();

grant select, insert, update, delete on public.private_snaps to authenticated;
grant select, insert, update, delete on public.private_snaps to service_role;

-- ---------- 5. Posts ----------
create table if not exists public.posts (
  id uuid primary key default gen_random_uuid(),
  provider_id uuid not null references public.profiles(id) on delete cascade,
  caption text,
  access text not null default 'subscribers'
    check (access in ('free', 'subscribers', 'ppv')),
  ppv_price_coins integer check (ppv_price_coins is null or ppv_price_coins > 0),
  tier_min integer not null default 1 check (tier_min between 1 and 3),
  status text not null default 'draft'
    check (status in ('draft', 'scheduled', 'pending_review', 'published', 'removed')),
  review_status text not null default 'pending'
    check (review_status in ('pending', 'approved', 'rejected')),
  reject_reason text,
  reviewed_by uuid,
  reviewed_at timestamptz,
  scheduled_for timestamptz,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists posts_provider_status_idx
  on public.posts (provider_id, status, created_at desc);
create index if not exists posts_review_queue_idx
  on public.posts (review_status, created_at);
create index if not exists posts_scheduled_idx
  on public.posts (scheduled_for)
  where status = 'scheduled';

create table if not exists public.post_media (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.posts(id) on delete cascade,
  vault_item_id uuid references public.vault_items(id) on delete set null,
  storage_path text not null,
  bucket text not null default 'private-snaps',
  media_type text not null check (media_type in ('image', 'video')),
  blur_path text,
  position integer not null default 0,
  duration_seconds integer,
  created_at timestamptz not null default now()
);

create index if not exists post_media_post_idx
  on public.post_media (post_id, position);
create index if not exists post_media_vault_item_idx
  on public.post_media (vault_item_id);

create table if not exists public.post_unlocks (
  post_id uuid not null references public.posts(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  price_coins integer not null,
  created_at timestamptz not null default now(),
  primary key (post_id, user_id)
);

create table if not exists public.post_likes (
  post_id uuid not null references public.posts(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (post_id, user_id)
);

create table if not exists public.post_comments (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.posts(id) on delete cascade,
  author_id uuid not null references public.profiles(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 500),
  status text not null default 'visible' check (status in ('visible', 'hidden')),
  created_at timestamptz not null default now()
);

create index if not exists post_comments_post_idx
  on public.post_comments (post_id, created_at);

create table if not exists public.post_comment_reports (
  id uuid primary key default gen_random_uuid(),
  comment_id uuid not null references public.post_comments(id) on delete cascade,
  reporter_id uuid not null references public.profiles(id) on delete cascade,
  reason text,
  status text not null default 'open' check (status in ('open', 'closed')),
  created_at timestamptz not null default now()
);

create table if not exists public.post_comment_blocks (
  provider_id uuid not null references public.profiles(id) on delete cascade,
  member_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (provider_id, member_id)
);

alter table public.posts enable row level security;
alter table public.post_media enable row level security;
alter table public.post_unlocks enable row level security;
alter table public.post_likes enable row level security;
alter table public.post_comments enable row level security;
alter table public.post_comment_reports enable row level security;
alter table public.post_comment_blocks enable row level security;

-- Reads: published posts are readable by signed-in members; the
-- owner and admins read everything of hers. Writes run through
-- the server API on the service role (captions and comments are
-- scanned there first), so there are no client write policies.
drop policy if exists posts_select on public.posts;
create policy posts_select on public.posts
  for select to authenticated
  using (
    status = 'published'
    or provider_id = auth.uid()
    or public.is_admin()
  );
drop policy if exists post_media_select on public.post_media;
create policy post_media_select on public.post_media
  for select to authenticated
  using (
    exists (
      select 1 from public.posts p
      where p.id = post_media.post_id
        and (p.status = 'published' or p.provider_id = auth.uid() or public.is_admin())
    )
  );
drop policy if exists post_unlocks_select on public.post_unlocks;
create policy post_unlocks_select on public.post_unlocks
  for select to authenticated
  using (user_id = auth.uid() or public.is_admin());
drop policy if exists post_likes_select on public.post_likes;
create policy post_likes_select on public.post_likes
  for select to authenticated
  using (
    exists (
      select 1 from public.posts p
      where p.id = post_likes.post_id and p.status = 'published'
    )
    or user_id = auth.uid()
    or public.is_admin()
  );
-- Comment bodies: visible comments on published posts, the
-- author, the post owner (who also sees hidden ones on her own
-- posts), and admins. Locked posts are gated harder in the API,
-- which answers counts only there; this policy is the backstop
-- for published rows.
drop policy if exists post_comments_select on public.post_comments;
create policy post_comments_select on public.post_comments
  for select to authenticated
  using (
    (status = 'visible' and exists (
      select 1 from public.posts p
      where p.id = post_comments.post_id and p.status = 'published'
    ))
    or author_id = auth.uid()
    or exists (
      select 1 from public.posts p
      where p.id = post_comments.post_id and p.provider_id = auth.uid()
    )
    or public.is_admin()
  );
drop policy if exists post_comment_reports_select on public.post_comment_reports;
create policy post_comment_reports_select on public.post_comment_reports
  for select to authenticated
  using (reporter_id = auth.uid() or public.is_admin());
drop policy if exists post_comment_blocks_select on public.post_comment_blocks;
create policy post_comment_blocks_select on public.post_comment_blocks
  for select to authenticated
  using (provider_id = auth.uid() or public.is_admin());

grant select, insert, update, delete on public.posts to authenticated;
grant select, insert, update, delete on public.posts to service_role;
grant select, insert, update, delete on public.post_media to authenticated;
grant select, insert, update, delete on public.post_media to service_role;
grant select, insert, update, delete on public.post_unlocks to authenticated;
grant select, insert, update, delete on public.post_unlocks to service_role;
grant select, insert, update, delete on public.post_likes to authenticated;
grant select, insert, update, delete on public.post_likes to service_role;
grant select, insert, update, delete on public.post_comments to authenticated;
grant select, insert, update, delete on public.post_comments to service_role;
grant select, insert, update, delete on public.post_comment_reports to authenticated;
grant select, insert, update, delete on public.post_comment_reports to service_role;
grant select, insert, update, delete on public.post_comment_blocks to authenticated;
grant select, insert, update, delete on public.post_comment_blocks to service_role;

-- unlock_post: the post twin of unlock_ppv_message (migration
-- 112), with the same race safety. The posts row is locked for
-- the duration, the unlock row is the second line of defence,
-- and the ledger (kind, ref) pair is the third: a repeat call
-- returns 'already_unlocked' and never charges twice.
create or replace function public.unlock_post(p_post uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_post record;
  v_cut integer;
  v_share integer;
  v_ref text;
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;

  select id, provider_id, access, ppv_price_coins, status
    into v_post
    from public.posts
   where id = p_post
   for update;
  if not found or v_post.status <> 'published' or v_post.access <> 'ppv'
     or v_post.ppv_price_coins is null or v_post.ppv_price_coins <= 0 then
    raise exception 'not_locked';
  end if;
  if v_post.provider_id = v_uid then
    raise exception 'own_post';
  end if;

  if exists (
    select 1 from public.post_unlocks
     where post_id = p_post and user_id = v_uid
  ) then
    return 'already_unlocked';
  end if;

  select coalesce(nullif(value #>> '{}', '')::integer, 50)
    into v_cut
    from public.platform_settings
   where key = 'ppv_platform_cut_pct';
  v_cut := least(100, greatest(0, coalesce(v_cut, 50)));
  v_share := floor(v_post.ppv_price_coins * (100 - v_cut) / 100.0)::integer;
  v_ref := p_post::text || ':' || v_uid::text;

  perform * from public.spend_coins(
    v_uid, v_post.ppv_price_coins, 'post_unlock', v_ref, '{}'::jsonb
  );
  if v_share > 0 then
    perform * from public.credit_coins(
      v_post.provider_id, v_share, 'post_receive', v_ref, '{}'::jsonb
    );
  end if;

  insert into public.post_unlocks (post_id, user_id, price_coins)
  values (p_post, v_uid, v_post.ppv_price_coins);

  return 'unlocked';
end;
$$;

revoke execute on function public.unlock_post(uuid) from public, anon;
grant execute on function public.unlock_post(uuid) to authenticated, service_role;

-- ---------- 6. Tiers, bundles, promos ----------
create table if not exists public.sub_tiers (
  id uuid primary key default gen_random_uuid(),
  provider_id uuid not null references public.profiles(id) on delete cascade,
  rank integer not null check (rank between 1 and 3),
  name text not null,
  price_coins integer not null check (price_coins > 0),
  perks text not null default '',
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (provider_id, rank)
);

create table if not exists public.sub_bundles (
  id uuid primary key default gen_random_uuid(),
  provider_id uuid not null references public.profiles(id) on delete cascade,
  months integer not null check (months in (3, 6, 12)),
  discount_pct integer not null default 0 check (discount_pct between 0 and 90),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (provider_id, months)
);

create table if not exists public.promo_codes (
  id uuid primary key default gen_random_uuid(),
  provider_id uuid not null references public.profiles(id) on delete cascade,
  code text not null,
  kind text not null check (kind in ('percent', 'trial')),
  percent_off integer check (percent_off is null or percent_off between 1 and 100),
  trial_days integer check (trial_days is null or trial_days in (3, 7)),
  max_redemptions integer check (max_redemptions is null or max_redemptions > 0),
  redeemed_count integer not null default 0,
  expires_at timestamptz,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

-- A /join/<code> link carries only the code, so a code resolves
-- to exactly one Companion across the whole platform.
create unique index if not exists promo_codes_code_uidx
  on public.promo_codes (upper(code));
create index if not exists promo_codes_provider_idx
  on public.promo_codes (provider_id, is_active);

create table if not exists public.promo_redemptions (
  id uuid primary key default gen_random_uuid(),
  promo_id uuid not null references public.promo_codes(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  subscription_id uuid references public.subscriptions(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (promo_id, user_id)
);

alter table public.subscriptions
  add column if not exists tier_id uuid references public.sub_tiers(id) on delete set null,
  add column if not exists pending_tier_id uuid references public.sub_tiers(id) on delete set null,
  add column if not exists period_months integer not null default 1,
  add column if not exists is_trial boolean not null default false,
  add column if not exists trial_ends_at timestamptz,
  add column if not exists trial_reminder_sent_at timestamptz,
  add column if not exists promo_id uuid references public.promo_codes(id) on delete set null;

-- Tier 1 is the fan club that already exists: one row per
-- Companion with a club price, at her current price. Current
-- subscribers keep the price on their own rows; nothing about
-- their rows changes except the tier link below.
insert into public.sub_tiers (provider_id, rank, name, price_coins, perks)
select id, 1, 'Fan club', sub_price_coins, ''
  from public.profiles
 where sub_price_coins is not null and sub_price_coins > 0
on conflict (provider_id, rank) do nothing;

update public.subscriptions s
   set tier_id = t.id
  from public.sub_tiers t
 where t.provider_id = s.provider_id
   and t.rank = 1
   and s.tier_id is null;

alter table public.sub_tiers enable row level security;
alter table public.sub_bundles enable row level security;
alter table public.promo_codes enable row level security;
alter table public.promo_redemptions enable row level security;

-- Tiers and bundles are public offers: signed-in members read the
-- active ones. Promo codes are never listed to members (a code is
-- a link secret); the owner and admins read hers, and the join
-- page resolves codes on the service role.
drop policy if exists sub_tiers_select on public.sub_tiers;
create policy sub_tiers_select on public.sub_tiers
  for select to authenticated
  using (is_active or provider_id = auth.uid() or public.is_admin());
drop policy if exists sub_bundles_select on public.sub_bundles;
create policy sub_bundles_select on public.sub_bundles
  for select to authenticated
  using (is_active or provider_id = auth.uid() or public.is_admin());
drop policy if exists promo_codes_select on public.promo_codes;
create policy promo_codes_select on public.promo_codes
  for select to authenticated
  using (provider_id = auth.uid() or public.is_admin());
drop policy if exists promo_redemptions_select on public.promo_redemptions;
create policy promo_redemptions_select on public.promo_redemptions
  for select to authenticated
  using (user_id = auth.uid() or public.is_admin());

grant select, insert, update, delete on public.sub_tiers to authenticated;
grant select, insert, update, delete on public.sub_tiers to service_role;
grant select, insert, update, delete on public.sub_bundles to authenticated;
grant select, insert, update, delete on public.sub_bundles to service_role;
grant select, insert, update, delete on public.promo_codes to authenticated;
grant select, insert, update, delete on public.promo_codes to service_role;
grant select, insert, update, delete on public.promo_redemptions to authenticated;
grant select, insert, update, delete on public.promo_redemptions to service_role;

-- ---------- 7. Tips ----------
create table if not exists public.tips (
  id uuid primary key default gen_random_uuid(),
  sender_id uuid not null references public.profiles(id) on delete cascade,
  recipient_id uuid not null references public.profiles(id) on delete cascade,
  amount_coins integer not null check (amount_coins > 0),
  share_coins integer not null check (share_coins >= 0),
  note text,
  post_id uuid references public.posts(id) on delete set null,
  thread_id uuid references public.connections(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists tips_recipient_idx
  on public.tips (recipient_id, created_at desc);

alter table public.tips enable row level security;

drop policy if exists tips_select on public.tips;
create policy tips_select on public.tips
  for select to authenticated
  using (sender_id = auth.uid() or recipient_id = auth.uid() or public.is_admin());

grant select, insert, update, delete on public.tips to authenticated;
grant select, insert, update, delete on public.tips to service_role;

-- send_tip: one atomic tip. The note is scanned in the API route
-- before this is called; the function owns the money: minimum
-- from settings, cut from settings, the tip row and both ledger
-- moves in one transaction, keyed on the tip id.
create or replace function public.send_tip(
  p_recipient uuid,
  p_amount integer,
  p_note text,
  p_post_id uuid default null,
  p_thread_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_min integer;
  v_cut integer;
  v_share integer;
  v_tip uuid;
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;
  if p_recipient = v_uid then
    raise exception 'own_tip';
  end if;
  if not exists (select 1 from public.profiles where id = p_recipient) then
    raise exception 'no_recipient';
  end if;

  select coalesce(nullif(value #>> '{}', '')::integer, 10)
    into v_min
    from public.platform_settings
   where key = 'tip_min_coins';
  if p_amount is null or p_amount < coalesce(v_min, 10) then
    raise exception 'below_minimum';
  end if;

  select coalesce(nullif(value #>> '{}', '')::integer, 50)
    into v_cut
    from public.platform_settings
   where key = 'tip_platform_cut_pct';
  v_cut := least(100, greatest(0, coalesce(v_cut, 50)));
  v_share := floor(p_amount * (100 - v_cut) / 100.0)::integer;

  insert into public.tips (sender_id, recipient_id, amount_coins, share_coins, note, post_id, thread_id)
  values (v_uid, p_recipient, p_amount, v_share, p_note, p_post_id, p_thread_id)
  returning id into v_tip;

  perform * from public.spend_coins(
    v_uid, p_amount, 'tip_send', v_tip::text, '{}'::jsonb
  );
  if v_share > 0 then
    perform * from public.credit_coins(
      p_recipient, v_share, 'tip_receive', v_tip::text, '{}'::jsonb
    );
  end if;

  return v_tip;
end;
$$;

revoke execute on function public.send_tip(uuid, integer, text, uuid, uuid) from public, anon;
grant execute on function public.send_tip(uuid, integer, text, uuid, uuid) to authenticated, service_role;

-- ---------- 8. Fan threads and mass messages ----------
-- The connections kind check learns 'fan'. A fan thread is the
-- Companion to member thread a mass message lands in: no fee, no
-- meetup, status active, created lazily by the send.
do $$
declare c record;
begin
  for c in
    select conname from pg_constraint
    where conrelid = 'public.connections'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%kind%'
      and pg_get_constraintdef(oid) ilike '%legacy%'
  loop
    execute format('alter table public.connections drop constraint %I', c.conname);
  end loop;
  alter table public.connections
    add constraint connections_kind_check
    check (kind in ('legacy', 'meetup', 'fan'));
end $$;

create unique index if not exists connections_one_fan_thread_per_pair
  on public.connections (client_id, provider_id)
  where status = 'active' and kind = 'fan';

-- The freeze guard learns fan threads, restated from migration
-- 110 with the fan pass added beside the meetup pass.
create or replace function public.guard_legacy_insert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_frozen boolean;
begin
  if tg_table_name = 'connections' and new.kind in ('meetup', 'fan') then
    return new;
  end if;

  if tg_table_name in ('card_payments', 'crypto_payments') then
    if new.kind is distinct from 'connection_fee' then
      return new;
    end if;
  end if;

  select (value #>> '{}')::boolean
    into v_frozen
    from public.platform_settings
   where key = 'legacy_connect_frozen';

  if coalesce(v_frozen, false) then
    raise exception 'legacy_frozen';
  end if;
  return new;
end $$;

create table if not exists public.fan_mutes (
  member_id uuid not null references public.profiles(id) on delete cascade,
  provider_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (member_id, provider_id)
);

create table if not exists public.mass_messages (
  id uuid primary key default gen_random_uuid(),
  provider_id uuid not null references public.profiles(id) on delete cascade,
  segment text not null check (segment in ('all', 'tier', 'expired', 'top_spenders')),
  tier_id uuid references public.sub_tiers(id) on delete set null,
  body text not null,
  media_path text,
  media_type text check (media_type is null or media_type in ('image', 'video')),
  ppv_price_coins integer check (ppv_price_coins is null or ppv_price_coins > 0),
  recipient_count integer not null default 0,
  created_at timestamptz not null default now()
);

create index if not exists mass_messages_provider_day_idx
  on public.mass_messages (provider_id, created_at desc);

create table if not exists public.mass_message_recipients (
  mass_id uuid not null references public.mass_messages(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  message_id uuid references public.messages(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (mass_id, user_id)
);

alter table public.fan_mutes enable row level security;
alter table public.mass_messages enable row level security;
alter table public.mass_message_recipients enable row level security;

drop policy if exists fan_mutes_select on public.fan_mutes;
create policy fan_mutes_select on public.fan_mutes
  for select to authenticated
  using (member_id = auth.uid() or public.is_admin());
drop policy if exists mass_messages_select on public.mass_messages;
create policy mass_messages_select on public.mass_messages
  for select to authenticated
  using (provider_id = auth.uid() or public.is_admin());
drop policy if exists mass_message_recipients_select on public.mass_message_recipients;
create policy mass_message_recipients_select on public.mass_message_recipients
  for select to authenticated
  using (
    user_id = auth.uid()
    or exists (
      select 1 from public.mass_messages m
      where m.id = mass_message_recipients.mass_id and m.provider_id = auth.uid()
    )
    or public.is_admin()
  );

grant select, insert, update, delete on public.fan_mutes to authenticated;
grant select, insert, update, delete on public.fan_mutes to service_role;
grant select, insert, update, delete on public.mass_messages to authenticated;
grant select, insert, update, delete on public.mass_messages to service_role;
grant select, insert, update, delete on public.mass_message_recipients to authenticated;
grant select, insert, update, delete on public.mass_message_recipients to service_role;

-- ---------- 9. The posts publish schedule ----------
create extension if not exists pg_cron;
create extension if not exists pg_net;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'posts-publish-every-5-min') then
    perform cron.unschedule('posts-publish-every-5-min');
  end if;
end $$;

select cron.schedule(
  'posts-publish-every-5-min',
  '*/5 * * * *',
  $job$
    select net.http_post(
      url := 'https://www.intimahub.app/api/cron/posts',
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
