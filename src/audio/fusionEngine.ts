import { matchCustomFingerprint } from './dspEngine';
import {
  BUILT_IN_TRIGGER_IDS,
  createDefaultEnabledTriggers,
  createDefaultSensitivityOffsets,
  DEFAULT_TRIGGER_COOLDOWN_MS,
  EXTRA_LIBRARY_MAP,
  getCategoryForTrigger,
  getTriggerMeta,
  isEmergencyTrigger,
  migrateLegacyOffsetMap,
  migrateLegacyTriggerMap,
  SOUND_DEFINITIONS,
  type BuiltInTriggerId,
  type ExtraLibraryTriggerId,
  type SoundDefinition,
} from './soundCatalog';
import {
  ENVIRONMENT_PRESETS,
  type AlertEvent,
  type CustomFingerprint,
  type DspFrameMetrics,
  type EnvironmentPresetId,
  type FusionDecision,
  type RoomBaseline,
  type SuppressionStatus,
  type TriggerEvaluation,
  type TriggerId,
  type YamnetFrame,
} from './types';

/** Verified AudioSet/YAMNet class mapping for all 23 built-in triggers. */
export const CURATED_YAMNET_MAP: Record<BuiltInTriggerId, readonly string[]> =
  BUILT_IN_TRIGGER_IDS.reduce(
    (acc, id) => {
      acc[id] = SOUND_DEFINITIONS[id].yamnetLabels;
      return acc;
    },
    {} as Record<BuiltInTriggerId, readonly string[]>,
  );

/** Competing classes that reject Door Knock when they outscore or match the Knock class. */
export const KNOCK_COMPETING_CLASSES: readonly string[] = [
  'Typing',
  'Computer keyboard',
  'Clicking',
  'Speech',
  'Conversation',
  'Music',
  'Singing',
  'Chatter',
  'Walk, footsteps',
  'Scratch',
  'Rustle',
];

/**
 * Everyday sounds that often get mistaken for alert sounds. Any non-emergency
 * candidate is rejected for the frame when one of these is the top class with
 * a confident score, or clearly outscores the candidate.
 */
export const GLOBAL_COMPETING_CLASSES: readonly string[] = [
  'Speech',
  'Conversation',
  'Music',
  'Singing',
  'Typing',
  'Computer keyboard',
  'Clicking',
  'Chatter',
  'Television',
  'Walk, footsteps',
  'Rustle',
  'Scratch',
];
export const COMPETING_TOP1_MIN_SCORE = 0.42;
export const COMPETING_RATIO = 1.15;
export const COMPETING_MIN_SCORE = 0.32;

/** Background classes that tighten trigger thresholds when present. */
const BACKGROUND_SUPPRESSION_CLASSES: ReadonlyArray<{
  label: string;
  threshold: number;
  badge: string;
}> = [
  {
    label: 'Music',
    threshold: 0.32,
    badge: 'Background music detected — tightened sensitivity',
  },
  {
    label: 'Singing',
    threshold: 0.35,
    badge: 'Background music detected — tightened sensitivity',
  },
  {
    label: 'Speech',
    threshold: 0.55,
    badge: 'Ongoing speech detected — tightened sensitivity',
  },
  {
    label: 'Conversation',
    threshold: 0.45,
    badge: 'Ongoing speech detected — tightened sensitivity',
  },
  {
    label: 'Chatter',
    threshold: 0.4,
    badge: 'Ambient chatter detected — tightened sensitivity',
  },
  {
    label: 'Air conditioning',
    threshold: 0.35,
    badge: 'AC / fan hum detected — tightened sensitivity',
  },
  {
    label: 'Mechanical fan',
    threshold: 0.35,
    badge: 'AC / fan hum detected — tightened sensitivity',
  },
  {
    label: 'Traffic noise, roadway noise',
    threshold: 0.35,
    badge: 'Traffic noise detected — tightened sensitivity',
  },
  {
    label: 'Television',
    threshold: 0.4,
    badge: 'TV / speaker audio detected — tightened sensitivity',
  },
];

