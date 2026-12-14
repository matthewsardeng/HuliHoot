import { matchCustomFingerprint } from './dspEngine';
import {
  ENVIRONMENT_PRESETS,
  TRIGGER_META,
  type AlertEvent,
  type BuiltInTriggerId,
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

/** Curated AudioSet/YAMNet class mapping for the 4 built-in triggers. */
export const CURATED_YAMNET_MAP: Record<BuiltInTriggerId, readonly string[]> = {
  knock: ['Knock', 'Door', 'Tap', 'Wood', 'Thump, thud', 'Slam'],
  doorbell: [
    'Doorbell',
    'Ding-dong',
    'Bell',
    'Telephone bell ringing',
    'Telephone',
    'Ringtone',
    'Chime',
    'Wind chime',
    'Tubular bells',
    'Church bell',
    'Bicycle bell',
  ],
  alarm: [
    'Smoke detector, smoke alarm',
    'Fire alarm',
    'Siren',
    'Civil defense siren',
    'Police car (siren)',
    'Ambulance (siren)',
    'Fire engine, fire truck (siren)',
    'Buzzer',
    'Beep, bleep',
    'Microwave oven',
    'Alarm clock',
    'Alarm',
  ],
  attention: [
    'Clapping',
    'Applause',
    'Finger snapping',
    'Whistling',
    'Whistle',
    'Shout',
    'Yell',
    'Screaming',
  ],
};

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
    label: 'Inside, small room',
    threshold: 0.55,
    badge: 'Room ambience active — tightened sensitivity',
  },
  {
    label: 'Television',
    threshold: 0.4,
    badge: 'TV / speaker audio detected — tightened sensitivity',
  },
];

/**
 * Specific non-parent alarm subclasses. In AudioSet ontology, generic "Alarm" is a
 * parent label co-activated by Telephone, Ringtone, and Doorbell; checking specific
 * subclasses prevents doorbells/ringtones from being mislabeled as Alarms while
 * keeping top safety priority for real smoke/fire alarms, sirens, and beeps.
 */
const SPECIFIC_ALARM_CLASSES: readonly string[] = [
  'Smoke detector, smoke alarm',
  'Fire alarm',
  'Siren',
  'Civil defense siren',
  'Police car (siren)',
  'Ambulance (siren)',
  'Fire engine, fire truck (siren)',
  'Buzzer',
  'Beep, bleep',
  'Microwave oven',
  'Alarm clock',
];

export const SELF_MUTE_DURATION_MS = 1500;
export const FALSE_ALARM_BUMP = 0.08;
export const MIN_THRESHOLD_OFFSET = -0.2;
export const MAX_THRESHOLD_OFFSET = 0.2;
export const LOW_MID_KNOCK_MIN_DB = 4;
export const CROSS_TRIGGER_REFRACTORY_MS = 1200;
const SUPPRESSION_BOOST = 0.1;

function clampThresholdOffset(offset: number): number {
  return Math.max(MIN_THRESHOLD_OFFSET, Math.min(MAX_THRESHOLD_OFFSET, Number(offset.toFixed(3))));
}

function clampBuiltInThreshold(value: number): number {
  return Math.max(0.15, Math.min(0.95, value));
}

export interface FusionConfig {
  presetId: EnvironmentPresetId;
  enabledTriggers: Record<TriggerId, boolean>;
  thresholdOffsets: Record<TriggerId, number>;
}

export function createDefaultFusionConfig(): FusionConfig {
  return {
    presetId: 'quiet',
    enabledTriggers: {
      knock: TRIGGER_META.knock.defaultEnabled,
      doorbell: TRIGGER_META.doorbell.defaultEnabled,
      alarm: TRIGGER_META.alarm.defaultEnabled,
      attention: TRIGGER_META.attention.defaultEnabled,
      custom: TRIGGER_META.custom.defaultEnabled,
    },
    thresholdOffsets: {
      knock: 0,
      doorbell: 0,
      alarm: 0,
      attention: 0,
      custom: 0,
    },
  };
}

/**
 * Pure, deterministic hybrid decision engine fusing MediaPipe YAMNet scores
 * with per-band DSP SNR, transient crest factor, tonality, active background
 * suppression, 4s per-trigger cooldown, and 1.5s self-mute gate.
 */
export class HybridFusionEngine {
  private config: FusionConfig;
  private lastFiredMs: Partial<Record<TriggerId, number>> = {};
  private lastGlobalAlertMs: number | null = null;
  private selfMuteUntilMs = 0;
  private alarmConsecutiveCount = 0;
  private lastTransientImpulseMs: number | null = null;
  private eventSeq = 0;

