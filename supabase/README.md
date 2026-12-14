# HuliHoot Optional Supabase Cloud Sync & Cross-Device Relay Setup

HuliHoot runs 100% locally in offline Guest Mode by default when `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` are left blank.

## 1. Apply Database Migrations (Optional Cloud Sync)

To enable optional metadata-only cloud sync on a Supabase project:

1. Link your Supabase project and push all migrations (`001` and `002`):
   ```bash
   supabase link --project-ref <your-project-ref>
   supabase db push
   ```
   (Or run `supabase/migrations/001_hoot_privacy_schema.sql` followed by `supabase/migrations/002_hoot_v2_customization.sql` directly in the Supabase SQL Editor.)

2. Copy `.env.example` to `.env.local` and set:
   ```env
   VITE_SUPABASE_URL=https://<your-project-ref>.supabase.co
   VITE_SUPABASE_ANON_KEY=<your-anon-or-publishable-key>
   ```

## 2. Migrations Overview

- **`001_hoot_privacy_schema.sql`** — Creates the base metadata-only tables (`public.user_preferences`, `public.alert_logs`, `public.custom_sound_vectors`) and security invariants:
  - Zero raw audio, blob, or transcript columns.
  - `custom_sound_vectors.vector_32` enforces `array_length(vector_32, 1) = 32`.
  - Row-Level Security (`(select auth.uid()) = user_id`) enabled on all tables for `authenticated` only; `anon` has zero table privileges.
  - `public.delete_my_account()` deletes all user metadata rows and the `auth.users` account for `auth.uid()`.

- **`002_hoot_v2_customization.sql`** — Idempotent v2 schema upgrade preserving all `001` RLS policies and `public.delete_my_account()` invariants:
  - Relaxes the narrow `user_preferences.output_mode` and `alert_logs.trigger_id` check constraints and enforces a safe `trigger_id` format check (`char_length(trigger_id) between 1 and 80 and trigger_id ~ '^[a-z0-9_:-]+$'`) so library sounds and custom categories sync cleanly.
  - Extends `public.user_preferences` with v2 customization fields: `alert_delivery`, `delivery_overrides`, `profiles`, `active_profile_id`, `ignored_classes`, `added_library_sounds`, `accent_color`, `history_limit` (`50 | 200 | 500`), and `terms_accepted_at`.
  - Extends `public.alert_logs` with `category_id` and `source_device_name`.
  - Introduces zero audio, blob, or transcript columns.

## 3. Supabase Realtime Broadcast (Mobile <-> PC Cross-Device Relay)

HuliHoot supports optional Mobile <-> PC cross-device alert relay using **Supabase Realtime Broadcast**:

- **Ephemeral transport (no database writes):** Paired devices exchange alert notifications over a Supabase Realtime Broadcast channel. Relay messages are purely transient pub/sub events and are never persisted in Postgres unless you separately enable Cloud Sync.
- **End-to-end client-side encryption:** Alert metadata payloads (sound label, category, timestamp, confidence, source device name) are encrypted in the browser with Web Crypto **AES-GCM** using the pairing secret shared via QR code or pairing code before being sent over Realtime.
- **Zero audio over the wire:** Only compact encrypted alert metadata is broadcast; microphone PCM stays on the listening device in volatile memory.
- **Project configuration:** Ensure **Realtime** is enabled in your Supabase project settings (enabled by default on new Supabase projects). Because Broadcast does not use Postgres logical replication, no additional Realtime publication tables need to be enabled.
