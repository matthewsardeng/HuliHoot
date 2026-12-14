export type BuiltInTriggerId = 'knock' | 'doorbell' | 'alarm' | 'attention';
export type TriggerId = BuiltInTriggerId | 'custom';

export type EnvironmentPresetId = 'quiet' | 'fan_ac' | 'noisy_cafe';

export interface EnvironmentPreset {
  id: EnvironmentPresetId;
  label: string;
  description: string;
  /** Added to base YAMNet confidence thresholds */
  confidenceOffset: number;
  /** Minimum SNR (dB above room floor) required */
  minSnrDb: number;
}

export const ENVIRONMENT_PRESETS: Record<EnvironmentPresetId, EnvironmentPreset> = {
  quiet: {
    id: 'quiet',
    label: 'Quiet Room',
    description: 'Home office, study, or bedroom with minimal background hum.',
    confidenceOffset: 0,
    minSnrDb: 8,
  },
  fan_ac: {
    id: 'fan_ac',
    label: 'Fan / AC',
    description: 'Steady air-conditioning, ceiling fan, or desktop hum.',
    confidenceOffset: 0.04,
    minSnrDb: 10,
  },
  noisy_cafe: {
    id: 'noisy_cafe',
    label: 'Noisy Cafe',
    description: 'Ambient chatter, background music, or street traffic.',
    confidenceOffset: 0.09,
    minSnrDb: 13,
  },
};

export interface TriggerMeta {
  id: TriggerId;
  label: string;
  shortLabel: string;
  description: string;
  defaultEnabled: boolean;
  baseThreshold: number;
  cooldownMs: number;
  /** Accent hex verified for high contrast on Braun Daylight light surface */
  accentHex: string;
}

export const TRIGGER_META: Record<TriggerId, TriggerMeta> = {
  knock: {
    id: 'knock',
    label: 'Door Knock',
    shortLabel: 'Knock',
    description: 'Door knocks, desk taps, and sharp wooden double-pulses.',
    defaultEnabled: true,
    baseThreshold: 0.42,
    cooldownMs: 4000,
    accentHex: '#B45309',
  },
  doorbell: {
    id: 'doorbell',
    label: 'Doorbell & Ring',
    shortLabel: 'Doorbell',
    description: 'Doorbells, chimes, ding-dong tones, and phone ringtones.',
    defaultEnabled: true,
    baseThreshold: 0.4,
    cooldownMs: 4000,
    accentHex: '#4338CA',
  },
  alarm: {
    id: 'alarm',
    label: 'Alarm & Beep',
    shortLabel: 'Alarm',
    description: 'Smoke/fire alarms, appliance beeps, timers, and buzzers.',
    defaultEnabled: true,
    baseThreshold: 0.35,
    cooldownMs: 4000,
    accentHex: '#B91C1C',
  },
  attention: {
    id: 'attention',
    label: 'Clap / Call',
    shortLabel: 'Attention',
    description: 'Opt-in hand claps, finger snaps, whistles, or shouts.',
    defaultEnabled: false,
    baseThreshold: 0.45,
    cooldownMs: 4000,
    accentHex: '#0F766E',
  },
  custom: {
    id: 'custom',
    label: 'Custom Sound',
    shortLabel: 'Custom',
    description: 'Your local 2-second learned spectral fingerprint (32-band).',
    defaultEnabled: true,
    baseThreshold: 0.86,
    cooldownMs: 4000,
    accentHex: '#0369A1',
  },
};

export interface DspFrameMetrics {
  timestampMs: number;
  /** Overall frame RMS in dBFS (-100 to 0) */
  rmsDb: number;
  /** Peak absolute sample amplitude (0 to 1) */
  peak: number;
  /** True when peak amplitude hits digital saturation (>= 0.98) */
  isClipping: boolean;
  /** Peak-to-RMS ratio in dB — high (>= 10 dB) for crisp knocks/claps */
  crestFactorDb: number;
  /** Peak band energy minus median band energy (dB) — high (>= 12 dB) for tonal beeps/chimes */
  tonalityDb: number;
  /** Low-mid (120–900 Hz) minus high-frequency (2.5–8 kHz) excess spectral ratio (dB) */
  lowMidDominanceDb: number;
  /** 32 log-spaced frequency band energies in dB */
  bandDb: Float32Array;
  /** Broadband RMS minus room floor RMS (dB) */
  rmsSnrDb: number;
  /** Average of top 3 excess band energies over per-band floor (dB) */
  bandSnrDb: number;
  /** Effective SNR used for gating: max(rmsSnrDb, bandSnrDb) */
  effectiveSnrDb: number;
  /** Current reference room floor RMS in dBFS */
  floorRmsDb: number;
}

export interface RoomBaseline {
  calibratedAtMs: number;
  durationMs: number;
  frameCount: number;
  floorRmsDb: number;
  bandFloorDb: Float32Array;
}

export type CustomSampleQuality = 'good' | 'too_quiet' | 'too_noisy' | 'too_short';

export interface CustomFingerprint {
  id: string;
  label: string;
  createdAtMs: number;
  /** Irreversible L2-normalized 32-band excess spectral energy vector */
  vector: number[];
  peakSnrDb: number;
  activeFrameCount: number;
  quality: CustomSampleQuality;
  qualityMessage: string;
}

export interface YamnetCategoryScore {
  categoryName: string;
  score: number;
}

export interface YamnetFrame {
  timestampMs: number;
  latencyMs: number;
  topCategories: YamnetCategoryScore[];
  /** Full map of returned categoryName -> score for fusion lookup */
  scoresByLabel: Record<string, number>;
}

export interface SuppressionStatus {
  active: boolean;
  reason: string | null;
  matchedClass: string | null;
  score: number;
  thresholdBoost: number;
}

export interface TriggerEvaluation {
  triggerId: TriggerId;
  rawScore: number;
  effectiveThreshold: number;
  passed: boolean;
  reason: string;
}

export interface AlertEvent {
  id: string;
  triggerId: TriggerId;
  label: string;
  timestampMs: number;
  confidence: number;
  snrDb: number;
  latencyMs: number;
  matchedLabel: string;
  explanation: string;
  simulated?: boolean;
  markedFalseAlarm?: boolean;
}

export interface FusionDecision {
  alert: AlertEvent | null;
  suppression: SuppressionStatus;
  overloadWarning: boolean;
  selfMuted: boolean;
  customSimilarity: number;
  evaluations: Record<TriggerId, TriggerEvaluation>;
}