  constructor(initialConfig?: Partial<FusionConfig>) {
    const defaults = createDefaultFusionConfig();
    const clampedOffsets = { ...defaults.thresholdOffsets };
    if (initialConfig?.thresholdOffsets) {
      for (const id of Object.keys(clampedOffsets) as TriggerId[]) {
        const val = initialConfig.thresholdOffsets[id];
        if (typeof val === 'number' && Number.isFinite(val)) {
          clampedOffsets[id] = clampThresholdOffset(val);
        }
      }
    }
    this.config = {
      presetId: initialConfig?.presetId ?? defaults.presetId,
      enabledTriggers: {
        ...defaults.enabledTriggers,
        ...(initialConfig?.enabledTriggers ?? {}),
      },
      thresholdOffsets: clampedOffsets,
    };
  }

  getConfig(): FusionConfig {
    return {
      presetId: this.config.presetId,
      enabledTriggers: { ...this.config.enabledTriggers },
      thresholdOffsets: { ...this.config.thresholdOffsets },
    };
  }

  setPreset(presetId: EnvironmentPresetId): void {
    this.config.presetId = presetId;
  }

  setTriggerEnabled(triggerId: TriggerId, enabled: boolean): void {
    this.config.enabledTriggers[triggerId] = enabled;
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
    (Object.keys(this.config.thresholdOffsets) as TriggerId[]).forEach((id) => {
      this.config.thresholdOffsets[id] = 0;
    });
  }

  /** Activates the 1.5s self-mute gate (called whenever Hoot plays a chime). */
  activateSelfMute(nowMs: number, durationMs = SELF_MUTE_DURATION_MS): void {
    this.selfMuteUntilMs = Math.max(this.selfMuteUntilMs, nowMs + durationMs);
  }

  resetState(): void {
    this.lastFiredMs = {};
    this.lastGlobalAlertMs = null;
    this.selfMuteUntilMs = 0;
    this.alarmConsecutiveCount = 0;
    this.lastTransientImpulseMs = null;
  }

  /**
   * Feeds a fast DSP-only transient pulse timestamp (called from audio frames)
   * so DSP double-knock impulses spaced 150–800ms apart can be detected even
   * between slower YAMNet windows.
   */
  recordDspImpulse(dsp: DspFrameMetrics): boolean {
    const preset = ENVIRONMENT_PRESETS[this.config.presetId];
    const minImpulseSnr = Math.max(
      preset.minSnrDb,
      preset.minSnrDb + 4 + (this.config.thresholdOffsets.knock ?? 0) * 25,
    );
    const isSharpPulse =
      !dsp.isClipping &&
      dsp.effectiveSnrDb >= minImpulseSnr &&
      dsp.crestFactorDb >= 10 &&
      dsp.tonalityDb < 34 &&
      dsp.lowMidDominanceDb >= LOW_MID_KNOCK_MIN_DB;

    if (!isSharpPulse) {
      return false;
    }

    const prev = this.lastTransientImpulseMs;
    if (prev !== null) {
      const gap = dsp.timestampMs - prev;
      if (gap >= 150 && gap <= 800) {
        this.lastTransientImpulseMs = null;
        return true;
      }
      if (gap > 800) {
        this.lastTransientImpulseMs = dsp.timestampMs;
      }
    } else {
      this.lastTransientImpulseMs = dsp.timestampMs;
    }
    return false;
  }

  private evaluateSuppression(yamnet: YamnetFrame): SuppressionStatus {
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
    return best;
  }

  private getBuiltInScore(
    triggerId: BuiltInTriggerId,
    scoresByLabel: Record<string, number>,
    labelOverride?: readonly string[],
  ): { score: number; matchedLabel: string } {
    const labels = labelOverride ?? CURATED_YAMNET_MAP[triggerId];
    let bestScore = 0;
    let bestLabel = labels[0];
    let secondBest = 0;

    for (const label of labels) {
      const s = scoresByLabel[label] ?? 0;
      if (s > bestScore) {
        secondBest = bestScore;
        bestScore = s;
        bestLabel = label;
      } else if (s > secondBest) {
        secondBest = s;
      }
    }

    // YAMNet often splits probability mass across sibling labels (e.g. Knock + Wood + Door)
    const combined = Math.min(1, bestScore + secondBest * 0.45);
    return { score: combined, matchedLabel: bestLabel };
  }

