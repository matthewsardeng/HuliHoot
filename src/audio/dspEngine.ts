import type {
  CustomFingerprint,
  DspFrameMetrics,
  RoomBaseline,
} from './types';

export const DSP_BAND_COUNT = 32;
export const DSP_FFT_SIZE = 1024;
export const DSP_MIN_FREQ_HZ = 80;
export const DSP_MAX_FREQ_HZ = 7600;
export const DSP_HIGHPASS_CUTOFF_HZ = 100;
const EPS = 1e-10;
const MIN_DB = -100;
const FLOOR_OVERSUBTRACT = 1.5;

/**
 * 1st-order RC high-pass filter applied to a fresh scratch copy of mono PCM samples
 * so sub-100 Hz desk thumps, HVAC rumble, and mic handling vibrations are stripped
 * before RMS, peak, crest factor, and FFT analysis.
 */
export function highPassFilter(
  samples: Float32Array,
  sampleRate: number,
  cutoffHz = DSP_HIGHPASS_CUTOFF_HZ,
): Float32Array {
  const n = samples.length;
  const out = new Float32Array(n);
  if (n === 0 || sampleRate <= 0 || cutoffHz <= 0) {
    out.set(samples);
    return out;
  }
  const rc = 1 / (2 * Math.PI * cutoffHz);
  const dt = 1 / sampleRate;
  const alpha = rc / (rc + dt);

  let prevX = samples[0];
  let prevY = 0;
  out[0] = 0;
  for (let i = 1; i < n; i++) {
    const x = samples[i];
    const y = alpha * (prevY + x - prevX);
    out[i] = y;
    prevX = x;
    prevY = y;
  }
  return out;
}

/** Precomputed Hann window cache keyed by frame length. */
const hannCache = new Map<number, Float32Array>();
/** Precomputed 32-band bin edge cache keyed by sampleRate:fftSize. */
const bandEdgeCache = new Map<string, Int32Array>();
/** Precomputed low-mid (120–900 Hz) and high-frequency (2.5–8 kHz) band index lists keyed by sampleRate. */
const spectralTiltBandCache = new Map<
  number,
  { lowMidBands: number[]; highFreqBands: number[] }
>();

function getHannWindow(size: number): Float32Array {
  let win = hannCache.get(size);
  if (!win) {
    win = new Float32Array(size);
    const denom = size - 1;
    for (let i = 0; i < size; i++) {
      win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / denom));
    }
    hannCache.set(size, win);
  }
  return win;
}

/**
 * In-place radix-2 Cooley-Tukey FFT.
 * `real` and `imag` must have identical power-of-2 length.
 */
export function fftRadix2(real: Float32Array, imag: Float32Array): void {
  const n = real.length;
  if (n <= 1 || (n & (n - 1)) !== 0) {
    throw new Error(`FFT length must be a power of 2, got ${n}`);
  }

  // Bit-reversal permutation
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; (j & bit) !== 0; bit >>= 1) {
      j ^= bit;
    }
    j ^= bit;
    if (i < j) {
      const tr = real[i];
      real[i] = real[j];
      real[j] = tr;
      const ti = imag[i];
      imag[i] = imag[j];
      imag[j] = ti;
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const angle = (-2 * Math.PI) / len;
    const wStepR = Math.cos(angle);
    const wStepI = Math.sin(angle);

    for (let i = 0; i < n; i += len) {
      let wr = 1;
      let wi = 0;
      for (let j = 0; j < half; j++) {
        const uR = real[i + j];
        const uI = imag[i + j];
        const vR = real[i + j + half] * wr - imag[i + j + half] * wi;
        const vI = real[i + j + half] * wi + imag[i + j + half] * wr;

        real[i + j] = uR + vR;
        imag[i + j] = uI + vI;
        real[i + j + half] = uR - vR;
        imag[i + j + half] = uI - vI;

        const nextWr = wr * wStepR - wi * wStepI;
        wi = wr * wStepI + wi * wStepR;
        wr = nextWr;
      }
    }
  }
}

