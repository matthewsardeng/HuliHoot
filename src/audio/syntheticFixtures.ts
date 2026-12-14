import { YAMNET_SAMPLE_RATE } from './yamnetRunner';

/** Deterministic PRNG (Mulberry32) so synthetic audio fixtures are 100% reproducible. */
function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function generateSilence(durationSec = 1.2, sampleRate = YAMNET_SAMPLE_RATE): Float32Array {
  const len = Math.floor(durationSec * sampleRate);
  const out = new Float32Array(len);
  const rng = createRng(101);
  // Subtle realistic mic thermal floor (-72 dBFS)
  for (let i = 0; i < len; i++) {
    out[i] = (rng() * 2 - 1) * 0.00025;
  }
  return out;
}

/** Steady low-passed broadband air-conditioning / fan hum. */
export function generateFanNoise(
  durationSec = 2.0,
  amplitude = 0.05,
  sampleRate = YAMNET_SAMPLE_RATE,
): Float32Array {
  const len = Math.floor(durationSec * sampleRate);
  const out = new Float32Array(len);
  const rng = createRng(202);
  let lp1 = 0;
  let lp2 = 0;
  const alpha = 0.14;

  for (let i = 0; i < len; i++) {
    const t = i / sampleRate;
    const white = rng() * 2 - 1;
    lp1 += alpha * (white - lp1);
    lp2 += alpha * (lp1 - lp2);
    const motorHum =
      0.28 * Math.sin(2 * Math.PI * 118 * t) + 0.14 * Math.sin(2 * Math.PI * 236 * t);
    out[i] = (lp2 * 2.2 + motorHum * 0.45) * amplitude;
  }
  return out;
}

/** Realistic dry wooden door/desk knock sequence (4 crisp non-musical knocks). */
export function generateDoorKnock(
  durationSec = 1.6,
  amplitude = 0.82,
  sampleRate = YAMNET_SAMPLE_RATE,
): Float32Array {
  const len = Math.floor(durationSec * sampleRate);
  const out = generateSilence(durationSec, sampleRate);
  const rng = createRng(303);
  const hitTimesSec = [0.16, 0.42, 0.68, 0.96];

  for (const hitSec of hitTimesSec) {
    const start = Math.floor(hitSec * sampleRate);
    const knockSamples = Math.floor(0.045 * sampleRate);
    let lp = 0;
    for (let k = 0; k < knockSamples && start + k < len; k++) {
      const dt = k / sampleRate;
      const attack = Math.min(1, dt / 0.0012);
      // Fast dry wood impact decay (no musical sustain)
      const thudEnv = Math.exp(-dt * 115);
      const clickEnv = Math.exp(-dt * 420);
      const noise = rng() * 2 - 1;
      lp += 0.25 * (noise - lp);
      const woodThud =
        (0.6 * Math.sin(2 * Math.PI * 165 * dt) +
          0.3 * Math.sin(2 * Math.PI * 310 * dt) +
          0.55 * lp) *
        thudEnv;
      const knuckleClick = noise * 0.45 * clickEnv;
      out[start + k] += (woodThud + knuckleClick) * attack * amplitude;
    }
  }
  return clampPcm(out);
}

/** Rapid mechanical keyboard typing bursts (2.8–5.8 kHz key clacks with minimal low-mid body). */
export function generateKeyboardTyping(
  durationSec = 1.6,
  amplitude = 0.52,
  sampleRate = YAMNET_SAMPLE_RATE,
): Float32Array {
  const len = Math.floor(durationSec * sampleRate);
  const out = generateSilence(durationSec, sampleRate);
  const rng = createRng(505);
  const keyTimesSec = [0.14, 0.29, 0.43, 0.59, 0.74, 0.91, 1.08, 1.26];

  for (const hitSec of keyTimesSec) {
    if (hitSec >= durationSec) break;
    const start = Math.floor(hitSec * sampleRate);
    const clickSamples = Math.floor(0.014 * sampleRate);
    for (let k = 0; k < clickSamples && start + k < len; k++) {
      const dt = k / sampleRate;
      const env = Math.min(1, dt / 0.0004) * Math.exp(-dt * 480);
      const n = rng() * 2 - 1;
      const clack =
        0.58 * Math.sin(2 * Math.PI * 3350 * dt) +
        0.44 * Math.sin(2 * Math.PI * 4950 * dt) +
        0.35 * n;
      out[start + k] += clack * env * amplitude;
    }
  }
  return clampPcm(out);
}

/** Crisp double mouse click (3.2–6.2 kHz microswitch transient, zero wooden thud). */
export function generateMouseClicks(
  durationSec = 1.2,
  amplitude = 0.5,
  sampleRate = YAMNET_SAMPLE_RATE,
): Float32Array {
  const len = Math.floor(durationSec * sampleRate);
  const out = generateSilence(durationSec, sampleRate);
  const rng = createRng(606);
  const clickTimesSec = [0.22, 0.48];

  for (const hitSec of clickTimesSec) {
    if (hitSec >= durationSec) break;
    const start = Math.floor(hitSec * sampleRate);
    const clickSamples = Math.floor(0.01 * sampleRate);
    for (let k = 0; k < clickSamples && start + k < len; k++) {
      const dt = k / sampleRate;
      const env = Math.min(1, dt / 0.0003) * Math.exp(-dt * 620);
      const n = rng() * 2 - 1;
      const snap =
        0.6 * Math.sin(2 * Math.PI * 3900 * dt) +
        0.48 * Math.sin(2 * Math.PI * 5600 * dt) +
        0.3 * n;
      out[start + k] += snap * env * amplitude;
    }
  }
  return clampPcm(out);
}

