# Matt Track Roadmap (`track/matt-core`)

Target pace: **6 sessions (M1–M6), ~25–35 min each (< 3.5 hours total)**.
Each session completes **strictly ONE milestone**, sweeps for overlooked bugs/edge cases, runs real verification, updates Graphify, and commits cleanly.

## Exclusive File Ownership
- Write allowed: `src/engine/`, `src/audio/`, `src/alerts/`, `src/storage/`, `src/supabase/`, `supabase/`, `scripts/`, `vercel.json`, `vite.config.ts`, `package.json`, `src/App.tsx`, `docs/roadmap/matt-state.json`
- Do NOT edit Keon's paths (`src/ui/`, `src/styles/`, `public/icons/`) until M4 integration (and only wire `src/App.tsx` in M4).

---

## Milestones

### M1 — Deep `SoundMonitor` + Web Worker + Low-Mid Knock Physics
- **Goal:** Fix Door Knock false alarms (typing/clicks) and dead-tuning bug, and move YAMNet + DSP off the main UI thread.
- **Changes:**
  - `src/audio/dspEngine.ts`: Add low-mid (`120–900 Hz`) vs. high-frequency (`2.5–8 kHz`) spectral ratio (`lowMidDominanceDb`) so wooden door/desk knocks pass (`>= 4 dB`) while high-frequency keyboard typing/mouse clicks are rejected.
  - `src/audio/fusionEngine.ts`: Remove the hard `thresholdOffsets.knock < 0.24` cutoff; support reversible per-trigger `sensitivityOffset` (`-0.20` to `+0.20`, step `0.04`) + Undo; stop generic `Tap`/`Wood` from firing without low-mid dominance.
  - `src/engine/audioWorker.ts`: Run `YamnetRunner` + `DspWindowTracker` + `HybridFusionEngine` off the main thread using transferable `Float32Array` PCM chunks (with automatic main-thread fallback if module Workers are unavailable).
  - `src/engine/soundMonitor.ts`: Single deep facade encapsulating `MicStreamManager`, `audioWorker`, calibration, 2s custom teach, and throttled telemetry subscription.
  - `src/audio/__tests__/`: Add tests proving typing/clicks produce `0` knock alerts, low-mid wooden knocks pass, reversible sensitivity + Undo work without ever hard-killing knock detection.
- **Proof Gate:** `pnpm typecheck && pnpm test && pnpm build && pnpm verify:model` all PASS; worker inference `< 25 ms` avg; zero regressions across 8/8 real YAMNet WASM cases.

### M2 — Local `IndexedDB` Persistence + Multi-Modal Alert Dispatcher
- **Goal:** Persist user tuning/custom vectors locally (zero raw audio) and ship reliable multi-modal desktop + Android alerts.
- **Changes:**
  - `src/storage/hootDb.ts`: `IndexedDB` wrapper storing preset, reversible sensitivity offsets, irreversible 32-band custom vectors (never audio blobs), and local alert metadata log + `clearLocalAlerts()`.
  - `src/alerts/alertDispatcher.ts`: Desktop OS Notifications (with denied-permission fallback), distinct Android `navigator.vibrate` patterns per trigger, favicon/document-title flash, optional gentle Web Audio headphone chime wired to the 1.5s self-mute gate, and `Screen Wake Lock` manager with `visibilitychange` re-acquisition.
  - `src/storage/__tests__/hootDb.test.ts` & `src/alerts/__tests__/alertDispatcher.test.ts`: Verify zero audio blobs stored, 1.5s self-mute loop prevention, and clean fallback when Notification/WakeLock/Vibrate APIs are unavailable.
- **Proof Gate:** `pnpm typecheck && pnpm test && pnpm build` PASS; zero uncaught errors in headless browser when Notification/WakeLock APIs are denied or absent.

