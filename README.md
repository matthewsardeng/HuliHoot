# Hoot

Offline-first, privacy-preserving visual sound awareness PWA for desktop and mobile. Built with React, TypeScript, Vite, Tailwind CSS, local WebAssembly MediaPipe YAMNet, and deterministic DSP calibration.

## Quick Start

```bash
pnpm install
pnpm dev
```

## Verification Commands

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm verify:model
```

## Parallel Development Tracks

Both tracks share a single typed interface in `src/contracts/hootContract.ts` (with `MockHootAdapter` for isolated UI work) so backend/audio and frontend work never conflict:

- **`track/matt-core`** — Web Worker `SoundMonitor`, low-mid knock physics, `IndexedDB`, multi-modal alerts, opt-in metadata-only Supabase sync, and production verification (`docs/roadmap/ROADMAP_MATT.md` & `docs/roadmap/PROMPT_MATT.md`).
- **`track/keon-ui`** — Flat HCI minimalist interface, brand mark & PWA icons, responsive desktop/mobile sheets, OLED standby, and accessibility (`docs/roadmap/ROADMAP_KEON.md` & `docs/roadmap/PROMPT_KEON.md`).

## Privacy & Attribution

- Microphone audio is processed solely in volatile browser memory (~40 ms ring buffers) and never recorded or uploaded.
- Optional Supabase sync stores only explicit opt-in alert metadata and irreversible 32-band numeric sound vectors.
- Third-party model and library attributions live in [NOTICE.md](./NOTICE.md).
