import {
  analyzePcmFrame,
  computeRoomBaseline,
  createDefaultBaseline,
  DspWindowTracker,
  extractCustomFingerprint,
  matchCustomFingerprint,
  updateAdaptiveBaseline,
} from '../audio/dspEngine';
import {
  HybridFusionEngine,
  MAX_CUSTOM_FINGERPRINTS,
  SELF_MUTE_DURATION_MS,
  type FusionConfig,
} from '../audio/fusionEngine';
import {
  evaluateAudioClipWithModel,
  runRealModelSelfTest,
  type ModelSelfTestCaseResult,
  type ModelSelfTestSummary,
} from '../audio/selfTestRunner';
import type {
  CustomFingerprint,
  DspFrameMetrics,
  EnvironmentPresetId,
  FusionDecision,
  RoomBaseline,
  TriggerId,
  YamnetFrame,
} from '../audio/types';
import { YamnetRunner, type YamnetInitInfo } from '../audio/yamnetRunner';

export type YamnetLike = Pick<
  YamnetRunner,
  'isReady' | 'init' | 'resetRingBuffer' | 'pushAndMaybeClassify' | 'classifyChunks' | 'dispose'
>;

export interface TelemetryPayload {
  dsp: DspFrameMetrics;
  baseline: RoomBaseline;
  yamnet: YamnetFrame | null;
  decision: FusionDecision | null;
}

export interface AudioCoreSink {
  onTelemetry(payload: TelemetryPayload): void;
  onCalibrationProgress(progress: number): void;
  onCalibrationComplete(baseline: RoomBaseline): void;
  onTeachProgress(progress: number): void;
  onTeachComplete(fingerprint: CustomFingerprint): void;
}

export type WorkerInboundMessage =
  | {
      type: 'init';
      requestId: number;
      config?: Partial<FusionConfig>;
      baseline?: RoomBaseline;
      customFingerprint?: CustomFingerprint | null;
      customFingerprints?: CustomFingerprint[];
    }
  | { type: 'pcm'; samples: Float32Array; sampleRate: number; timestampMs: number }
  | { type: 'resetSession' }
  | { type: 'startCalibration'; durationMs: number }
  | { type: 'cancelCalibration' }
  | { type: 'startTeach'; label: string; durationMs: number; icon?: string }
  | { type: 'cancelTeach' }
  | { type: 'clearCustomSound' }
  | { type: 'removeCustomSound'; id: string }
  | { type: 'setCustomFingerprint'; fingerprint: CustomFingerprint | null }
  | { type: 'setCustomFingerprints'; fingerprints: CustomFingerprint[] }
  | { type: 'setAddedLibrarySounds'; ids: string[] }
  | { type: 'setIgnoredYamnetClasses'; classes: string[] }
  | { type: 'setCooldownMs'; cooldownMs: number }
  | { type: 'setBaseline'; baseline: RoomBaseline }
  | { type: 'setPreset'; presetId: EnvironmentPresetId }
  | { type: 'setTriggerEnabled'; triggerId: TriggerId; enabled: boolean }
  | { type: 'setSensitivityOffset'; triggerId: TriggerId; offset: number }
  | { type: 'resetSensitivity'; triggerId?: TriggerId }
  | { type: 'activateSelfMute'; nowMs: number; durationMs?: number }
  | { type: 'runSelfTest'; requestId: number }
  | {
      type: 'evaluateClip';
      requestId: number;
      id: string;
      label: string;
      pcm: Float32Array;
      sampleRate: number;
      enableAttention?: boolean;
    }
  | { type: 'dispose' };

export type WorkerOutboundMessage =
  | { type: 'initResult'; requestId: number; ok: true; info: YamnetInitInfo }
  | { type: 'initResult'; requestId: number; ok: false; error: string }
  | ({ type: 'telemetry' } & TelemetryPayload)
  | { type: 'calibrationProgress'; progress: number }
  | { type: 'calibrationComplete'; baseline: RoomBaseline }
  | { type: 'teachProgress'; progress: number }
  | { type: 'teachComplete'; fingerprint: CustomFingerprint }
  | { type: 'selfTestResult'; requestId: number; ok: true; summary: ModelSelfTestSummary }
  | { type: 'selfTestResult'; requestId: number; ok: false; error: string }
  | { type: 'evaluateClipResult'; requestId: number; ok: true; result: ModelSelfTestCaseResult }
  | { type: 'evaluateClipResult'; requestId: number; ok: false; error: string };

