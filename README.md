<p align="center">
  <img src="./docs/media/hulihoot-banner.png" alt="HuliHoot: visual and vibration alerts for everyday sounds in your browser" width="100%" />
</p>

<p align="center">
  <a href="https://hulihoot.vercel.app"><img src="https://img.shields.io/badge/Try%20HuliHoot-B45309?style=flat&logo=vercel&logoColor=white" alt="Try HuliHoot" /></a>
  <a href="./docs/USER_GUIDE.md"><img src="https://img.shields.io/badge/User%20Guide-161616?style=flat&logo=readthedocs&logoColor=white" alt="User Guide" /></a>
  <a href="./supabase/README.md"><img src="https://img.shields.io/badge/Optional%20Cloud%20Setup-3ECF8E?style=flat&logo=supabase&logoColor=white" alt="Optional Cloud Setup" /></a>
  <a href="./NOTICE.md"><img src="https://img.shields.io/badge/Third--Party%20Notices-595854?style=flat&logo=opensourceinitiative&logoColor=white" alt="Third-Party Notices" /></a>
</p>

> **Concept preview:** HuliHoot is an early prototype for private, in-browser sound awareness. Accuracy depends on your microphone, distance, and room noise. It is an everyday helper and does not replace a certified smoke, fire, or carbon monoxide alarm.

## Preview

https://github.com/user-attachments/assets/2bd5f451-4efe-4761-9c40-55cdd7555f93

## What HuliHoot does

- **Turns room sounds into clear alerts:** Listens for doorbells, knocks, phone rings, and alarms, then alerts you with screen flashes, vibration, chimes, or browser notifications.
- **Keeps audio private:** All listening runs on your device. Microphone audio is never recorded, saved, or uploaded.
- **Works offline without an account:** Open and use immediately with no sign-up required.
- **Learns custom sounds in 2 seconds:** Teach a specific doorbell, timer, or appliance beep without saving a recording.
- **Pairs phone to PC:** Leave your phone near a door and link it via QR or 6-letter code so alerts pop up while you wear headphones.

## How to try it

1. Open [hulihoot.vercel.app](https://hulihoot.vercel.app) in your browser.
2. Allow microphone access and tap **Start listening**.
3. Open **Options and tuning** to calibrate your room, or install HuliHoot to your home screen for offline use.

## Requirements

- Any modern browser (Chrome, Edge, Firefox, or Safari) on desktop or mobile with a microphone.
- HTTPS (or `localhost` when running locally).

## Guides

- **User guide:** Setup, profiles, custom sounds, phone-to-PC pairing, and troubleshooting ([docs/USER_GUIDE.md](./docs/USER_GUIDE.md)).
- **Optional cloud setup:** Account sync and relay via Supabase ([supabase/README.md](./supabase/README.md)).
- **Third-party notices:** Open-source models and libraries ([NOTICE.md](./NOTICE.md)).

<details>
<summary>Running locally and verification</summary>

Requires Node.js 22+ and `pnpm`.

```bash
pnpm install
pnpm dev
```

Run the full verification suite:

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm verify:model
pnpm verify:prod
```

</details>

## License

Licensed under the MIT License (`MIT`). See [LICENSE](./LICENSE).