/** Smoke / microwave / digital appliance high-pitched pulsing alarm beep (~3.1 kHz). */
export function generateAlarmBeep(
  durationSec = 2.0,
  amplitude = 0.55,
  sampleRate = YAMNET_SAMPLE_RATE,
): Float32Array {
  const len = Math.floor(durationSec * sampleRate);
  const out = generateSilence(durationSec, sampleRate);
  const f0 = 3100;

  for (let i = 0; i < len; i++) {
    const t = i / sampleRate;
    const cycle = t % 0.34;
    if (cycle < 0.2) {
      const env = Math.min(1, cycle / 0.006) * Math.min(1, (0.2 - cycle) / 0.008);
      // Piezo buzzer tone with odd harmonic edge
      const wave =
        0.82 * Math.sin(2 * Math.PI * f0 * t) +
        0.18 * Math.sin(2 * Math.PI * (f0 * 2) * t) +
        0.12 * Math.sin(2 * Math.PI * (f0 * 3) * t);
      out[i] += wave * env * amplitude;
    }
  }
  return clampPcm(out);
}

/** Classic metallic doorbell / phone ring bell (high-frequency modulated bell ring). */
export function generateDoorbellChime(
  durationSec = 2.0,
  amplitude = 0.58,
  sampleRate = YAMNET_SAMPLE_RATE,
): Float32Array {
  const len = Math.floor(durationSec * sampleRate);
  const out = generateSilence(durationSec, sampleRate);
  // Classic 20 Hz warble telephone/doorbell striker hitting metallic bell partials
  const bursts = [
    { startSec: 0.15, endSec: 0.75 },
    { startSec: 1.0, endSec: 1.65 },
  ];

  for (const burst of bursts) {
    const start = Math.floor(burst.startSec * sampleRate);
    const end = Math.min(len, Math.floor(burst.endSec * sampleRate));
    for (let i = start; i < end; i++) {
      const dt = (i - start) / sampleRate;
      const t = i / sampleRate;
      const edge = Math.min(1, dt / 0.01) * Math.min(1, (burst.endSec - t) / 0.015);
      const warble = 0.55 + 0.45 * Math.sin(2 * Math.PI * 22 * t);
      const bell =
        0.52 * Math.sin(2 * Math.PI * 1380 * t) +
        0.38 * Math.sin(2 * Math.PI * 1790 * t) +
        0.25 * Math.sin(2 * Math.PI * 2840 * t) +
        0.18 * Math.sin(2 * Math.PI * 4120 * t);
      out[i] += bell * warble * edge * amplitude;
    }
  }
  return clampPcm(out);
}

/** Gliding human attention whistle (1.85–2.4 kHz) for opt-in Attention trigger testing. */
export function generateAttentionWhistle(
  durationSec = 1.6,
  amplitude = 0.45,
  sampleRate = YAMNET_SAMPLE_RATE,
): Float32Array {
  const len = Math.floor(durationSec * sampleRate);
  const out = generateSilence(durationSec, sampleRate);
  const rng = createRng(404);
  let phase = 0;

  for (let i = 0; i < len; i++) {
    const t = i / sampleRate;
    let env = 0;
    let freq = 1900;
    if (t > 0.2 && t < 0.7) {
      const p = (t - 0.2) / 0.5;
      env = Math.sin(Math.PI * p);
      freq = 1850 + 550 * p;
    } else if (t > 0.85 && t < 1.35) {
      const p = (t - 0.85) / 0.5;
      env = Math.sin(Math.PI * p);
      freq = 2350 - 300 * p;
    }
    phase += (2 * Math.PI * freq) / sampleRate;
    const breath = (rng() * 2 - 1) * 0.008 * env;
    out[i] += Math.sin(phase) * env * amplitude + breath;
  }
  return clampPcm(out);
}

/** Warm rhythmic synth/piano chord progression to exercise Background Music Suppression. */
export function generateMusicChord(
  durationSec = 2.2,
  amplitude = 0.28,
  sampleRate = YAMNET_SAMPLE_RATE,
): Float32Array {
  const len = Math.floor(durationSec * sampleRate);
  const out = new Float32Array(len);
  const chords = [
    [261.63, 329.63, 392.0, 523.25], // C major
    [220.0, 261.63, 329.63, 440.0], // A minor
  ];

  for (let i = 0; i < len; i++) {
    const t = i / sampleRate;
    const chord = chords[Math.floor(t / 1.0) % chords.length];
    const beatEnv = 0.65 + 0.35 * Math.exp(-((t % 0.5) * 6));
    let sum = 0;
    for (const f of chord) {
      sum +=
        0.55 * Math.sin(2 * Math.PI * f * t) +
        0.22 * Math.sin(2 * Math.PI * f * 2 * t) +
        0.1 * Math.sin(2 * Math.PI * f * 3 * t);
    }
    out[i] = (sum / chord.length) * beatEnv * amplitude;
  }
  return clampPcm(out);
}