/** Computes (and caches) bin index edges for 32 log-spaced bands between 80 Hz and 7600 Hz. */
function computeBandBinEdges(sampleRate: number, fftSize: number): Int32Array {
  const key = `${sampleRate}:${fftSize}`;
  const cached = bandEdgeCache.get(key);
  if (cached) return cached;

  const nyquist = sampleRate / 2;
  const maxFreq = Math.min(DSP_MAX_FREQ_HZ, nyquist * 0.96);
  const minFreq = Math.min(DSP_MIN_FREQ_HZ, maxFreq * 0.25);
  const edges = new Int32Array(DSP_BAND_COUNT + 1);
  const halfBins = fftSize / 2;

  for (let b = 0; b <= DSP_BAND_COUNT; b++) {
    const t = b / DSP_BAND_COUNT;
    const freq = minFreq * Math.pow(maxFreq / minFreq, t);
    const bin = Math.round((freq / nyquist) * halfBins);
    edges[b] = Math.max(1, Math.min(halfBins, bin));
  }
  bandEdgeCache.set(key, edges);
  return edges;
}

function getSpectralTiltBands(sampleRate: number): {
  lowMidBands: number[];
  highFreqBands: number[];
} {
  const cached = spectralTiltBandCache.get(sampleRate);
  if (cached) return cached;

  const nyquist = sampleRate / 2;
  const maxFreq = Math.min(DSP_MAX_FREQ_HZ, nyquist * 0.96);
  const minFreq = Math.min(DSP_MIN_FREQ_HZ, maxFreq * 0.25);
  const lowMidBands: number[] = [];
  const highFreqBands: number[] = [];

  for (let b = 0; b < DSP_BAND_COUNT; b++) {
    const fc = minFreq * Math.pow(maxFreq / minFreq, (b + 0.5) / DSP_BAND_COUNT);
    if (fc >= 120 && fc <= 900) {
      lowMidBands.push(b);
    } else if (fc >= 2500 && fc <= 8000) {
      highFreqBands.push(b);
    }
  }

  const entry = { lowMidBands, highFreqBands };
  spectralTiltBandCache.set(sampleRate, entry);
  return entry;
}

export function createDefaultBaseline(floorDb = -62): RoomBaseline {
  const bandFloorDb = new Float32Array(DSP_BAND_COUNT);
  bandFloorDb.fill(floorDb - 10);
  return {
    calibratedAtMs: 0,
    durationMs: 0,
    frameCount: 0,
    floorRmsDb: floorDb,
    bandFloorDb,
  };
}

/**
 * Computes raw 32-band spectral energy (dB), RMS dBFS, peak, crest factor,
 * and narrowband tonality directly from a mono PCM frame.
 */
