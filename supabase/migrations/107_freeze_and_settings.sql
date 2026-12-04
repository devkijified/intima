-- 107: Meetups rebuild, Phase 0. Freeze the legacy connection
-- system, seed the Verification and meetup settings, and close
-- the public read on provider_presence.
--
-- What this does:
--  1. Seeds the platform_settings keys the meetups rebuild runs
--     on (insert on conflict do nothing, so owner edits in Admin
--     are never overwritten by a rerun).
--  2. Recreates get_public_setting with the migration 072
--     whitelist plus the display-safe meetup and Verification
--     keys. No existing key is dropped.
--  3. Freeze triggers: while legacy_connect_frozen is true, a
--     BEFORE INSERT guard raises legacy_frozen on connections,
--     board_requests, and on card_payments and crypto_payments
--     rows with kind = 'connection_fee'. Updates are untouched,
--     so refunds, expiry, settlement bookkeeping and every read
--     path keep working. The connections table has no kind
--     column yet (it arrives in migration 109), so until then
--     the guard freezes every insert into connections.
--  4. Drops the public select policy on provider_presence. The
--     two app readers that needed a city now read the
--     map_providers view, which never has to expose the table
--     itself. A signed-out select of provider_presence returns
--     no rows, so area_lat and area_lng are no longer readable
--     from the table.
--
-- HOW TO APPLY: run the whole file once through the Management
-- API. Safe to run more than once.

-- ---------- 1. Settings seeds ----------

insert into public.platform_settings (key, value, description)
values
  ('legacy_connect_frozen',
   'true'::jsonb,
   'When true, no new legacy connections, board requests or connection fee payments can be created. Refunds, expiry and reads keep working. Set by the meetups rebuild, Phase 0.'),
  ('vetting_fee_member_ngn',
   '5000'::jsonb,
   'The one-time Verification fee for a member, in naira. It pays for the member''s own government ID check, never for a person or a meeting. Edited in Admin, Settings.'),
  ('vetting_fee_companion_ngn',
   '0'::jsonb,
   'The Verification fee for a Companion, in naira. Zero means Companions verify free. Edited in Admin, Settings.'),
  ('vetting_fee_for_receivers',
   'false'::jsonb,
   'When true, members who only switch meetups on to receive requests also pay the Verification fee. Default false: receiving never costs anything.'),
  ('vetting_valid_months',
   '12'::jsonb,
   'How many months a completed Verification stays valid before renewal. Edited in Admin, Settings.'),
  ('vetting_refund_window_days',
   '7'::jsonb,
   'Days after payment within which a Verification that never completed is refunded in full through the original payment method.'),
  ('meetups_launched',
   'false'::jsonb,
   'Master switch for meetup requests. Stays false until the launch checklist on the admin meetups page is fully green and the owner turns it on.'),
  ('meetup_requests_per_day',
   '3'::jsonb,
   'How many meetup requests one member can send per day. Enforced in the database.'),
  ('meetup_requests_per_week',
   '10'::jsonb,
   'How many meetup requests one member can send per week. Enforced in the database.'),
  ('meetup_decline_cooldown_hours',
   '48'::jsonb,
   'Hours a requester waits after too many declines or expiries in a row before sending another meetup request.'),
  ('meetup_decline_cooldown_after',
   '3'::jsonb,
   'How many declines or expiries in a row start the meetup request cool down.'),
  ('meetup_request_ttl_hours',
   '72'::jsonb,
   'Hours a meetup request waits for an answer before it expires. An expiry looks the same as a decline to the requester.'),
  ('meetup_earliest_hour',
   '9'::jsonb,
   'Earliest hour of day (platform timezone) a meetup may start. Edited in Admin, Settings.'),
  ('meetup_latest_end_hour',
   '21'::jsonb,
   'Latest hour of day (platform timezone) a meetup may end. Edited in Admin, Settings.'),
  ('meetup_max_duration_minutes',
   '180'::jsonb,
   'Longest allowed meetup length in minutes. Allowed lengths are 60, 120 and 180. Edited in Admin, Settings.'),
  ('meetup_min_lead_hours',
   '2'::jsonb,
   'A meetup must be requested at least this many hours ahead.'),
  ('meetup_max_lead_days',
   '14'::jsonb,
   'A meetup can be planned at most this many days ahead.'),
  ('meetup_max_changes',
   '2'::jsonb,
   'How many changes to the venue or time the two people can agree on one meetup.'),
  ('meetup_checkin_grace_minutes',
   '30'::jsonb,
   'Minutes after the safe prompt deadline before a missed check-in escalates to trusted contacts and admins.'),
  ('meetup_allow_hotel_public_areas',
   'false'::jsonb,
   'When true, hotel lobbies and hotel restaurants may be added as meetup venues. Default false.'),
  ('meetup_solicitation_strikes',
   '2'::jsonb,
   'Solicitation hits in a meetup thread within 30 days that suspend a person''s meetup access and escalate to admin.'),
  ('trusted_link_ttl_hours',
   '24'::jsonb,
   'Hours a shared plan link for a trusted contact stays readable after the meetup ends.'),
  ('emergency_number',
   '"112"'::jsonb,
   'The emergency number shown on the panic sheet. Edited in Admin, Settings.'),
  ('platform_timezone',
   '"Africa/Lagos"'::jsonb,
   'The timezone meetup windows, reminders and check-ins are calculated in.'),
  ('safety_sla_minutes',
   '10'::jsonb,
   'Minutes a high severity safety incident may sit open before every admin is notified again.')