interface CaptureBufferState {
  startAtMs: number | null;
  durationMs: number;
  lastReportedProgress: number;
  frames: DspFrameMetrics[];
}

interface TeachBufferState extends CaptureBufferState {
  label: string;
  icon?: string;
}

function upsertFingerprintList(
  current: readonly CustomFingerprint[],
  fp: CustomFingerprint,
): CustomFingerprint[] {
  const withoutSame = current.filter((item) => item.id !== fp.id);
  const next = [...withoutSame, fp];
  if (next.length > MAX_CUSTOM_FINGERPRINTS) {
    return next.slice(next.length - MAX_CUSTOM_FINGERPRINTS);
  }
  return next;
}

/**
 * Shared audio processing core executed inside `audioWorker.ts` in production
 * and directly on the main thread only as a fallback when Workers are unavailable.
 */
export class AudioEngineCore {
  private readonly sink: AudioCoreSink;
  private readonly yamnet: YamnetLike;
  private readonly fusion: HybridFusionEngine;
  private readonly dspWindow = new DspWindowTracker(975);
  private baseline: RoomBaseline;
  private customFingerprints: CustomFingerprint[] = [];
  private dspDoublePulsePending = false;
  private lastYamnet: YamnetFrame | null = null;
  private lastDecision: FusionDecision | null = null;
  private lastTelemetryEmitMs = -Infinity;
  private calibration: CaptureBufferState | null = null;
  private teach: TeachBufferState | null = null;

  constructor(
    sink: AudioCoreSink,
    options?: {
      yamnet?: YamnetLike;
      initialConfig?: Partial<FusionConfig>;
      initialBaseline?: RoomBaseline;
      initialCustomFingerprint?: CustomFingerprint | null;
      initialCustomFingerprints?: CustomFingerprint[];
    },
  ) {
    this.sink = sink;
    this.yamnet = options?.yamnet ?? new YamnetRunner();
    this.fusion = new HybridFusionEngine(options?.initialConfig);
    this.baseline = options?.initialBaseline ?? createDefaultBaseline(-65);
    if (options?.initialCustomFingerprints && options.initialCustomFingerprints.length > 0) {
      this.customFingerprints = options.initialCustomFingerprints.slice(0, MAX_CUSTOM_FINGERPRINTS);
    } else if (options?.initialCustomFingerprint) {
      this.customFingerprints = [options.initialCustomFingerprint];
    }
  }

  async init(params?: {
    config?: Partial<FusionConfig>;
    baseline?: RoomBaseline;
    customFingerprint?: CustomFingerprint | null;
    customFingerprints?: CustomFingerprint[];
  }): Promise<YamnetInitInfo> {
    if (params?.config) {
      this.applyConfig(params.config);
    }
    if (params?.baseline) {
      this.baseline = params.baseline;
    }
    if (params?.customFingerprints !== undefined) {
      this.customFingerprints = params.customFingerprints.slice(0, MAX_CUSTOM_FINGERPRINTS);
    } else if (params?.customFingerprint !== undefined) {
      this.customFingerprints = params.customFingerprint ? [params.customFingerprint] : [];
    }
    return this.yamnet.init();
  }

  private applyConfig(config: Partial<FusionConfig>): void {
    if (config.presetId) {
      this.fusion.setPreset(config.presetId);
    }
    if (config.enabledTriggers) {
      for (const [id, enabled] of Object.entries(config.enabledTriggers)) {
        if (typeof enabled === 'boolean') {
          this.fusion.setTriggerEnabled(id as TriggerId, enabled);
        }
      }
    }
    if (config.thresholdOffsets) {
      for (const [id, offset] of Object.entries(config.thresholdOffsets)) {
        if (typeof offset === 'number') {
          this.fusion.setSensitivityOffset(id as TriggerId, offset);
        }
      }
    }
    if (config.addedLibrarySounds) {
      this.fusion.setAddedLibrarySounds(config.addedLibrarySounds);
    }
    if (config.ignoredYamnetClasses) {
      this.fusion.setIgnoredYamnetClasses(config.ignoredYamnetClasses);
    }
    if (typeof config.cooldownMs === 'number') {
      this.fusion.setCooldownMs(config.cooldownMs);
    }
  }

