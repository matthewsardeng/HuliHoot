import { describe, expect, it, vi } from 'vitest';
import { createDefaultBaseline, DSP_FFT_SIZE } from '../../audio/dspEngine';
import {
  generateCustomMugClink,
  generateDoorKnock,
  generateFanNoise,
  generateKeyboardTyping,
  generateMouseClicks,
} from '../../audio/syntheticFixtures';
import type { MicError, MicStreamCallbacks } from '../../audio/micStream';
import type { AlertEvent, YamnetFrame } from '../../audio/types';
import { YAMNET_SAMPLE_RATE } from '../../audio/yamnetRunner';
import {
  AudioEngineCore,
  type AudioCoreSink,
  type WorkerInboundMessage,
  type WorkerOutboundMessage,
  type YamnetLike,
} from '../audioPipeline';
import { SoundMonitor, type MicController } from '../soundMonitor';

class FakeMicController implements MicController {
  private armed = false;
  private callbacks: MicStreamCallbacks;
  public disarmCalls = 0;
  public armGate: Promise<void> | null = null;

  constructor(callbacks: MicStreamCallbacks) {
    this.callbacks = callbacks;
  }

  isArmed(): boolean {
    return this.armed;
  }

  async arm(): Promise<void> {
    this.callbacks.onStatusChange?.('arming');
    if (this.armGate) {
      await this.armGate;
    }
    this.armed = true;
    this.callbacks.onDeviceChange?.('Fake Studio Mic');
    this.callbacks.onStatusChange?.('armed');
  }

  async disarm(): Promise<void> {
    this.disarmCalls += 1;
    this.armed = false;
    this.callbacks.onStatusChange?.('idle');
  }

  emitPcm(samples: Float32Array, sampleRate: number, timestampMs: number): void {
    this.callbacks.onPcmChunk(samples, sampleRate, timestampMs);
  }

  emitError(err: MicError): void {
    this.armed = false;
    this.callbacks.onStatusChange?.('error');
    this.callbacks.onError?.(err);
  }
}

class FakeWorkerTransport {
  public onmessage: ((ev: MessageEvent<WorkerOutboundMessage>) => void) | null = null;
  public onerror: ((ev: ErrorEvent) => void) | null = null;
  public terminated = false;
  public postedPcmTransfers: number[] = [];
  private core: AudioEngineCore | null = null;
  private failInit = false;

  constructor(options?: { failInit?: boolean; coreFactory?: (sink: AudioCoreSink) => AudioEngineCore }) {
    this.failInit = options?.failInit ?? false;
    if (options?.coreFactory) {
      this.core = options.coreFactory({
        onTelemetry: (payload) => {
          this.emit({ type: 'telemetry', ...payload });
        },
        onCalibrationProgress: (progress) => {
          this.emit({ type: 'calibrationProgress', progress });
        },
        onCalibrationComplete: (baseline) => {
          this.emit({ type: 'calibrationComplete', baseline });
        },
        onTeachProgress: (progress) => {
          this.emit({ type: 'teachProgress', progress });
        },
        onTeachComplete: (fingerprint) => {
          this.emit({ type: 'teachComplete', fingerprint });
        },
      });
    }
  }

  postMessage(msg: WorkerInboundMessage, transfer?: Transferable[]): void {
    if (this.terminated) return;
    if (msg.type === 'pcm') {
      this.postedPcmTransfers.push(transfer?.length ?? 0);
      this.core?.processPcm(msg.samples, msg.sampleRate, msg.timestampMs);
      return;
    }
    if (msg.type === 'init') {
      queueMicrotask(() => {
        if (this.failInit) {
          this.emit({ type: 'initResult', requestId: msg.requestId, ok: false, error: 'Worker boom' });
          return;
        }
        void this.core
          ?.init(msg)
          .then((info) => {
            this.emit({ type: 'initResult', requestId: msg.requestId, ok: true, info });
          })
          .catch((err: unknown) => {
            this.emit({
              type: 'initResult',
              requestId: msg.requestId,
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            });
          });
      });
      return;
    }
    if (!this.core) return;
    switch (msg.type) {
      case 'resetSession':
        this.core.resetSession();
        break;
      case 'startCalibration':
        this.core.startCalibration(msg.durationMs);
        break;
      case 'cancelCalibration':
        this.core.cancelCalibration();
        break;
      case 'startTeach':
        this.core.startTeach(msg.label, msg.durationMs);
        break;
      case 'cancelTeach':
        this.core.cancelTeach();
        break;
      case 'clearCustomSound':
        this.core.clearCustomSound();
        break;
      case 'setPreset':
        this.core.setPreset(msg.presetId);
        break;
      case 'setTriggerEnabled':
        this.core.setTriggerEnabled(msg.triggerId, msg.enabled);
        break;
      case 'setSensitivityOffset':
        this.core.setSensitivityOffset(msg.triggerId, msg.offset);
        break;
      case 'resetSensitivity':
        this.core.resetSensitivity(msg.triggerId);
        break;
      case 'activateSelfMute':
        this.core.activateSelfMute(msg.nowMs, msg.durationMs);
        break;
      case 'dispose':
        this.core.dispose();
        break;
    }
  }

