-- Standards Phase 1 fix: the messages grants are table level, so the
-- column level revoke in 112 did not bite. Revoke the table level
-- update from authenticated and grant back only the three columns the
-- client still writes directly (read_at, delivered_at, deleted_at).
-- Body and edited_at now change only through /api/chat/edit with the
-- service role. Idempotent: revoke and grant can run again safely.

revoke update on public.messages from authenticated;
grant update (deleted_at, delivered_at, read_at) on public.messages to authenticated;