export const SELF_MUTE_DURATION_MS = 1500;
export const FALSE_ALARM_BUMP = 0.08;
export const MIN_THRESHOLD_OFFSET = -0.2;
export const MAX_THRESHOLD_OFFSET = 0.2;
export const LOW_MID_KNOCK_MIN_DB = 4.0;
export const KNOCK_MIN_CREST_DB = 7.5;
export const KNOCK_EXTRA_SNR_DB = 4;
export const CLAP_MIN_CREST_DB = 6.5;
export const KNOCK_STRONG_SINGLE_MARGIN = 0.1;
export const KNOCK_DOUBLE_PULSE_MIN_GAP_MS = 80;
export const KNOCK_DOUBLE_PULSE_MAX_GAP_MS = 800;
export const KNOCK_SHARP_SINGLE_MARGIN = 0.04;
export const KNOCK_SHARP_SINGLE_EXTRA_SNR_DB = 10;
export const KNOCK_SHARP_SINGLE_MIN_CREST_DB = 9.5;
export const KNOCK_SHARP_SINGLE_LOW_MID_MIN_DB = 6.0;
export const CROSS_TRIGGER_REFRACTORY_MS = 400;
export const MAX_CUSTOM_FINGERPRINTS = 8;

const SUPPRESSION_BOOST = 0.08;
const IGNORED_CLASS_BOOST = 0.18;
const IGNORED_CLASS_SOFT_THRESHOLD = 0.28;
const IGNORED_CLASS_TOP1_SUPPRESS_THRESHOLD = 0.4;

function clampThresholdOffset(offset: number): number {
  return Math.max(MIN_THRESHOLD_OFFSET, Math.min(MAX_THRESHOLD_OFFSET, Number(offset.toFixed(3))));
}

function clampBuiltInThreshold(value: number): number {
  return Math.max(0.15, Math.min(0.95, value));
}

export interface FusionConfig {
  presetId: EnvironmentPresetId;
  enabledTriggers: Record<string, boolean>;
  thresholdOffsets: Record<string, number>;
  addedLibrarySounds: string[];
  ignoredYamnetClasses: string[];
  cooldownMs: number;
}

export function createDefaultFusionConfig(): FusionConfig {
  return {
    presetId: 'quiet',
    enabledTriggers: createDefaultEnabledTriggers(),
    thresholdOffsets: createDefaultSensitivityOffsets(),
    addedLibrarySounds: [],
    ignoredYamnetClasses: [],
    cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
  };
}

/**
 * Pure, deterministic hybrid decision engine fusing MediaPipe YAMNet scores
 * with per-band DSP SNR, transient crest factor, tonality, active background
 * suppression, ignore-class suppression, configurable per-trigger cooldown,
 * and 1.5s self-mute gate.
 */
export class HybridFusionEngine {
  private config: FusionConfig;
  private lastFiredMs: Record<string, number> = {};
  private lastGlobalAlertMs: number | null = null;
  private selfMuteUntilMs = 0;
  private consecutiveHits = new Map<string, number>();
  private lastTransientImpulseMs: number | null = null;
  private eventSeq = 0;

  constructor(initialConfig?: Partial<FusionConfig>) {
    const defaults = createDefaultFusionConfig();
    const migratedEnabled = initialConfig?.enabledTriggers
      ? migrateLegacyTriggerMap(initialConfig.enabledTriggers)
      : defaults.enabledTriggers;

    const rawOffsets = initialConfig?.thresholdOffsets
      ? migrateLegacyOffsetMap(initialConfig.thresholdOffsets)
      : defaults.thresholdOffsets;
    const clampedOffsets: Record<string, number> = {};
    for (const [id, val] of Object.entries(rawOffsets)) {
      if (typeof val === 'number' && Number.isFinite(val)) {
        clampedOffsets[id] = clampThresholdOffset(val);
      }
    }

    this.config = {
      presetId: initialConfig?.presetId ?? defaults.presetId,
      enabledTriggers: migratedEnabled,
      thresholdOffsets: clampedOffsets,
      addedLibrarySounds: [...(initialConfig?.addedLibrarySounds ?? defaults.addedLibrarySounds)],
      ignoredYamnetClasses: [
        ...(initialConfig?.ignoredYamnetClasses ?? defaults.ignoredYamnetClasses),
      ],
      cooldownMs:
        typeof initialConfig?.cooldownMs === 'number' && initialConfig.cooldownMs >= 0
          ? initialConfig.cooldownMs
          : defaults.cooldownMs,
    };
  }