  terminate(): void {
    this.terminated = true;
  }

  addEventListener(): void {}
  removeEventListener(): void {}

  private emit(data: WorkerOutboundMessage): void {
    if (this.terminated) return;
    this.onmessage?.({ data } as MessageEvent<WorkerOutboundMessage>);
  }
}

function createFakeYamnetDeps(
  classifyImpl?: (samples: Float32Array) => YamnetFrame,
): YamnetLike {
  let ready = false;
  return {
    isReady: () => ready,
    init: async () => {
      ready = true;
      return { loadTimeMs: 4, wasmRoot: '/models', modelPath: '/models/yamnet.tflite' };
    },
    resetRingBuffer: () => {},
    pushAndMaybeClassify: (
      samples: Float32Array,
      _sampleRate: number,
      timestampMs: number,
    ): YamnetFrame | null => {
      if (!ready) return null;
      if (classifyImpl) return classifyImpl(samples);
      return {
        timestampMs,
        latencyMs: 3.2,
        topCategories: [{ categoryName: 'Silence', score: 0.85 }],
        scoresByLabel: { Silence: 0.85 },
      };
    },
    classifyChunks: () => [],
    dispose: () => {
      ready = false;
    },
  };
}

function feedClipToMic(
  mic: FakeMicController,
  pcm: Float32Array,
  sampleRate: number,
  startMs: number,
): number {
  let ts = startMs;
  const stepSamples = DSP_FFT_SIZE;
  for (let off = 0; off + stepSamples <= pcm.length; off += stepSamples) {
    const chunk = new Float32Array(pcm.subarray(off, off + stepSamples));
    ts += (stepSamples / sampleRate) * 1000;
    mic.emitPcm(chunk, sampleRate, ts);
  }
  return ts;
}