export function analyzePcmFrame(
  samples: Float32Array,
  sampleRate: number,
  baseline: RoomBaseline,
  timestampMs: number,
): DspFrameMetrics {
  const n = samples.length;
  let rawPeak = 0;
  for (let i = 0; i < n; i++) {
    const abs = Math.abs(samples[i]);
    if (abs > rawPeak) rawPeak = abs;
  }
  const isClipping = rawPeak >= 0.98;

  // Strip sub-100 Hz desk thumps / HVAC / handling rumble on a scratch copy
  const filtered = highPassFilter(samples, sampleRate, DSP_HIGHPASS_CUTOFF_HZ);

  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const s = filtered[i];
    const abs = Math.abs(s);
    if (abs > peak) peak = abs;
    sumSq += s * s;
  }

  const rms = Math.sqrt(sumSq / Math.max(1, n));
  const rmsDb = Math.max(MIN_DB, 20 * Math.log10(rms + EPS));
  const peakDb = Math.max(MIN_DB, 20 * Math.log10(peak + EPS));
  const crestFactorDb = rms > 1e-6 ? Math.max(0, peakDb - rmsDb) : 0;

  // Prepare windowed FFT buffer (latest DSP_FFT_SIZE samples, zero-padded if shorter)
  const fftSize = DSP_FFT_SIZE;
  const real = new Float32Array(fftSize);
  const imag = new Float32Array(fftSize);
  const win = getHannWindow(fftSize);
  const offset = Math.max(0, n - fftSize);
  const copyLen = Math.min(n, fftSize);
  for (let i = 0; i < copyLen; i++) {
    real[i] = filtered[offset + i] * win[i];
  }

  fftRadix2(real, imag);

  const halfBins = fftSize / 2;
  const magSq = new Float32Array(halfBins + 1);
  const norm = 2 / fftSize;
  for (let k = 0; k <= halfBins; k++) {
    const re = real[k] * norm;
    const im = imag[k] * norm;
    magSq[k] = re * re + im * im;
  }

  const edges = computeBandBinEdges(sampleRate, fftSize);
  const bandDb = new Float32Array(DSP_BAND_COUNT);
  const sortedBands: number[] = new Array(DSP_BAND_COUNT);

  for (let b = 0; b < DSP_BAND_COUNT; b++) {
    const start = edges[b];
    const end = Math.max(start + 1, edges[b + 1]);
    let energy = 0;
    for (let k = start; k < end; k++) {
      energy += magSq[k];
    }
    const meanPower = energy / (end - start);
    const db = Math.max(MIN_DB, 10 * Math.log10(meanPower + EPS));
    bandDb[b] = db;
    sortedBands[b] = db;
  }

  sortedBands.sort((a, b) => a - b);
  const medianBandDb = (sortedBands[15] + sortedBands[16]) * 0.5;
  const maxBandDb = sortedBands[DSP_BAND_COUNT - 1];
  const tonalityDb = Math.max(0, maxBandDb - medianBandDb);

  // Per-band excess SNR: average of top 3 excess bands from DISTINCT FFT bin ranges
  // so low-frequency duplicate single-bin bands at 48 kHz cannot triple-count a single rumble bin.
  let top1 = -100;
  let top2 = -100;
  let top3 = -100;
  let prevStart = -1;
  let prevEnd = -1;
  for (let b = 0; b < DSP_BAND_COUNT; b++) {
    const start = edges[b];
    const end = Math.max(start + 1, edges[b + 1]);
    if (start === prevStart && end === prevEnd) {
      continue;
    }
    prevStart = start;
    prevEnd = end;
    const excess = bandDb[b] - baseline.bandFloorDb[b];
    if (excess > top1) {
      top3 = top2;
      top2 = top1;
      top1 = excess;
    } else if (excess > top2) {
      top3 = top2;
      top2 = excess;
    } else if (excess > top3) {
      top3 = excess;
    }
  }
  const bandSnrDb = Math.max(0, (top1 + top2 + top3) / 3);
  const rmsSnrDb = Math.max(0, rmsDb - baseline.floorRmsDb);
  const effectiveSnrDb = Math.max(rmsSnrDb, bandSnrDb);

  const { lowMidBands, highFreqBands } = getSpectralTiltBands(sampleRate);
  let lowMidDominanceDb = 0;
  if (lowMidBands.length > 0 && highFreqBands.length > 0) {
    let lowSum = 0;
    for (const b of lowMidBands) {
      lowSum += Math.max(
        0,
        Math.pow(10, bandDb[b] / 10) - FLOOR_OVERSUBTRACT * Math.pow(10, baseline.bandFloorDb[b] / 10),
      );
    }
    let highSum = 0;
    for (const b of highFreqBands) {
      highSum += Math.max(
        0,
        Math.pow(10, bandDb[b] / 10) - FLOOR_OVERSUBTRACT * Math.pow(10, baseline.bandFloorDb[b] / 10),
      );
    }
    const lowMean = lowSum / lowMidBands.length;
    const highMean = highSum / highFreqBands.length;
    lowMidDominanceDb = 10 * Math.log10((lowMean + EPS) / (highMean + EPS));
  }

  return {
    timestampMs,
    rmsDb,
    peak,
    isClipping,
    crestFactorDb,
    tonalityDb,
    lowMidDominanceDb,
    bandDb,
    rmsSnrDb,
    bandSnrDb,
    effectiveSnrDb,
    floorRmsDb: baseline.floorRmsDb,
  };
}

/**
 * Computes a robust 3-second room baseline using the 70th percentile per band
 * so brief coughs/clicks during calibration don't poison the noise floor, while
 * steady AC/fan hum is fully captured.
 */