  getConfig(): FusionConfig {
    return {
      presetId: this.config.presetId,
      enabledTriggers: { ...this.config.enabledTriggers },
      thresholdOffsets: { ...this.config.thresholdOffsets },
      addedLibrarySounds: [...this.config.addedLibrarySounds],
      ignoredYamnetClasses: [...this.config.ignoredYamnetClasses],
      cooldownMs: this.config.cooldownMs,
    };
  }

  setPreset(presetId: EnvironmentPresetId): void {
    this.config.presetId = presetId;
  }

  setTriggerEnabled(triggerId: TriggerId, enabled: boolean): void {
    this.config.enabledTriggers[triggerId] = enabled;
    if (!enabled) {
      this.consecutiveHits.delete(triggerId);
    }
  }

  setAddedLibrarySounds(ids: readonly string[]): void {
    this.config.addedLibrarySounds = Array.from(new Set(ids));
  }

  setIgnoredYamnetClasses(classes: readonly string[]): void {
    this.config.ignoredYamnetClasses = Array.from(new Set(classes));
  }

  setCooldownMs(cooldownMs: number): void {
    if (Number.isFinite(cooldownMs) && cooldownMs >= 0) {
      this.config.cooldownMs = cooldownMs;
    }
  }

  setSensitivityOffset(triggerId: TriggerId, offset: number): number {
    const next = clampThresholdOffset(offset);
    this.config.thresholdOffsets[triggerId] = next;
    return next;
  }

  /** Raises trigger threshold on false-alarm feedback (clamped to [-0.20, +0.20]). */
  recordFalseAlarm(triggerId: TriggerId, step = FALSE_ALARM_BUMP): number {
    const current = this.config.thresholdOffsets[triggerId] ?? 0;
    const next = clampThresholdOffset(current + step);
    this.config.thresholdOffsets[triggerId] = next;
    return next;
  }

  undoFalseAlarm(triggerId: TriggerId, step = FALSE_ALARM_BUMP): number {
    const current = this.config.thresholdOffsets[triggerId] ?? 0;
    const next = clampThresholdOffset(current - step);
    this.config.thresholdOffsets[triggerId] = next;
    return next;
  }

  resetThresholdOffsets(triggerId?: TriggerId): void {
    if (triggerId) {
      this.config.thresholdOffsets[triggerId] = 0;
      return;
    }
    for (const id of Object.keys(this.config.thresholdOffsets)) {
      this.config.thresholdOffsets[id] = 0;
    }
  }

  /** Activates the 1.5s self-mute gate (called whenever Hoot plays a chime). */
  activateSelfMute(nowMs: number, durationMs = SELF_MUTE_DURATION_MS): void {
    this.selfMuteUntilMs = Math.max(this.selfMuteUntilMs, nowMs + durationMs);
  }

  resetState(): void {
    this.lastFiredMs = {};
    this.lastGlobalAlertMs = null;
    this.selfMuteUntilMs = 0;
    this.consecutiveHits.clear();
    this.lastTransientImpulseMs = null;
  }

  /**
   * Feeds a fast DSP transient pulse timestamp (called from audio frames)
   * so DSP double-knock impulses spaced 80–800ms apart can corroborate
   * a YAMNet Knock classification. Never fires on its own without YAMNet Knock.
   */
  recordDspImpulse(dsp: DspFrameMetrics): boolean {
    const preset = ENVIRONMENT_PRESETS[this.config.presetId];
    const minImpulseSnr = Math.max(
      preset.minSnrDb,
      preset.minSnrDb + 2 + (this.config.thresholdOffsets.knock ?? 0) * 20,
    );
    const isSharpPulse =
      !dsp.isClipping &&
      dsp.effectiveSnrDb >= minImpulseSnr &&
      dsp.rmsSnrDb >= preset.minSnrDb - 2 &&
      dsp.crestFactorDb >= KNOCK_MIN_CREST_DB &&
      dsp.tonalityDb < 34 &&
      dsp.lowMidDominanceDb >= LOW_MID_KNOCK_MIN_DB;

    if (!isSharpPulse) {
      return false;
    }

    const prev = this.lastTransientImpulseMs;
    if (prev !== null) {
      const gap = dsp.timestampMs - prev;
      if (gap >= KNOCK_DOUBLE_PULSE_MIN_GAP_MS && gap <= KNOCK_DOUBLE_PULSE_MAX_GAP_MS) {
        this.lastTransientImpulseMs = null;
        return true;
      }
      if (gap > KNOCK_DOUBLE_PULSE_MAX_GAP_MS) {
        this.lastTransientImpulseMs = dsp.timestampMs;
      }
    } else {
      this.lastTransientImpulseMs = dsp.timestampMs;
    }
    return false;
  }