### M3 — Privacy-First Supabase Integration + `LiveHootAdapter`
- **Goal:** Add opt-in Supabase accounts + metadata-only cloud sync while keeping 100% offline Guest Mode untouched.
- **Changes:**
  - `supabase/migrations/001_hoot_privacy_schema.sql`: Tables `user_preferences`, `alert_logs` (metadata only—no audio/transcript columns), `custom_sound_vectors` (`CHECK (array_length(vector_32, 1) = 32)`), strict RLS (`auth.uid() = user_id`), and `delete_my_account()` RPC.
  - `src/supabase/client.ts` & `src/supabase/accountSync.ts`: Graceful no-op Guest Mode when env vars are missing or user is offline/signed out; Email sign-in/sign-up/sign-out; explicit `cloudSyncConsent` gate (blocks all cloud writes when false); 1-click JSON data export; 1-click Delete Cloud Logs; 1-click Delete Account.
  - `src/engine/liveAdapter.ts`: Implements `HootController` uniting `SoundMonitor`, `AlertDispatcher`, `hootDb`, and `AccountSync` (throttled `requestAnimationFrame` snapshot emission).
  - Unit tests verifying `cloudSyncConsent = false` blocks all Supabase writes and Guest Mode sends `0` network requests.
- **Proof Gate:** `pnpm typecheck && pnpm test && pnpm build` PASS; apply migration cleanly if Supabase credentials/MCP are linked, or document exact `supabase db push` step cleanly; `pnpm verify:model` confirms `0` external network requests in Guest Mode.

### M4 — Clean Integration Merge (`track/keon-ui` -> `main`) & Full App Wiring
- **Goal:** Merge Keon's completed UI branch cleanly into `main` and connect `<HootShell controller={liveAdapter} />`.
- **Changes:**
  - Verify `track/keon-ui` has zero edits outside Keon's paths; merge `track/matt-core` and `track/keon-ui` into `main`.
  - Wire `src/App.tsx` to instantiate `LiveHootAdapter` (keeping `ModelBench` accessible only via the Diagnostics toggle inside Keon's Tuning Sheet, and `?mock=1` query param for UI regression testing).
  - Run `graphify update` and verify clean bundle + PWA precache manifest includes Keon's new icons.
- **Proof Gate:** `pnpm typecheck && pnpm test && pnpm build` PASS with zero merge conflicts and zero console errors on live load.

### M5 — Automated Agent Production Verification (Playwright / Brave / Offline / RLS)
- **Goal:** Run exhaustive automated production checks covering performance, offline PWA, accessibility, and privacy.
- **Changes:**
  - `scripts/verify-production.mjs` (`pnpm verify:prod`): Exercises desktop (`1280px`) and mobile (`360px`) layouts, verifies `0 px` overflow, keyboard Tab traversal + visible focus rings, `prefers-reduced-motion`, zero gradients / zero ALL-CAPS subheadings, real Web Worker 8/8 YAMNet inference, **Airplane Mode cold reload**, Guest Mode `0` external requests, and saves proof screenshots under `.tmp-verify/`.
  - Fix every bug or warning surfaced before marking M5 done.
- **Proof Gate:** `pnpm typecheck && pnpm test && pnpm build && pnpm verify:model && pnpm verify:prod` all report `VERIFIED` with `0` console/page errors.

### M6 — Human & User Testing Fixes + Final Vercel Production Release
- **Goal:** Run real-device Laptop + Android PWA human testing (real wooden door knocks vs. typing/mouse clicks, ringtone/beep, fan/music, Airplane Mode reload, Supabase login/export/delete, 3–5 unguided testers), fix any real-world UX or threshold issues, and cut final submission build.
- **Changes:**
  - Apply threshold/UX refinements from real human testing log.
  - Final deslop pass (`git diff`, zero temp files, clean `README.md` + `NOTICE.md`).
  - Push `main` -> verify live Vercel HTTPS production URL on desktop & installed Android PWA.
- **Proof Gate:** Live Vercel URL verified on desktop + Android Chrome standalone PWA (including Airplane Mode reload); all automated checks green; submission folder ready.
