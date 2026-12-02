-- 091: safety batch.
--
-- Three pieces of companion-safety plumbing:
--  1. Identity rechecks: profiles gain the bookkeeping for when a
--     companion was last identity-checked and when the next quick
--     recheck falls due (30-day cycle, or immediately when her
--     payout bank details or profile photo change). The cash-out
--     route reads identity_recheck_due_at defensively, so the app
--     keeps working before this migration runs.
--  2. Payout name match: cashout_requests gains bank_code so the
--     cash-out route can resolve the account name at Paystack and
--     compare it with the name she verified with.
--  3. Shared-account detection: account_signals stores hashed
--     device and IP sightings (never the raw values), and
--     account_flags is the admin review queue for companions who
--     appear to share a payout account, phone, device, or IP,
--     the strongest automated signal that one person controls
--     several companion accounts.
-- Both new tables are service-role written and admin read; RLS
-- policies use public.is_admin() like the support ticket tables.

-- ---------- Identity recheck bookkeeping ----------
alter table public.profiles
  add column if not exists last_identity_check_at timestamptz,
  add column if not exists identity_recheck_due_at timestamptz,
  add column if not exists identity_recheck_reason text;

-- ---------- Payout bank code ----------
alter table public.cashout_requests
  add column if not exists bank_code text;

-- ---------- Account signals (hashed device / IP sightings) ----------
create table if not exists public.account_signals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('device', 'ip')),
  value_hash text not null,
  created_at timestamptz not null default now()
);

create index if not exists account_signals_kind_hash_idx
  on public.account_signals (kind, value_hash);
create index if not exists account_signals_user_idx
  on public.account_signals (user_id, created_at desc);

alter table public.account_signals enable row level security;

drop policy if exists account_signals_select_admin on public.account_signals;
create policy account_signals_select_admin on public.account_signals
  for select using (public.is_admin());

grant select on public.account_signals to authenticated;
grant select, insert, update, delete on public.account_signals to service_role;

-- ---------- Account flags (shared-account review queue) ----------
create table if not exists public.account_flags (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  flag_type text not null
    check (flag_type in ('shared_payout_account', 'shared_phone', 'shared_device', 'shared_ip')),
  detail jsonb not null default '{}'::jsonb,
  status text not null default 'open'
    check (status in ('open', 'reviewed', 'dismissed')),
  created_at timestamptz not null default now(),
  reviewed_by uuid references auth.users(id),
  reviewed_at timestamptz
);

create index if not exists account_flags_status_idx
  on public.account_flags (status, created_at desc);
create index if not exists account_flags_user_type_idx
  on public.account_flags (user_id, flag_type);

alter table public.account_flags enable row level security;

drop policy if exists account_flags_select_admin on public.account_flags;
create policy account_flags_select_admin on public.account_flags
  for select using (public.is_admin());
drop policy if exists account_flags_update_admin on public.account_flags;
create policy account_flags_update_admin on public.account_flags
  for update using (public.is_admin()) with check (public.is_admin());

grant select, update on public.account_flags to authenticated;
grant select, insert, update, delete on public.account_flags to service_role;