export function computeRoomBaseline(
  frames: DspFrameMetrics[],
  nowMs: number,
  durationMs = 3000,
): RoomBaseline {
  if (frames.length === 0) {
    return createDefaultBaseline();
  }

  const rmsValues = frames.map((f) => f.rmsDb).sort((a, b) => a - b);
  const p70Index = Math.min(rmsValues.length - 1, Math.floor(rmsValues.length * 0.7));
  const floorRmsDb = rmsValues[p70Index];

  const bandFloorDb = new Float32Array(DSP_BAND_COUNT);
  const bandScratch = new Array<number>(frames.length);

  for (let b = 0; b < DSP_BAND_COUNT; b++) {
    for (let i = 0; i < frames.length; i++) {
      bandScratch[i] = frames[i].bandDb[b];
    }
    bandScratch.sort((a, bVal) => a - bVal);
    bandFloorDb[b] = bandScratch[p70Index];
  }

  return {
    calibratedAtMs: nowMs,
    durationMs,
    frameCount: frames.length,
    floorRmsDb,
    bandFloorDb,
    calibratedFloorRmsDb: floorRmsDb,
    calibratedBandFloorDb: new Float32Array(bandFloorDb),
  };
}

/**
 * Slowly adapts the room noise floor via EMA ONLY when the frame looks like
 * ambient background (not a transient or loud event).
 * When the user has calibrated a room baseline (`calibratedAtMs > 0`), the adaptive
 * floor never drops more than 2 dB below the calibrated anchor.
 */
export function updateAdaptiveBaseline(
  baseline: RoomBaseline,
  frame: DspFrameMetrics,
  alpha = 0.015,
): RoomBaseline {
  // Never adapt upward during sharp transients, tonal alerts, or clipping
  if (frame.isClipping || frame.effectiveSnrDb > 5 || frame.crestFactorDb > 11) {
    return baseline;
  }

  const isCalibrated = baseline.calibratedAtMs > 0;
  const minRmsFloor =
    isCalibrated && baseline.calibratedFloorRmsDb !== undefined
      ? baseline.calibratedFloorRmsDb - 2
      : MIN_DB;

  const nextBandFloor = new Float32Array(DSP_BAND_COUNT);
  for (let b = 0; b < DSP_BAND_COUNT; b++) {
    const current = baseline.bandFloorDb[b];
    const measured = frame.bandDb[b];
    // Adapt downward slightly faster than upward so floor recovers quickly after noise stops
    const rate = measured < current ? alpha * 1.5 : alpha;
    let updated = current + rate * (measured - current);
    if (isCalibrated && baseline.calibratedBandFloorDb) {
      const minBand = baseline.calibratedBandFloorDb[b] - 2;
      if (updated < minBand) updated = minBand;
    }
    nextBandFloor[b] = updated;
  }

  const rmsRate = frame.rmsDb < baseline.floorRmsDb ? alpha * 1.5 : alpha;
  let nextFloorRms = baseline.floorRmsDb + rmsRate * (frame.rmsDb - baseline.floorRmsDb);
  if (isCalibrated && nextFloorRms < minRmsFloor) {
    nextFloorRms = minRmsFloor;
  }

  return {
    ...baseline,
    floorRmsDb: nextFloorRms,
    bandFloorDb: nextBandFloor,
  };
}

/**
 * Converts a frame's 32-band energies minus room baseline into an L2-normalized
 * excess energy vector (irreversible — cannot reconstruct raw audio).
 */
export function computeExcessBandVector(
  bandDb: Float32Array,
  baseline: RoomBaseline,
): number[] {
  const vec = new Array<number>(DSP_BAND_COUNT);
  let normSq = 0;

  for (let b = 0; b < DSP_BAND_COUNT; b++) {
    const excess = Math.max(0, bandDb[b] - baseline.bandFloorDb[b]);
    vec[b] = excess;
    normSq += excess * excess;
  }

  const norm = Math.sqrt(normSq);
  if (norm < 1e-6) {
    vec.fill(0);
    return vec;
  }

  for (let b = 0; b < DSP_BAND_COUNT; b++) {
    vec[b] /= norm;
  }
  return vec;
}

/**
 * Extracts a 2-second custom 32-band normalized spectral fingerprint from
 * captured frames and provides honest user-facing sample quality feedback.
 */