on conflict (key) do nothing;

-- ---------- 2. Public settings whitelist ----------

create or replace function public.get_public_setting(p_key text)
returns jsonb
language sql
security definer
set search_path = public
as $$
  select value::jsonb
  from platform_settings
  where key = p_key
    and p_key in (
      'connection_fee_ngn',
      'gift_platform_cut_pct',
      'subscription_platform_cut_pct',
      'cashout_min_coins',
      'usd_ngn_rate',
      'bank_name',
      'bank_account_name',
      'bank_account_number',
      'cities',
      'city_coords',
      'preset_vibes',
      'preset_services',
      'watermark_text',
      'refund_pct',
      'boost_cost_coins',
      'referral_reward_companion_coins',
      'referral_reward_client_coins',
      'vetting_fee_member_ngn',
      'vetting_fee_companion_ngn',
      'vetting_valid_months',
      'meetups_launched',
      'emergency_number',
      'meetup_earliest_hour',
      'meetup_latest_end_hour',
      'meetup_max_duration_minutes'
    )
$$;

grant execute on function public.get_public_setting(text) to anon, authenticated;

-- ---------- 3. Freeze triggers ----------

create or replace function public.guard_legacy_insert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_frozen boolean;
begin
  -- Payment rows for any other purpose (coin top-ups today, the
  -- Verification fee later) are never frozen. Only the legacy
  -- connection fee is. The kind reference stays inside this
  -- branch: connections and board_requests have no kind column.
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

-- connections has no kind column until migration 109, so this
-- trigger freezes every insert into connections while the freeze
-- is on. When 109 lands, meetup threads are inserted with
-- kind = 'meetup' and this guard is revisited in that migration.
drop trigger if exists connections_legacy_freeze on public.connections;
create trigger connections_legacy_freeze
  before insert on public.connections
  for each row execute function public.guard_legacy_insert();

drop trigger if exists board_requests_legacy_freeze on public.board_requests;
create trigger board_requests_legacy_freeze
  before insert on public.board_requests
  for each row execute function public.guard_legacy_insert();

drop trigger if exists card_payments_legacy_freeze on public.card_payments;
create trigger card_payments_legacy_freeze
  before insert on public.card_payments
  for each row execute function public.guard_legacy_insert();

drop trigger if exists crypto_payments_legacy_freeze on public.crypto_payments;
create trigger crypto_payments_legacy_freeze
  before insert on public.crypto_payments
  for each row execute function public.guard_legacy_insert();

-- ---------- 4. Close the public presence read ----------

drop policy if exists "Public map pins are visible to everyone" on public.provider_presence;
