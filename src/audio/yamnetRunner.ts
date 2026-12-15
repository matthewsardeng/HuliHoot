import { AudioClassifier, FilesetResolver, type AudioClassifierResult } from '@mediapipe/tasks-audio';
import type { YamnetCategoryScore, YamnetFrame } from './types';

export const YAMNET_SAMPLE_RATE = 16000;
/** YAMNet receptive field is 0.975 seconds = 15,600 samples at 16 kHz. */
export const YAMNET_WINDOW_SAMPLES = 15600;
export const YAMNET_GAIN_MIN_SNR_DB = 5.5;
export const YAMNET_GAIN_MIN_PEAK = 0.003;
export const YAMNET_GAIN_TARGET_PEAK = 0.22;
export const YAMNET_GAIN_MAX = 6;
const LOCAL_WASM_ROOT = '/models';
const LOCAL_MODEL_PATH = '/models/yamnet.tflite';

/**
 * Computes an SNR-gated soft peak gain for the 16 kHz audio buffer fed into YAMNet
 * so far-away sounds rise above YAMNet's log(mel + 0.001) floor without ever
 * amplifying silence or calibrated steady room noise.
 */
export function computeYamnetGain(samples: Float32Array, effectiveSnrDb?: number): number {
  if (effectiveSnrDb !== undefined && effectiveSnrDb < YAMNET_GAIN_MIN_SNR_DB) {
    return 1;
  }
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const abs = Math.abs(samples[i]);
    if (abs > peak) peak = abs;
  }
  if (peak <= YAMNET_GAIN_MIN_PEAK || peak >= YAMNET_GAIN_TARGET_PEAK) {
    return 1;
  }
  return Math.min(YAMNET_GAIN_MAX, YAMNET_GAIN_TARGET_PEAK / peak);
}

/**
 * Returns a soft-gain-conditioned copy of a 16 kHz buffer for YAMNet inference only,
 * leaving raw PCM and calibrated DSP metrics untouched.
 */
export function conditionYamnetBuffer(
  samples: Float32Array,
  effectiveSnrDb?: number,
): { samples: Float32Array; gain: number } {
  const gain = computeYamnetGain(samples, effectiveSnrDb);
  if (gain <= 1.01) {
    return { samples, gain: 1 };
  }
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i] * gain;
    out[i] = v > 0.98 ? 0.98 : v < -0.98 ? -0.98 : v;
  }
  return { samples: out, gain };
}

/**
 * Resamples mono PCM float audio from any browser rate (e.g. 48 kHz / 44.1 kHz)
 * down to 16 kHz using linear interpolation with simple box-filter pre-averaging
 * when downsampling by >= 2x to reduce aliasing.
 */
export function resampleTo16k(samples: Float32Array, sourceRate: number): Float32Array {
  if (sourceRate === YAMNET_SAMPLE_RATE || samples.length === 0) {
    return samples;
  }
  const ratio = sourceRate / YAMNET_SAMPLE_RATE;
  const outLength = Math.max(1, Math.floor(samples.length / ratio));
  const out = new Float32Array(outLength);

  if (ratio >= 2) {
    const halfStep = Math.floor(ratio / 2);
    for (let i = 0; i < outLength; i++) {
      const center = Math.floor(i * ratio);
      const start = Math.max(0, center - halfStep);
      const end = Math.min(samples.length - 1, center + halfStep);
      let acc = 0;
      for (let k = start; k <= end; k++) {
        acc += samples[k];
      }
      out[i] = acc / (end - start + 1);
    }
    return out;
  }

  for (let i = 0; i < outLength; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = samples[idx] ?? 0;
    const b = samples[Math.min(samples.length - 1, idx + 1)] ?? a;
    out[i] = a + (b - a) * frac;
  }
  return out;
}

function extractFrameFromResults(
  results: AudioClassifierResult[],
  latencyMs: number,
  timestampMs: number,
  topK = 5,
): YamnetFrame {
  const scoresByLabel: Record<string, number> = {};

  // Aggregate max score per class across all chunks returned for this buffer
  for (const result of results) {
    const categories = result.classifications?.[0]?.categories;
    if (!categories) continue;
    for (const cat of categories) {
      const name = cat.categoryName || cat.displayName;
      if (!name) continue;
      const prev = scoresByLabel[name] ?? 0;
      if (cat.score > prev) {
        scoresByLabel[name] = cat.score;
      }
    }
  }

  const sorted: YamnetCategoryScore[] = Object.entries(scoresByLabel)
    .map(([categoryName, score]) => ({ categoryName, score }))
    .sort((a, b) => b.score - a.score);

  return {
    timestampMs,
    latencyMs,
    topCategories: sorted.slice(0, topK),
    scoresByLabel,
  };
}