export function extractCustomFingerprint(
  frames: DspFrameMetrics[],
  baseline: RoomBaseline,
  label: string,
  nowMs: number,
): CustomFingerprint {
  const cleanLabel = label.trim() || 'Custom Sound';
  if (frames.length < 4) {
    return {
      id: `custom-${nowMs}`,
      label: cleanLabel,
      createdAtMs: nowMs,
      vector: new Array(DSP_BAND_COUNT).fill(0),
      peakSnrDb: 0,
      activeFrameCount: 0,
      quality: 'too_short',
      qualityMessage: 'Recording too short — hold steady for the full 2 seconds.',
    };
  }

  let peakSnrDb = 0;
  for (const frame of frames) {
    if (frame.effectiveSnrDb > peakSnrDb) {
      peakSnrDb = frame.effectiveSnrDb;
    }
  }

  if (peakSnrDb < 8) {
    return {
      id: `custom-${nowMs}`,
      label: cleanLabel,
      createdAtMs: nowMs,
      vector: new Array(DSP_BAND_COUNT).fill(0),
      peakSnrDb,
      activeFrameCount: 0,
      quality: 'too_quiet',
      qualityMessage: 'Too quiet above room floor — repeat the sound closer to the mic.',
    };
  }

  // Select frames at least 55% of peak SNR (min 6 dB) to isolate the target sound
  const activeGate = Math.max(6, peakSnrDb * 0.55);
  const activeFrames = frames.filter((f) => f.effectiveSnrDb >= activeGate);

  const avgExcess = new Array<number>(DSP_BAND_COUNT).fill(0);
  for (const frame of activeFrames) {
    for (let b = 0; b < DSP_BAND_COUNT; b++) {
      avgExcess[b] += Math.max(0, frame.bandDb[b] - baseline.bandFloorDb[b]);
    }
  }

  let normSq = 0;
  let activeBands = 0;
  for (let b = 0; b < DSP_BAND_COUNT; b++) {
    avgExcess[b] /= Math.max(1, activeFrames.length);
    if (avgExcess[b] > 4) activeBands++;
    normSq += avgExcess[b] * avgExcess[b];
  }

  const norm = Math.sqrt(normSq);
  const vector =
    norm > 1e-6
      ? avgExcess.map((v) => v / norm)
      : new Array<number>(DSP_BAND_COUNT).fill(0);

  // Check if sound is completely flat broadband noise across nearly all 32 bands at low contrast
  const sorted = [...avgExcess].sort((a, b) => a - b);
  const contrast = sorted[DSP_BAND_COUNT - 1] - sorted[15];
  const isTooNoisy = activeBands >= 28 && contrast < 5 && peakSnrDb < 14;

  return {
    id: `custom-${nowMs}`,
    label: cleanLabel,
    createdAtMs: nowMs,
    vector,
    peakSnrDb,
    activeFrameCount: activeFrames.length,
    quality: isTooNoisy ? 'too_noisy' : 'good',
    qualityMessage: isTooNoisy
      ? 'Background noise too broad — calibrate room first or try a more distinct sound.'
      : `Clear sound captured (+${peakSnrDb.toFixed(0)} dB above floor).`,
  };
}

/** Computes cosine similarity in [0, 1] between two non-negative 32-band vectors. */
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (denom < 1e-8) return 0;
  return Math.max(0, Math.min(1, dot / denom));
}

export function matchCustomFingerprint(
  frame: DspFrameMetrics,
  baseline: RoomBaseline,
  fingerprint: CustomFingerprint | null,
): number {
  if (!fingerprint || fingerprint.quality !== 'good') {
    return 0;
  }
  const frameVec = computeExcessBandVector(frame.bandDb, baseline);
  return cosineSimilarity(frameVec, fingerprint.vector);
}

export interface DspWindowSummary {
  dsp: DspFrameMetrics;
  bestCustomSimilarity: number;
  bestCustomSimilarities: Record<string, number>;
}

/**
 * Aligns fast (~21ms at 48 kHz) DSP frames with YAMNet's slower 0.975s receptive field
 * so brief door knocks, pulsing beeps, and short custom sounds occurring between 300ms
 * YAMNet hops retain their peak SNR, crest factor, tonality, and custom match score.
 */
