import { createDefaultBaseline } from '../audio/dspEngine';
import {
  MAX_CUSTOM_FINGERPRINTS,
  MAX_THRESHOLD_OFFSET,
  MIN_THRESHOLD_OFFSET,
  SELF_MUTE_DURATION_MS,
  type FusionConfig,
} from '../audio/fusionEngine';
import { MicStreamManager, type MicError, type MicStreamCallbacks } from '../audio/micStream';
import type { ModelSelfTestCaseResult, ModelSelfTestSummary } from '../audio/selfTestRunner';
import {
  createDefaultEnabledTriggers,
  createDefaultSensitivityOffsets,
  migrateLegacyOffsetMap,
  migrateLegacyTriggerMap,
  type AlertEvent,
  type CustomFingerprint,
  type DspFrameMetrics,
  type EnvironmentPresetId,
  type FusionDecision,
  type RoomBaseline,
  type TriggerId,
  type YamnetFrame,
} from '../audio/types';
import type { YamnetInitInfo } from '../audio/yamnetRunner';
import {
  DEFAULT_TRIGGER_COOLDOWN_MS,
  SENSITIVITY_STEP,
  type CalibrationState,
  type MicCheckClip,
  type MicCheckState,
  type MonitorStatus,
  type SensitivityOffsets,
  type TeachState,
} from '../contracts/hootContract';
import {
  AudioEngineCore,
  type AudioCoreSink,
  type TelemetryPayload,
  type WorkerInboundMessage,
  type WorkerOutboundMessage,
  type YamnetLike,
} from './audioPipeline';

export interface MicController {
  isArmed(): boolean;
  arm(): Promise<void>;
  disarm(): Promise<void>;
}

export interface SoundMonitorState {
  status: MonitorStatus;
  modelState: 'idle' | 'loading' | 'ready' | 'error';
  modelReady: boolean;
  modelLoadMs: number | null;
  modelError: string | null;
  workerActive: boolean;
  micDeviceLabel: string;
  micError: MicError | null;
  presetId: EnvironmentPresetId;
  enabledTriggers: Record<string, boolean>;
  sensitivityOffsets: SensitivityOffsets;
  addedLibrarySounds: string[];
  ignoredYamnetClasses: string[];
  cooldownMs: number;
  baseline: RoomBaseline;
  customFingerprints: CustomFingerprint[];
  /** Legacy compatibility alias for customFingerprints[0] ?? null */
  customFingerprint: CustomFingerprint | null;
  calibration: CalibrationState;
  teach: TeachState;
  micCheck: MicCheckState;
  liveDsp: DspFrameMetrics | null;
  liveYamnet: YamnetFrame | null;
  liveDecision: FusionDecision | null;
  latestAlert: AlertEvent | null;
}

export interface SoundMonitorOptions {
  workerFactory?: () => Worker;
  micFactory?: (callbacks: MicStreamCallbacks) => MicController;
  yamnetFactory?: () => YamnetLike;
  initialPresetId?: EnvironmentPresetId;
  initialEnabledTriggers?: Partial<Record<string, boolean>>;
  initialSensitivityOffsets?: Partial<Record<string, number>>;
  initialAddedLibrarySounds?: string[];
  initialIgnoredYamnetClasses?: string[];
  initialCooldownMs?: number;
  initialBaseline?: RoomBaseline;
  initialCustomFingerprint?: CustomFingerprint | null;
  initialCustomFingerprints?: CustomFingerprint[];
  telemetryThrottleMs?: number;
  workerInitTimeoutMs?: number;
}

interface PendingRequest<T> {
  resolve: (value: T) => void;
  reject: (reason: Error) => void;
  timeoutId?: ReturnType<typeof setTimeout>;
}

function clampSensitivity(value: number): number {
  return Math.max(MIN_THRESHOLD_OFFSET, Math.min(MAX_THRESHOLD_OFFSET, Number(value.toFixed(3))));
}

function createInitialTriggers(
  overrides?: Partial<Record<string, boolean>>,
): Record<string, boolean> {
  if (!overrides) return createDefaultEnabledTriggers();
  const clean: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(overrides)) {
    if (typeof v === 'boolean') clean[k] = v;
  }
  return migrateLegacyTriggerMap(clean);
}

function createInitialOffsets(
  overrides?: Partial<Record<string, number>>,
): SensitivityOffsets {
  if (!overrides) return createDefaultSensitivityOffsets();
  const clean: Record<string, number> = {};
  for (const [k, v] of Object.entries(overrides)) {
    if (typeof v === 'number' && Number.isFinite(v)) clean[k] = v;
  }
  const migrated = migrateLegacyOffsetMap(clean);
  const clamped: SensitivityOffsets = {};
  for (const [k, v] of Object.entries(migrated)) {
    clamped[k] = clampSensitivity(v);
  }
  return clamped;
}

function upsertFingerprint(
  list: readonly CustomFingerprint[],
  fp: CustomFingerprint,
): CustomFingerprint[] {
  const filtered = list.filter((item) => item.id !== fp.id);
  const next = [...filtered, fp];
  if (next.length > MAX_CUSTOM_FINGERPRINTS) {
    return next.slice(next.length - MAX_CUSTOM_FINGERPRINTS);
  }
  return next;
}

function toTransferableFloat32(samples: Float32Array): Float32Array {
  if (samples.byteOffset === 0 && samples.byteLength === samples.buffer.byteLength) {
    return samples;
  }
  return samples.slice();
}

const MIN_EPOCH_MS = 1_000_000_000_000;

function normalizeEpochMs(value: number): number {
  return Number.isFinite(value) && value >= MIN_EPOCH_MS ? Math.round(value) : Date.now();
}

