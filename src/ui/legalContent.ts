export interface LegalMeta {
  effectiveDate: string;
  version: string;
}

export interface LegalSection {
  id: string;
  title: string;
  paragraphs: string[];
  bullets?: string[];
}

export interface PrivacyDataMatrixRow {
  id: 'guest' | 'cloud-sync' | 'cross-device-relay';
  mode: string;
  whereStored: string;
  whatIsStored: string;
  networkActivity: string;
  rawAudio: string;
  userControl: string;
}

export interface OpenSourceLicense {
  id: string;
  name: string;
  license: string;
  purpose: string;
  attribution: string;
}

export const LEGAL_EFFECTIVE_DATE = 'December 14, 2026';
export const LEGAL_VERSION = '2.0';

export const LEGAL_META: LegalMeta = {
  effectiveDate: LEGAL_EFFECTIVE_DATE,
  version: LEGAL_VERSION,
};

export const TERMS_SECTIONS: LegalSection[] = [
  {
    id: 'what-hoot-is',
    title: 'What HuliHoot is',
    paragraphs: [
      'HuliHoot is a personal assistive sound awareness web application designed to help you notice everyday room sounds (such as knocks, doorbells, appliance beeps, alarms, and custom sounds you teach it) using on-device audio classification in your browser.',
      'By using HuliHoot, you agree to these Terms of Use and our Data Privacy notice below.',
    ],
  },
  {
    id: 'life-safety-disclaimer',
    title: 'Important life-safety and medical disclaimer',
    paragraphs: [
      'HuliHoot is a convenience and personal awareness aid only. It is not a certified smoke detector, fire alarm, carbon monoxide detector, home security system, baby monitor, or medical alerting device.',
      'Do not rely on HuliHoot as your primary or sole warning system for life-safety, property protection, or medical emergencies. Always maintain certified, dedicated alarms and follow local safety codes.',
    ],
    bullets: [
      'Detection accuracy depends on your device microphone hardware, placement, room acoustics, and background noise.',
      'Alerts may be delayed or missed if browser microphone permissions are revoked, the tab is suspended by your operating system, notifications are muted, or your device battery runs out.',
      'Custom sounds and sensitivity adjustments can reduce false alarms, but no automated sound classifier can guarantee 100% detection.',
    ],
  },
  {
    id: 'acceptable-use',
    title: 'Acceptable use and local listening laws',
    paragraphs: [
      'You are responsible for using HuliHoot lawfully in your home, workplace, or shared spaces, including complying with any local consent or privacy rules that apply to microphone use in your jurisdiction.',
      'HuliHoot processes live microphone sound exclusively to detect sound events in real time. It never records, saves, replays, or transcribes audio, and you may not modify or use HuliHoot to conduct covert surveillance or unlawful monitoring.',
    ],
  },
  {
    id: 'optional-cloud-and-relay',
    title: 'Optional cloud account and cross-device relay',
    paragraphs: [
      'HuliHoot works completely offline in Guest Mode by default without creating an account. Optional Cloud Sync and Mobile-to-PC Cross-Device Relay are opt-in features that you can turn on, pause, disconnect, or delete at any time.',
      'If you sign in to an optional account, you are responsible for keeping your sign-in credentials secure and for managing paired devices in your account or relay session.',
    ],
  },
  {
    id: 'availability-and-updates',
    title: 'Availability and updates',
    paragraphs: [
      'HuliHoot is provided as offline-first software on an "as-is" and "as-available" basis. Local detection features continue working offline once cached by your browser, while optional cloud sync and cross-device relay depend on internet connectivity and third-party infrastructure availability.',
      'We may update HuliHoot over time to improve detection quality, accessibility, security, or browser compatibility.',
    ],
  },
  {
    id: 'liability-and-changes',
    title: 'Limitation of liability and changes to terms',
    paragraphs: [
      'To the fullest extent permitted by applicable law, HuliHoot and its contributors are not liable for missed alerts, false alarms, hardware or browser interruptions, or any direct, indirect, incidental, or consequential damages arising from your use of or inability to use the app.',
      'If we make material updates to these terms, we will update the version and effective date shown in this legal center so you can review what changed.',
    ],
  },
];

