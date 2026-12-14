# HuliHoot

Offline-first, privacy-preserving visual sound awareness PWA for desktop and mobile. Built with React, TypeScript, Vite, Tailwind CSS, on-device WebAssembly MediaPipe YAMNet, and deterministic 32-band DSP calibration.

## Quick Start

```bash
pnpm install
pnpm dev
pnpm build
```

## Verification Commands

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm verify:model
pnpm verify:prod
```

## Architecture

- **On-Device Audio Classification**: Runs MediaPipe YAMNet WASM (`public/models/`) alongside deterministic 32-band DSP filtering inside a dedicated Web Worker, keeping UI rendering responsive and raw audio in volatile memory.
- **Local Storage**: Persists alert history, sensitivity settings, and custom 32-band sound signatures locally in IndexedDB.
- **Multi-Modal Alerts**: Delivers visual banners, screen flash, OLED standby wake cues, browser notifications, and mobile vibration patterns.
- **Optional Cloud Sync**: Supports opt-in, metadata-only Supabase sync for alert history and irreversible 32-band vectors (never raw audio). See [supabase/README.md](./supabase/README.md) for schema and setup.

## Production Deployment

Deploy as a static HTTPS site on Vercel using the repository's [vercel.json](./vercel.json) (which sets immutable model/WASM caching, service worker and manifest revalidation, security headers, and SPA rewrites).

- **Optional environment variables**: Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in Vercel project settings to enable opt-in cloud sync.
- **Guest Mode default**: When those variables are unset, HuliHoot runs 100% locally in offline Guest Mode with zero external runtime requests.

## Real-Device Release Checklist

Verify on both a **Laptop** and **Android Chrome standalone PWA** (installed via "Add to Home screen"):

- [ ] **Wooden door knocks vs. desk noise**: Triggers reliably on wooden door knocks while ignoring keyboard typing and mouse clicks.
- [ ] **Ringtone / appliance beep**: Detects phone ringtones and high-pitched beeps cleanly.
- [ ] **Fan / music suppression**: Stays quiet under steady fan noise and background music without false positives.
- [ ] **Airplane Mode cold reload**: Closes and reopens the installed PWA offline with Airplane Mode enabled; app shell and YAMNet WASM load from cache and continue monitoring.
- [ ] **Optional Supabase sync** *(when configured)*: Sign in, verify metadata/vector sync, test data export, and verify account deletion clears remote data.

## Privacy & Attribution

- Microphone audio is processed solely in volatile browser memory (~40 ms ring buffers) and never recorded or uploaded.
- Optional Supabase sync stores only explicit opt-in alert metadata and irreversible 32-band numeric sound vectors.
- Third-party model and library attributions live in [NOTICE.md](./NOTICE.md).
