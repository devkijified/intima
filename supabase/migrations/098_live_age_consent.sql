-- 098: Age assurance evidence and the live consent stamp
-- (Phase 4 wave 1, pack item 4.2).
--
-- Migration 092 created age_confirmations with the evidence
-- columns it expected (ip_hash, user_agent) but no column for
-- the date of birth the member declares. The confirm route
-- (POST /api/live/age) stores the declaration with the
-- confirmation, so the table gains date_of_birth here.
--
-- Consent to the live house rules is a separate one-time
-- acknowledgement from the age confirmation: a member confirms
-- her age once, then sees the consent sheet on her first room
-- entry. Its stamp lives on profiles beside age_confirmed_at,
-- because it is a per-account fact, not per-confirmation
-- evidence, and the room boot reads both from the same row.
--
-- HOW TO APPLY: open the Supabase dashboard for this project, go
-- to the SQL editor, paste this entire file, and run it. Safe to
-- run more than once.

alter table public.age_confirmations
  add column if not exists date_of_birth date;

alter table public.profiles
  add column if not exists live_consent_at timestamptz;