  processPcm(samples: Float32Array, sampleRate: number, timestampMs: number): void {
    const dsp = analyzePcmFrame(samples, sampleRate, this.baseline, timestampMs);

    if (this.calibration) {
      const cal = this.calibration;
      if (cal.startAtMs === null || timestampMs < cal.startAtMs) {
        cal.startAtMs = timestampMs;
      }
      cal.frames.push(dsp);
      const elapsed = timestampMs - cal.startAtMs;
      const progress = Math.min(1, Math.max(0, elapsed / cal.durationMs));
      if (progress >= 1 || progress - cal.lastReportedProgress >= 0.04) {
        cal.lastReportedProgress = progress;
        this.sink.onCalibrationProgress(progress);
      }
      if (elapsed >= cal.durationMs) {
        const nextBaseline = computeRoomBaseline(cal.frames, timestampMs, cal.durationMs);
        this.baseline = nextBaseline;
        this.calibration = null;
        this.resetProcessingBuffers();
        this.sink.onCalibrationComplete(nextBaseline);
      }
      this.emitThrottledTelemetry(dsp, timestampMs);
      return;
    }

    if (this.teach) {
      const teach = this.teach;
      if (teach.startAtMs === null || timestampMs < teach.startAtMs) {
        teach.startAtMs = timestampMs;
      }
      teach.frames.push(dsp);
      const elapsed = timestampMs - teach.startAtMs;
      const progress = Math.min(1, Math.max(0, elapsed / teach.durationMs));
      if (progress >= 1 || progress - teach.lastReportedProgress >= 0.04) {
        teach.lastReportedProgress = progress;
        this.sink.onTeachProgress(progress);
      }
      if (elapsed >= teach.durationMs) {
        const rawFp = extractCustomFingerprint(teach.frames, this.baseline, teach.label, timestampMs);
        const fp: CustomFingerprint = {
          ...rawFp,
          ...(teach.icon ? { icon: teach.icon } : {}),
          enabled: true,
        };
        if (fp.quality === 'good') {
          this.customFingerprints = upsertFingerprintList(this.customFingerprints, fp);
        }
        this.teach = null;
        this.resetProcessingBuffers();
        this.fusion.activateSelfMute(timestampMs, 600);
        this.sink.onTeachComplete(fp);
      }
      this.emitThrottledTelemetry(dsp, timestampMs);
      return;
    }

    this.baseline = updateAdaptiveBaseline(this.baseline, dsp);
    const customSims: Record<string, number> = {};
    let bestCustomSim = 0;
    for (const fp of this.customFingerprints) {
      if (fp.enabled === false) continue;
      const sim = matchCustomFingerprint(dsp, this.baseline, fp);
      customSims[fp.id] = sim;
      if (sim > bestCustomSim) bestCustomSim = sim;
    }
    this.dspWindow.push(dsp, bestCustomSim, customSims);
    if (this.fusion.recordDspImpulse(dsp)) {
      this.dspDoublePulsePending = true;
    }

    const yamnetFrame = this.yamnet.pushAndMaybeClassify(samples, sampleRate, timestampMs, 300);
    if (yamnetFrame) {
      const windowSummary = this.dspWindow.summarize(timestampMs, dsp);
      const decision = this.fusion.evaluate({
        nowMs: timestampMs,
        dsp: windowSummary.dsp,
        baseline: this.baseline,
        yamnet: yamnetFrame,
        customFingerprint: this.customFingerprints[0] ?? null,
        customFingerprints: this.customFingerprints,
        dspDoublePulseDetected: this.dspDoublePulsePending,
        customSimilarityOverride: windowSummary.bestCustomSimilarity,
        customSimilaritiesOverride: windowSummary.bestCustomSimilarities,
      });
      this.dspDoublePulsePending = false;
      this.lastYamnet = yamnetFrame;
      this.lastDecision = decision;
      this.lastTelemetryEmitMs = timestampMs;
      this.sink.onTelemetry({
        dsp: windowSummary.dsp,
        baseline: this.baseline,
        yamnet: yamnetFrame,
        decision,
      });
      return;
    }

    this.emitThrottledTelemetry(dsp, timestampMs);
  }

