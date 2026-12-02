-- 103: Live host standing settings (Phase 5 wave 2, pack 5.2).
--
-- One row per Companion holding the live settings that belong to
-- her, not to one session: her saved goal presets (up to three,
-- the room's goal panel fills its form from them), the guest
-- policy her next lives start with (the start and schedule
-- routes read it when they create the session row; the room can
-- still change the policy for that one live), and her replay
-- default (recorded now, ahead of replays opening in wave 3;
-- sessions keep carrying their own replay_mode from migration
-- 092, this is only her standing choice).
--
-- Goal presets are validated and fence-scanned by
-- /api/live/host-settings before they land here; the jsonb shape
-- is an array of { giftId, targetQty, targetCoins, rewardText }
-- with the same rules the goal route enforces (a gift preset
-- carries a quantity, a coin preset carries a coin target).
--
-- HOW TO APPLY: open the Supabase dashboard for this project, go
-- to the SQL editor, paste this entire file, and run it. Safe to
-- run more than once.

create table if not exists public.live_host_settings (
  host_id uuid primary key references public.profiles(id) on delete cascade,
  goal_presets jsonb not null default '[]'::jsonb,
  guest_policy_default text not null default 'off'
    check (guest_policy_default in ('off', 'audio', 'video')),
  replay_mode text not null default 'off'
    check (replay_mode in ('off', 'free', 'coins', 'fans')),
  replay_coins int not null default 0
    check (replay_coins >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.live_host_settings enable row level security;

-- Her standing settings are hers alone: she reads and writes her
-- own row, nobody else's, and never anonymously. Routes that act
-- for her (start, schedule, summary, center) read through the
-- service role after their own host checks.
drop policy if exists "live_host_settings_select_own" on public.live_host_settings;
create policy "live_host_settings_select_own"
  on public.live_host_settings for select to authenticated
  using (host_id = auth.uid());

drop policy if exists "live_host_settings_insert_own" on public.live_host_settings;
create policy "live_host_settings_insert_own"
  on public.live_host_settings for insert to authenticated
  with check (host_id = auth.uid());

drop policy if exists "live_host_settings_update_own" on public.live_host_settings;
create policy "live_host_settings_update_own"
  on public.live_host_settings for update to authenticated
  using (host_id = auth.uid())
  with check (host_id = auth.uid());

drop policy if exists "live_host_settings_delete_own" on public.live_host_settings;
create policy "live_host_settings_delete_own"
  on public.live_host_settings for delete to authenticated
  using (host_id = auth.uid());

grant select, insert, update, delete on public.live_host_settings to authenticated;
grant select, insert, update, delete on public.live_host_settings to service_role;
