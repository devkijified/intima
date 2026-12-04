-- 109: allow Prembly as a verification decision source.
--
-- Migration 090 widened verifications.decision_source from the
-- Dojah-era values to include Didit. The meetups Verification
-- flow now writes 'prembly' when a Prembly lookup passes, so the
-- old check would reject that update and completeVetting would
-- fail after the member had already paid. Widen the check to
-- include 'prembly'. The older values stay: historical rows
-- carry them. No new tables, so no grants change.
--
-- RUN THIS BEFORE any live Verification completes on the
-- Prembly adapter, or the verifications update in
-- lib/vetting/index.ts completeVetting fails on the check.

ALTER TABLE public.verifications
  DROP CONSTRAINT IF EXISTS verifications_decision_source_check;

ALTER TABLE public.verifications
  ADD CONSTRAINT verifications_decision_source_check
  CHECK (decision_source IS NULL OR decision_source IN (
    'admin', 'dojah', 'dojah_webhook', 'didit', 'didit_webhook', 'prembly'
  ));