describe('SoundMonitor', () => {
  it('automatically falls back to main-thread pipeline when Web Workers fail or are unavailable', async () => {
    let micRef: FakeMicController | null = null;
    let fakeMode: 'typing' | 'knock' = 'typing';
    const monitor = new SoundMonitor({
      workerFactory: () => {
        throw new Error('Module workers blocked by CSP');
      },
      micFactory: (cb) => {
        micRef = new FakeMicController(cb);
        return micRef;
      },
      yamnetFactory: () =>
        createFakeYamnetDeps((_samples): YamnetFrame =>
          fakeMode === 'knock'
            ? {
                timestampMs: 0,
                latencyMs: 3.2,
                topCategories: [{ categoryName: 'Knock', score: 0.82 }],
                scoresByLabel: { Knock: 0.82 },
              }
            : {
                timestampMs: 0,
                latencyMs: 3.2,
                topCategories: [{ categoryName: 'Typing', score: 0.7 }],
                scoresByLabel: { Typing: 0.7 },
              },
        ),
      telemetryThrottleMs: 0,
    });

    const info = await monitor.init();
    monitor.setTriggerEnabled('knock', true);
    expect(info.loadTimeMs).toBe(4);
    expect(monitor.getState().modelReady).toBe(true);
    expect(monitor.getState().workerActive).toBe(false);

    await monitor.arm();
    expect(monitor.getState().status).toBe('listening');

    const alerts: AlertEvent[] = [];
    monitor.onAlert((a) => alerts.push(a));

    // Feed typing & mouse clicks -> 0 knock alerts
    fakeMode = 'typing';
    let ts = feedClipToMic(micRef!, generateKeyboardTyping(1.5, 0.55, 48000), 48000, 10_000);
    ts = feedClipToMic(micRef!, generateMouseClicks(1.2, 0.55, 48000), 48000, ts + 900);
    expect(alerts).toHaveLength(0);

    // Feed wooden door knock with YAMNet Knock score -> knock alert fires
    fakeMode = 'knock';
    feedClipToMic(micRef!, generateDoorKnock(1.5, 0.85, 48000), 48000, ts + 1500);
    expect(alerts.some((a) => a.triggerId === 'knock')).toBe(true);

    await monitor.dispose();
    expect(micRef!.disarmCalls).toBeGreaterThanOrEqual(1);
  });

  it('transfers Float32Array PCM buffers to worker, runs calibration + 2s teach, and cleans up on dispose', async () => {
    let workerRef: FakeWorkerTransport | null = null;
    let micRef: FakeMicController | null = null;

    const monitor = new SoundMonitor({
      workerFactory: () => {
        workerRef = new FakeWorkerTransport({
          coreFactory: (sink) =>
            new AudioEngineCore(sink, {
              yamnet: createFakeYamnetDeps(),
              initialBaseline: createDefaultBaseline(-68),
            }),
        });
        return workerRef as unknown as Worker;
      },
      micFactory: (cb) => {
        micRef = new FakeMicController(cb);
        return micRef;
      },
      telemetryThrottleMs: 0,
    });

    await monitor.init();
    expect(monitor.getState().workerActive).toBe(true);

    await monitor.arm();

    // 1. 3-second calibration
    const calPromise = monitor.calibrateRoom(3000);
    expect(monitor.getState().status).toBe('calibrating');
    const fanPcm = generateFanNoise(3.3, 0.08, YAMNET_SAMPLE_RATE);
    const afterCalTs = feedClipToMic(micRef!, fanPcm, YAMNET_SAMPLE_RATE, 1000);
    const baseline = await calPromise;
    expect(baseline).not.toBeNull();
    expect(baseline!.frameCount).toBeGreaterThan(20);
    expect(monitor.getState().status).toBe('listening');
    expect(monitor.getState().calibration.calibratedAtMs).not.toBeNull();

    // 2. 2-second custom sound teach
    const teachPromise = monitor.startTeachSound('Mug Clink', 2000);
    expect(monitor.getState().status).toBe('teaching');
    const clinkPcm = generateCustomMugClink(2.3, 0.55, YAMNET_SAMPLE_RATE);
    feedClipToMic(micRef!, clinkPcm, YAMNET_SAMPLE_RATE, afterCalTs + 200);
    const fp = await teachPromise;
    expect(fp?.quality).toBe('good');
    expect(fp?.label).toBe('Mug Clink');
    expect(monitor.getState().customFingerprint?.label).toBe('Mug Clink');
    expect(monitor.getState().status).toBe('listening');

    // Verify transferable arraybuffers were sent to worker
    expect(workerRef!.postedPcmTransfers.length).toBeGreaterThan(20);
    expect(workerRef!.postedPcmTransfers.every((count) => count === 1)).toBe(true);

    await monitor.dispose();
    expect(workerRef!.terminated).toBe(true);
  });

  it('handles disarm during pending arm(), mid-calibration cancellation, and reversible sensitivity tuning cleanly', async () => {
    let micRef: FakeMicController | null = null;
    let releaseArm!: () => void;
    const armGate = new Promise<void>((resolve) => {
      releaseArm = resolve;
    });

    const monitor = new SoundMonitor({
      workerFactory: () => {
        throw new Error('Force fallback');
      },
      micFactory: (cb) => {
        micRef = new FakeMicController(cb);
        micRef.armGate = armGate;
        return micRef;
      },
      yamnetFactory: () => createFakeYamnetDeps(),
      telemetryThrottleMs: 50,
    });

    await monitor.init();

    // Start arming, then immediately disarm before getUserMedia resolves
    const armPromise = monitor.arm();
    await monitor.disarm();
    releaseArm();
    await armPromise;
    expect(monitor.getState().status).toBe('idle');
    expect(micRef!.isArmed()).toBe(false);

    // Clear gate, arm properly, start calibration, and cancel cleanly via disarm()
    micRef!.armGate = null;
    await monitor.arm();
    const calPromise = monitor.calibrateRoom(3000);
    await monitor.disarm();
    const calResult = await calPromise;
    expect(calResult).toBeNull();
    expect(monitor.getState().status).toBe('idle');

    // Reversible sensitivity offset & false alarm undo
    monitor.setSensitivityOffset('knock', 0.25);
    expect(monitor.getState().sensitivityOffsets.knock).toBe(0.2);
    const { prevOffset, nextOffset } = monitor.markFalseAlarm('knock', 0.04);
    expect(prevOffset).toBe(0.2);
    expect(nextOffset).toBe(0.2);
    monitor.undoFalseAlarm('knock', 0);
    expect(monitor.getState().sensitivityOffsets.knock).toBe(0.2);
    monitor.setSensitivityOffset('knock', 0.04);
    const step2 = monitor.markFalseAlarm('knock', 0.04);
    expect(step2.nextOffset).toBe(0.08);
    monitor.undoFalseAlarm('knock', 0.04);
    expect(monitor.getState().sensitivityOffsets.knock).toBe(0.04);
    monitor.resetSensitivity();
    expect(monitor.getState().sensitivityOffsets.knock).toBe(0);

    await monitor.dispose();
  });

  it('rejects worker init crash and falls back cleanly without leaking', async () => {
    let workerRef: FakeWorkerTransport | null = null;
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const monitor = new SoundMonitor({
      workerFactory: () => {
        workerRef = new FakeWorkerTransport({ failInit: true });
        return workerRef as unknown as Worker;
      },
      micFactory: (cb) => new FakeMicController(cb),
      yamnetFactory: () => createFakeYamnetDeps(),
    });

    await monitor.init();
    expect(workerRef!.terminated).toBe(true);
    expect(monitor.getState().modelReady).toBe(true);
    expect(monitor.getState().workerActive).toBe(false);

    warnSpy.mockRestore();
    await monitor.dispose();
  });

  it('normalizes monotonic PCM timestamps to Unix epoch ms and assigns unique IDs on alerts, baselines, and fingerprints', async () => {
    let micRef: FakeMicController | null = null;
    const monitor = new SoundMonitor({
      workerFactory: () => {
        throw new Error('Force fallback');
      },
      micFactory: (cb) => {
        micRef = new FakeMicController(cb);
        return micRef;
      },
      yamnetFactory: () =>
        createFakeYamnetDeps(() => ({
          timestampMs: 0,
          latencyMs: 3.2,
          topCategories: [{ categoryName: 'Knock', score: 0.82 }],
          scoresByLabel: { Knock: 0.82 },
        })),
      telemetryThrottleMs: 0,
    });

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await monitor.init();
    monitor.setTriggerEnabled('knock', true);
    await monitor.arm();

    const calPromise = monitor.calibrateRoom(3000);
    const afterCalTs = feedClipToMic(
      micRef!,
      generateFanNoise(3.3, 0.08, YAMNET_SAMPLE_RATE),
      YAMNET_SAMPLE_RATE,
      1000,
    );
    const baseline = await calPromise;
    expect(baseline).not.toBeNull();
    expect(baseline!.calibratedAtMs).toBeGreaterThanOrEqual(1_000_000_000_000);
    expect(monitor.getState().calibration.calibratedAtMs).toBeGreaterThanOrEqual(1_000_000_000_000);

    const teachPromise = monitor.startTeachSound('Desk Bell', 2000);
    const afterTeachTs = feedClipToMic(
      micRef!,
      generateCustomMugClink(2.3, 0.55, YAMNET_SAMPLE_RATE),
      YAMNET_SAMPLE_RATE,
      afterCalTs + 200,
    );
    const fp = await teachPromise;
    expect(fp).not.toBeNull();
    expect(fp!.createdAtMs).toBeGreaterThanOrEqual(1_000_000_000_000);

    const alerts: AlertEvent[] = [];
    monitor.onAlert((a) => alerts.push(a));
    const ts1 = feedClipToMic(
      micRef!,
      generateDoorKnock(1.5, 0.85, 48000),
      48000,
      afterTeachTs + 2000,
    );
    feedClipToMic(micRef!, generateDoorKnock(1.5, 0.85, 48000), 48000, ts1 + 5000);

    expect(alerts.length).toBeGreaterThanOrEqual(2);
    expect(alerts[0].timestampMs).toBeGreaterThanOrEqual(1_000_000_000_000);
    expect(alerts[1].timestampMs).toBeGreaterThanOrEqual(1_000_000_000_000);
    expect(alerts[0].id).not.toBe(alerts[1].id);

    warnSpy.mockRestore();
    await monitor.dispose();
  });
});