export class DspWindowTracker {
  private readonly windowMs: number;
  private entries: Array<{
    frame: DspFrameMetrics;
    customSimilarity: number;
    customSimilarities?: Record<string, number>;
  }> = [];

  constructor(windowMs = 975) {
    this.windowMs = windowMs;
  }

  push(
    frame: DspFrameMetrics,
    customSimilarity = 0,
    customSimilarities?: Record<string, number>,
  ): void {
    this.entries.push({ frame, customSimilarity, customSimilarities });
    this.prune(frame.timestampMs);
  }

  reset(): void {
    this.entries = [];
  }

  getPeakEffectiveSnrDb(nowMs: number, fallbackSnrDb: number): number {
    this.prune(nowMs);
    if (this.entries.length === 0) return fallbackSnrDb;
    let max = fallbackSnrDb;
    for (const entry of this.entries) {
      if (entry.frame.effectiveSnrDb > max) {
        max = entry.frame.effectiveSnrDb;
      }
    }
    return max;
  }

  summarize(nowMs: number, fallbackFrame: DspFrameMetrics): DspWindowSummary {
    this.prune(nowMs);
    if (this.entries.length === 0) {
      return { dsp: fallbackFrame, bestCustomSimilarity: 0, bestCustomSimilarities: {} };
    }

    let maxEffectiveSnrDb = -1;
    let peakActiveTonality = -1;
    let hasRecentClipping = false;
    let peakSnrEntry = this.entries[0];
    let bestCustomEntry: { frame: DspFrameMetrics; customSimilarity: number } | null = null;
    const bestCustomSimilarities: Record<string, number> = {};

    const clipCutoffMs = nowMs - 350;
    for (const entry of this.entries) {
      const f = entry.frame;
      if (f.effectiveSnrDb > maxEffectiveSnrDb) {
        maxEffectiveSnrDb = f.effectiveSnrDb;
        peakSnrEntry = entry;
      }
      if (f.isClipping && f.timestampMs >= clipCutoffMs) {
        hasRecentClipping = true;
      }
      if (f.effectiveSnrDb >= 6 && f.tonalityDb > peakActiveTonality) {
        peakActiveTonality = f.tonalityDb;
      }
      if (f.effectiveSnrDb >= 10) {
        if (entry.customSimilarity > (bestCustomEntry?.customSimilarity ?? 0)) {
          bestCustomEntry = entry;
        }
        if (entry.customSimilarities) {
          for (const [id, sim] of Object.entries(entry.customSimilarities)) {
            if (sim > (bestCustomSimilarities[id] ?? 0)) {
              bestCustomSimilarities[id] = sim;
            }
          }
        }
      }
    }

    // Read crestFactorDb, lowMidDominanceDb, rmsSnrDb, bandSnrDb coherently from
    // peakSnrEntry.frame so metrics from unrelated quiet/click frames never cross-pollinate.
    const peakFrame = peakSnrEntry.frame;
    const repBandDb = bestCustomEntry ? bestCustomEntry.frame.bandDb : peakFrame.bandDb;

    return {
      dsp: {
        timestampMs: nowMs,
        rmsDb: peakFrame.rmsDb,
        peak: peakFrame.peak,
        isClipping: hasRecentClipping,
        crestFactorDb: peakFrame.crestFactorDb,
        tonalityDb: peakActiveTonality >= 0 ? peakActiveTonality : peakFrame.tonalityDb,
        lowMidDominanceDb: peakFrame.lowMidDominanceDb,
        bandDb: repBandDb,
        rmsSnrDb: peakFrame.rmsSnrDb,
        bandSnrDb: peakFrame.bandSnrDb,
        effectiveSnrDb: peakFrame.effectiveSnrDb,
        floorRmsDb: fallbackFrame.floorRmsDb,
      },
      bestCustomSimilarity: bestCustomEntry?.customSimilarity ?? 0,
      bestCustomSimilarities,
    };
  }

  private prune(nowMs: number): void {
    const cutoff = nowMs - this.windowMs;
    let keepFrom = 0;
    while (keepFrom < this.entries.length && this.entries[keepFrom].frame.timestampMs < cutoff) {
      keepFrom++;
    }
    if (keepFrom > 0) {
      this.entries = this.entries.slice(keepFrom);
    }
  }
}