/** Distinctive 3-harmonic ceramic/metal mug-clink sound for Custom 2s Fingerprint testing. */
export function generateCustomMugClink(
  durationSec = 1.6,
  amplitude = 0.52,
  sampleRate = YAMNET_SAMPLE_RATE,
): Float32Array {
  const len = Math.floor(durationSec * sampleRate);
  const out = generateSilence(durationSec, sampleRate);
  const clinks = [0.2, 0.7, 1.15];

  for (const startSec of clinks) {
    const start = Math.floor(startSec * sampleRate);
    for (let i = start; i < len; i++) {
      const dt = (i - start) / sampleRate;
      if (dt > 0.4) break;
      const env = Math.min(1, dt / 0.002) * Math.exp(-dt * 11);
      const tone =
        0.55 * Math.sin(2 * Math.PI * 1480 * dt) +
        0.38 * Math.sin(2 * Math.PI * 2890 * dt) +
        0.25 * Math.sin(2 * Math.PI * 4420 * dt);
      out[i] += tone * env * amplitude;
    }
  }
  return clampPcm(out);
}

/** Mixes two equal-or-different-length PCM buffers cleanly. */
export function mixPcm(a: Float32Array, b: Float32Array): Float32Array {
  const len = Math.max(a.length, b.length);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = (i < a.length ? a[i] : 0) + (i < b.length ? b[i] : 0);
  }
  return clampPcm(out);
}

function clampPcm(buf: Float32Array): Float32Array {
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] > 0.97) buf[i] = 0.97;
    else if (buf[i] < -0.97) buf[i] = -0.97;
  }
  return buf;
}

export interface SelfTestFixture {
  id: string;
  label: string;
  description: string;
  expectedOutcome: string;
  expectedTriggerId: 'knock' | 'doorbell' | 'alarm' | 'attention' | 'custom' | null;
  generate: () => Float32Array;
}

export const MODEL_SELF_TEST_FIXTURES: SelfTestFixture[] = [
  {
    id: 'quiet-baseline',
    label: 'Quiet Room Baseline',
    description: 'Low-level microphone thermal floor (should stay silent)',
    expectedOutcome: '0 alerts',
    expectedTriggerId: null,
    generate: () => generateSilence(1.6),
  },
  {
    id: 'steady-fan',
    label: 'Steady Fan / AC Hum',
    description: 'Broadband fan noise calibrated as room floor (should reject)',
    expectedOutcome: '0 alerts after room calibration',
    expectedTriggerId: null,
    generate: () => generateFanNoise(1.8, 0.06),
  },
  {
    id: 'music-guard',
    label: 'Background Music Chord',
    description: 'Steady speaker music (should activate Music Guard & 0 false alerts)',
    expectedOutcome: '0 alerts + Music Guard',
    expectedTriggerId: null,
    generate: () => generateMusicChord(2.0, 0.28),
  },
  {
    id: 'door-knock',
    label: 'Wooden Door Knock (4x)',
    description: 'Dry wood knock impacts spaced ~260ms apart',
    expectedOutcome: 'Detects Door Knock',
    expectedTriggerId: 'knock',
    generate: () => generateDoorKnock(1.8, 0.82),
  },
  {
    id: 'alarm-beep',
    label: 'Appliance / Smoke Beep (3.1 kHz)',
    description: 'Pulsing piezo buzzer alarm over ambient fan noise',
    expectedOutcome: 'Detects Alarm & Beep',
    expectedTriggerId: 'alarm',
    generate: () => mixPcm(generateFanNoise(2.2, 0.04), generateAlarmBeep(2.2, 0.52)),
  },
  {
    id: 'doorbell-chime',
    label: 'Doorbell / Phone Ring',
    description: 'Metallic modulated bell ringtone bursts',
    expectedOutcome: 'Detects Doorbell & Ring',
    expectedTriggerId: 'doorbell',
    generate: () => generateDoorbellChime(2.0, 0.58),
  },
  {
    id: 'attention-whistle',
    label: 'Attention Whistle (Opt-In)',
    description: 'Gliding human attention whistle burst',
    expectedOutcome: 'Detects Clap / Call (Whistling)',
    expectedTriggerId: 'attention',
    generate: () => generateAttentionWhistle(1.6, 0.45),
  },
  {
    id: 'custom-mug-clink',
    label: 'Custom 2s Sound (Mug Clink)',
    description: 'Teaches 32-band fingerprint then tests matching vs. unrelated noise',
    expectedOutcome: 'Matches Custom Sound (>= 86% cosine sim)',
    expectedTriggerId: 'custom',
    generate: () => generateCustomMugClink(1.8, 0.55),
  },
];