export const PRIVACY_SECTIONS: LegalSection[] = [
  {
    id: 'zero-audio-guarantee',
    title: 'Core zero-audio guarantee',
    paragraphs: [
      'HuliHoot is built around a strict zero-audio architecture. Live microphone samples (PCM audio) are processed strictly in volatile browser memory inside short ~40 ms ring buffers and are immediately overwritten after on-device inference.',
      'Zero audio recordings, sound clips, waveforms, or speech transcripts are ever created, written to disk, or transmitted over the network.',
    ],
  },
  {
    id: 'guest-mode',
    title: 'Guest Mode (default)',
    paragraphs: [
      'Out of the box, HuliHoot runs 100% locally in your browser with zero external network requests. Your room calibration, alert preferences, alert history, and custom sound fingerprints stay solely inside your browser IndexedDB storage on your device.',
    ],
  },
  {
    id: 'optional-cloud-sync',
    title: 'Optional Cloud Sync',
    paragraphs: [
      'If you explicitly opt in and sign in with an account, HuliHoot syncs only compact, non-audio metadata so your setup follows you across devices.',
    ],
    bullets: [
      'Account email address used for authentication.',
      'Preferences JSON (alert delivery channels, room profiles, sensitivity offsets, ignored classes, theme accent, and retention settings).',
      'Alert history metadata (timestamps, category and trigger labels, confidence scores, SNR values, and false-alarm flags).',
      'Irreversible 32-band spectral vectors for custom sounds you teach HuliHoot (mathematical summaries that cannot be reversed back into playable audio).',
    ],
  },
  {
    id: 'cross-device-relay',
    title: 'Cross-Device Relay',
    paragraphs: [
      'When you pair a phone and a computer using Mobile-to-PC Cross-Device Relay, HuliHoot sends only ephemeral alert metadata (such as the detected sound label, timestamp, and confidence) encrypted client-side with Web Crypto AES-GCM using your pairing key.',
      'Relayed alert messages travel through ephemeral broadcast channels and are never stored on relay servers unless you separately enable Optional Cloud Sync.',
    ],
  },
  {
    id: 'what-hoot-never-collects',
    title: 'What HuliHoot never collects',
    paragraphs: [
      'Whether you use Guest Mode, Cloud Sync, or Cross-Device Relay, HuliHoot never collects or sells your personal listening environment.',
    ],
    bullets: [
      'No raw audio, audio clips, or background recordings.',
      'No speech recognition or conversation transcripts.',
      'No advertising trackers, behavioral profiling, or data brokers.',
      'No third-party analytics SDKs or cross-site tracking cookies.',
    ],
  },
  {
    id: 'retention-and-rights',
    title: 'Data retention and your privacy rights',
    paragraphs: [
      'You stay in full control of both local and synced metadata. Local alert history automatically trims to the limit you choose (50, 200, or 500 entries), and you can export or erase your data at any time from Privacy & Data settings.',
    ],
    bullets: [
      'Download a complete JSON export of your local preferences, alert metadata, and custom sound vectors.',
      'Clear local alert history from your browser IndexedDB storage with one action.',
      'Delete synced cloud alert logs without removing your preferences.',
      'Permanently delete your cloud account and every associated database row in a single step.',
      'Withdraw cloud sync consent or disconnect paired relay devices at any time.',
    ],
  },
  {
    id: 'security-controls',
    title: 'Security controls',
    paragraphs: [
      'HuliHoot applies defense-in-depth protections across local execution, optional cloud storage, and cross-device relay.',
    ],
    bullets: [
      'PostgreSQL Row-Level Security (RLS) restricts every cloud table row strictly to the authenticated user who owns it, with zero anonymous table access.',
      'Client-side Web Crypto AES-GCM encryption protects Cross-Device Relay payloads before they leave your browser.',
      'HTTPS transport encryption and strict browser security headers protect the web application and optional sync traffic.',
    ],
  },
];

