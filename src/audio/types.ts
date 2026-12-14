import {
  BUILT_IN_TRIGGER_IDS,
  CATALOG_VERSION,
  createDefaultEnabledTriggers,
  createDefaultSensitivityOffsets,
  DEFAULT_TRIGGER_COOLDOWN_MS,
  EXTRA_LIBRARY_MAP,
  EXTRA_YAMNET_LIBRARY,
  getCategoryForTrigger,
  getCustomFingerprintIdFromTrigger,
  getTriggerMeta,
  getTriggersForCategory,
  isCustomTriggerId,
  isEmergencyTrigger,
  migrateLegacyOffsetMap,
  migrateLegacyTriggerMap,
  SOUND_CATEGORIES,
  SOUND_CATEGORY_MAP,
  SOUND_DEFINITIONS,
  TRIGGER_META,
  type BuiltInTriggerId,
  type CustomTriggerId,
  type ExtraLibraryTriggerId,
  type SoundCategoryId,
  type SoundCategoryMeta,
  type SoundDefinition,
  type TriggerId,
  type TriggerMeta,
} from './soundCatalog';

export {
  BUILT_IN_TRIGGER_IDS,
  CATALOG_VERSION,
  createDefaultEnabledTriggers,
  createDefaultSensitivityOffsets,
  DEFAULT_TRIGGER_COOLDOWN_MS,
  EXTRA_LIBRARY_MAP,
  EXTRA_YAMNET_LIBRARY,
  getCategoryForTrigger,
  getCustomFingerprintIdFromTrigger,
  getTriggerMeta,
  getTriggersForCategory,
  isCustomTriggerId,
  isEmergencyTrigger,
  migrateLegacyOffsetMap,
  migrateLegacyTriggerMap,
  SOUND_CATEGORIES,
  SOUND_CATEGORY_MAP,
  SOUND_DEFINITIONS,
  TRIGGER_META,
  type BuiltInTriggerId,
  type CustomTriggerId,
  type ExtraLibraryTriggerId,
  type SoundCategoryId,
  type SoundCategoryMeta,
  type SoundDefinition,
  type TriggerId,
  type TriggerMeta,
};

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
    minSnrDb: 10,
  },
  fan_ac: {
    id: 'fan_ac',
    label: 'Fan / AC',
    description: 'Steady air-conditioning, ceiling fan, or desktop hum.',
    confidenceOffset: 0.04,
    minSnrDb: 12,
  },
  noisy_cafe: {
    id: 'noisy_cafe',
    label: 'Noisy Cafe',
    description: 'Ambient chatter, background music, or street traffic.',
    confidenceOffset: 0.09,
    minSnrDb: 15,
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
  /** Anchor RMS floor from user calibration — adaptive EMA never drops > 2 dB below this */
  calibratedFloorRmsDb?: number;
  /** Anchor per-band floor from user calibration — adaptive EMA never drops > 2 dB below this */
  calibratedBandFloorDb?: Float32Array;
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
  icon?: string;
  enabled?: boolean;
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
  categoryId?: SoundCategoryId;
  label: string;
  timestampMs: number;
  confidence: number;
  snrDb: number;
  latencyMs: number;
  matchedLabel: string;
  explanation: string;
  simulated?: boolean;
  markedFalseAlarm?: boolean;
  sourceDeviceName?: string;
  remote?: boolean;
}

export interface FusionDecision {
  alert: AlertEvent | null;
  suppression: SuppressionStatus;
  overloadWarning: boolean;
  selfMuted: boolean;
  customSimilarity: number;
  evaluations: Record<TriggerId, TriggerEvaluation>;
}
