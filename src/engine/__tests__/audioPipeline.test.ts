import { describe, expect, it } from 'vitest';
import { createDefaultBaseline, DSP_FFT_SIZE } from '../../audio/dspEngine';
import type { YamnetFrame } from '../../audio/types';
import { AUTO_WARMUP_MS, AudioEngineCore, type TelemetryPayload, type YamnetLike } from '../audioPipeline';

const SAMPLE_RATE = 48000;
const CHUNK_MS = (DSP_FFT_SIZE / SAMPLE_RATE) * 1000;

function fakeYamnet(label: string): YamnetLike {
  return {
    isReady: () => true,
    init: async () => ({ loadTimeMs: 1, wasmRoot: '/models', modelPath: '/models/yamnet.tflite' }),
    resetRingBuffer: () => {},
    pushAndMaybeClassify: (samples: Float32Array, _sr: number, timestampMs: number): YamnetFrame | null => {
      const loud = samples.some((v) => Math.abs(v) > 0.2);
      const scores: Record<string, number> = loud ? { [label]: 0.9 } : { Silence: 0.9 };
      return {
        timestampMs,
        latencyMs: 1,
        topCategories: Object.entries(scores).map(([categoryName, score]) => ({ categoryName, score })),
        scoresByLabel: scores,
      };
    },
    classifyChunks: () => [],
    dispose: () => {},
  } as unknown as YamnetLike;
}

function chunk(amplitude: number, seed: number): Float32Array {
  const out = new Float32Array(DSP_FFT_SIZE);
  let s = seed;
  for (let i = 0; i < out.length; i += 1) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    const noise = (s / 0x7fffffff) * 2 - 1;
    out[i] = amplitude * (0.6 * Math.sin((2 * Math.PI * 880 * i) / SAMPLE_RATE) + 0.4 * noise);
  }
  return out;
}

function createCore(label: string, baselineCalibratedAtMs = 0) {
  const alerts: string[] = [];
  const sink = {
    onTelemetry: (p: TelemetryPayload) => {
      if (p.decision?.alert) alerts.push(p.decision.alert.triggerId);
    },
    onCalibrationProgress: () => {},
    onCalibrationComplete: () => {},
    onTeachProgress: () => {},
    onTeachComplete: () => {},
  };
  const core = new AudioEngineCore(sink, {
    yamnet: fakeYamnet(label),
    initialBaseline: { ...createDefaultBaseline(-75), calibratedAtMs: baselineCalibratedAtMs },
  });
  return { core, alerts };
}

function feed(core: AudioEngineCore, fromMs: number, toMs: number, amplitude: number): number {
  let ts = fromMs;
  let seed = 3;
  while (ts < toMs) {
    seed += 1;
    core.processPcm(chunk(amplitude, seed), SAMPLE_RATE, ts);
    ts += CHUNK_MS;
  }
  return ts;
}

