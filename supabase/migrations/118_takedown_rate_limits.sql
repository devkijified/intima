-- 118: Rate limit events for the public takedown route
-- (owner decision, 2026-12-06).
--
-- POST /api/content-reports is public by design: rights holders
-- are not members and must be able to file. Anonymous filings
-- are limited to 5 per hour per IP and 20 per day per IP. This
-- table is the counter: one row per accepted anonymous
-- submission, keyed by bucket and identity (the caller IP), and
-- the route counts rows inside the sliding windows (the last
-- hour, the last 24 hours) before it records a new one. Rows
-- older than the day window are dead weight; the route prunes
-- the caller's own stale rows when it records a hit, so the
-- table stays small without a cleanup job.
--
-- The table is generic (bucket plus identity) so another public
-- route can take its own bucket later. RLS is on with no
-- policies: only the service client touches it, from the one
-- route, after the caller's anonymity is established.

create table if not exists public.rate_limits (
  id uuid primary key default gen_random_uuid(),
  bucket text not null,
  identity text not null,
  created_at timestamptz not null default now()
);

create index if not exists rate_limits_bucket_identity_created_idx
  on public.rate_limits (bucket, identity, created_at);

alter table public.rate_limits enable row level security;

revoke all on public.rate_limits from anon, authenticated;
grant select, insert, update, delete on public.rate_limits to service_role;
