-- Migration 101: companion-wide live ban (profiles.live_banned)
--
-- The admin live monitor needs a "ban this Companion from live"
-- switch that follows the companion across every session she
-- runs. The standing homes do not fit:
--   * live_bans (migration 092) is a host barring a viewer from
--     her own rooms, scoped per host and per session or all of
--     that host's sessions. It says nothing about the host
--     herself presenting.
--   * account_flags (migration 091) is the admin review queue
--     for shared-account signals: its flag_type check admits
--     only the shared_* kinds (plus private_show_report from
--     099), rows are a queue to review and dismiss, and nothing
--     enforces from it. A ban that lifts when a queue row is
--     dismissed would be a safety bug, not a feature.
-- So the ban is a plain boolean on the profile, default false,
-- written only by the admin live route (service client) and
-- enforced where a companion starts presenting: the live start
-- route, the scheduled go-live route, and the host path of the
-- live token route.

alter table public.profiles
  add column if not exists live_banned boolean not null default false;