describe('AudioEngineCore automatic room warmup', () => {
  it('holds back non-emergency alerts for the first 2 seconds when the room was never calibrated', () => {
    const { core, alerts } = createCore('Doorbell');
    feed(core, 0, 1000, 0.002);
    feed(core, 1000, 1700, 0.5);
    expect(alerts).toEqual([]);

    feed(core, 1700, AUTO_WARMUP_MS + 600, 0.002);
    feed(core, AUTO_WARMUP_MS + 700, AUTO_WARMUP_MS + 1500, 0.5);
    expect(alerts).toContain('doorbell');
  });

  it('lets emergency alarms through during the warmup', () => {
    const { core, alerts } = createCore('Smoke detector, smoke alarm');
    feed(core, 0, 1000, 0.5);
    expect(alerts).toContain('emergency_siren');
  });

  it('skips the warmup once the room has been calibrated', () => {
    const { core, alerts } = createCore('Doorbell', 1_700_000_000_000);
    feed(core, 0, 600, 0.5);
    expect(alerts).toContain('doorbell');
  });

  it('warms up again after a new listening session starts', () => {
    const { core, alerts } = createCore('Doorbell');
    feed(core, 0, AUTO_WARMUP_MS + 1000, 0.002);
    core.resetSession();
    feed(core, 10_000, 11_000, 0.5);
    expect(alerts).toEqual([]);
    feed(core, 11_000, 10_000 + AUTO_WARMUP_MS + 600, 0.002);
    feed(core, 10_000 + AUTO_WARMUP_MS + 700, 10_000 + AUTO_WARMUP_MS + 1500, 0.5);
    expect(alerts).toContain('doorbell');
  });

  it('retains a DSP double-pulse across the 975ms YAMNet receptive window instead of wiping on the first hop', () => {
    const alerts: string[] = [];
    let hop = 0;
    const knockPulseChunk = (): Float32Array => {
      const out = new Float32Array(DSP_FFT_SIZE);
      for (let i = 0; i < 64; i += 1) {
        const dt = i / SAMPLE_RATE;
        out[i] = 0.7 * Math.sin(2 * Math.PI * 240 * dt) * Math.exp(-dt * 120);
      }
      return out;
    };

    const yamnet: YamnetLike = {
      isReady: () => true,
      init: async () => ({ loadTimeMs: 1, wasmRoot: '/models', modelPath: '/models/yamnet.tflite' }),
      resetRingBuffer: () => {},
      pushAndMaybeClassify: (_samples: Float32Array, _sr: number, timestampMs: number): YamnetFrame | null => {
        if (timestampMs !== 10_300 && timestampMs !== 10_600) return null;
        hop += 1;
        // Hop 1 (early): Knock still building (0.36 < 0.40); Hop 2 (300ms later, still within 975ms): Knock reaches 0.42
        // (passes corroborated >= 0.40, but stays below sharpSingle 0.44 and strongSingle 0.50)
        const knockScore = hop === 1 ? 0.36 : 0.42;
        return {
          timestampMs,
          latencyMs: 2,
          topCategories: [{ categoryName: 'Knock', score: knockScore }],
          scoresByLabel: { Knock: knockScore },
        };
      },
      classifyChunks: () => [],
      dispose: () => {},
    } as unknown as YamnetLike;

    const core = new AudioEngineCore(
      {
        onTelemetry: (p) => {
          if (p.decision?.alert) alerts.push(p.decision.alert.triggerId);
        },
        onCalibrationProgress: () => {},
        onCalibrationComplete: () => {},
        onTeachProgress: () => {},
        onTeachComplete: () => {},
      },
      {
        yamnet,
        initialConfig: { enabledTriggers: { knock: true } },
        initialBaseline: { ...createDefaultBaseline(-75), calibratedAtMs: 1_700_000_000_000 },
      },
    );

    // Two sharp low-mid impulses spaced 200ms apart trigger double-pulse at t=10_200
    core.processPcm(knockPulseChunk(), SAMPLE_RATE, 10_000);
    core.processPcm(knockPulseChunk(), SAMPLE_RATE, 10_200);
    // Hop 1 at 10_300 (Knock=0.36 < 0.40) does NOT trigger, and must NOT wipe double-pulse
    core.processPcm(new Float32Array(DSP_FFT_SIZE), SAMPLE_RATE, 10_300);
    expect(alerts).toEqual([]);
    // Hop 2 at 10_600 (400ms after double-pulse, within 975ms window) with Knock=0.42 corroborates & fires!
    core.processPcm(new Float32Array(DSP_FFT_SIZE), SAMPLE_RATE, 10_600);
    expect(alerts).toEqual(['knock']);
  });

  it('corroborates a fast double-knock spaced 90ms apart', () => {
    const alerts: string[] = [];
    const knockPulseChunk = (): Float32Array => {
      const out = new Float32Array(DSP_FFT_SIZE);
      for (let i = 0; i < 64; i += 1) {
        const dt = i / SAMPLE_RATE;
        out[i] = 0.7 * Math.sin(2 * Math.PI * 240 * dt) * Math.exp(-dt * 120);
      }
      return out;
    };

    const yamnet: YamnetLike = {
      isReady: () => true,
      init: async () => ({ loadTimeMs: 1, wasmRoot: '/models', modelPath: '/models/yamnet.tflite' }),
      resetRingBuffer: () => {},
      pushAndMaybeClassify: (_samples: Float32Array, _sr: number, timestampMs: number): YamnetFrame | null => {
        if (timestampMs !== 10_300) return null;
        return {
          timestampMs,
          latencyMs: 2,
          topCategories: [{ categoryName: 'Knock', score: 0.42 }],
          scoresByLabel: { Knock: 0.42 },
        };
      },
      classifyChunks: () => [],
      dispose: () => {},
    } as unknown as YamnetLike;

    const core = new AudioEngineCore(
      {
        onTelemetry: (p) => {
          if (p.decision?.alert) alerts.push(p.decision.alert.triggerId);
        },
        onCalibrationProgress: () => {},
        onCalibrationComplete: () => {},
        onTeachProgress: () => {},
        onTeachComplete: () => {},
      },
      {
        yamnet,
        initialConfig: { enabledTriggers: { knock: true } },
        initialBaseline: { ...createDefaultBaseline(-75), calibratedAtMs: 1_700_000_000_000 },
      },
    );

    // Two quick sharp low-mid impulses spaced 90ms apart trigger fast double-pulse
    core.processPcm(knockPulseChunk(), SAMPLE_RATE, 10_000);
    core.processPcm(knockPulseChunk(), SAMPLE_RATE, 10_090);
    core.processPcm(new Float32Array(DSP_FFT_SIZE), SAMPLE_RATE, 10_300);
    expect(alerts).toEqual(['knock']);
  });

  it('captures a 16 kHz RAM-only mic check clip with boosted model samples and progress', () => {
    const progressValues: number[] = [];
    let capturedClip: {
      sampleRate: number;
      rawSamples: Float32Array;
      modelSamples: Float32Array;
      appliedGain: number;
    } | null = null;

    const core = new AudioEngineCore(
      {
        onTelemetry: () => {},
        onCalibrationProgress: () => {},
        onCalibrationComplete: () => {},
        onTeachProgress: () => {},
        onTeachComplete: () => {},
        onMicCheckProgress: (p) => progressValues.push(p),
        onMicCheckComplete: (clip) => {
          capturedClip = clip;
        },
      },
      {
        yamnet: fakeYamnet('Clapping'),
        initialBaseline: { ...createDefaultBaseline(-75), calibratedAtMs: 1_700_000_000_000 },
      },
    );

    core.startMicCheck(500);
    feed(core, 10_000, 10_550, 0.03);

    expect(progressValues.length).toBeGreaterThan(2);
    expect(capturedClip).not.toBeNull();
    expect(capturedClip!.sampleRate).toBe(16000);
    expect(capturedClip!.rawSamples.length).toBeGreaterThan(4000);
    expect(capturedClip!.modelSamples.length).toBe(capturedClip!.rawSamples.length);
    expect(capturedClip!.appliedGain).toBeGreaterThan(1);
  });
});
