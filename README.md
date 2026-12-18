<p align="center">
  <img src="./docs/media/hulihoot-banner.png" alt="HuliHoot: Private, offline-first visual sound awareness in your browser using on-device AI and DSP" width="100%" />
</p>

<p align="center">
  <a href="https://hulihoot.vercel.app">Live Demo</a> |
  <a href="./docs/USER_GUIDE.md">User Guide</a> |
  <a href="./supabase/README.md">Supabase Setup</a> |
  <a href="./NOTICE.md">Third-Party Notices</a>
</p>

> **Concept Preview:** HuliHoot is an active prototype demonstrating private, on-device visual sound awareness in the browser, built as the foundation for a fuller future project. Detection accuracy varies with microphone hardware, distance, and room acoustics. HuliHoot is an assistive aid only and does not replace certified smoke, fire, or carbon monoxide alarms.

## Preview

<p align="center">
  <img src="./docs/media/hulihoot-desktop.png" alt="HuliHoot desktop light mode interface" width="68%" />
  <img src="./docs/media/hulihoot-mobile-dark.png" alt="HuliHoot mobile dark mode interface" width="26%" />
</p>

## What HuliHoot Does

- **Classify room sounds on-device:** Runs MediaPipe YAMNet WebAssembly and deterministic 32-band DSP inside a dedicated Web Worker with zero audio uploads.
- **Alert across visual, haptic, and audio channels:** Combines screen edge flashes, OLED Desk Standby, mobile vibration, optional chimes, and OS notifications.
- **Learn custom sounds privately:** Records a 2-second sample locally to create an irreversible 32-band spectral vector without storing playable audio.
- **Relay alerts from phone to PC:** Pairs devices via QR code or 6-character code using client-side Web Crypto AES-GCM encryption over ephemeral broadcast channels.
- **Work offline in Guest Mode:** Runs 100% locally in IndexedDB with zero external runtime requests unless you opt in to Supabase metadata sync.

## Quick Start

Try the hosted PWA at [hulihoot.vercel.app](https://hulihoot.vercel.app), or run it locally:

```bash
pnpm install
pnpm dev
```

Open `http://localhost:5173`, allow microphone access, and tap **Start listening**.

## Requirements

- A modern browser with WebAssembly and `getUserMedia` support (Chrome, Edge, Firefox, or Safari).
- **HTTPS or `localhost`:** Required by browsers for microphone capture, Service Worker offline caching, and Web Crypto AES-GCM device pairing.
- **Optional Cloud Sync / Relay:** Leave `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` empty for 100% offline Guest Mode, or configure Supabase using [supabase/README.md](./supabase/README.md).

## Guides & Docs

- [User Guide](./docs/USER_GUIDE.md): Setup, room calibration, custom sounds, phone-to-PC pairing, keyboard shortcuts, and troubleshooting.
- [Supabase Setup](./supabase/README.md): Optional metadata-only cloud sync schema, RLS policies, and Realtime Broadcast relay.
- [Third-Party Notices](./NOTICE.md): Model and open-source library attributions.

## Development & Verification

Requires Node.js 22+ and `pnpm`.

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm verify:model
pnpm verify:prod
```

## License

Licensed under the MIT License (`MIT`). See [LICENSE](./LICENSE).