function createUniqueId(prefix: string, seq: number): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${seq}`;
}

/**
 * Deep acoustic facade coordinating MicStreamManager, off-thread audioWorker
 * (with automatic main-thread fallback), room calibration, multi-custom 2s teach,
 * and throttled telemetry/alert subscriptions.
 */
export class SoundMonitor {
  private readonly options: SoundMonitorOptions;
  private readonly telemetryThrottleMs: number;
  private readonly workerInitTimeoutMs: number;
  private readonly listeners = new Set<() => void>();
  private readonly alertListeners = new Set<(alert: AlertEvent) => void>();

  private state: SoundMonitorState;
  private mic: MicController | null = null;
  private worker: Worker | null = null;
  private fallbackCore: AudioEngineCore | null = null;
  private initPromise: Promise<YamnetInitInfo> | null = null;
  private nextRequestId = 1;
  private armSessionId = 0;
  private disposed = false;

  private pendingRpc = new Map<number, PendingRequest<unknown>>();
  private pendingCalibration: {
    promise: Promise<RoomBaseline | null>;
    resolve: (baseline: RoomBaseline | null) => void;
    timerId: ReturnType<typeof setTimeout> | null;
  } | null = null;
  private pendingTeach: {
    promise: Promise<CustomFingerprint | null>;
    resolve: (fp: CustomFingerprint | null) => void;
    timerId: ReturnType<typeof setTimeout> | null;
  } | null = null;
  private pendingMicCheck: {
    promise: Promise<MicCheckClip | null>;
    resolve: (clip: MicCheckClip | null) => void;
    timerId: ReturnType<typeof setTimeout> | null;
  } | null = null;

  private pendingTelemetryTimer: ReturnType<typeof setTimeout> | null = null;
  private lastTelemetryNotifyMs = -Infinity;
  private lastSeenAlertId: string | null = null;
  private emittedIdSeq = 0;

  constructor(options: SoundMonitorOptions = {}) {
    this.options = options;
    this.telemetryThrottleMs = options.telemetryThrottleMs ?? 85;
    this.workerInitTimeoutMs = options.workerInitTimeoutMs ?? 15_000;

    const baseline = options.initialBaseline ?? createDefaultBaseline(-65);
    const initialFingerprints: CustomFingerprint[] =
      options.initialCustomFingerprints && options.initialCustomFingerprints.length > 0
        ? options.initialCustomFingerprints.slice(0, MAX_CUSTOM_FINGERPRINTS)
        : options.initialCustomFingerprint
          ? [options.initialCustomFingerprint]
          : [];

    this.state = {
      status: 'idle',
      modelState: 'idle',
      modelReady: false,
      modelLoadMs: null,
      modelError: null,
      workerActive: false,
      micDeviceLabel: '',
      micError: null,
      presetId: options.initialPresetId ?? 'quiet',
      enabledTriggers: createInitialTriggers(options.initialEnabledTriggers),
      sensitivityOffsets: createInitialOffsets(options.initialSensitivityOffsets),
      addedLibrarySounds: Array.from(new Set(options.initialAddedLibrarySounds ?? [])),
      ignoredYamnetClasses: Array.from(new Set(options.initialIgnoredYamnetClasses ?? [])),
      cooldownMs:
        typeof options.initialCooldownMs === 'number' && options.initialCooldownMs >= 0
          ? options.initialCooldownMs
          : DEFAULT_TRIGGER_COOLDOWN_MS,
      baseline,
      customFingerprints: initialFingerprints,
      customFingerprint: initialFingerprints[0] ?? null,
      calibration: {
        active: false,
        progress: 0,
        floorRmsDb: baseline.floorRmsDb,
        calibratedAtMs: baseline.calibratedAtMs || null,
      },
      teach: {
        active: false,
        progress: 0,
        label: '',
        lastResult: initialFingerprints[initialFingerprints.length - 1] ?? null,
      },
      micCheck: {
        active: false,
        progress: 0,
        clip: null,
      },
      liveDsp: null,
      liveYamnet: null,
      liveDecision: null,
      latestAlert: null,
    };
  }

  getState = (): SoundMonitorState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  onAlert(listener: (alert: AlertEvent) => void): () => void {
    this.alertListeners.add(listener);
    return () => {
      this.alertListeners.delete(listener);
    };
  }

  isDisposed(): boolean {
    return this.disposed;
  }

  async init(): Promise<YamnetInitInfo> {
    if (this.disposed) {
      throw new Error('SoundMonitor has been disposed.');
    }
    if (this.state.modelReady && this.state.modelLoadMs !== null) {
      return {
        loadTimeMs: this.state.modelLoadMs,
        wasmRoot: '/models',
        modelPath: '/models/yamnet.tflite',
      };
    }
    if (this.initPromise) {
      return this.initPromise;
    }

    this.patchImmediate({ modelState: 'loading', modelError: null });

    this.initPromise = (async () => {
      try {
        const workerResult = await this.tryInitWorker();
        if (this.disposed) {
          throw new Error('SoundMonitor disposed during initialization.');
        }
        if (workerResult) {
          this.patchImmediate({
            modelState: 'ready',
            modelReady: true,
            modelLoadMs: workerResult.loadTimeMs,
            modelError: null,
            workerActive: true,
          });
          return workerResult;
        }

        const fallbackInfo = await this.initMainThreadFallback();
        if (this.disposed) {
          this.fallbackCore?.dispose();
          this.fallbackCore = null;
          throw new Error('SoundMonitor disposed during initialization.');
        }
        this.patchImmediate({
          modelState: 'ready',
          modelReady: true,
          modelLoadMs: fallbackInfo.loadTimeMs,
          modelError: null,
          workerActive: false,
        });
        return fallbackInfo;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (!this.disposed) {
          this.patchImmediate({
            modelState: 'error',
            modelReady: false,
            modelError: message,
            workerActive: false,
          });
        }
        this.initPromise = null;
        throw err;
      }
    })();

    return this.initPromise;
  }

  private createCoreSink(): AudioCoreSink {
    return {
      onTelemetry: (payload) => this.handleTelemetry(payload),
      onCalibrationProgress: (progress) => this.handleCalibrationProgress(progress),
      onCalibrationComplete: (baseline) => this.handleCalibrationComplete(baseline),
      onTeachProgress: (progress) => this.handleTeachProgress(progress),
      onTeachComplete: (fp) => this.handleTeachComplete(fp),
      onMicCheckProgress: (progress) => this.handleMicCheckProgress(progress),
      onMicCheckComplete: (clip) => this.handleMicCheckComplete(clip),
    };
  }

  private getCurrentFusionConfig(): FusionConfig {
    return {
      presetId: this.state.presetId,
      enabledTriggers: { ...this.state.enabledTriggers },
      thresholdOffsets: { ...this.state.sensitivityOffsets },
      addedLibrarySounds: [...this.state.addedLibrarySounds],
      ignoredYamnetClasses: [...this.state.ignoredYamnetClasses],
      cooldownMs: this.state.cooldownMs,
    };
  }

  private async tryInitWorker(): Promise<YamnetInitInfo | null> {
    if (!this.options.workerFactory && typeof Worker === 'undefined') {
      return null;
    }

    let worker: Worker;
    try {
      worker = this.options.workerFactory
        ? this.options.workerFactory()
        : new Worker(new URL('./audioWorker.ts', import.meta.url), { type: 'module' });
    } catch (err) {
      console.warn('[SoundMonitor] Web Worker unavailable; falling back to main thread.', err);
      return null;
    }

    this.worker = worker;

    const handleWorkerMessage = (event: MessageEvent<WorkerOutboundMessage>) => {
      const msg = event.data;
      switch (msg.type) {
        case 'initResult': {
          const pending = this.pendingRpc.get(msg.requestId);
          if (!pending) return;
          this.pendingRpc.delete(msg.requestId);
          if (pending.timeoutId) clearTimeout(pending.timeoutId);
          if (msg.ok) pending.resolve(msg.info);
          else pending.reject(new Error(msg.error));
          break;
        }
        case 'selfTestResult': {
          const pending = this.pendingRpc.get(msg.requestId);
          if (!pending) return;
          this.pendingRpc.delete(msg.requestId);
          if (pending.timeoutId) clearTimeout(pending.timeoutId);
          if (msg.ok) pending.resolve(msg.summary);
          else pending.reject(new Error(msg.error));
          break;
        }
        case 'evaluateClipResult': {
          const pending = this.pendingRpc.get(msg.requestId);
          if (!pending) return;
          this.pendingRpc.delete(msg.requestId);
          if (pending.timeoutId) clearTimeout(pending.timeoutId);
          if (msg.ok) pending.resolve(msg.result);
          else pending.reject(new Error(msg.error));
          break;
        }
        case 'telemetry':
          this.handleTelemetry({
            dsp: msg.dsp,
            baseline: msg.baseline,
            yamnet: msg.yamnet,
            decision: msg.decision,
          });
          break;
        case 'calibrationProgress':
          this.handleCalibrationProgress(msg.progress);
          break;
        case 'calibrationComplete':
          this.handleCalibrationComplete(msg.baseline);
          break;
        case 'teachProgress':
          this.handleTeachProgress(msg.progress);
          break;
        case 'teachComplete':
          this.handleTeachComplete(msg.fingerprint);
          break;
        case 'micCheckProgress':
          this.handleMicCheckProgress(msg.progress);
          break;
        case 'micCheckComplete':
          this.handleMicCheckComplete(msg.clip);
          break;
      }
    };

    const handleWorkerFailure = (reason: string) => {
      if (this.worker !== worker) return;
      this.teardownWorker();
      this.rejectAllPendingRpc(new Error(reason));
      this.cancelInFlightCaptures();
      if (!this.disposed && this.state.modelReady) {
        this.patchImmediate({
          workerActive: false,
          modelState: 'error',
          modelReady: false,
          modelError: reason,
          status: 'error',
        });
      }
    };

    worker.onmessage = handleWorkerMessage;
    worker.onerror = (ev: ErrorEvent) => {
      handleWorkerFailure(ev.message || 'Audio worker error');
    };

    try {
      const requestId = this.nextRequestId++;
      const info = await new Promise<YamnetInitInfo>((resolve, reject) => {
        const timeoutId = setTimeout(() => {
          this.pendingRpc.delete(requestId);
          reject(new Error('Audio worker initialization timed out.'));
        }, this.workerInitTimeoutMs);

        this.pendingRpc.set(requestId, {
          resolve: resolve as (v: unknown) => void,
          reject,
          timeoutId,
        });

        worker.postMessage({
          type: 'init',
          requestId,
          config: this.getCurrentFusionConfig(),
          baseline: this.state.baseline,
          customFingerprint: this.state.customFingerprint,
          customFingerprints: this.state.customFingerprints,
        } satisfies WorkerInboundMessage);
      });
      return info;
    } catch (err) {
      this.teardownWorker();
      if (this.disposed) return null;
      console.warn('[SoundMonitor] Worker init failed; falling back to main thread.', err);
      return null;
    }
  }

  private async initMainThreadFallback(): Promise<YamnetInitInfo> {
    const core = new AudioEngineCore(this.createCoreSink(), {
      yamnet: this.options.yamnetFactory?.(),
      initialConfig: this.getCurrentFusionConfig(),
      initialBaseline: this.state.baseline,
      initialCustomFingerprints: this.state.customFingerprints,
    });
    this.fallbackCore = core;
    try {
      return await core.init();
    } catch (err) {
      core.dispose();
      this.fallbackCore = null;
      throw err;
    }
  }

  async arm(): Promise<void> {
    if (this.disposed) return;
    const expectedSession = ++this.armSessionId;

    if (!this.state.modelReady) {
      await this.init();
    }
    if (this.disposed || this.armSessionId !== expectedSession) return;

    if (this.mic?.isArmed()) {
      return;
    }

    this.patchImmediate({ micError: null, status: 'starting' });

    const callbacks: MicStreamCallbacks = {
      onPcmChunk: (samples, sampleRate, timestampMs) => {
        if (this.disposed || this.armSessionId !== expectedSession) return;
        this.pushPcmChunk(samples, sampleRate, timestampMs);
      },
      onStatusChange: (micStatus) => {
        if (this.disposed || this.armSessionId !== expectedSession) return;
        if (micStatus === 'arming') {
          this.patchImmediate({ status: 'starting' });
        } else if (micStatus === 'armed') {
          const nextStatus: MonitorStatus = this.pendingCalibration
            ? 'calibrating'
            : this.pendingTeach
              ? 'teaching'
              : 'listening';
          this.patchImmediate({ status: nextStatus, micError: null });
        } else if (micStatus === 'recovering') {
          this.patchImmediate({ status: 'recovering' });
        } else if (micStatus === 'error') {
          this.cancelInFlightCaptures();
          this.patchImmediate({ status: 'error' });
        } else {
          this.cancelInFlightCaptures();
          this.patchImmediate({ status: 'idle' });
        }
      },
      onDeviceChange: (deviceLabel) => {
        if (this.disposed || this.armSessionId !== expectedSession) return;
        this.patchImmediate({ micDeviceLabel: deviceLabel });
      },
      onError: (err) => {
        if (this.disposed || this.armSessionId !== expectedSession) return;
        this.cancelInFlightCaptures();
        this.patchImmediate({ micError: err, status: 'error' });
      },
    };

    const mic = this.options.micFactory
      ? this.options.micFactory(callbacks)
      : new MicStreamManager(callbacks);
    this.mic = mic;

    try {
      await mic.arm();
      if (this.disposed || this.armSessionId !== expectedSession) {
        await mic.disarm();
      }
    } catch {
      if (this.armSessionId === expectedSession && !this.disposed) {
        this.patchImmediate({ status: 'error' });
      }
    }
  }

  async disarm(): Promise<void> {
    this.armSessionId += 1;
    this.cancelInFlightCaptures();
    this.clearTelemetryTimer();

    if (this.mic) {
      await this.mic.disarm();
    }
    this.sendEngineMessage({ type: 'resetSession' });

    if (!this.disposed) {
      this.patchImmediate({
        status: 'idle',
        liveDsp: null,
        calibration: { ...this.state.calibration, active: false, progress: 0 },
        teach: { ...this.state.teach, active: false, progress: 0 },
        micCheck: { active: false, progress: 0, clip: null },
      });
    }
  }

  async calibrateRoom(durationMs = 3000): Promise<RoomBaseline | null> {
    if (this.disposed) return null;
    if (this.pendingCalibration) {
      return this.pendingCalibration.promise;
    }
    if (this.pendingTeach) {
      this.cancelTeachOnly();
    }
    if (!this.mic?.isArmed()) {
      await this.arm();
    }
    if (this.disposed || !this.mic?.isArmed()) {
      return null;
    }

    let resolveCapture!: (baseline: RoomBaseline | null) => void;
    const promise = new Promise<RoomBaseline | null>((resolve) => {
      resolveCapture = resolve;
    });

    const timerId = setTimeout(() => {
      if (this.pendingCalibration?.promise === promise) {
        this.pendingCalibration = null;
        this.sendEngineMessage({ type: 'cancelCalibration' });
        this.patchImmediate({
          status: this.mic?.isArmed() ? 'listening' : 'idle',
          calibration: { ...this.state.calibration, active: false, progress: 0 },
        });
        resolveCapture(null);
      }
    }, durationMs + 5000);

    this.pendingCalibration = { promise, resolve: resolveCapture, timerId };
    this.patchImmediate({
      status: 'calibrating',
      calibration: { ...this.state.calibration, active: true, progress: 0 },
    });
    this.sendEngineMessage({ type: 'startCalibration', durationMs });
    return promise;
  }

  async startTeachSound(
    label: string,
    durationMs = 2000,
    icon?: string,
  ): Promise<CustomFingerprint | null> {
    if (this.disposed) return null;
    if (this.pendingTeach) {
      return this.pendingTeach.promise;
    }
    if (this.pendingCalibration) {
      this.cancelCalibrationOnly();
    }
    if (!this.mic?.isArmed()) {
      await this.arm();
    }
    if (this.disposed || !this.mic?.isArmed()) {
      return null;
    }

    const cleanLabel = label.trim() || 'Custom Sound';
    let resolveTeach!: (fp: CustomFingerprint | null) => void;
    const promise = new Promise<CustomFingerprint | null>((resolve) => {
      resolveTeach = resolve;
    });

    const timerId = setTimeout(() => {
      if (this.pendingTeach?.promise === promise) {
        this.pendingTeach = null;
        this.sendEngineMessage({ type: 'cancelTeach' });
        this.patchImmediate({
          status: this.mic?.isArmed() ? 'listening' : 'idle',
          teach: { ...this.state.teach, active: false, progress: 0 },
        });
        resolveTeach(null);
      }
    }, durationMs + 5000);

    this.pendingTeach = { promise, resolve: resolveTeach, timerId };
    this.patchImmediate({
      status: 'teaching',
      teach: { active: true, progress: 0, label: cleanLabel, lastResult: this.state.teach.lastResult },
    });
    this.sendEngineMessage({ type: 'startTeach', label: cleanLabel, durationMs, icon });
    return promise;
  }

  async startMicCheck(durationMs = 3000): Promise<MicCheckClip | null> {
    if (this.disposed) return null;
    if (this.pendingMicCheck) {
      return this.pendingMicCheck.promise;
    }
    if (this.pendingCalibration) {
      this.cancelCalibrationOnly();
    }
    if (this.pendingTeach) {
      this.cancelTeachOnly();
    }
    if (!this.mic?.isArmed()) {
      await this.arm();
    }
    if (this.disposed || !this.mic?.isArmed()) {
      return null;
    }

    let resolveCheck!: (clip: MicCheckClip | null) => void;
    const promise = new Promise<MicCheckClip | null>((resolve) => {
      resolveCheck = resolve;
    });

    const timerId = setTimeout(() => {
      if (this.pendingMicCheck?.promise === promise) {
        this.pendingMicCheck = null;
        this.sendEngineMessage({ type: 'cancelMicCheck' });
        this.patchImmediate({
          micCheck: { ...this.state.micCheck, active: false, progress: 0 },
        });
        resolveCheck(null);
      }
    }, durationMs + 5000);

    this.pendingMicCheck = { promise, resolve: resolveCheck, timerId };
    this.patchImmediate({
      micCheck: { active: true, progress: 0, clip: null },
    });
    this.sendEngineMessage({ type: 'startMicCheck', durationMs });
    return promise;
  }

  clearMicCheck(): void {
    this.cancelMicCheckOnly();
    if (!this.disposed) {
      this.patchImmediate({
        micCheck: { active: false, progress: 0, clip: null },
      });
    }
  }

  clearCustomSound(): void {
    this.sendEngineMessage({ type: 'clearCustomSound' });
    this.patchImmediate({
      customFingerprints: [],
      customFingerprint: null,
      teach: { active: false, progress: 0, label: '', lastResult: null },
    });
  }

  removeCustomSound(id: string): void {
    const nextList = this.state.customFingerprints.filter((fp) => fp.id !== id);
    this.sendEngineMessage({ type: 'removeCustomSound', id });
    this.patchImmediate({
      customFingerprints: nextList,
      customFingerprint: nextList[0] ?? null,
    });
  }

  renameCustomSound(id: string, label: string, icon?: string): CustomFingerprint[] {
    const trimmed = label.trim() || 'Custom Sound';
    const nextList = this.state.customFingerprints.map((fp) =>
      fp.id === id ? { ...fp, label: trimmed, ...(icon !== undefined ? { icon } : {}) } : fp,
    );
    this.sendEngineMessage({ type: 'setCustomFingerprints', fingerprints: nextList });
    this.patchImmediate({
      customFingerprints: nextList,
      customFingerprint: nextList[0] ?? null,
    });
    return nextList;
  }

  setCustomSoundEnabled(id: string, enabled: boolean): CustomFingerprint[] {
    const nextList = this.state.customFingerprints.map((fp) =>
      fp.id === id ? { ...fp, enabled } : fp,
    );
    this.sendEngineMessage({ type: 'setCustomFingerprints', fingerprints: nextList });
    this.setTriggerEnabled(`custom:${id}`, enabled);
    this.patchImmediate({
      customFingerprints: nextList,
      customFingerprint: nextList[0] ?? null,
    });
    return nextList;
  }

  setCustomFingerprints(fingerprints: CustomFingerprint[]): void {
    const capped = fingerprints.slice(0, MAX_CUSTOM_FINGERPRINTS);
    this.sendEngineMessage({ type: 'setCustomFingerprints', fingerprints: capped });
    this.patchImmediate({
      customFingerprints: capped,
      customFingerprint: capped[0] ?? null,
      teach: {
        ...this.state.teach,
        lastResult: capped[capped.length - 1] ?? null,
      },
    });
  }

  setAddedLibrarySounds(ids: string[]): void {
    const unique = Array.from(new Set(ids));
    this.sendEngineMessage({ type: 'setAddedLibrarySounds', ids: unique });
    this.patchImmediate({ addedLibrarySounds: unique });
  }

  setIgnoredYamnetClasses(classes: string[]): void {
    const unique = Array.from(new Set(classes));
    this.sendEngineMessage({ type: 'setIgnoredYamnetClasses', classes: unique });
    this.patchImmediate({ ignoredYamnetClasses: unique });
  }

  setCooldownMs(cooldownMs: number): void {
    if (!Number.isFinite(cooldownMs) || cooldownMs < 0) return;
    this.sendEngineMessage({ type: 'setCooldownMs', cooldownMs });
    this.patchImmediate({ cooldownMs });
  }

  loadPersistedConfig(params: {
    presetId?: EnvironmentPresetId;
    enabledTriggers?: Partial<Record<string, boolean>>;
    sensitivityOffsets?: Partial<Record<string, number>>;
    addedLibrarySounds?: string[];
    ignoredYamnetClasses?: string[];
    cooldownMs?: number;
    baseline?: RoomBaseline;
    customFingerprint?: CustomFingerprint | null;
    customFingerprints?: CustomFingerprint[];
  }): void {
    if (params.presetId) {
      this.setPreset(params.presetId);
    }
    if (params.enabledTriggers) {
      const migrated = createInitialTriggers(params.enabledTriggers);
      for (const [id, enabled] of Object.entries(migrated)) {
        this.sendEngineMessage({ type: 'setTriggerEnabled', triggerId: id, enabled });
      }
      this.patchImmediate({
        enabledTriggers: { ...this.state.enabledTriggers, ...migrated },
      });
    }
    if (params.sensitivityOffsets) {
      const migrated = createInitialOffsets(params.sensitivityOffsets);
      for (const [id, offset] of Object.entries(migrated)) {
        this.sendEngineMessage({ type: 'setSensitivityOffset', triggerId: id, offset });
      }
      this.patchImmediate({
        sensitivityOffsets: { ...this.state.sensitivityOffsets, ...migrated },
      });
    }
    if (params.addedLibrarySounds !== undefined) {
      this.setAddedLibrarySounds(params.addedLibrarySounds);
    }
    if (params.ignoredYamnetClasses !== undefined) {
      this.setIgnoredYamnetClasses(params.ignoredYamnetClasses);
    }
    if (typeof params.cooldownMs === 'number') {
      this.setCooldownMs(params.cooldownMs);
    }
    if (params.baseline) {
      this.sendEngineMessage({ type: 'setBaseline', baseline: params.baseline });
      this.patchImmediate({
        baseline: params.baseline,
        calibration: {
          active: false,
          progress: 0,
          floorRmsDb: params.baseline.floorRmsDb,
          calibratedAtMs: params.baseline.calibratedAtMs || null,
        },
      });
    }
    if (params.customFingerprints !== undefined) {
      this.setCustomFingerprints(params.customFingerprints);
    } else if (params.customFingerprint !== undefined) {
      this.setCustomFingerprints(params.customFingerprint ? [params.customFingerprint] : []);
    }
  }

  setPreset(presetId: EnvironmentPresetId): void {
    this.sendEngineMessage({ type: 'setPreset', presetId });
    this.patchImmediate({ presetId });
  }

  setTriggerEnabled(triggerId: TriggerId, enabled: boolean): void {
    this.sendEngineMessage({ type: 'setTriggerEnabled', triggerId, enabled });
    this.patchImmediate({
      enabledTriggers: { ...this.state.enabledTriggers, [triggerId]: enabled },
    });
  }

  setSensitivityOffset(triggerId: TriggerId, offset: number): number {
    const clamped = clampSensitivity(offset);
    this.sendEngineMessage({ type: 'setSensitivityOffset', triggerId, offset: clamped });
    this.patchImmediate({
      sensitivityOffsets: { ...this.state.sensitivityOffsets, [triggerId]: clamped },
    });
    return clamped;
  }

  markFalseAlarm(
    triggerId: TriggerId,
    step = SENSITIVITY_STEP,
  ): { prevOffset: number; nextOffset: number; appliedDelta: number } {
    const prevOffset = this.state.sensitivityOffsets[triggerId] ?? 0;
    const nextOffset = this.setSensitivityOffset(triggerId, prevOffset + step);
    const appliedDelta = Number((nextOffset - prevOffset).toFixed(3));
    return { prevOffset, nextOffset, appliedDelta };
  }

  undoFalseAlarm(triggerId: TriggerId, deltaOrStep = SENSITIVITY_STEP): number {
    const current = this.state.sensitivityOffsets[triggerId] ?? 0;
    return this.setSensitivityOffset(triggerId, current - deltaOrStep);
  }

  resetSensitivity(triggerId?: TriggerId): void {
    this.sendEngineMessage({ type: 'resetSensitivity', triggerId });
    if (triggerId) {
      this.patchImmediate({
        sensitivityOffsets: { ...this.state.sensitivityOffsets, [triggerId]: 0 },
      });
      return;
    }
    this.patchImmediate({
      sensitivityOffsets: createDefaultSensitivityOffsets(),
    });
  }

  activateSelfMute(durationMs = SELF_MUTE_DURATION_MS): void {
    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.sendEngineMessage({ type: 'activateSelfMute', nowMs, durationMs });
  }

  async runSelfTest(): Promise<ModelSelfTestSummary> {
    if (!this.state.modelReady) {
      await this.init();
    }
    if (this.worker) {
      return this.callWorkerRpc<ModelSelfTestSummary>(
        (requestId) => ({ type: 'runSelfTest', requestId }),
        30_000,
      );
    }
    if (!this.fallbackCore) {
      throw new Error('Audio engine not initialized.');
    }
    return this.fallbackCore.runSelfTest();
  }

  async evaluateAudioClip(params: {
    id: string;
    label: string;
    pcm: Float32Array;
    sampleRate: number;
    enableAttention?: boolean;
  }): Promise<ModelSelfTestCaseResult> {
    if (!this.state.modelReady) {
      await this.init();
    }
    if (this.worker) {
      const pcmCopy = toTransferableFloat32(params.pcm);
      return this.callWorkerRpc<ModelSelfTestCaseResult>(
        (requestId) => ({
          type: 'evaluateClip',
          requestId,
          id: params.id,
          label: params.label,
          pcm: pcmCopy,
          sampleRate: params.sampleRate,
          enableAttention: params.enableAttention,
        }),
        30_000,
        [pcmCopy.buffer],
      );
    }
    if (!this.fallbackCore) {
      throw new Error('Audio engine not initialized.');
    }
    return this.fallbackCore.evaluateClip(params);
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.armSessionId += 1;
    this.cancelInFlightCaptures();
    this.clearTelemetryTimer();
    this.rejectAllPendingRpc(new Error('SoundMonitor disposed.'));

    if (this.mic) {
      await this.mic.disarm();
      this.mic = null;
    }

    if (this.worker) {
      try {
        this.worker.postMessage({ type: 'dispose' } satisfies WorkerInboundMessage);
      } catch {
        // Ignore postMessage failure on terminating worker
      }
      this.teardownWorker();
    }

    if (this.fallbackCore) {
      this.fallbackCore.dispose();
      this.fallbackCore = null;
    }

    this.listeners.clear();
    this.alertListeners.clear();
  }

  private pushPcmChunk(samples: Float32Array, sampleRate: number, timestampMs: number): void {
    if (this.worker) {
      const transferable = toTransferableFloat32(samples);
      this.worker.postMessage(
        { type: 'pcm', samples: transferable, sampleRate, timestampMs } satisfies WorkerInboundMessage,
        [transferable.buffer],
      );
      return;
    }
    this.fallbackCore?.processPcm(samples, sampleRate, timestampMs);
  }

  private sendEngineMessage(msg: WorkerInboundMessage): void {
    if (this.worker) {
      this.worker.postMessage(msg);
      return;
    }
    const core = this.fallbackCore;
    if (!core) return;
    switch (msg.type) {
      case 'resetSession':
        core.resetSession();
        break;
      case 'startCalibration':
        core.startCalibration(msg.durationMs);
        break;
      case 'cancelCalibration':
        core.cancelCalibration();
        break;
      case 'startTeach':
        core.startTeach(msg.label, msg.durationMs, msg.icon);
        break;
      case 'cancelTeach':
        core.cancelTeach();
        break;
      case 'startMicCheck':
        core.startMicCheck(msg.durationMs);
        break;
      case 'cancelMicCheck':
        core.cancelMicCheck();
        break;
      case 'clearCustomSound':
        core.clearCustomSound();
        break;
      case 'removeCustomSound':
        core.removeCustomSound(msg.id);
        break;
      case 'setCustomFingerprint':
        core.setCustomFingerprint(msg.fingerprint);
        break;
      case 'setCustomFingerprints':
        core.setCustomFingerprints(msg.fingerprints);
        break;
      case 'setAddedLibrarySounds':
        core.setAddedLibrarySounds(msg.ids);
        break;
      case 'setIgnoredYamnetClasses':
        core.setIgnoredYamnetClasses(msg.classes);
        break;
      case 'setCooldownMs':
        core.setCooldownMs(msg.cooldownMs);
        break;
      case 'setBaseline':
        core.setBaseline(msg.baseline);
        break;
      case 'setPreset':
        core.setPreset(msg.presetId);
        break;
      case 'setTriggerEnabled':
        core.setTriggerEnabled(msg.triggerId, msg.enabled);
        break;
      case 'setSensitivityOffset':
        core.setSensitivityOffset(msg.triggerId, msg.offset);
        break;
      case 'resetSensitivity':
        core.resetSensitivity(msg.triggerId);
        break;
      case 'activateSelfMute':
        core.activateSelfMute(msg.nowMs, msg.durationMs);
        break;
    }
  }

  private callWorkerRpc<T>(
    buildMsg: (requestId: number) => WorkerInboundMessage,
    timeoutMs: number,
    transfer?: Transferable[],
  ): Promise<T> {
    const worker = this.worker;
    if (!worker) {
      return Promise.reject(new Error('Worker is not active.'));
    }
    const requestId = this.nextRequestId++;
    return new Promise<T>((resolve, reject) => {
      const timeoutId = setTimeout(() => {
        this.pendingRpc.delete(requestId);
        reject(new Error('Worker request timed out.'));
      }, timeoutMs);
      this.pendingRpc.set(requestId, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timeoutId,
      });
      worker.postMessage(buildMsg(requestId), transfer ?? []);
    });
  }

  private handleTelemetry(payload: TelemetryPayload): void {
    if (this.disposed) return;

    const rawAlert = payload.decision?.alert ?? null;
    const isNewAlert = rawAlert !== null && rawAlert.id !== this.lastSeenAlertId;
    let normalizedAlert: AlertEvent | null = null;
    if (isNewAlert && rawAlert) {
      this.lastSeenAlertId = rawAlert.id;
      normalizedAlert = {
        ...rawAlert,
        id: createUniqueId('evt', ++this.emittedIdSeq),
        timestampMs: normalizeEpochMs(rawAlert.timestampMs),
      };
    }

    const decision =
      normalizedAlert && payload.decision
        ? { ...payload.decision, alert: normalizedAlert }
        : payload.decision;

    const nextPartial: Partial<SoundMonitorState> = {
      liveDsp: payload.dsp,
      baseline: payload.baseline,
      liveYamnet: payload.yamnet,
      liveDecision: decision,
      calibration: {
        ...this.state.calibration,
        floorRmsDb: payload.baseline.floorRmsDb,
      },
      ...(normalizedAlert ? { latestAlert: normalizedAlert } : {}),
    };

    if (normalizedAlert) {
      this.patchImmediate(nextPartial);
      this.alertListeners.forEach((cb) => cb(normalizedAlert));
      return;
    }

    this.state = { ...this.state, ...nextPartial };
    this.scheduleThrottledTelemetryNotify();
  }

  private scheduleThrottledTelemetryNotify(): void {
    if (this.telemetryThrottleMs <= 0) {
      this.lastTelemetryNotifyMs = Date.now();
      this.notifyListeners();
      return;
    }

    const now = Date.now();
    const elapsed = now - this.lastTelemetryNotifyMs;
    if (elapsed >= this.telemetryThrottleMs) {
      this.clearTelemetryTimer();
      this.lastTelemetryNotifyMs = now;
      this.notifyListeners();
      return;
    }

    if (this.pendingTelemetryTimer === null) {
      this.pendingTelemetryTimer = setTimeout(() => {
        this.pendingTelemetryTimer = null;
        if (!this.disposed) {
          this.lastTelemetryNotifyMs = Date.now();
          this.notifyListeners();
        }
      }, this.telemetryThrottleMs - elapsed);
    }
  }

  private handleCalibrationProgress(progress: number): void {
    if (this.disposed || !this.pendingCalibration) return;
    this.patchImmediate({
      calibration: { ...this.state.calibration, active: true, progress },
    });
  }

  private handleCalibrationComplete(baseline: RoomBaseline): void {
    if (this.disposed) return;
    const pending = this.pendingCalibration;
    this.pendingCalibration = null;
    if (pending?.timerId) clearTimeout(pending.timerId);

    const normalizedBaseline: RoomBaseline = {
      ...baseline,
      calibratedAtMs: normalizeEpochMs(baseline.calibratedAtMs),
    };

    this.patchImmediate({
      status: this.mic?.isArmed() ? 'listening' : 'idle',
      baseline: normalizedBaseline,
      calibration: {
        active: false,
        progress: 1,
        floorRmsDb: normalizedBaseline.floorRmsDb,
        calibratedAtMs: normalizedBaseline.calibratedAtMs,
      },
    });
    pending?.resolve(normalizedBaseline);
  }

  private handleTeachProgress(progress: number): void {
    if (this.disposed || !this.pendingTeach) return;
    this.patchImmediate({
      teach: { ...this.state.teach, active: true, progress },
    });
  }

  private handleTeachComplete(fp: CustomFingerprint): void {
    if (this.disposed) return;
    const pending = this.pendingTeach;
    this.pendingTeach = null;
    if (pending?.timerId) clearTimeout(pending.timerId);

    const normalizedFp: CustomFingerprint = {
      ...fp,
      id:
        fp.createdAtMs < MIN_EPOCH_MS
          ? createUniqueId('fp', ++this.emittedIdSeq)
          : fp.id,
      createdAtMs: normalizeEpochMs(fp.createdAtMs),
      enabled: fp.enabled ?? true,
    };

    const nextFingerprints =
      normalizedFp.quality === 'good'
        ? upsertFingerprint(this.state.customFingerprints, normalizedFp)
        : this.state.customFingerprints;

    if (normalizedFp.quality === 'good') {
      // Keep worker/fallback synced with normalized ID
      this.sendEngineMessage({ type: 'setCustomFingerprints', fingerprints: nextFingerprints });
    }

    this.patchImmediate({
      status: this.mic?.isArmed() ? 'listening' : 'idle',
      customFingerprints: nextFingerprints,
      customFingerprint: nextFingerprints[0] ?? null,
      teach: {
        active: false,
        progress: 1,
        label: normalizedFp.label,
        lastResult: normalizedFp,
      },
    });
    pending?.resolve(normalizedFp);
  }

  private cancelCalibrationOnly(): void {
    const pending = this.pendingCalibration;
    if (!pending) return;
    this.pendingCalibration = null;
    if (pending.timerId) clearTimeout(pending.timerId);
    this.sendEngineMessage({ type: 'cancelCalibration' });
    pending.resolve(null);
  }

  private cancelTeachOnly(): void {
    const pending = this.pendingTeach;
    if (!pending) return;
    this.pendingTeach = null;
    if (pending.timerId) clearTimeout(pending.timerId);
    this.sendEngineMessage({ type: 'cancelTeach' });
    pending.resolve(null);
  }

  private handleMicCheckProgress(progress: number): void {
    if (this.disposed || !this.pendingMicCheck) return;
    this.patchImmediate({
      micCheck: { ...this.state.micCheck, active: true, progress },
    });
  }

  private handleMicCheckComplete(clip: MicCheckClip): void {
    if (this.disposed) return;
    const pending = this.pendingMicCheck;
    this.pendingMicCheck = null;
    if (pending?.timerId) clearTimeout(pending.timerId);

    this.patchImmediate({
      micCheck: {
        active: false,
        progress: 1,
        clip,
      },
    });
    pending?.resolve(clip);
  }

  private cancelMicCheckOnly(): void {
    const pending = this.pendingMicCheck;
    if (!pending) return;
    this.pendingMicCheck = null;
    if (pending.timerId) clearTimeout(pending.timerId);
    this.sendEngineMessage({ type: 'cancelMicCheck' });
    pending.resolve(null);
  }

  private cancelInFlightCaptures(): void {
    this.cancelCalibrationOnly();
    this.cancelTeachOnly();
    this.cancelMicCheckOnly();
  }

  private clearTelemetryTimer(): void {
    if (this.pendingTelemetryTimer !== null) {
      clearTimeout(this.pendingTelemetryTimer);
      this.pendingTelemetryTimer = null;
    }
  }

  private teardownWorker(): void {
    if (!this.worker) return;
    this.worker.onmessage = null;
    this.worker.onerror = null;
    this.worker.terminate();
    this.worker = null;
  }

  private rejectAllPendingRpc(err: Error): void {
    for (const [id, entry] of this.pendingRpc.entries()) {
      if (entry.timeoutId) clearTimeout(entry.timeoutId);
      this.pendingRpc.delete(id);
      entry.reject(err);
    }
  }

  private patchImmediate(next: Partial<SoundMonitorState>): void {
    this.clearTelemetryTimer();
    this.state = { ...this.state, ...next };
    this.notifyListeners();
  }

  private notifyListeners(): void {
    this.listeners.forEach((listener) => listener());
  }
}