  private evaluateSuppression(yamnet: YamnetFrame): {
    status: SuppressionStatus;
    suppressNonEmergency: boolean;
  } {
    let best: SuppressionStatus = {
      active: false,
      reason: null,
      matchedClass: null,
      score: 0,
      thresholdBoost: 0,
    };

    for (const rule of BACKGROUND_SUPPRESSION_CLASSES) {
      const score = yamnet.scoresByLabel[rule.label] ?? 0;
      if (score >= rule.threshold && score > best.score) {
        best = {
          active: true,
          reason: rule.badge,
          matchedClass: rule.label,
          score,
          thresholdBoost: SUPPRESSION_BOOST,
        };
      }
    }

    let suppressNonEmergency = false;
    if (this.config.ignoredYamnetClasses.length > 0) {
      const ignoredSet = new Set(this.config.ignoredYamnetClasses);
      const top1 = yamnet.topCategories[0];
      if (top1 && ignoredSet.has(top1.categoryName) && top1.score >= IGNORED_CLASS_TOP1_SUPPRESS_THRESHOLD) {
        suppressNonEmergency = true;
      }

      let highestIgnoredClass: string | null = null;
      let highestIgnoredScore = 0;
      for (const cls of this.config.ignoredYamnetClasses) {
        const s = yamnet.scoresByLabel[cls] ?? 0;
        if (s >= IGNORED_CLASS_SOFT_THRESHOLD && s > highestIgnoredScore) {
          highestIgnoredScore = s;
          highestIgnoredClass = cls;
        }
      }

      if (highestIgnoredClass) {
        best = {
          active: true,
          reason: suppressNonEmergency
            ? `Ignored sound "${highestIgnoredClass}" active — suppressing non-emergency alerts`
            : `Ignored sound "${highestIgnoredClass}" detected — tightened sensitivity`,
          matchedClass: highestIgnoredClass,
          score: highestIgnoredScore,
          thresholdBoost: best.thresholdBoost + IGNORED_CLASS_BOOST,
        };
      }
    }

    return { status: best, suppressNonEmergency };
  }

  private scoreLabels(
    labels: readonly string[],
    scoresByLabel: Record<string, number>,
  ): { score: number; matchedLabel: string } {
    let bestScore = 0;
    let bestLabel = labels[0] ?? '';

    for (const label of labels) {
      const s = scoresByLabel[label] ?? 0;
      if (s > bestScore) {
        bestScore = s;
        bestLabel = label;
      }
    }

    return { score: bestScore, matchedLabel: bestLabel };
  }

  private findCompetingClass(
    yamnet: YamnetFrame,
    candidateScore: number,
  ): { label: string; score: number } | null {
    const top1 = yamnet.topCategories[0];
    if (
      top1 &&
      top1.score >= COMPETING_TOP1_MIN_SCORE &&
      GLOBAL_COMPETING_CLASSES.includes(top1.categoryName)
    ) {
      return { label: top1.categoryName, score: top1.score };
    }
    let winner: { label: string; score: number } | null = null;
    for (const cls of GLOBAL_COMPETING_CLASSES) {
      const s = yamnet.scoresByLabel[cls] ?? 0;
      if (s >= COMPETING_MIN_SCORE && s >= candidateScore * COMPETING_RATIO && s > (winner?.score ?? 0)) {
        winner = { label: cls, score: s };
      }
    }
    return winner;
  }

