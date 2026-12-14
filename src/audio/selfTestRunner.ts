import {
  analyzePcmFrame,
  computeRoomBaseline,
  createDefaultBaseline,
  DSP_FFT_SIZE,
  extractCustomFingerprint,
} from './dspEngine';
import { HybridFusionEngine } from './fusionEngine';
import {
  generateCustomMugClink,
  generateFanNoise,
  MODEL_SELF_TEST_FIXTURES,
  type SelfTestFixture,
} from './syntheticFixtures';
import type {
  AlertEvent,
  CustomFingerprint,
  DspFrameMetrics,
  RoomBaseline,
  TriggerId,
  YamnetCategoryScore,
} from './types';
import { YAMNET_SAMPLE_RATE, type YamnetRunner } from './yamnetRunner';

export interface ModelSelfTestCaseResult {
  id: string;
  label: string;
  expectedOutcome: string;
  expectedTriggerId: TriggerId | null;
  detectedTriggerId: TriggerId | null;
  matchedLabel: string | null;
  passed: boolean;
  latencyMs: number;
  peakSnrDb: number;
  peakCrestDb: number;
  peakTonalityDb: number;
  customSimilarity: number;
  suppressionReason: string | null;
  topCategories: YamnetCategoryScore[];
  alert: AlertEvent | null;
}

export interface ModelSelfTestSummary {
  ranAtIso: string;
  totalCases: number;
  passedCases: number;
  avgLatencyMs: number;
  results: ModelSelfTestCaseResult[];
}

/** Slices a PCM clip into overlapping DSP frames (50% hop on 1024 samples). */
export function analyzeClipDspFrames(
  pcm: Float32Array,
  sampleRate: number,
  baseline: RoomBaseline,
  startTimeMs = 10_000,
): DspFrameMetrics[] {
  const hop = DSP_FFT_SIZE / 2;
  const frames: DspFrameMetrics[] = [];
  for (let offset = 0; offset + DSP_FFT_SIZE <= pcm.length; offset += hop) {
    const slice = pcm.subarray(offset, offset + DSP_FFT_SIZE);
    const ts = startTimeMs + (offset / sampleRate) * 1000;
    frames.push(analyzePcmFrame(slice, sampleRate, baseline, ts));
  }
  if (frames.length === 0 && pcm.length > 0) {
    frames.push(analyzePcmFrame(pcm, sampleRate, baseline, startTimeMs));
  }
  return frames;
}

/**
 * Evaluates a single audio buffer end-to-end through the REAL MediaPipe YAMNet WASM
 * classifier + deterministic DSP engine + HybridFusionEngine.
 */
