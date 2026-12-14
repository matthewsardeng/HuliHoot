# Hoot Optional Supabase Cloud Sync Setup

Hoot runs 100% locally in offline Guest Mode by default when `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` are left blank.

To enable optional metadata-only cloud sync on a Supabase project:

1. Link your Supabase project and push the migration:
   ```bash
   supabase link --project-ref <your-project-ref>
   supabase db push
   ```
   (Or run `supabase/migrations/001_hoot_privacy_schema.sql` directly in the Supabase SQL Editor.)

2. Copy `.env.example` to `.env.local` and set:
   ```env
   VITE_SUPABASE_URL=https://<your-project-ref>.supabase.co
   VITE_SUPABASE_ANON_KEY=<your-anon-or-publishable-key>
   ```

3. Security invariants enforced by `001_hoot_privacy_schema.sql`:
   - Zero raw audio, blob, or transcript columns.
   - `custom_sound_vectors.vector_32` enforces `array_length(vector_32, 1) = 32`.
   - Row-Level Security (`(select auth.uid()) = user_id`) enabled on all tables for `authenticated` only; `anon` has zero table privileges.
   - `public.delete_my_account()` deletes all user metadata rows and the `auth.users` account for `auth.uid()`.
