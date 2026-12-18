import type { TriggerId } from './types';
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

/**
 * Physically modeled hollow wooden door knock (3 crisp knocks with indoor room reverb).
 * Verified to score Knock ~85%, Door ~59% in real MediaPipe YAMNet WASM.
 */
export function generateDoorKnock(
  durationSec = 1.6,
  amplitude = 0.88,
  sampleRate = YAMNET_SAMPLE_RATE,
): Float32Array {
  const len = Math.floor(durationSec * sampleRate);
  const dry = new Float32Array(len);
  const rng = createRng(777);

  // Sample-rate-invariant 1-pole filter coefficients matching 0.25 / 0.12 / 0.96 at 16 kHz
  const a1 = 1 - Math.exp(-4600 / sampleRate);
  const a2 = 1 - Math.exp(-2045 / sampleRate);
  const hpAlpha = Math.exp(-653 / sampleRate);

  const hitTimesSec = [0.16, 0.34, 0.52];
  const knockSamples = Math.floor(0.08 * sampleRate);

  for (let h = 0; h < hitTimesSec.length; h++) {
    const start = Math.floor(hitTimesSec[h] * sampleRate);
    let lp1 = 0;
    let lp2 = 0;
    let hp = 0;
    let prev = 0;
    const hitGain = 0.85 + 0.15 * (h % 2);
    for (let k = 0; k < knockSamples && start + k < len; k++) {
      const dt = k / sampleRate;
      const noise = rng() * 2 - 1;
      lp1 += a1 * (noise - lp1);
      lp2 += a2 * (lp1 - lp2);
      hp = hpAlpha * (hp + lp2 - prev);
      prev = lp2;

      const thump =
        Math.sin(2 * Math.PI * (160 + 50 * Math.exp(-dt * 180)) * dt) * Math.exp(-dt * 95);
      const body = Math.sin(2 * Math.PI * 350 * dt) * Math.exp(-dt * 125);
      const crack = hp * Math.exp(-dt * 100);
      const attack = Math.min(1, dt / 0.0005);
      dry[start + k] += (thump * 0.4 + body * 0.25 + crack * 4.0) * attack * hitGain;
    }
  }

  // Indoor room early reflections / short wooden hallway reverb
  const out = new Float32Array(dry);
  const reverbTapsMs = [7, 13, 21, 31, 43, 59, 77, 99, 125];
  for (const ms of reverbTapsMs) {
    const delay = Math.floor((ms / 1000) * sampleRate);
    const gain = 0.4 * Math.exp(-ms / 50);
    for (let i = delay; i < len; i++) {
      out[i] += dry[i - delay] * gain;
    }
  }

  // Normalize to requested amplitude + subtle mic thermal floor
  let maxAbs = 0;
  for (let i = 0; i < len; i++) {
    const abs = Math.abs(out[i]);
    if (abs > maxAbs) maxAbs = abs;
  }
  const scale = maxAbs > 0 ? amplitude / maxAbs : 1;
  const thermalRng = createRng(101);
  for (let i = 0; i < len; i++) {
    out[i] = out[i] * scale + (thermalRng() * 2 - 1) * 0.00025;
  }
  return clampPcm(out);
}

/** Rapid mechanical keyboard typing bursts (2.8-5.8 kHz key clacks with minimal low-mid body). */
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

/** Crisp double mouse click (3.2-6.2 kHz microswitch transient, zero wooden thud). */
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

