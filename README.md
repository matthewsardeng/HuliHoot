# Hoot *(Working Title)* — On-Device Sound Awareness PWA

**Hoot** is an installable, offline-capable Progressive Web App (PWA) that alerts headphone wearers and Deaf/hard-of-hearing users to nearby real-world sounds (*Door Knock, Doorbell/Ringtone, Alarm/Appliance Beep, opt-in Clap/Call, or a 2-second custom learned sound*) — with **zero audio recording, zero cloud uploads, and full Airplane-Mode operation**.

> To rename the app before final submission, update `src/config/brand.ts` (updates both the UI and generated PWA manifest).

## Architecture (Phase 0 + Phase 1)

- **On-Device Edge AI (`src/audio/yamnetRunner.ts`):** Self-hosted `@mediapipe/tasks-audio` WASM + `public/models/yamnet.tflite` (521-class AudioSet model, ~4 MB) precached by the PWA Service Worker for 0-byte offline operation.
- **Deterministic DSP (`src/audio/dspEngine.ts`):** Pure TypeScript radix-2 FFT, 32 log-spaced frequency bands (80 Hz–7.6 kHz), 3-second per-band room calibration, rolling EMA adaptive floor, SNR/crest/tonality checks, clipping guard, and irreversible 2-second 32-band custom spectral fingerprint matcher.
- **Hybrid Fusion Engine (`src/audio/fusionEngine.ts`):** Curated 4-trigger mapping with AudioSet parent-class disambiguation (`Alarm` vs `Telephone`/`Doorbell`), active background-noise suppression (`Music`, `Speech`, `AC/Fan`, `Traffic`), 4s per-trigger cooldown, 1.5s self-mute gate, and 1-tap `"False alarm?"` (`+8%`) local threshold tuner.
- **Live Model Test Bench (`src/bench/ModelBench.tsx`):** Human + agent verification surface with live SNR/Top-5 YAMNet telemetry, 8-case automated real-WASM self-test, `.wav`/`.mp3` file probe, hardware kill-switch (`track.stop()`), and persistent Laptop/Android 6-case Go/No-Go scorecard.

## Quick Start

```bash
pnpm install
pnpm sync:models   # Syncs local MediaPipe WASM binaries & verifies public/models/yamnet.tflite
pnpm dev           # Local dev server (localhost supports microphone capture)
```

## Verification Commands

```bash
pnpm typecheck     # Strict TypeScript check
pnpm test          # Deterministic Vitest DSP + Hybrid Fusion suite (24 tests)
pnpm build         # Production PWA build with offline Service Worker precaching
pnpm verify:model  # Real headless Chromium/Brave verification of compiled YAMNet WASM + offline reload
```

## Android Phone Testing (Vercel HTTPS)

Android Chrome requires HTTPS for `getUserMedia` microphone access and PWA installation:
1. Push this repository to GitHub and import into Vercel (preset: Vite, build command: `pnpm build`, output: `dist`).
2. Open the Vercel HTTPS URL in Android Chrome, install to Home Screen, run the **8-Case Real YAMNet Self-Test**, arm the live mic, and complete the **6-Case Hardware Scorecard** (including Airplane-Mode reload).

See [`NOTICE.md`](./NOTICE.md) for third-party model and open-source attributions.
