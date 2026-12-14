-- Hoot v2 Customization & Metadata Migration (Idempotent, Metadata Only)
-- Extends user_preferences and alert_logs while preserving all 001 RLS policies
-- and public.delete_my_account() invariants.

do $$
declare
  v_constraint record;
begin
  -- Drop narrow output_mode check constraint(s) on public.user_preferences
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

  -- Drop narrow trigger_id check constraint(s) on public.alert_logs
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

-- Re-add safe, flexible trigger_id validation constraint on public.alert_logs
alter table public.alert_logs
  drop constraint if exists alert_logs_trigger_id_format_check;

alter table public.alert_logs
  add constraint alert_logs_trigger_id_format_check
  check (char_length(trigger_id) between 1 and 80 and trigger_id ~ '^[a-z0-9_:-]+$');

-- Extend public.user_preferences with v2 customization & profile columns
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

-- Extend public.alert_logs with v2 category and source device metadata columns
alter table public.alert_logs
  add column if not exists category_id text not null default 'doors',
  add column if not exists source_device_name text not null default '';