export const PRIVACY_DATA_MATRIX: PrivacyDataMatrixRow[] = [
  {
    id: 'guest',
    mode: 'Guest Mode (default)',
    whereStored: 'Your browser IndexedDB only',
    whatIsStored: 'Preferences, alert metadata, and 32-band custom sound vectors',
    networkActivity: 'Zero external network requests',
    rawAudio: 'Never recorded, stored, or sent (~40 ms volatile RAM only)',
    userControl: 'Export JSON or clear local data anytime',
  },
  {
    id: 'cloud-sync',
    mode: 'Optional Cloud Sync',
    whereStored: 'Your browser + RLS-protected Supabase Postgres',
    whatIsStored: 'Account email, preferences JSON, alert metadata, and irreversible 32-band vectors',
    networkActivity: 'HTTPS sync only when signed in and consent is enabled',
    rawAudio: 'Never recorded, stored, or sent (zero audio columns in schema)',
    userControl: 'Withdraw consent, delete cloud logs, or permanently delete account anytime',
  },
  {
    id: 'cross-device-relay',
    mode: 'Cross-Device Relay',
    whereStored: 'Not stored on relay servers (ephemeral broadcast only)',
    whatIsStored: 'Transient alert metadata (label, category, timestamp, confidence)',
    networkActivity: 'Client-side AES-GCM encrypted Realtime Broadcast between paired devices',
    rawAudio: 'Never recorded, stored, or sent',
    userControl: 'Unpair or end relay session immediately from either device',
  },
];

export const SAFETY_CHECKLIST: string[] = [
  'Keep certified smoke, fire, carbon monoxide, and medical alarms installed. HuliHoot is an assistive supplement, not a replacement.',
  'Test your chosen alert channels (screen flash, vibration, notification, or chime) in your actual room before relying on them.',
  'Check that your browser microphone permission is allowed and your device stays plugged in during long listening sessions.',
  'Place your device microphone away from direct fan drafts or speaker feedback so important sounds stand out clearly.',
  'Review your active profile and muted sound classes whenever you move between quiet rooms and noisy environments.',
];

export const OPEN_SOURCE_LICENSES: OpenSourceLicense[] = [
  {
    id: 'mediapipe-yamnet',
    name: 'MediaPipe YAMNet (yamnet.tflite)',
    license: 'Apache License 2.0',
    purpose: 'On-device 521-class AudioSet sound event classification model',
    attribution: 'Google Research / TensorFlow / MediaPipe',
  },
  {
    id: 'mediapipe-tasks-audio',
    name: 'MediaPipe Tasks Audio (@mediapipe/tasks-audio)',
    license: 'Apache License 2.0',
    purpose: 'Local WebAssembly audio inference runtime',
    attribution: 'Google MediaPipe',
  },
  {
    id: 'solar-icons',
    name: 'Solar Icons (@iconify-json/solar)',
    license: 'CC BY 4.0',
    purpose: 'Interface and sound category iconography',
    attribution: '480 Design / Iconify',
  },
  {
    id: 'react',
    name: 'React & React DOM',
    license: 'MIT License',
    purpose: 'User interface rendering framework',
    attribution: 'Meta Platforms, Inc. and contributors',
  },
  {
    id: 'vite',
    name: 'Vite & @vitejs/plugin-react',
    license: 'MIT License',
    purpose: 'Build toolchain and development server',
    attribution: 'Evan You and Vite contributors',
  },
  {
    id: 'tailwind',
    name: 'Tailwind CSS v4',
    license: 'MIT License',
    purpose: 'Utility-first styling and design tokens',
    attribution: 'Tailwind Labs, Inc.',
  },
  {
    id: 'workbox',
    name: 'vite-plugin-pwa & Google Workbox',
    license: 'MIT License',
    purpose: 'Offline-first PWA service worker and asset caching',
    attribution: 'vite-pwa contributors & Google LLC',
  },
  {
    id: 'supabase-js',
    name: 'Supabase JS (@supabase/supabase-js)',
    license: 'MIT License',
    purpose: 'Optional metadata sync client and Realtime Broadcast transport',
    attribution: 'Supabase, Inc.',
  },
  {
    id: 'qrcode',
    name: 'QRCode (qrcode)',
    license: 'MIT License',
    purpose: 'Local QR code generation for Mobile-to-PC pairing',
    attribution: 'Ryan Day and contributors',
  },
  {
    id: 'lucide-react',
    name: 'Lucide Icons (lucide-react)',
    license: 'ISC License',
    purpose: 'Supplementary UI icons',
    attribution: 'Lucide contributors',
  },
];