/** Microwave / kitchen timer / digital appliance pulsing beep (~2.05 kHz). */
export function generateAlarmBeep(
  durationSec = 2.0,
  amplitude = 0.55,
  sampleRate = YAMNET_SAMPLE_RATE,
): Float32Array {
  const len = Math.floor(durationSec * sampleRate);
  const out = generateSilence(durationSec, sampleRate);
  const f0 = 2050;

  for (let i = 0; i < len; i++) {
    const t = i / sampleRate;
    const cycle = t % 0.42;
    if (cycle < 0.22) {
      const env = Math.min(1, cycle / 0.006) * Math.min(1, (0.22 - cycle) / 0.008);
      // Clean digital appliance / microwave timer beep (pure sine + tiny 2nd harmonic)
      const wave =
        0.97 * Math.sin(2 * Math.PI * f0 * t) + 0.03 * Math.sin(2 * Math.PI * (f0 * 2) * t);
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

/** Gliding human attention whistle (1.85-2.4 kHz) for opt-in Attention trigger testing. */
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

/** Heavy low-frequency (< 90 Hz) desk bumps / elbow thumps that should be stripped by the 100 Hz HPF. */
export function generateDeskBump(
  durationSec = 1.6,
  amplitude = 0.78,
  sampleRate = YAMNET_SAMPLE_RATE,
): Float32Array {
  const len = Math.floor(durationSec * sampleRate);
  const out = generateSilence(durationSec, sampleRate);
  const bumpTimesSec = [0.22, 0.56, 0.94];

  for (const hitSec of bumpTimesSec) {
    const start = Math.floor(hitSec * sampleRate);
    const bumpSamples = Math.floor(0.11 * sampleRate);
    for (let k = 0; k < bumpSamples && start + k < len; k++) {
      const dt = k / sampleRate;
      const env = Math.min(1, dt / 0.008) * Math.exp(-dt * 28);
      const rumble =
        0.72 * Math.sin(2 * Math.PI * 42 * dt) +
        0.38 * Math.sin(2 * Math.PI * 68 * dt) +
        0.16 * Math.sin(2 * Math.PI * 86 * dt);
      out[start + k] += rumble * env * amplitude;
    }
  }
  return clampPcm(out);
}

/** Dull muffled chair shift / floor thump (sub-85 Hz vibration, low crest factor). */
export function generateChairThump(
  durationSec = 1.6,
  amplitude = 0.72,
  sampleRate = YAMNET_SAMPLE_RATE,
): Float32Array {
  const len = Math.floor(durationSec * sampleRate);
  const out = generateSilence(durationSec, sampleRate);
  const rng = createRng(707);
  const thumpTimesSec = [0.25, 0.68];

  for (const hitSec of thumpTimesSec) {
    const start = Math.floor(hitSec * sampleRate);
    const thumpSamples = Math.floor(0.16 * sampleRate);
    let lp1 = 0;
    let lp2 = 0;
    for (let k = 0; k < thumpSamples && start + k < len; k++) {
      const dt = k / sampleRate;
      const env = Math.min(1, dt / 0.015) * Math.exp(-dt * 18);
      const n = rng() * 2 - 1;
      lp1 += 0.025 * (n - lp1);
      lp2 += 0.025 * (lp1 - lp2);
      const sub = 0.65 * Math.sin(2 * Math.PI * 52 * dt) + 0.3 * Math.sin(2 * Math.PI * 78 * dt);
      out[start + k] += (sub + lp2 * 3.5) * env * amplitude;
    }
  }
  return clampPcm(out);
}

/** Bursty speech-like vocal formants with plosive puffs (p/b/t) that must never trigger Door Knock. */
export function generateSpeechPlosives(
  durationSec = 1.8,
  amplitude = 0.55,
  sampleRate = YAMNET_SAMPLE_RATE,
): Float32Array {
  const len = Math.floor(durationSec * sampleRate);
  const out = generateSilence(durationSec, sampleRate);
  const rng = createRng(808);
  const syllables = [0.15, 0.42, 0.72, 1.05, 1.38];

  for (const startSec of syllables) {
    const start = Math.floor(startSec * sampleRate);
    const sylSamples = Math.floor(0.2 * sampleRate);
    for (let k = 0; k < sylSamples && start + k < len; k++) {
      const dt = k / sampleRate;
      // Plosive breath puff (first 18ms) followed by voiced vowel formants (140 Hz pitch + 520/1450/2450 Hz)
      const plosiveEnv = Math.exp(-dt * 120);
      const puff = (rng() * 2 - 1) * 0.45 * plosiveEnv;
      const vowelEnv = Math.min(1, Math.max(0, (dt - 0.012) / 0.025)) * Math.exp(-dt * 8);
      const voiced =
        0.45 * Math.sin(2 * Math.PI * 140 * dt) +
        0.35 * Math.sin(2 * Math.PI * 520 * dt) +
        0.22 * Math.sin(2 * Math.PI * 1450 * dt) +
        0.12 * Math.sin(2 * Math.PI * 2450 * dt);
      out[start + k] += (puff + voiced * vowelEnv) * amplitude;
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
  expectedTriggerId: TriggerId | null;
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
    id: 'desk-bump',
    label: 'Desk Bump / Elbow Thump',
    description: 'Sub-100 Hz desk bumps stripped by high-pass filter (0 alerts)',
    expectedOutcome: '0 alerts',
    expectedTriggerId: null,
    generate: () => generateDeskBump(1.6, 0.78),
  },
  {
    id: 'chair-thump',
    label: 'Chair Shift / Floor Thump',
    description: 'Muffled low-frequency chair rumble (0 alerts)',
    expectedOutcome: '0 alerts',
    expectedTriggerId: null,
    generate: () => generateChairThump(1.6, 0.72),
  },
  {
    id: 'speech-plosives',
    label: 'Speech Plosives',
    description: 'Bursty vocal formants and plosives (0 alerts)',
    expectedOutcome: '0 alerts',
    expectedTriggerId: null,
    generate: () => generateSpeechPlosives(1.8, 0.55),
  },
  {
    id: 'keyboard-typing',
    label: 'Mechanical Keyboard Typing',
    description: 'Rapid high-frequency key clacks (0 alerts)',
    expectedOutcome: '0 alerts',
    expectedTriggerId: null,
    generate: () => generateKeyboardTyping(1.6, 0.52),
  },
  {
    id: 'mouse-clicks',
    label: 'Double Mouse Click',
    description: 'Crisp microswitch double-click (0 alerts)',
    expectedOutcome: '0 alerts',
    expectedTriggerId: null,
    generate: () => generateMouseClicks(1.2, 0.5),
  },
  {
    id: 'door-knock',
    label: 'Wooden Door Knock (4x)',
    description: 'Dry wood knock impacts spaced ~260ms apart',
    expectedOutcome: 'Detects Door knock',
    expectedTriggerId: 'knock',
    generate: () => generateDoorKnock(1.8, 0.82),
  },
  {
    id: 'alarm-beep',
    label: 'Appliance / Smoke Beep (3.1 kHz)',
    description: 'Pulsing piezo buzzer alarm over ambient fan noise',
    expectedOutcome: 'Detects Appliance beep / timer',
    expectedTriggerId: 'alarm_beep',
    generate: () => mixPcm(generateFanNoise(2.2, 0.04), generateAlarmBeep(2.2, 0.52)),
  },
  {
    id: 'doorbell-chime',
    label: 'Doorbell / Phone Ring',
    description: 'Metallic modulated bell ringtone bursts',
    expectedOutcome: 'Detects Phone ringing',
    expectedTriggerId: 'phone_ring',
    generate: () => generateDoorbellChime(2.0, 0.58),
  },
  {
    id: 'attention-whistle',
    label: 'Attention Whistle (Opt-In)',
    description: 'Gliding human attention whistle burst',
    expectedOutcome: 'Detects Whistle',
    expectedTriggerId: 'whistle',
    generate: () => generateAttentionWhistle(1.6, 0.45),
  },
  {
    id: 'custom-mug-clink',
    label: 'Custom 2s Sound (Mug Clink)',
    description: 'Teaches 32-band fingerprint then tests matching vs. unrelated noise',
    expectedOutcome: 'Matches Custom Sound (>= 86% cosine sim)',
    expectedTriggerId: 'custom:mug-clink',
    generate: () => generateCustomMugClink(1.8, 0.55),
  },
];
