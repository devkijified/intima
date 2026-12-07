-- 120: Cron caller logging and per-job locks
-- (owner order, 2026-12-07).
--
-- An unidentified caller with the correct secret sweeps the
-- six GitHub-Actions-called cron routes in bursts near
-- deployments, and every burst call dies inside its work.
-- Until now a cron_runs row recorded neither who called nor
-- the real error. This migration adds the storage:
--
-- 1. cron_runs gains ip, user_agent and headers columns, so
--    every call leaves a caller record even when the run dies
--    mid-work (the row opens before the work starts).
-- 2. cron_locks holds one row per job while a run is in
--    flight. claim_cron_lock hands a token only to the caller
--    that wins the insert; release_cron_lock frees it. A lock
--    older than the ttl is treated as abandoned and cleared
--    first, so a crashed run can never wedge a job. With the
--    lock, two copies of the same job can no longer run at
--    once, which matters most for the subscriptions renewal:
--    overlapping sweeps must never charge one member twice.
--
-- Access is service-role only. The table has RLS on with no
-- policies, and execute on both functions is revoked from
-- public, anon and authenticated.

alter table public.cron_runs
  add column if not exists ip text,
  add column if not exists user_agent text,
  add column if not exists headers jsonb;

create table if not exists public.cron_locks (
  job text primary key,
  token uuid not null,
  acquired_at timestamptz not null default now()
);

alter table public.cron_locks enable row level security;

revoke all on public.cron_locks from anon, authenticated;
grant select, insert, update, delete on public.cron_locks to service_role;

create or replace function public.claim_cron_lock(
  p_job text,
  p_ttl_seconds int default 600
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_token uuid;
begin
  -- A lock older than the ttl belongs to a run that died
  -- without releasing it; clear it so the job can run again.
  delete from public.cron_locks
  where job = p_job
    and acquired_at < now() - make_interval(secs => p_ttl_seconds);

  insert into public.cron_locks (job, token, acquired_at)
  values (p_job, gen_random_uuid(), now())
  on conflict (job) do nothing
  returning token into v_token;

  return v_token;
end;
$$;

create or replace function public.release_cron_lock(
  p_job text,
  p_token uuid
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.cron_locks
  where job = p_job
    and token = p_token;
end;
$$;

revoke execute on function public.claim_cron_lock(text, int) from public, anon, authenticated;
revoke execute on function public.release_cron_lock(text, uuid) from public, anon, authenticated;
grant execute on function public.claim_cron_lock(text, int) to service_role;
grant execute on function public.release_cron_lock(text, uuid) to service_role;
