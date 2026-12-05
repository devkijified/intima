-- 112: Standards pass, Phase 1 (integrity and safety).
--
-- One file for the whole phase:
-- 1. Message edits move to the server. Migration 089 granted
--    authenticated update on messages.body and edited_at so the
--    thread page could edit directly; from here edits run through
--    POST /api/chat/edit on the service role after the ownership,
--    window, writable and scan checks, so the column grant goes.
--    The deleted_at grant (delete for everyone) and the
--    delivered_at (089) and read_at (085) grants stay as they are.
-- 2. PPV unlock becomes one atomic function, unlock_ppv_message,
--    with the platform cut read from a new platform_settings key,
--    ppv_platform_cut_pct, seeded with the current effective
--    value (50, the gift cut the old route borrowed).
-- 3. Stories get a private bucket, story-media, and the stories
--    read policy learns the subscribers-only rule: a story shows
--    when it is unexpired and public, or the viewer is the owner,
--    or the viewer holds an effective subscription to the owner.
-- 4. Thread history pagination gets its index (newest first).
-- 5. cron_runs records every cron route run for the admin
--    Cron health card.
-- 6. profiles.hide_previews: the per member switch behind the
--    fixed-copy message pushes (default on).

-- 1. Edits are server-side now.
revoke update (body, edited_at) on public.messages from authenticated;

-- 2. PPV cut setting plus the atomic unlock.
insert into public.platform_settings (key, value, description)
values (
  'ppv_platform_cut_pct',
  '50',
  'Platform cut % on PPV message and post unlocks; the sender keeps the rest.'
)
on conflict (key) do nothing;

create or replace function public.unlock_ppv_message(p_message uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_msg record;
  v_cut integer;
  v_share integer;
  v_ref text;
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;

  select id, connection_id, sender_id, ppv_price_coins, unlocked_by
    into v_msg
    from public.messages
   where id = p_message
   for update;
  if not found or v_msg.ppv_price_coins is null or v_msg.ppv_price_coins <= 0 then
    raise exception 'not_locked';
  end if;
  if v_msg.sender_id = v_uid then
    raise exception 'own_message';
  end if;
  if not exists (
    select 1 from public.connections c
     where c.id = v_msg.connection_id
       and (c.client_id = v_uid or c.provider_id = v_uid)
  ) then
    raise exception 'not_member';
  end if;

  -- Already open for this member: no second charge, ever.
  if v_uid = any (coalesce(v_msg.unlocked_by, '{}'::uuid[])) then
    return 'already_unlocked';
  end if;

  select coalesce(nullif(value #>> '{}', '')::integer, 50)
    into v_cut
    from public.platform_settings
   where key = 'ppv_platform_cut_pct';
  v_cut := least(100, greatest(0, coalesce(v_cut, 50)));
  v_share := floor(v_msg.ppv_price_coins * (100 - v_cut) / 100.0)::integer;
  v_ref := p_message::text || ':' || v_uid::text;

  -- spend_coins raises insufficient_balance, which aborts the
  -- whole transaction: no charge, no credit, no unlock.
  perform * from public.spend_coins(
    v_uid, v_msg.ppv_price_coins, 'ppv_unlock', v_ref, '{}'::jsonb
  );
  if v_share > 0 then
    perform * from public.credit_coins(
      v_msg.sender_id, v_share, 'ppv_receive', v_ref, '{}'::jsonb
    );
  end if;

  update public.messages
     set unlocked_by = coalesce(unlocked_by, '{}'::uuid[]) || v_uid
   where id = p_message;

  return 'unlocked';
end;
$$;

revoke execute on function public.unlock_ppv_message(uuid) from public, anon;
grant execute on function public.unlock_ppv_message(uuid) to authenticated, service_role;

-- 3. Stories: the private bucket and the subscribers-only read rule.
insert into storage.buckets (id, name, public)
values ('story-media', 'story-media', false)
on conflict (id) do nothing;

-- Owners upload into their own folder and manage their own
-- objects. Nobody reads objects directly with the client: media
-- is served through signed URLs minted by the server route.
drop policy if exists story_media_own_insert on storage.objects;
create policy story_media_own_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'story-media'
    and (storage.foldername(name))[1] = auth.uid()::text
  );
drop policy if exists story_media_own_update on storage.objects;
create policy story_media_own_update on storage.objects
  for update to authenticated
  using (
    bucket_id = 'story-media'
    and (storage.foldername(name))[1] = auth.uid()::text
  )
  with check (
    bucket_id = 'story-media'
    and (storage.foldername(name))[1] = auth.uid()::text
  );
drop policy if exists story_media_own_delete on storage.objects;
create policy story_media_own_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'story-media'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- The row itself now hides locked stories from anyone but the
-- owner and her effective subscribers, so a locked story's media
-- reference never reaches a non-member through the app at all.
drop policy if exists "stories_public_read" on public.stories;
create policy "stories_public_read" on public.stories
  for select using (
    expires_at > now()
    and (
      not is_subscribers_only
      or provider_id = auth.uid()
      or exists (
        select 1 from public.subscriptions s
         where s.provider_id = stories.provider_id
           and s.subscriber_id = auth.uid()
           and (
             s.status = 'active'
             or (s.status = 'cancelled' and s.current_period_end > now())
           )
      )
    )
  );

-- 4. Thread history: newest first, keyset on created_at.
create index if not exists messages_connection_created_desc_idx
  on public.messages (connection_id, created_at desc);

-- 5. Cron health.
create table if not exists public.cron_runs (
  id uuid primary key default gen_random_uuid(),
  job text not null,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  ok boolean,
  detail text
);

create index if not exists cron_runs_job_started_idx
  on public.cron_runs (job, started_at desc);

alter table public.cron_runs enable row level security;

drop policy if exists cron_runs_admin_read on public.cron_runs;
create policy cron_runs_admin_read on public.cron_runs
  for select to authenticated
  using (public.is_admin());

grant select on public.cron_runs to authenticated;
grant select, insert, update on public.cron_runs to service_role;

-- 6. Hide previews (default on): message pushes carry fixed copy
-- only, and with this on they do not even name the sender.
alter table public.profiles
  add column if not exists hide_previews boolean not null default true;
