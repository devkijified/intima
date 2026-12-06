-- Migration 119: allow the cron failure alert notification type.
-- The cron fix pass added a failure alert that notifies admins with
-- type 'cron_failure_alert' after two consecutive failed runs of any
-- cron job (lib/cron/runs.ts), but notifications_type_check predates
-- it, so the insert was refused. Restate the check with the full
-- existing list plus the new type. Idempotent.

alter table public.notifications
  drop constraint if exists notifications_type_check;

alter table public.notifications
  add constraint notifications_type_check
  check (type = any (array[
    'live_started', 'booking_request', 'booking_accepted',
    'booking_message', 'new_review', 'system', 'dispute_opened',
    'dispute_resolved', 'provider_hidden', 'incoming_call',
    'new_connection', 'connection_accepted', 'connection_deFlintd',
    'connection_expired', 'subscription_started',
    'subscription_renewed', 'subscription_lapsed',
    'subscription_paused', 'subscription_renewal_reminder',
    'subscription_grace', 'cashout_requested', 'cashout_approved',
    'cashout_rejected', 'cashout_paid', 'verification_approved',
    'verification_rejected', 'contest_won', 'referral_reward',
    'board_request_new', 'board_response', 'board_filled',
    'board_expired', 'contest_new', 'ticket_update', 'live_reminder',
    'vetting_verified', 'vetting_expiring', 'vetting_failed',
    'meetup_request', 'meetup_accepted', 'meetup_change',
    'meetup_reminder', 'meetup_checkin', 'meetup_safe_prompt',
    'safety_alert', 'post_review', 'post_published', 'tip_received',
    'trial_reminder', 'cron_failure_alert'
  ]));
