# HuliHoot User Guide

HuliHoot is an offline-first, browser-based visual sound awareness app. It listens through your device microphone on-device using MediaPipe YAMNet and deterministic 32-band DSP, then alerts you with visual cues, vibration, chimes, or browser notifications.

> **Concept preview notice:** HuliHoot is an early-stage prototype demonstrating private, on-device sound awareness in the browser. Detection accuracy depends on your microphone, distance, and room acoustics. HuliHoot is an assistive aid only and does not replace certified smoke, fire, or carbon monoxide alarms.

## Quick start

1. Open [HuliHoot](https://hulihoot.vercel.app) in a modern browser over HTTPS (or `localhost` when running locally).
2. Tap **Start listening** and grant microphone permission when prompted.
3. Open **Options and tuning** (sliders icon in the top bar) and run **Calibrate room** while the room is quiet for 3 seconds.
4. Tap **Customize sounds & history** on the main screen to pick a profile, toggle sounds, or tune per-sound sensitivity.

## Profiles and Focus Mode

- **Focus Mode:** Enabled by default to keep the main view calm and distraction-free, showing only the listening status, waveform, and active alerts.
- **Built-in profiles:** Expand **Customize sounds & history** to switch between **Everyday**, **Gaming**, **Sleep**, and **Deep Focus**, or save your own custom profile.
- **Per-sound sensitivity:** Use the minus and plus buttons on any sound card to make a sound more or less sensitive in your room.
- **Reset preferences:** Open **Options and tuning** and scroll to **Reset preferences** to restore default room type, profiles, sensitivity, alert delivery, and ignored noises. Alert history and taught sounds are preserved.

## Alert delivery and Desk Standby

Open **Options and tuning** to configure how alerts reach you:

- **Visual flash:** Highlights screen edges when a sound is detected.
- **Chime:** Plays a synthesized alert tone (useful if you want a distinct cue over headphones).
- **Vibration:** Triggers haptic patterns on supported mobile devices.
- **System notifications:** Sends browser/OS notifications (requires granting notification permission).
- **Desk Standby:** Tap the phone icon in the top bar (or press `S` on desktop) for a high-contrast black OLED standby screen that keeps the display awake and wakes on alerts.

## Teaching custom sounds

You can teach HuliHoot to recognize a specific doorbell, kettle whistle, or appliance chime:

1. Expand **Customize sounds & history** and tap **Add sounds**, then **Teach a sound**.
2. Name the sound and choose an icon.
3. Record a 2-second sample while making the sound clearly near the microphone.
4. HuliHoot stores only an irreversible 32-band spectral vector locally (never playable audio).

Tip: Run **Calibrate room** first so background hum is excluded from the custom sound vector.

## Pairing a phone and PC

HuliHoot supports encrypted cross-device alert relay so a phone placed near a doorway can alert your computer:

1. Tap the link icon in the top bar to open **Pair a device**.
2. Choose **Listener** on the device near the sound source and **Receiver** on the device where you want to see alerts (or **Both**).
3. Create a room on one device and scan the QR code or enter the 6-character code on the other.
4. Alert metadata is encrypted client-side with Web Crypto AES-GCM using the room pairing secret. Raw audio never leaves the listening device.

Note: End-to-end relay encryption requires a secure HTTPS context (or `localhost`).

## Accuracy and troubleshooting

- **Run Mic Check:** In **Options and tuning**, use **Mic check** to record a 3-second local playback clip and confirm your browser is receiving clear audio at a healthy level.
- **Choose the right room type:** Select **Quiet**, **Fan or AC**, or **Loud room** in **Options and tuning** to suppress steady background noise.
- **Mark false alarms:** Tap **False alarm** on an alert card to tighten detection for that sound, or tap **Undo** to revert.
- **Background tabs on mobile:** Mobile operating systems may suspend microphone capture if the browser tab is backgrounded. Installing HuliHoot as a standalone PWA ("Add to Home screen") and enabling **Prevent sleep** improves reliability.
- **HTTPS required:** Browsers block microphone access and Web Crypto AES-GCM on plain HTTP origins. Always use HTTPS or `localhost`.

## Desktop keyboard shortcuts

| Key | Action |
| :--- | :--- |
| `L` | Start or stop listening |
| `S` | Open Desk Standby screen |
| `?` | Open or close the User Guide |
| `Esc` | Dismiss active alert or close open dialog |

Shortcuts are automatically ignored while typing inside text inputs or forms.

## Privacy and data control

- **Guest Mode (default):** Runs 100% locally in your browser with zero external network requests. Preferences, alert history, and custom 32-band vectors stay in IndexedDB.
- **Zero raw audio:** Live microphone samples stay in short (~40 ms) volatile memory buffers and are never recorded, saved, or uploaded.
- **Optional Cloud Sync:** When configured with Supabase, you can opt in to sync non-audio metadata across devices, export your data as JSON, delete cloud logs, or permanently delete your account from **Account and privacy**.
