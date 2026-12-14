-- ============================================================================
-- HuliHoot Complete Supabase Setup (Idempotent, Metadata Only — Zero Raw Audio)
-- ============================================================================
-- Paste and run this entire script ONCE in Supabase Dashboard -> SQL Editor.
--
-- After running this SQL:
-- 1. Create the presentation demo account in Supabase Dashboard:
--      Authentication -> Users -> Add user -> Create new user
--      Email:    demo@hulihoot.app
--      Password: <use the VITE_DEMO_PASSWORD configured on Vercel>
--      Check:    "Auto Confirm User" -> Create user
-- 2. (Recommended for live demos) Allow instant new-user sign-ups without email delay:
--      Authentication -> Providers -> Email -> toggle OFF "Confirm email" -> Save
-- 3. Add your live URL(s) under Authentication -> URL Configuration -> Redirect URLs:
--      https://hulihoot.vercel.app
--      https://hulihoot.site (once connected)
-- ============================================================================

-- 1. Base Privacy-First Cloud Sync Schema (001)
create table if not exists public.user_preferences (
  user_id uuid primary key references auth.users (id) on delete cascade,
  preset_id text not null default 'quiet'
    check (preset_id in ('quiet', 'fan_ac', 'noisy_cafe')),
  output_mode text not null default 'visual',
  enabled_triggers jsonb not null default '{"emergency_siren":true,"doorbell":true,"alarm_beep":true,"clap_snap":true,"phone_ring":false,"buzzer":false,"knock":false,"custom":true}'::jsonb,
  sensitivity_offsets jsonb not null default '{}'::jsonb,
  cloud_sync_consent boolean not null default false,
  updated_at timestamptz not null default now()
);

create table if not exists public.alert_logs (
  id text not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  trigger_id text not null,
  label text not null,
  detected_at timestamptz not null,
  confidence double precision not null
    check (confidence >= 0 and confidence <= 1),
  snr_db double precision not null,
  latency_ms double precision not null default 0,
  matched_label text not null default '',
  explanation text not null default '',
  simulated boolean not null default false,
  marked_false_alarm boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (user_id, id)
);

create index if not exists alert_logs_user_detected_idx
  on public.alert_logs (user_id, detected_at desc);

create table if not exists public.custom_sound_vectors (
  id text not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  label text not null,
  vector_32 double precision[] not null
    check (array_length(vector_32, 1) = 32),
  peak_snr_db double precision not null default 0,
  active_frame_count integer not null default 0
    check (active_frame_count >= 0),
  quality text not null default 'good'
    check (quality in ('good', 'too_quiet', 'too_noisy', 'too_short')),
  quality_message text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

create index if not exists custom_sound_vectors_user_updated_idx
  on public.custom_sound_vectors (user_id, updated_at desc);

-- 2. Strict Row Level Security (Users can only access their own metadata)
alter table public.user_preferences enable row level security;
alter table public.alert_logs enable row level security;
alter table public.custom_sound_vectors enable row level security;

revoke all on public.user_preferences from public, anon;
revoke all on public.alert_logs from public, anon;
revoke all on public.custom_sound_vectors from public, anon;

grant select, insert, update, delete on public.user_preferences to authenticated;
grant select, insert, update, delete on public.alert_logs to authenticated;
grant select, insert, update, delete on public.custom_sound_vectors to authenticated;

drop policy if exists "user_preferences_select_own" on public.user_preferences;
create policy "user_preferences_select_own"
  on public.user_preferences for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "user_preferences_insert_own" on public.user_preferences;
create policy "user_preferences_insert_own"
  on public.user_preferences for insert to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "user_preferences_update_own" on public.user_preferences;
create policy "user_preferences_update_own"
  on public.user_preferences for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "user_preferences_delete_own" on public.user_preferences;
create policy "user_preferences_delete_own"
  on public.user_preferences for delete to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "alert_logs_select_own" on public.alert_logs;
create policy "alert_logs_select_own"
  on public.alert_logs for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "alert_logs_insert_own" on public.alert_logs;
create policy "alert_logs_insert_own"
  on public.alert_logs for insert to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "alert_logs_update_own" on public.alert_logs;
create policy "alert_logs_update_own"
  on public.alert_logs for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "alert_logs_delete_own" on public.alert_logs;
create policy "alert_logs_delete_own"
  on public.alert_logs for delete to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "custom_sound_vectors_select_own" on public.custom_sound_vectors;
create policy "custom_sound_vectors_select_own"
  on public.custom_sound_vectors for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "custom_sound_vectors_insert_own" on public.custom_sound_vectors;
create policy "custom_sound_vectors_insert_own"
  on public.custom_sound_vectors for insert to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "custom_sound_vectors_update_own" on public.custom_sound_vectors;
create policy "custom_sound_vectors_update_own"
  on public.custom_sound_vectors for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "custom_sound_vectors_delete_own" on public.custom_sound_vectors;
create policy "custom_sound_vectors_delete_own"
  on public.custom_sound_vectors for delete to authenticated
  using ((select auth.uid()) = user_id);

-- 3. Self-Service Account Deletion RPC
create or replace function public.delete_my_account()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
begin
  v_uid := auth.uid();
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  delete from public.alert_logs where user_id = v_uid;
  delete from public.custom_sound_vectors where user_id = v_uid;
  delete from public.user_preferences where user_id = v_uid;
  delete from auth.users where id = v_uid;
end;
$$;

revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;

-- 4. V2 Customization & Metadata Extensions (002)
do $$
declare
  v_constraint record;
begin
  for v_constraint in
    select c.conname
    from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
    where n.nspname = 'public'
      and t.relname = 'user_preferences'
      and c.contype = 'c'
      and pg_get_constraintdef(c.oid) ilike '%output_mode%'
  loop
    execute format('alter table public.user_preferences drop constraint if exists %I', v_constraint.conname);
  end loop;

  for v_constraint in
    select c.conname
    from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
    where n.nspname = 'public'
      and t.relname = 'alert_logs'
      and c.contype = 'c'
      and pg_get_constraintdef(c.oid) ilike '%trigger_id%'
  loop
    execute format('alter table public.alert_logs drop constraint if exists %I', v_constraint.conname);
  end loop;
end
$$;

alter table public.alert_logs
  drop constraint if exists alert_logs_trigger_id_format_check;

alter table public.alert_logs
  add constraint alert_logs_trigger_id_format_check
  check (char_length(trigger_id) between 1 and 80 and trigger_id ~ '^[a-z0-9_:-]+$');

alter table public.user_preferences
  add column if not exists alert_delivery jsonb not null default '{}'::jsonb,
  add column if not exists delivery_overrides jsonb not null default '{}'::jsonb,
  add column if not exists profiles jsonb not null default '[]'::jsonb,
  add column if not exists active_profile_id text not null default 'everyday',
  add column if not exists ignored_classes text[] not null default '{}'::text[],
  add column if not exists added_library_sounds text[] not null default '{}'::text[],
  add column if not exists accent_color text not null default 'amber',
  add column if not exists history_limit integer not null default 200
    check (history_limit in (50, 200, 500)),
  add column if not exists terms_accepted_at timestamptz;

alter table public.alert_logs
  add column if not exists category_id text not null default 'doors',
  add column if not exists source_device_name text not null default '';