  private emitThrottledTelemetry(dsp: DspFrameMetrics, timestampMs: number): void {
    if (timestampMs < this.lastTelemetryEmitMs || timestampMs - this.lastTelemetryEmitMs >= 80) {
      this.lastTelemetryEmitMs = timestampMs;
      this.sink.onTelemetry({
        dsp,
        baseline: this.baseline,
        yamnet: this.lastYamnet,
        decision: this.lastDecision,
      });
    }
  }

  private resetProcessingBuffers(): void {
    this.dspWindow.reset();
    this.yamnet.resetRingBuffer();
    this.dspDoublePulsePending = false;
  }

  resetSession(): void {
    this.calibration = null;
    this.teach = null;
    this.lastYamnet = null;
    this.lastDecision = null;
    this.lastTelemetryEmitMs = -Infinity;
    this.resetProcessingBuffers();
    this.fusion.resetState();
  }

  startCalibration(durationMs = 3000): void {
    this.teach = null;
    this.calibration = {
      startAtMs: null,
      durationMs,
      lastReportedProgress: 0,
      frames: [],
    };
  }

  cancelCalibration(): void {
    this.calibration = null;
  }

  startTeach(label: string, durationMs = 2000, icon?: string): void {
    this.calibration = null;
    this.teach = {
      startAtMs: null,
      durationMs,
      lastReportedProgress: 0,
      label: label.trim() || 'Custom Sound',
      icon,
      frames: [],
    };
  }

  cancelTeach(): void {
    this.teach = null;
  }

  clearCustomSound(): void {
    this.customFingerprints = [];
    this.teach = null;
  }

  removeCustomSound(id: string): void {
    this.customFingerprints = this.customFingerprints.filter((fp) => fp.id !== id);
  }

  setCustomFingerprint(fingerprint: CustomFingerprint | null): void {
    this.customFingerprints = fingerprint ? [fingerprint] : [];
  }

  setCustomFingerprints(fingerprints: CustomFingerprint[]): void {
    this.customFingerprints = fingerprints.slice(0, MAX_CUSTOM_FINGERPRINTS);
  }

  setAddedLibrarySounds(ids: string[]): void {
    this.fusion.setAddedLibrarySounds(ids);
  }

  setIgnoredYamnetClasses(classes: string[]): void {
    this.fusion.setIgnoredYamnetClasses(classes);
  }

  setCooldownMs(cooldownMs: number): void {
    this.fusion.setCooldownMs(cooldownMs);
  }

  setBaseline(baseline: RoomBaseline): void {
    this.baseline = baseline;
  }

  setPreset(presetId: EnvironmentPresetId): void {
    this.fusion.setPreset(presetId);
  }

  setTriggerEnabled(triggerId: TriggerId, enabled: boolean): void {
    this.fusion.setTriggerEnabled(triggerId, enabled);
  }

  setSensitivityOffset(triggerId: TriggerId, offset: number): number {
    return this.fusion.setSensitivityOffset(triggerId, offset);
  }

  resetSensitivity(triggerId?: TriggerId): void {
    this.fusion.resetThresholdOffsets(triggerId);
  }

  activateSelfMute(nowMs: number, durationMs = SELF_MUTE_DURATION_MS): void {
    this.fusion.activateSelfMute(nowMs, durationMs);
  }

  runSelfTest(): ModelSelfTestSummary {
    return runRealModelSelfTest(this.yamnet as YamnetRunner);
  }

  evaluateClip(params: {
    id: string;
    label: string;
    pcm: Float32Array;
    sampleRate: number;
    enableAttention?: boolean;
  }): ModelSelfTestCaseResult {
    return evaluateAudioClipWithModel({
      id: params.id,
      label: params.label,
      expectedOutcome: 'User uploaded real clip',
      expectedTriggerId: null,
      pcm: params.pcm,
      sampleRate: params.sampleRate,
      yamnet: this.yamnet as YamnetRunner,
      baseline: createDefaultBaseline(-65),
      customFingerprint: this.customFingerprints[0] ?? null,
      enableAttention: params.enableAttention ?? true,
    });
  }

  dispose(): void {
    this.calibration = null;
    this.teach = null;
    this.yamnet.dispose();
  }
}