async function loadWorkerFileset(wasmRoot: string) {
  const fileset = await FilesetResolver.forAudioTasks(wasmRoot);
  if (typeof document !== 'undefined') {
    return fileset;
  }

  const [loaderRes, wasmRes] = await Promise.all([
    fetch(fileset.wasmLoaderPath, { credentials: 'same-origin' }),
    fetch(fileset.wasmBinaryPath, { credentials: 'same-origin' }),
  ]);
  if (!loaderRes.ok) {
    throw new Error(`Failed to fetch WASM loader (${loaderRes.status}): ${fileset.wasmLoaderPath}`);
  }
  if (!wasmRes.ok) {
    throw new Error(`Failed to fetch WASM binary (${wasmRes.status}): ${fileset.wasmBinaryPath}`);
  }

  const [loaderSource, wasmBuffer] = await Promise.all([loaderRes.text(), wasmRes.arrayBuffer()]);
  const blobUrl = URL.createObjectURL(
    new Blob([loaderSource, '\nexport default ModuleFactory;\n'], {
      type: 'text/javascript',
    }),
  );
  try {
    const g = globalThis as Record<string, unknown>;
    if (typeof g.custom_dbg === 'undefined') {
      g.custom_dbg = (...args: unknown[]) => console.warn(...args);
    }
    const mod = (await import(/* @vite-ignore */ blobUrl)) as { default?: unknown };
    if (typeof mod.default !== 'function') {
      throw new Error('WASM ModuleFactory missing from worker loader.');
    }
    g.ModuleFactory = mod.default;
    g.Module = { wasmBinary: new Uint8Array(wasmBuffer) };
    return { wasmLoaderPath: '', wasmBinaryPath: fileset.wasmBinaryPath };
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

export interface YamnetInitInfo {
  loadTimeMs: number;
  wasmRoot: string;
  modelPath: string;
}

/**
 * Self-hosted offline MediaPipe AudioClassifier wrapper running YAMNet (521 classes)
 * entirely in local WebAssembly with zero external CDN dependencies.
 */
export class YamnetRunner {
  private classifier: AudioClassifier | null = null;
  private initPromise: Promise<YamnetInitInfo> | null = null;
  private initInfo: YamnetInitInfo | null = null;
  private disposed = false;

  // Volatile RAM-only 16 kHz ring buffer (never persisted)
  private ring = new Float32Array(YAMNET_WINDOW_SAMPLES);
  private writeIndex = 0;
  private filledSamples = 0;
  private samplesSinceLastRun = 0;

  isReady(): boolean {
    return this.classifier !== null;
  }

  getInitInfo(): YamnetInitInfo | null {
    return this.initInfo;
  }

  async init(): Promise<YamnetInitInfo> {
    if (this.initInfo && this.classifier) {
      return this.initInfo;
    }
    if (this.initPromise) {
      return this.initPromise;
    }

    this.disposed = false;
    this.initPromise = (async () => {
      const t0 = performance.now();
      const fileset = await loadWorkerFileset(LOCAL_WASM_ROOT);
      const classifier = await AudioClassifier.createFromOptions(fileset, {
        baseOptions: {
          modelAssetPath: LOCAL_MODEL_PATH,
          delegate: 'CPU',
        },
        maxResults: 40,
        scoreThreshold: 0.015,
      });

      if (this.disposed) {
        classifier.close();
        throw new Error('YamnetRunner disposed during initialization.');
      }

      this.classifier = classifier;
      const info: YamnetInitInfo = {
        loadTimeMs: Math.round(performance.now() - t0),
        wasmRoot: LOCAL_WASM_ROOT,
        modelPath: LOCAL_MODEL_PATH,
      };
      this.initInfo = info;
      return info;
    })();

    try {
      return await this.initPromise;
    } catch (err) {
      if (typeof document === 'undefined') {
        const g = globalThis as Record<string, unknown>;
        g.ModuleFactory = undefined;
        g.Module = undefined;
      }
      this.initPromise = null;
      throw err;
    }
  }

  resetRingBuffer(): void {
    this.ring.fill(0);
    this.writeIndex = 0;
    this.filledSamples = 0;
    this.samplesSinceLastRun = 0;
  }

  /**
   * Pushes raw audio chunk into the 0.975s 16 kHz volatile ring buffer and runs
   * YAMNet inference whenever `hopMs` (default 150ms) of fresh audio has accumulated.
   */
  pushAndMaybeClassify(
    samples: Float32Array,
    sampleRate: number,
    timestampMs: number,
    hopMs = 150,
    effectiveSnrDb?: number,
  ): YamnetFrame | null {
    if (!this.classifier) return null;

    const pcm16k = resampleTo16k(samples, sampleRate);
    for (let i = 0; i < pcm16k.length; i++) {
      this.ring[this.writeIndex] = pcm16k[i];
      this.writeIndex = (this.writeIndex + 1) % YAMNET_WINDOW_SAMPLES;
    }
    this.filledSamples = Math.min(YAMNET_WINDOW_SAMPLES, this.filledSamples + pcm16k.length);
    this.samplesSinceLastRun += pcm16k.length;

    const hopSamples = Math.floor((hopMs / 1000) * YAMNET_SAMPLE_RATE);
    if (this.filledSamples < YAMNET_WINDOW_SAMPLES || this.samplesSinceLastRun < hopSamples) {
      return null;
    }

    this.samplesSinceLastRun = 0;
    const ordered = new Float32Array(YAMNET_WINDOW_SAMPLES);
    const tailLen = YAMNET_WINDOW_SAMPLES - this.writeIndex;
    ordered.set(this.ring.subarray(this.writeIndex), 0);
    ordered.set(this.ring.subarray(0, this.writeIndex), tailLen);

    const { samples: conditioned } = conditionYamnetBuffer(ordered, effectiveSnrDb);
    return this.classifyBuffer(conditioned, YAMNET_SAMPLE_RATE, timestampMs);
  }

  /**
   * Classifies an entire PCM audio clip directly through MediaPipe YAMNet WASM.
   * Used for real-time ring windows, uploaded WAV/MP3 files, and automated self-tests.
   */
  classifyBuffer(
    samples: Float32Array,
    sampleRate: number,
    timestampMs = performance.now(),
  ): YamnetFrame {
    if (!this.classifier) {
      throw new Error('YamnetRunner not initialized. Call init() first.');
    }

    const pcm16k = resampleTo16k(samples, sampleRate);
    const t0 = performance.now();
    const results = this.classifier.classify(pcm16k, YAMNET_SAMPLE_RATE);
    const latencyMs = Number((performance.now() - t0).toFixed(1));

    return extractFrameFromResults(results, latencyMs, timestampMs);
  }

  /**
   * Classifies a longer clip chunk-by-chunk, returning individual sliding
   * YamnetFrame objects (needed for multi-frame rules like Alarm 2-frame check).
   */
  classifyChunks(
    samples: Float32Array,
    sampleRate: number,
    startTimestampMs = performance.now(),
    effectiveSnrDb?: number,
  ): YamnetFrame[] {
    if (!this.classifier) {
      throw new Error('YamnetRunner not initialized. Call init() first.');
    }

    const pcm16k = resampleTo16k(samples, sampleRate);
    const modelInput =
      effectiveSnrDb !== undefined ? conditionYamnetBuffer(pcm16k, effectiveSnrDb).samples : pcm16k;
    const t0 = performance.now();
    const results = this.classifier.classify(modelInput, YAMNET_SAMPLE_RATE);
    const totalLatencyMs = performance.now() - t0;
    const perChunkLatency = Number((totalLatencyMs / Math.max(1, results.length)).toFixed(1));

    return results.map((res, idx) =>
      extractFrameFromResults([res], perChunkLatency, startTimestampMs + idx * 480),
    );
  }

  dispose(): void {
    this.disposed = true;
    if (this.classifier) {
      this.classifier.close();
      this.classifier = null;
    }
    this.initPromise = null;
    this.initInfo = null;
    this.resetRingBuffer();
  }
}