  private scoreKnock(scoresByLabel: Record<string, number>): {
    score: number;
    knockPrimary: number;
    matchedLabel: string;
  } {
    const { score, matchedLabel } = this.scoreLabels(SOUND_DEFINITIONS.knock.yamnetLabels, scoresByLabel);
    return { score, knockPrimary: scoresByLabel['Knock'] ?? 0, matchedLabel };
  }

  evaluate(params: {
    nowMs: number;
    dsp: DspFrameMetrics;
    baseline: RoomBaseline;
    yamnet: YamnetFrame;
    customFingerprint?: CustomFingerprint | null;
    customFingerprints?: readonly CustomFingerprint[];
    dspDoublePulseDetected?: boolean;
    customSimilarityOverride?: number;
    customSimilaritiesOverride?: Record<string, number>;
    cooldownOverrideMs?: number;
    emergencyOnly?: boolean;
  }): FusionDecision {
    const {
      nowMs,
      dsp,
      baseline,
      yamnet,
      customFingerprint = null,
      customFingerprints,
      dspDoublePulseDetected,
      customSimilarityOverride,
      customSimilaritiesOverride,
      cooldownOverrideMs,
      emergencyOnly = false,
    } = params;

    const preset = ENVIRONMENT_PRESETS[this.config.presetId];
    const { status: suppression, suppressNonEmergency } = this.evaluateSuppression(yamnet);
    const selfMuted = nowMs < this.selfMuteUntilMs;
    const overloadWarning = dsp.isClipping;

    const minSnr = preset.minSnrDb + (suppression.active ? 2 : 0);
    const snrPassed = dsp.effectiveSnrDb >= minSnr;

    const evaluations: Record<TriggerId, TriggerEvaluation> = {};
    const candidates: Array<{
      triggerId: TriggerId;
      label: string;
      confidence: number;
      matchedLabel: string;
      explanation: string;
      priority: number;
    }> = [];

    const checkCooldown = (id: TriggerId, defCooldownMs?: number): boolean => {
      const prev = this.lastFiredMs[id];
      const cooldown = cooldownOverrideMs ?? this.config.cooldownMs ?? defCooldownMs ?? DEFAULT_TRIGGER_COOLDOWN_MS;
      return prev === undefined || nowMs - prev >= cooldown;
    };

    // Collect active definitions: all 23 built-ins + added extra library sounds
    const definitionsToEvaluate: SoundDefinition[] = BUILT_IN_TRIGGER_IDS.map(
      (id) => SOUND_DEFINITIONS[id],
    );
    for (const extraId of this.config.addedLibrarySounds) {
      if (extraId in EXTRA_LIBRARY_MAP) {
        definitionsToEvaluate.push(EXTRA_LIBRARY_MAP[extraId as ExtraLibraryTriggerId]);
      }
    }

    for (const def of definitionsToEvaluate) {
      const id = def.id;
      const isEnabled = Boolean(this.config.enabledTriggers[id]);

      // Skip disabled triggers completely (0% false-alarm surface)
      if (!isEnabled || (emergencyOnly && !def.isEmergency)) {
        this.consecutiveHits.delete(id);
        continue;
      }

      const offset = this.config.thresholdOffsets[id] ?? 0;
      const effectiveThreshold = clampBuiltInThreshold(
        def.baseThreshold + preset.confidenceOffset + suppression.thresholdBoost + offset,
      );

      // Top-1 ignored class >= 0.40 suppresses non-emergency triggers
      if (suppressNonEmergency && !def.isEmergency) {
        this.consecutiveHits.delete(id);
        evaluations[id] = {
          triggerId: id,
          rawScore: 0,
          effectiveThreshold,
          passed: false,
          reason: `Suppressed by ignored class (${suppression.matchedClass})`,
        };
        continue;
      }

      // Special strict Door Knock pipeline (NO blind DSP fallback)
      if (id === 'knock') {
        const { score, matchedLabel } = this.scoreKnock(yamnet.scoresByLabel);

        const competingFloor = Math.max(0.35, score * 0.9);
        let competingWinner: string | null = null;
        let competingScore = 0;
        for (const cls of KNOCK_COMPETING_CLASSES) {
          const s = yamnet.scoresByLabel[cls] ?? 0;
          if (s > competingFloor && s > competingScore) {
            competingScore = s;
            competingWinner = cls;
          }
        }
        const globalCompeting = this.findCompetingClass(yamnet, score);
        if (!competingWinner && globalCompeting) {
          competingWinner = globalCompeting.label;
          competingScore = globalCompeting.score;
        }

        const rmsSnrPassed = dsp.rmsSnrDb >= minSnr + KNOCK_EXTRA_SNR_DB;
        const crestPassed = dsp.crestFactorDb >= KNOCK_MIN_CREST_DB;
        const lowMidPassed = dsp.lowMidDominanceDb >= LOW_MID_KNOCK_MIN_DB;
        const acousticSanity = rmsSnrPassed && snrPassed && crestPassed && lowMidPassed;

        // DSP double-pulse ONLY corroborates a real YAMNet Knock hit (never fires alone)
        const pulseCorroborated =
          dspDoublePulseDetected !== undefined ? dspDoublePulseDetected : this.recordDspImpulse(dsp);

        const strongYamnetHit = score >= clampBuiltInThreshold(effectiveThreshold + KNOCK_STRONG_SINGLE_MARGIN);
        const sharpSingleHit =
          !suppression.active &&
          score >= clampBuiltInThreshold(effectiveThreshold + KNOCK_SHARP_SINGLE_MARGIN) &&
          dsp.rmsSnrDb >= minSnr + KNOCK_SHARP_SINGLE_EXTRA_SNR_DB &&
          dsp.crestFactorDb >= KNOCK_SHARP_SINGLE_MIN_CREST_DB &&
          dsp.lowMidDominanceDb >= KNOCK_SHARP_SINGLE_LOW_MID_MIN_DB &&
          dsp.tonalityDb < 34;
        const corroboratedYamnetHit = score >= effectiveThreshold && pulseCorroborated;
        const confirmed =
          !competingWinner && acousticSanity && (strongYamnetHit || sharpSingleHit || corroboratedYamnetHit);

        let reason = 'Below threshold';
        if (competingWinner) {
          reason = `Rejected competing sound (${competingWinner} ${Math.round(competingScore * 100)}%)`;
        } else if (!snrPassed || !rmsSnrPassed) {
          reason = `Below SNR gate (+${dsp.effectiveSnrDb.toFixed(0)} dB / RMS +${dsp.rmsSnrDb.toFixed(0)} dB)`;
        } else if (!crestPassed) {
          reason = `Rejected non-impulsive sound (crest ${dsp.crestFactorDb.toFixed(1)} dB < ${KNOCK_MIN_CREST_DB} dB)`;
        } else if (!lowMidPassed) {
          reason = `Rejected high-frequency transient (${dsp.lowMidDominanceDb.toFixed(1)} dB < +${LOW_MID_KNOCK_MIN_DB} dB low-mid)`;
        } else if (confirmed) {
          reason = strongYamnetHit
            ? `${matchedLabel} (${Math.round(score * 100)}%)`
            : sharpSingleHit
              ? `${matchedLabel} + sharp impulse (${Math.round(score * 100)}%)`
              : `${matchedLabel} + double-pulse (${Math.round(score * 100)}%)`;
        } else if (score >= effectiveThreshold && !pulseCorroborated) {
          reason = 'Awaiting double-pulse corroboration or stronger Knock';
        }

        evaluations[id] = {
          triggerId: id,
          rawScore: score,
          effectiveThreshold,
          passed: confirmed,
          reason,
        };

        if (confirmed && checkCooldown(id, def.cooldownMs)) {
          candidates.push({
            triggerId: id,
            label: def.label,
            confidence: score,
            matchedLabel,
            explanation: `${def.label} (${matchedLabel}) • +${dsp.effectiveSnrDb.toFixed(0)} dB above floor • ${Math.round(score * 100)}%`,
            priority: def.priority,
          });
        }
        continue;
      }

      const { score, matchedLabel } = this.scoreLabels(def.yamnetLabels, yamnet.scoresByLabel);

      const competing = def.isEmergency ? null : this.findCompetingClass(yamnet, score);
      if (competing) {
        this.consecutiveHits.set(id, 0);
        evaluations[id] = {
          triggerId: id,
          rawScore: score,
          effectiveThreshold,
          passed: false,
          reason: `Rejected competing sound (${competing.label} ${Math.round(competing.score * 100)}%)`,
        };
        continue;
      }

      const triggerMinSnr = def.isEmergency ? Math.max(5, minSnr - 2) : minSnr;
      const triggerSnrPassed = dsp.effectiveSnrDb >= triggerMinSnr;

      const impulseSupport =
        id !== 'clap_snap' ||
        (dsp.crestFactorDb >= CLAP_MIN_CREST_DB && dsp.rmsSnrDb >= Math.max(4, minSnr - 3));
      const strongSingleThreshold =
        def.strongSingle !== undefined
          ? clampBuiltInThreshold(
              def.strongSingle + preset.confidenceOffset + suppression.thresholdBoost + offset,
            )
          : clampBuiltInThreshold(effectiveThreshold + 0.15);

      const tonalSupport =
        def.minTonalityDb === undefined ||
        dsp.tonalityDb >= def.minTonalityDb ||
        score >= strongSingleThreshold;

      const frameHit = triggerSnrPassed && tonalSupport && impulseSupport && score >= effectiveThreshold;

      let confirmed = frameHit;
      let hitCount = 0;
      if (def.confirmFrames && def.confirmFrames > 1) {
        if (frameHit) {
          hitCount = (this.consecutiveHits.get(id) ?? 0) + 1;
          this.consecutiveHits.set(id, hitCount);
        } else {
          this.consecutiveHits.set(id, 0);
        }
        confirmed = frameHit && (hitCount >= def.confirmFrames || score >= strongSingleThreshold);
      }

      evaluations[id] = {
        triggerId: id,
        rawScore: score,
        effectiveThreshold,
        passed: confirmed,
        reason: !triggerSnrPassed
          ? `Below SNR gate (+${dsp.effectiveSnrDb.toFixed(0)} dB < +${triggerMinSnr} dB)`
          : !tonalSupport
            ? `Below tonality gate (${dsp.tonalityDb.toFixed(1)} dB < ${def.minTonalityDb} dB)`
            : !impulseSupport
              ? `Rejected non-impulsive sound (crest ${dsp.crestFactorDb.toFixed(1)} dB)`
              : confirmed
                ? `${matchedLabel} (${Math.round(score * 100)}%)`
                : frameHit && def.confirmFrames && def.confirmFrames > 1
                  ? `${hitCount}/${def.confirmFrames} confirmation frames`
                  : 'Below threshold',
      };

      if (confirmed && checkCooldown(id, def.cooldownMs)) {
        candidates.push({
          triggerId: id,
          label: def.label,
          confidence: score,
          matchedLabel,
          explanation: `${def.label} (${matchedLabel}) • +${dsp.effectiveSnrDb.toFixed(0)} dB above floor • ${Math.round(score * 100)}%`,
          priority: def.priority,
        });
      }
    }

    // Evaluate custom 2s 32-band spectral fingerprints (up to 8; supports legacy single arg)
    const activeFingerprints: CustomFingerprint[] = emergencyOnly
      ? []
      : customFingerprints && customFingerprints.length > 0
        ? customFingerprints.slice(0, MAX_CUSTOM_FINGERPRINTS)
        : customFingerprint
          ? [customFingerprint]
          : [];

    let bestCustomSimilarity = 0;
    let customMatchedWhileOnCooldown = false;
    const customSnrMin = Math.max(10, minSnr);
    const customSnrPassed = dsp.effectiveSnrDb >= customSnrMin;

    for (const fp of activeFingerprints) {
      const customTriggerId = `custom:${fp.id}`;
      const explicitEnabled = this.config.enabledTriggers[customTriggerId];
      const isEnabled =
        fp.enabled !== false &&
        (explicitEnabled !== undefined ? explicitEnabled : this.config.enabledTriggers.custom !== false);

      if (!isEnabled) {
        continue;
      }

      const offset =
        this.config.thresholdOffsets[customTriggerId] ?? this.config.thresholdOffsets.custom ?? 0;
      const effectiveThreshold = Math.max(
        0.72,
        Math.min(
          0.98,
          0.86 +
            preset.confidenceOffset * 0.4 +
            (suppression.active ? 0.04 : 0) +
            offset * 0.35,
        ),
      );

      if (suppressNonEmergency) {
        evaluations[customTriggerId] = {
          triggerId: customTriggerId,
          rawScore: 0,
          effectiveThreshold,
          passed: false,
          reason: `Suppressed by ignored class (${suppression.matchedClass})`,
        };
        continue;
      }

      const computedSim = matchCustomFingerprint(dsp, baseline, fp);
      const overrideForId =
        customSimilaritiesOverride?.[fp.id] ??
        (activeFingerprints.length === 1 ? customSimilarityOverride : undefined);
      const similarity =
        overrideForId !== undefined ? Math.max(computedSim, overrideForId) : computedSim;
      if (similarity > bestCustomSimilarity) {
        bestCustomSimilarity = similarity;
      }

      const hasValidFingerprint = fp.quality === 'good';
      const confirmed = hasValidFingerprint && customSnrPassed && similarity >= effectiveThreshold;

      evaluations[customTriggerId] = {
        triggerId: customTriggerId,
        rawScore: similarity,
        effectiveThreshold,
        passed: confirmed,
        reason:
          fp.quality === 'too_noisy'
            ? 'Sample too noisy — re-teach'
            : !hasValidFingerprint
              ? 'Not taught yet'
              : !customSnrPassed
                ? `Below +${customSnrMin} dB SNR gate`
                : confirmed
                  ? `${fp.label} (${Math.round(similarity * 100)}% match)`
                  : 'Below similarity threshold',
      };

      if (confirmed) {
        if (checkCooldown(customTriggerId)) {
          candidates.push({
            triggerId: customTriggerId,
            label: fp.label,
            confidence: similarity,
            matchedLabel: fp.label,
            explanation: `Custom "${fp.label}" • +${dsp.effectiveSnrDb.toFixed(0)} dB above floor • ${Math.round(similarity * 100)}% match`,
            priority: 92,
          });
        } else {
          customMatchedWhileOnCooldown = true;
        }
      }
    }

    // If a taught custom sound is actively repeating/decaying while on cooldown,
    // prevent lower-priority non-emergency triggers (like phone_ring/doorbell) from cascading off it.
    const eligibleCandidates = customMatchedWhileOnCooldown
      ? candidates.filter((c) => isEmergencyTrigger(c.triggerId) || c.priority >= 92)
      : candidates;

    let alert: AlertEvent | null = null;
    if (!selfMuted && eligibleCandidates.length > 0) {
      eligibleCandidates.sort((a, b) => b.priority - a.priority || b.confidence - a.confidence);
      const winner = eligibleCandidates[0];
      const inGlobalRefractory =
        this.lastGlobalAlertMs !== null &&
        nowMs - this.lastGlobalAlertMs < CROSS_TRIGGER_REFRACTORY_MS;
      // Emergency triggers (priority >= 98 or isEmergencyTrigger) always break through refractory
      if (!inGlobalRefractory || isEmergencyTrigger(winner.triggerId)) {
        this.lastFiredMs[winner.triggerId] = nowMs;
        this.lastGlobalAlertMs = nowMs;
        this.eventSeq += 1;

        const meta = getTriggerMeta(winner.triggerId, activeFingerprints);
        alert = {
          id: `evt-${nowMs}-${this.eventSeq}`,
          triggerId: winner.triggerId,
          categoryId: getCategoryForTrigger(winner.triggerId),
          label: winner.label || meta.label,
          timestampMs: nowMs,
          confidence: winner.confidence,
          snrDb: dsp.effectiveSnrDb,
          latencyMs: yamnet.latencyMs,
          matchedLabel: winner.matchedLabel,
          explanation: winner.explanation,
        };
      }
    }

    return {
      alert,
      suppression,
      overloadWarning,
      selfMuted,
      customSimilarity: bestCustomSimilarity,
      evaluations,
    };
  }
}