  evaluate(params: {
    nowMs: number;
    dsp: DspFrameMetrics;
    baseline: RoomBaseline;
    yamnet: YamnetFrame;
    customFingerprint: CustomFingerprint | null;
    dspDoublePulseDetected?: boolean;
    customSimilarityOverride?: number;
  }): FusionDecision {
    const {
      nowMs,
      dsp,
      baseline,
      yamnet,
      customFingerprint,
      dspDoublePulseDetected,
      customSimilarityOverride,
    } = params;
    const preset = ENVIRONMENT_PRESETS[this.config.presetId];
    const suppression = this.evaluateSuppression(yamnet);
    const selfMuted = nowMs < this.selfMuteUntilMs;
    const overloadWarning = dsp.isClipping;
    const computedCustomSim = matchCustomFingerprint(dsp, baseline, customFingerprint);
    const customSimilarity =
      customSimilarityOverride !== undefined
        ? Math.max(computedCustomSim, customSimilarityOverride)
        : computedCustomSim;

    const minSnr = preset.minSnrDb + (suppression.active ? 2 : 0);
    const snrPassed = dsp.effectiveSnrDb >= minSnr;

    const evaluations = {} as Record<TriggerId, TriggerEvaluation>;
    const candidates: Array<{
      triggerId: TriggerId;
      confidence: number;
      matchedLabel: string;
      explanation: string;
      priority: number;
    }> = [];

    const checkCooldown = (id: TriggerId): boolean => {
      const prev = this.lastFiredMs[id];
      return prev === undefined || nowMs - prev >= TRIGGER_META[id].cooldownMs;
    };

    const doorbellRaw = this.getBuiltInScore('doorbell', yamnet.scoresByLabel);
    const specificAlarmPeak = SPECIFIC_ALARM_CLASSES.reduce(
      (max, lbl) => Math.max(max, yamnet.scoresByLabel[lbl] ?? 0),
      0,
    );

    // 1. Alarm & Beep (highest safety priority: 2 consecutive >= thresh OR 1 strong >= 0.65)
    {
      const id: TriggerId = 'alarm';
      // Exclude generic AudioSet parent "Alarm" when a specific Doorbell/Telephone/Ringtone
      // child class explains it and no specific safety/appliance alarm subclass is active.
      const ignoreGenericParentAlarm = doorbellRaw.score >= 0.35 && specificAlarmPeak < 0.25;
      const { score, matchedLabel } = this.getBuiltInScore(
        id,
        yamnet.scoresByLabel,
        ignoreGenericParentAlarm ? SPECIFIC_ALARM_CLASSES : undefined,
      );
      const effectiveThreshold = clampBuiltInThreshold(
        TRIGGER_META.alarm.baseThreshold +
          preset.confidenceOffset +
          suppression.thresholdBoost +
          this.config.thresholdOffsets.alarm,
      );
      const strongSingleThreshold = clampBuiltInThreshold(
        0.65 + preset.confidenceOffset + suppression.thresholdBoost + this.config.thresholdOffsets.alarm,
      );

      const tonalSupport = dsp.tonalityDb >= 8 || score >= strongSingleThreshold;
      const frameHit =
        this.config.enabledTriggers.alarm && snrPassed && tonalSupport && score >= effectiveThreshold;

      if (frameHit) {
        this.alarmConsecutiveCount += 1;
      } else {
        this.alarmConsecutiveCount = 0;
      }

      const confirmed =
        frameHit &&
        (this.alarmConsecutiveCount >= 2 || score >= strongSingleThreshold);

      evaluations.alarm = {
        triggerId: 'alarm',
        rawScore: score,
        effectiveThreshold,
        passed: confirmed,
        reason: !this.config.enabledTriggers.alarm
          ? 'Disabled'
          : !snrPassed
            ? `Below SNR gate (+${dsp.effectiveSnrDb.toFixed(0)} dB < +${minSnr} dB)`
            : confirmed
              ? `${matchedLabel} (${Math.round(score * 100)}%)`
              : frameHit
                ? '1/2 confirmation frames'
                : 'Below threshold',
      };

      if (confirmed && checkCooldown('alarm')) {
        // Specific alarm subclasses retain top safety priority (100); generic parent "Alarm"
        // yields to specific child triggers (e.g. Doorbell / Telephone / Ringtone at 85)
        const alarmPriority = specificAlarmPeak >= 0.25 ? 100 : 78;
        candidates.push({
          triggerId: 'alarm',
          confidence: score,
          matchedLabel,
          explanation: `${TRIGGER_META.alarm.label} (${matchedLabel}) • +${dsp.effectiveSnrDb.toFixed(0)} dB above floor • ${Math.round(score * 100)}%`,
          priority: alarmPriority,
        });
      }
    }

    // 2. Door Knock (1 strong YAMNet hit + SNR/transient + low-mid body OR DSP double-pulse)
    {
      const id: TriggerId = 'knock';
      const { score, matchedLabel } = this.getBuiltInScore(id, yamnet.scoresByLabel);
      const effectiveThreshold = clampBuiltInThreshold(
        TRIGGER_META.knock.baseThreshold +
          preset.confidenceOffset +
          suppression.thresholdBoost +
          this.config.thresholdOffsets.knock,
      );

      const transientSupport = dsp.crestFactorDb >= 7.5 || score >= effectiveThreshold + 0.15;
      const lowMidPassed = dsp.lowMidDominanceDb >= LOW_MID_KNOCK_MIN_DB;
      const yamnetConfirmed =
        this.config.enabledTriggers.knock &&
        snrPassed &&
        transientSupport &&
        lowMidPassed &&
        score >= effectiveThreshold;

      // DSP double-pulse fallback only when background music/speech suppression is inactive.
      // Only invoke recordDspImpulse here if caller did not pre-track impulses per audio frame.
      const pulseDetected =
        dspDoublePulseDetected !== undefined ? dspDoublePulseDetected : this.recordDspImpulse(dsp);
      const minDspFallbackSnr = Math.max(
        minSnr,
        minSnr + 4 + (this.config.thresholdOffsets.knock ?? 0) * 25,
      );
      const dspFallbackConfirmed =
        this.config.enabledTriggers.knock &&
        !suppression.active &&
        pulseDetected &&
        dsp.tonalityDb < 36 &&
        lowMidPassed &&
        dsp.effectiveSnrDb >= minDspFallbackSnr;

      const confirmed = yamnetConfirmed || dspFallbackConfirmed;
      const confidence = yamnetConfirmed ? score : Math.max(score, 0.72);
      const sourceLabel = yamnetConfirmed ? matchedLabel : 'DSP Double-Pulse';

      evaluations.knock = {
        triggerId: 'knock',
        rawScore: score,
        effectiveThreshold,
        passed: confirmed,
        reason: !this.config.enabledTriggers.knock
          ? 'Disabled'
          : !snrPassed && !dspFallbackConfirmed
            ? `Below SNR gate (+${dsp.effectiveSnrDb.toFixed(0)} dB < +${minSnr} dB)`
            : !lowMidPassed && (score >= effectiveThreshold || pulseDetected)
              ? `Rejected high-frequency transient (${dsp.lowMidDominanceDb.toFixed(1)} dB < +${LOW_MID_KNOCK_MIN_DB} dB low-mid)`
              : confirmed
                ? `${sourceLabel} (${Math.round(confidence * 100)}%)`
                : 'Below threshold',
      };

      if (confirmed && checkCooldown('knock')) {
        candidates.push({
          triggerId: 'knock',
          confidence,
          matchedLabel: sourceLabel,
          explanation: `${TRIGGER_META.knock.label} (${sourceLabel}) • +${dsp.effectiveSnrDb.toFixed(0)} dB above floor • ${Math.round(confidence * 100)}%`,
          // Confident YAMNet knock takes priority 80; DSP-only fallback yields (50) to
          // confident YAMNet classifications like Attention (60), Doorbell (85), Alarm (100).
          priority: yamnetConfirmed ? 80 : 50,
        });
      }
    }

    // 3. Doorbell & Ring
    {
      const { score, matchedLabel } = doorbellRaw;
      const effectiveThreshold = clampBuiltInThreshold(
        TRIGGER_META.doorbell.baseThreshold +
          preset.confidenceOffset +
          suppression.thresholdBoost +
          this.config.thresholdOffsets.doorbell,
      );

      const tonalSupport = dsp.tonalityDb >= 7 || score >= effectiveThreshold + 0.15;
      const confirmed =
        this.config.enabledTriggers.doorbell &&
        snrPassed &&
        tonalSupport &&
        score >= effectiveThreshold;

      evaluations.doorbell = {
        triggerId: 'doorbell',
        rawScore: score,
        effectiveThreshold,
        passed: confirmed,
        reason: !this.config.enabledTriggers.doorbell
          ? 'Disabled'
          : !snrPassed
            ? `Below SNR gate (+${dsp.effectiveSnrDb.toFixed(0)} dB < +${minSnr} dB)`
            : confirmed
              ? `${matchedLabel} (${Math.round(score * 100)}%)`
              : 'Below threshold',
      };

      if (confirmed && checkCooldown('doorbell')) {
        candidates.push({
          triggerId: 'doorbell',
          confidence: score,
          matchedLabel,
          explanation: `${TRIGGER_META.doorbell.label} (${matchedLabel}) • +${dsp.effectiveSnrDb.toFixed(0)} dB above floor • ${Math.round(score * 100)}%`,
          priority: 85,
        });
      }
    }

    // 4. Attention Clap / Call (opt-in)
    {
      const id: TriggerId = 'attention';
      const { score, matchedLabel } = this.getBuiltInScore(id, yamnet.scoresByLabel);
      const effectiveThreshold = clampBuiltInThreshold(
        TRIGGER_META.attention.baseThreshold +
          preset.confidenceOffset +
          suppression.thresholdBoost +
          this.config.thresholdOffsets.attention,
      );

      const confirmed =
        this.config.enabledTriggers.attention && snrPassed && score >= effectiveThreshold;

      evaluations.attention = {
        triggerId: 'attention',
        rawScore: score,
        effectiveThreshold,
        passed: confirmed,
        reason: !this.config.enabledTriggers.attention
          ? 'Opt-in disabled'
          : !snrPassed
            ? `Below SNR gate (+${dsp.effectiveSnrDb.toFixed(0)} dB < +${minSnr} dB)`
            : confirmed
              ? `${matchedLabel} (${Math.round(score * 100)}%)`
              : 'Below threshold',
      };

      if (confirmed && checkCooldown('attention')) {
        candidates.push({
          triggerId: 'attention',
          confidence: score,
          matchedLabel,
          explanation: `${TRIGGER_META.attention.label} (${matchedLabel}) • +${dsp.effectiveSnrDb.toFixed(0)} dB above floor • ${Math.round(score * 100)}%`,
          priority: 60,
        });
      }
    }

    // 5. Custom 2s 32-band spectral fingerprint
    {
      const effectiveThreshold = Math.max(
        0.72,
        Math.min(
          0.98,
          TRIGGER_META.custom.baseThreshold +
            preset.confidenceOffset * 0.4 +
            (suppression.active ? 0.04 : 0) +
            this.config.thresholdOffsets.custom * 0.35,
        ),
      );
      const customSnrMin = Math.max(10, minSnr);
      const customSnrPassed = dsp.effectiveSnrDb >= customSnrMin;
      const hasValidFingerprint =
        customFingerprint !== null && customFingerprint.quality === 'good';

      const confirmed =
        this.config.enabledTriggers.custom &&
        hasValidFingerprint &&
        customSnrPassed &&
        customSimilarity >= effectiveThreshold;

      evaluations.custom = {
        triggerId: 'custom',
        rawScore: customSimilarity,
        effectiveThreshold,
        passed: confirmed,
        reason: !customFingerprint
          ? 'Not taught yet'
          : customFingerprint.quality === 'too_noisy'
            ? 'Sample too noisy — re-teach'
            : !hasValidFingerprint
              ? 'Not taught yet'
              : !this.config.enabledTriggers.custom
                ? 'Disabled'
                : !customSnrPassed
                  ? `Below +${customSnrMin} dB SNR gate`
                  : confirmed
                    ? `${customFingerprint.label} (${Math.round(customSimilarity * 100)}% match)`
                    : 'Below similarity threshold',
      };

      if (confirmed && checkCooldown('custom') && customFingerprint) {
        candidates.push({
          triggerId: 'custom',
          confidence: customSimilarity,
          matchedLabel: customFingerprint.label,
          explanation: `Custom "${customFingerprint.label}" • +${dsp.effectiveSnrDb.toFixed(0)} dB above floor • ${Math.round(customSimilarity * 100)}% match`,
          priority: 90,
        });
      }
    }

    let alert: AlertEvent | null = null;
    if (!selfMuted && candidates.length > 0) {
      candidates.sort((a, b) => b.priority - a.priority || b.confidence - a.confidence);
      const winner = candidates[0];
      const inGlobalRefractory =
        this.lastGlobalAlertMs !== null &&
        nowMs - this.lastGlobalAlertMs < CROSS_TRIGGER_REFRACTORY_MS;
      // Specific safety alarms (priority 100) always break through the brief cross-trigger
      // refractory window; lower-priority triggers wait so decaying tails never cascade.
      if (!inGlobalRefractory || winner.priority >= 100) {
        this.lastFiredMs[winner.triggerId] = nowMs;
        this.lastGlobalAlertMs = nowMs;
        this.eventSeq += 1;

        alert = {
          id: `evt-${nowMs}-${this.eventSeq}`,
          triggerId: winner.triggerId,
          label:
            winner.triggerId === 'custom' && customFingerprint
              ? customFingerprint.label
              : TRIGGER_META[winner.triggerId].label,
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
      customSimilarity,
      evaluations,
    };
  }
}
