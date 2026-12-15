# Third-Party Models & External Resources Attribution

HuliHoot runs 100% locally in the browser by default in offline Guest Mode with zero external runtime API calls and zero audio uploads (optional opt-in Supabase sync stores metadata and 32-band vectors only). The following open-source models and libraries are bundled or self-hosted in this repository:

## On-Device Audio Classification Model & Runtime
- **YAMNet (`public/models/yamnet.tflite`)**: Pre-trained AudioSet 521-class audio event classifier (MobileNetV1 depthwise-separable CNN) published by Google Research / TensorFlow / MediaPipe under the **Apache License 2.0**.
  - Source: `https://storage.googleapis.com/mediapipe-models/audio_classifier/yamnet/float32/1/yamnet.tflite`
- **MediaPipe Tasks Audio (`@mediapipe/tasks-audio` + `public/models/audio_wasm_*`)**: WebAssembly inference runtime published by Google MediaPipe under the **Apache License 2.0**.

## Application Frameworks & Tooling
- **React & React DOM** — MIT License
- **Vite & `@vitejs/plugin-react`** — MIT License
- **Tailwind CSS v4** — MIT License
- **`vite-plugin-pwa` / Google Workbox** — MIT License
- **Solar Icons (`@iconify-json/solar`)** — Creative Commons Attribution 4.0 International (CC BY 4.0); curated offline SVG subset compiled into `src/ui/icons/iconRegistry.ts`
- **Lucide Icons (`lucide-react`)** — ISC License
- **QRCode (`qrcode`)** — MIT License
- **jsQR (`jsqr`)** — Apache License 2.0
- **Supabase JS (`@supabase/supabase-js`)** — MIT License
- **Vitest** — MIT License