export function evaluateAudioClipWithModel(params: {
  id: string;
  label: string;
  expectedOutcome: string;
  expectedTriggerId: TriggerId | null;
  pcm: Float32Array;
  sampleRate: number;
  yamnet: YamnetRunner;
  baseline: RoomBaseline;
  customFingerprint?: CustomFingerprint | null;
  enableAttention?: boolean;
}): ModelSelfTestCaseResult {
  const {
    id,
    label,
    expectedOutcome,
    expectedTriggerId,
    pcm,
    sampleRate,
    yamnet,
    baseline,
    customFingerprint = null,
    enableAttention = true,
  } = params;

  const fusion = new HybridFusionEngine({
    presetId: 'quiet',
    enabledTriggers: {
      knock: true,
      doorbell: true,
      alarm: true,
      attention: enableAttention,
      custom: true,
    },
  });

  const dspFrames = analyzeClipDspFrames(pcm, sampleRate, baseline, 10_000);
  const yamnetChunks = yamnet.classifyChunks(pcm, sampleRate, 10_000);

  let dspDoublePulse = false;
  let peakSnrDb = 0;
  let peakCrestDb = 0;
  let peakTonalityDb = 0;

  for (const frame of dspFrames) {
    if (frame.effectiveSnrDb > peakSnrDb) peakSnrDb = frame.effectiveSnrDb;
    if (frame.crestFactorDb > peakCrestDb) peakCrestDb = frame.crestFactorDb;
    if (frame.tonalityDb > peakTonalityDb) peakTonalityDb = frame.tonalityDb;
    if (fusion.recordDspImpulse(frame)) {
      dspDoublePulse = true;
    }
  }

  // Pick the most energetic DSP frame for each YAMNet chunk window
  const chunkCount = Math.max(1, yamnetChunks.length);
  const framesPerChunk = Math.max(1, Math.floor(dspFrames.length / chunkCount));

  let firedAlert: AlertEvent | null = null;
  let suppressionReason: string | null = null;
  let maxCustomSim = 0;
  let totalLatency = 0;
  let bestTopCategories: YamnetCategoryScore[] = [];
  let bestTopScore = -1;

  for (let i = 0; i < yamnetChunks.length; i++) {
    const chunk = yamnetChunks[i];
    totalLatency += chunk.latencyMs;

    if ((chunk.topCategories[0]?.score ?? 0) > bestTopScore) {
      bestTopScore = chunk.topCategories[0]?.score ?? 0;
      bestTopCategories = chunk.topCategories;
    }

    const startIdx = Math.min(dspFrames.length - 1, i * framesPerChunk);
    const endIdx = Math.min(dspFrames.length, (i + 1) * framesPerChunk);
    let repDsp = dspFrames[startIdx];
    for (let k = startIdx; k < endIdx; k++) {
      if (dspFrames[k].effectiveSnrDb > repDsp.effectiveSnrDb) {
        repDsp = dspFrames[k];
      }
    }

    const decision = fusion.evaluate({
      nowMs: chunk.timestampMs,
      dsp: repDsp,
      baseline,
      yamnet: chunk,
      customFingerprint,
      dspDoublePulseDetected: i === yamnetChunks.length - 1 ? dspDoublePulse : false,
    });

    if (decision.suppression.active && decision.suppression.reason) {
      suppressionReason = decision.suppression.reason;
    }
    if (decision.customSimilarity > maxCustomSim) {
      maxCustomSim = decision.customSimilarity;
    }
    if (decision.alert && !firedAlert) {
      firedAlert = decision.alert;
    }
  }

  const avgLatencyMs = Number((totalLatency / Math.max(1, yamnetChunks.length)).toFixed(1));
  const detectedTriggerId = firedAlert?.triggerId ?? null;
  const requiresMusicGuard = id === 'music-guard';
  const passed =
    detectedTriggerId === expectedTriggerId &&
    (!requiresMusicGuard || Boolean(suppressionReason?.includes('Background music')));

  return {
    id,
    label,
    expectedOutcome,
    expectedTriggerId,
    detectedTriggerId,
    matchedLabel: firedAlert?.matchedLabel ?? null,
    passed,
    latencyMs: avgLatencyMs,
    peakSnrDb: Number(peakSnrDb.toFixed(1)),
    peakCrestDb: Number(peakCrestDb.toFixed(1)),
    peakTonalityDb: Number(peakTonalityDb.toFixed(1)),
    customSimilarity: Number(maxCustomSim.toFixed(3)),
    suppressionReason,
    topCategories: bestTopCategories,
    alert: firedAlert,
  };
}

/**
 * Runs the full automated 6-case real-model benchmark through MediaPipe YAMNet WASM
 * + deterministic DSP + HybridFusionEngine.
 */
export function runRealModelSelfTest(
  yamnet: YamnetRunner,
  fixtures: SelfTestFixture[] = MODEL_SELF_TEST_FIXTURES,
): ModelSelfTestSummary {
  const quietBaseline = createDefaultBaseline(-68);

  // Calibrate a realistic fan baseline for the steady-fan rejection test
  const fanCalPcm = generateFanNoise(2.2, 0.06, YAMNET_SAMPLE_RATE);
  const fanCalFrames = analyzeClipDspFrames(fanCalPcm, YAMNET_SAMPLE_RATE, quietBaseline, 1000);
  const fanBaseline = computeRoomBaseline(fanCalFrames, 3200, 2200);

  // Teach a 2-second custom fingerprint for the custom sound test
  const customTeachPcm = generateCustomMugClink(1.8, 0.55, YAMNET_SAMPLE_RATE);
  const customTeachFrames = analyzeClipDspFrames(
    customTeachPcm,
    YAMNET_SAMPLE_RATE,
    quietBaseline,
    4000,
  );
  const customFingerprint = extractCustomFingerprint(
    customTeachFrames,
    quietBaseline,
    'Mug Clink',
    6000,
  );

  const results: ModelSelfTestCaseResult[] = fixtures.map((fixture) => {
    const pcm = fixture.generate();
    const baseline =
      fixture.id === 'steady-fan' || fixture.id === 'alarm-beep' ? fanBaseline : quietBaseline;
    const fp = fixture.id === 'custom-mug-clink' ? customFingerprint : null;

    return evaluateAudioClipWithModel({
      id: fixture.id,
      label: fixture.label,
      expectedOutcome: fixture.expectedOutcome,
      expectedTriggerId: fixture.expectedTriggerId,
      pcm,
      sampleRate: YAMNET_SAMPLE_RATE,
      yamnet,
      baseline,
      customFingerprint: fp,
    });
  });

  const passedCases = results.filter((r) => r.passed).length;
  const avgLatencyMs = Number(
    (
      results.reduce((acc, r) => acc + r.latencyMs, 0) / Math.max(1, results.length)
    ).toFixed(1),
  );

  return {
    ranAtIso: new Date().toISOString(),
    totalCases: results.length,
    passedCases,
    avgLatencyMs,
    results,
  };
}
