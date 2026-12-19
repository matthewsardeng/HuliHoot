<p align="center">
  <img src="./docs/media/hulihoot-banner.svg" alt="HuliHoot: Visual and vibration alerts for everyday sounds in your browser, completely private and offline" width="100%" />
</p>

<p align="center">
  <a href="https://hulihoot.vercel.app"><img src="https://img.shields.io/badge/Try%20HuliHoot-B45309?style=flat&logo=vercel&logoColor=white" alt="Try HuliHoot" /></a>
  <a href="./docs/USER_GUIDE.md"><img src="https://img.shields.io/badge/User%20Guide-161616?style=flat&logo=readthedocs&logoColor=white" alt="User Guide" /></a>
  <a href="./supabase/README.md"><img src="https://img.shields.io/badge/Optional%20Cloud%20Setup-3ECF8E?style=flat&logo=supabase&logoColor=white" alt="Optional Cloud Setup" /></a>
  <a href="./NOTICE.md"><img src="https://img.shields.io/badge/Third--Party%20Notices-595854?style=flat&logo=opensourceinitiative&logoColor=white" alt="Third-Party Notices" /></a>
</p>

> **Concept Preview:** HuliHoot is an early prototype built to show how private sound awareness can work directly in a browser, and to serve as a starting point for a fuller future project. Detection is not 100% accurate and depends on your microphone, distance, and room noise. HuliHoot is an everyday helper only and does not replace a certified smoke, fire, or carbon monoxide alarm.

## Preview

https://github.com/user-attachments/assets/f2d334a3-5074-4fa4-a6c3-1f3c67a02a6e

## What HuliHoot Does

- **Turns room sounds into clear alerts:** Listens for doorbells, knocks, phone rings, alarms, and other everyday sounds, then alerts you with screen flashes, phone vibration, chimes, or browser notifications.
- **Keeps your audio 100% private:** All listening happens directly on your device. HuliHoot never records, saves, or uploads your microphone audio.
- **Works without internet or an account:** Open the app and use it right away offline, with no sign-up required.
- **Learns custom sounds in 2 seconds:** Teach HuliHoot a specific doorbell, timer, or appliance beep without ever saving a recording of it.
- **Alerts your computer from your phone:** Leave your phone near a door and pair it with your PC using a QR code or 6-letter code so alerts pop up on your screen while you wear headphones.

## How to Try It

1. Open [hulihoot.vercel.app](https://hulihoot.vercel.app) in your browser.
2. Allow microphone access and tap **Start listening**.
3. Open **Options and tuning** to calibrate your room for better accuracy, or install HuliHoot to your home screen for offline use.

## Requirements

- Any modern browser (Chrome, Edge, Firefox, or Safari) on desktop or mobile with a microphone.
- Works best over HTTPS (or `localhost` when running locally).

## Guides & Docs

- [User Guide](./docs/USER_GUIDE.md): Step-by-step walkthrough for setup, profiles, custom sounds, phone-to-PC pairing, and troubleshooting.
- [Optional Cloud Setup](./supabase/README.md): Developer guide for setting up optional account sync and cross-device relay with Supabase.
- [Third-Party Notices](./NOTICE.md): Open-source models and libraries used in HuliHoot.

## Running Locally & Verification

Requires Node.js 22+ and `pnpm`.

```bash
pnpm install
pnpm dev
```

To run the full verification suite:

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm verify:model
pnpm verify:prod
```

## License

Licensed under the MIT License (`MIT`). See [LICENSE](./LICENSE).
