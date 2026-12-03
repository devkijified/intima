-- 106: A legal hold for safety recordings (follow-up to
-- migration 105).
--
-- The 14 day retention sweep must never delete the recording
-- of a live that has an open report or investigation against
-- it: a report filed on day 13 would otherwise lose its
-- evidence on day 14. These columns let a row be held out of
-- the sweep. The hold is set by the report route the moment a
-- report lands on the session (hold_reason 'report') and by an
-- admin from the Safety page (hold_reason 'admin'). Releasing
-- the hold is the only way back into the sweep: the next run
-- after release deletes the row if it is past expires_at,
-- which is the intended end of a resolved case.
--
-- HOW TO APPLY: run the whole file once through the Management
-- API. Safe to run more than once.

alter table public.live_safety_recordings
  add column if not exists hold boolean not null default false,
  add column if not exists hold_reason text,
  add column if not exists held_at timestamptz;
