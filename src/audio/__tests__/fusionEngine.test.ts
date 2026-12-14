import { describe, expect, it } from 'vitest';
import {
  createDefaultBaseline,
  DSP_BAND_COUNT,
  extractCustomFingerprint,
} from '../dspEngine';
import {
  FALSE_ALARM_BUMP,
  HybridFusionEngine,
  MAX_THRESHOLD_OFFSET,
  MIN_THRESHOLD_OFFSET,
  SELF_MUTE_DURATION_MS,
} from '../fusionEngine';
import { analyzeClipDspFrames } from '../selfTestRunner';
import {
  generateCustomMugClink,
  generateDoorKnock,
  generateKeyboardTyping,
  generateMouseClicks,
} from '../syntheticFixtures';
import type { DspFrameMetrics, YamnetFrame } from '../types';
import { YAMNET_SAMPLE_RATE } from '../yamnetRunner';

function makeDsp(overrides: Partial<DspFrameMetrics> = {}): DspFrameMetrics {
  return {
    timestampMs: 10_000,
    rmsDb: -32,
    peak: 0.35,
    isClipping: false,
    crestFactorDb: 11,
    tonalityDb: 14,
    lowMidDominanceDb: 8,
    bandDb: new Float32Array(DSP_BAND_COUNT).fill(-45),
    rmsSnrDb: 16,
    bandSnrDb: 18,
    effectiveSnrDb: 18,
    floorRmsDb: -50,
    ...overrides,
  };
}

function makeYamnet(scores: Record<string, number>, timestampMs = 10_000): YamnetFrame {
  const topCategories = Object.entries(scores)
    .map(([categoryName, score]) => ({ categoryName, score }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);
  return {
    timestampMs,
    latencyMs: 18,
    topCategories,
    scoresByLabel: scores,
  };
}

describe('HybridFusionEngine', () => {
  const baseline = createDefaultBaseline(-60);

  it('rejects steady low-SNR background frames even with borderline YAMNet scores', () => {
    const engine = new HybridFusionEngine();
    const res = engine.evaluate({
      nowMs: 10_000,
      dsp: makeDsp({ effectiveSnrDb: 3.5, rmsSnrDb: 3.0, bandSnrDb: 3.5 }),
      baseline,
      yamnet: makeYamnet({ Knock: 0.55 }),
      customFingerprint: null,
    });
    expect(res.alert).toBeNull();
    expect(res.evaluations.knock.passed).toBe(false);
  });

  it('requires 2 consecutive frames for moderate alarm scores, or 1 frame for >= 0.65', () => {
    const engine = new HybridFusionEngine();
    const dsp = makeDsp({ tonalityDb: 16, effectiveSnrDb: 20 });

    // Frame 1 at 0.40 -> should wait for confirmation
    const f1 = engine.evaluate({
      nowMs: 10_000,
      dsp,
      baseline,
      yamnet: makeYamnet({ 'Beep, bleep': 0.4 }, 10_000),
      customFingerprint: null,
    });
    expect(f1.alert).toBeNull();
    expect(f1.evaluations.alarm.reason).toContain('1/2');

    // Frame 2 at 0.41 -> should confirm and fire alarm
    const f2 = engine.evaluate({
      nowMs: 10_400,
      dsp,
      baseline,
      yamnet: makeYamnet({ 'Beep, bleep': 0.41 }, 10_400),
      customFingerprint: null,
    });
    expect(f2.alert?.triggerId).toBe('alarm');

    // Fresh engine with single high-confidence 0.72 smoke alarm fires immediately
    const engine2 = new HybridFusionEngine();
    const high = engine2.evaluate({
      nowMs: 10_000,
      dsp,
      baseline,
      yamnet: makeYamnet({ 'Smoke detector, smoke alarm': 0.72 }, 10_000),
      customFingerprint: null,
    });
    expect(high.alert?.triggerId).toBe('alarm');
  });

  it('detects DSP double-knock impulses (150–800ms) while rejecting a single isolated micro-bump', () => {
    const engine = new HybridFusionEngine();
    const silentYamnet = makeYamnet({ Silence: 0.9 }, 10_000);

    // Single sharp bump should NOT trigger
    const first = engine.evaluate({
      nowMs: 10_000,
      dsp: makeDsp({ timestampMs: 10_000, crestFactorDb: 12.5, tonalityDb: 7, effectiveSnrDb: 18 }),
      baseline,
      yamnet: silentYamnet,
      customFingerprint: null,
    });
    expect(first.alert).toBeNull();

    // Second sharp bump 300ms later SHOULD trigger DSP Double-Pulse knock
    const second = engine.evaluate({
      nowMs: 10_300,
      dsp: makeDsp({ timestampMs: 10_300, crestFactorDb: 12.2, tonalityDb: 6, effectiveSnrDb: 18 }),
      baseline,
      yamnet: silentYamnet,
      customFingerprint: null,
    });
    expect(second.alert?.triggerId).toBe('knock');
    expect(second.alert?.matchedLabel).toBe('DSP Double-Pulse');

    // Realistic hollow wooden door knock (moderate low-mid tilt ~24 dB, sharp crest 14.5 dB) passes,
    // while pure narrowband piezo beeps (tonality ~62 dB) are rejected by DSP knock impulse detector
    const engine2 = new HybridFusionEngine();
    expect(
      engine2.recordDspImpulse(
        makeDsp({ timestampMs: 1000, crestFactorDb: 14.5, tonalityDb: 24, effectiveSnrDb: 22 }),
      ),
    ).toBe(false);
    expect(
      engine2.recordDspImpulse(
        makeDsp({ timestampMs: 1280, crestFactorDb: 14.2, tonalityDb: 26, effectiveSnrDb: 22 }),
      ),
    ).toBe(true);

    const engine3 = new HybridFusionEngine();
    expect(
      engine3.recordDspImpulse(
        makeDsp({ timestampMs: 1000, crestFactorDb: 12, tonalityDb: 62, effectiveSnrDb: 30 }),
      ),
    ).toBe(false);
    expect(
      engine3.recordDspImpulse(
        makeDsp({ timestampMs: 1300, crestFactorDb: 12, tonalityDb: 62, effectiveSnrDb: 30 }),
      ),
    ).toBe(false);

    // DSP double-pulse fallback must yield to a confident YAMNet Attention (Whistling) match
    const engine4 = new HybridFusionEngine({
      enabledTriggers: { knock: true, doorbell: true, alarm: true, attention: true, custom: true },
    });
    const whistleRes = engine4.evaluate({
      nowMs: 10_000,
      dsp: makeDsp({ tonalityDb: 52, crestFactorDb: 12, effectiveSnrDb: 30 }),
      baseline,
      yamnet: makeYamnet({ Whistling: 0.85 }, 10_000),
      customFingerprint: null,
      dspDoublePulseDetected: true,
    });
    expect(whistleRes.alert?.triggerId).toBe('attention');
  });

  it('tightens confidence thresholds by +0.10 and exposes status badge during background Music', () => {
    const engine = new HybridFusionEngine();
    // 0.46 Doorbell normally passes (>= 0.40) in quiet room, but fails (+0.10 -> 0.50) during Music
    const underMusic = engine.evaluate({
      nowMs: 10_000,
      dsp: makeDsp({ tonalityDb: 14, effectiveSnrDb: 18 }),
      baseline,
      yamnet: makeYamnet({ Doorbell: 0.46, Music: 0.58 }),
      customFingerprint: null,
    });
    expect(underMusic.suppression.active).toBe(true);
    expect(underMusic.suppression.reason).toContain('Background music');
    expect(underMusic.alert).toBeNull();

    // Without Music, the exact same 0.46 Doorbell passes cleanly
    const withoutMusic = engine.evaluate({
      nowMs: 10_500,
      dsp: makeDsp({ tonalityDb: 14, effectiveSnrDb: 18 }),
      baseline,
      yamnet: makeYamnet({ Doorbell: 0.46 }),
      customFingerprint: null,
    });
    expect(withoutMusic.suppression.active).toBe(false);
    expect(withoutMusic.alert?.triggerId).toBe('doorbell');
  });

  it('enforces 4-second per-trigger cooldown to prevent alert spam', () => {
    const engine = new HybridFusionEngine();
    const yamnet = makeYamnet({ Knock: 0.75 });
    const dsp = makeDsp({ crestFactorDb: 12, effectiveSnrDb: 18 });

    const first = engine.evaluate({
      nowMs: 10_000,
      dsp,
      baseline,
      yamnet,
      customFingerprint: null,
    });
    expect(first.alert?.triggerId).toBe('knock');

    // 2 seconds later -> suppressed by 4s cooldown
    const duringCooldown = engine.evaluate({
      nowMs: 12_000,
      dsp,
      baseline,
      yamnet,
      customFingerprint: null,
    });
    expect(duringCooldown.alert).toBeNull();

    // 4.1 seconds later -> fires again
    const afterCooldown = engine.evaluate({
      nowMs: 14_100,
      dsp,
      baseline,
      yamnet,
      customFingerprint: null,
    });
    expect(afterCooldown.alert?.triggerId).toBe('knock');
  });

  it('blocks feedback loops during the 1.5-second self-mute gate', () => {
    const engine = new HybridFusionEngine();
    engine.activateSelfMute(20_000);

    const muted = engine.evaluate({
      nowMs: 20_500,
      dsp: makeDsp({ tonalityDb: 16, effectiveSnrDb: 22 }),
      baseline,
      yamnet: makeYamnet({ Doorbell: 0.9 }),
      customFingerprint: null,
    });
    expect(muted.selfMuted).toBe(true);
    expect(muted.alert).toBeNull();

    const afterMute = engine.evaluate({
      nowMs: 20_000 + SELF_MUTE_DURATION_MS + 50,
      dsp: makeDsp({ tonalityDb: 16, effectiveSnrDb: 22 }),
      baseline,
      yamnet: makeYamnet({ Doorbell: 0.9 }),
      customFingerprint: null,
    });
    expect(afterMute.selfMuted).toBe(false);
    expect(afterMute.alert?.triggerId).toBe('doorbell');
  });

  it('raises trigger threshold by +0.08 on 1-tap False Alarm feedback', () => {
    const engine = new HybridFusionEngine();
    const dsp = makeDsp({ crestFactorDb: 12, effectiveSnrDb: 18 });
    const borderlineKnock = makeYamnet({ Knock: 0.46 });

    // Initially passes (0.46 >= 0.42)
    expect(
      engine.evaluate({
        nowMs: 10_000,
        dsp,
        baseline,
        yamnet: borderlineKnock,
        customFingerprint: null,
      }).alert?.triggerId,
    ).toBe('knock');

    // User clicks "False alarm?" -> threshold jumps 0.42 -> 0.50
    const nextOffset = engine.recordFalseAlarm('knock');
    expect(nextOffset).toBe(FALSE_ALARM_BUMP);

    // After cooldown expires, the same 0.46 score is now blocked
    const afterTuning = engine.evaluate({
      nowMs: 16_000,
      dsp,
      baseline,
      yamnet: borderlineKnock,
      customFingerprint: null,
    });
    expect(afterTuning.alert).toBeNull();
    expect(afterTuning.evaluations.knock.effectiveThreshold).toBeCloseTo(0.5, 2);
  });

  it('keeps Attention (Clap / Call) opt-in by default and fires once enabled', () => {
    const engine = new HybridFusionEngine();
    const clap = makeYamnet({ Clapping: 0.85 });
    const dsp = makeDsp({ crestFactorDb: 11, effectiveSnrDb: 18 });

    expect(
      engine.evaluate({ nowMs: 10_000, dsp, baseline, yamnet: clap, customFingerprint: null }).alert,
    ).toBeNull();

    engine.setTriggerEnabled('attention', true);
    expect(
      engine.evaluate({ nowMs: 10_500, dsp, baseline, yamnet: clap, customFingerprint: null }).alert
        ?.triggerId,
    ).toBe('attention');
  });

  it('matches custom 32-band fingerprint in hybrid fusion when cosine similarity >= 0.86 and SNR >= 10 dB', () => {
    const quietBase = createDefaultBaseline(-68);
    const teachPcm = generateCustomMugClink(2.0, 0.55, YAMNET_SAMPLE_RATE);
    const teachFrames = analyzeClipDspFrames(teachPcm, YAMNET_SAMPLE_RATE, quietBase, 1000);
    const fp = extractCustomFingerprint(teachFrames, quietBase, 'Mug Clink', 3000);

    const probeFrames = analyzeClipDspFrames(
      generateCustomMugClink(1.6, 0.5, YAMNET_SAMPLE_RATE),
      YAMNET_SAMPLE_RATE,
      quietBase,
      5000,
    );
    const strongestProbe = probeFrames.reduce((a, b) =>
      b.effectiveSnrDb > a.effectiveSnrDb ? b : a,
    );

    const engine = new HybridFusionEngine();
    const res = engine.evaluate({
      nowMs: 6000,
      dsp: strongestProbe,
      baseline: quietBase,
      yamnet: makeYamnet({ Doorbell: 0.65, Ringtone: 0.55 }, 6000),
      customFingerprint: fp,
    });

    expect(res.customSimilarity).toBeGreaterThanOrEqual(0.86);
    expect(res.alert?.triggerId).toBe('custom');
    expect(res.alert?.label).toBe('Mug Clink');
  });

  it('disambiguates AudioSet parent "Alarm" so Telephone/Doorbell rings report doorbell while real smoke/beeps stay alarm', () => {
    const dsp = makeDsp({ tonalityDb: 18, effectiveSnrDb: 24 });

    // Real YAMNet phone/doorbell output co-activates parent "Alarm"
    const engine1 = new HybridFusionEngine();
    const ringRes = engine1.evaluate({
      nowMs: 10_000,
      dsp,
      baseline,
      yamnet: makeYamnet({ Telephone: 0.96, Ringtone: 0.91, Alarm: 0.94 }, 10_000),
      customFingerprint: null,
    });
    expect(ringRes.alert?.triggerId).toBe('doorbell');

    // Real smoke alarm / beep retains top safety priority even if Bell also scores
    const engine2 = new HybridFusionEngine();
    const smokeRes = engine2.evaluate({
      nowMs: 10_000,
      dsp,
      baseline,
      yamnet: makeYamnet(
        { 'Smoke detector, smoke alarm': 0.72, Alarm: 0.88, Bell: 0.48 },
        10_000,
      ),
      customFingerprint: null,
    });
    expect(smokeRes.alert?.triggerId).toBe('alarm');
  });

  it('never cascades into a false Alarm on subsequent frames of a sustained Telephone/Doorbell ring or when Doorbell is disabled', () => {
    const dsp = makeDsp({ tonalityDb: 18, effectiveSnrDb: 26 });
    const ringScores = { Telephone: 0.98, Ringtone: 0.94, Alarm: 0.96 };

    const engine = new HybridFusionEngine();
    const hop1 = engine.evaluate({
      nowMs: 10_000,
      dsp,
      baseline,
      yamnet: makeYamnet(ringScores, 10_000),
      customFingerprint: null,
    });
    expect(hop1.alert?.triggerId).toBe('doorbell');

    // Hop 2 & Hop 3 (300ms and 600ms later while phone is still ringing and doorbell is on cooldown):
    // generic parent "Alarm" must NOT fire a false Alarm & Beep alert.
    const hop2 = engine.evaluate({
      nowMs: 10_300,
      dsp,
      baseline,
      yamnet: makeYamnet(ringScores, 10_300),
      customFingerprint: null,
    });
    const hop3 = engine.evaluate({
      nowMs: 10_600,
      dsp,
      baseline,
      yamnet: makeYamnet(ringScores, 10_600),
      customFingerprint: null,
    });
    expect(hop2.alert).toBeNull();
    expect(hop3.alert).toBeNull();

    // Even when Doorbell trigger is explicitly disabled, generic parent Alarm on a Telephone ring must not leak
    const engineDisabled = new HybridFusionEngine({
      enabledTriggers: { knock: true, doorbell: false, alarm: true, attention: false, custom: true },
    });
    const disabledHop = engineDisabled.evaluate({
      nowMs: 10_000,
      dsp,
      baseline,
      yamnet: makeYamnet(ringScores, 10_000),
      customFingerprint: null,
    });
    expect(disabledHop.alert).toBeNull();
  });

  it('prevents decaying Custom Sound tails from cascading into Doorbell while still allowing real Smoke Alarms to break through', () => {
    const quietBase = createDefaultBaseline(-68);
    const teachPcm = generateCustomMugClink(2.0, 0.55, YAMNET_SAMPLE_RATE);
    const fp = extractCustomFingerprint(
      analyzeClipDspFrames(teachPcm, YAMNET_SAMPLE_RATE, quietBase, 1000),
      quietBase,
      'Mug Clink',
      3000,
    );
    const dsp = makeDsp({ tonalityDb: 18, effectiveSnrDb: 25 });
    const engine = new HybridFusionEngine();

    // Hop 1: Custom sound wins (priority 90)
    const hop1 = engine.evaluate({
      nowMs: 10_000,
      dsp,
      baseline: quietBase,
      yamnet: makeYamnet({ Ringtone: 0.67, Telephone: 0.59, Alarm: 0.41 }, 10_000),
      customFingerprint: fp,
      customSimilarityOverride: 0.96,
    });
    expect(hop1.alert?.triggerId).toBe('custom');

    // Hop 2 (300ms later): custom is on cooldown; decaying tail must NOT trigger false doorbell
    const hop2 = engine.evaluate({
      nowMs: 10_300,
      dsp,
      baseline: quietBase,
      yamnet: makeYamnet({ Ringtone: 0.67, Telephone: 0.59, Alarm: 0.41 }, 10_300),
      customFingerprint: fp,
      customSimilarityOverride: 0.92,
    });
    expect(hop2.alert).toBeNull();

    // Hop 3 (600ms later): real safety Smoke Detector alarm MUST break through refractory immediately
    const hop3 = engine.evaluate({
      nowMs: 10_600,
      dsp,
      baseline: quietBase,
      yamnet: makeYamnet({ 'Smoke detector, smoke alarm': 0.78, Alarm: 0.85 }, 10_600),
      customFingerprint: fp,
      customSimilarityOverride: 0.1,
    });
    expect(hop3.alert?.triggerId).toBe('alarm');
  });

  it('refuses too_noisy custom fingerprints with clear guidance', () => {
    const engine = new HybridFusionEngine();
    const noisyFp = {
      id: 'custom-noisy',
      label: 'Bad Sample',
      createdAtMs: 1000,
      vector: new Array(DSP_BAND_COUNT).fill(1 / Math.sqrt(DSP_BAND_COUNT)),
      peakSnrDb: 10,
      activeFrameCount: 12,
      quality: 'too_noisy' as const,
      qualityMessage: 'Background noise too broad',
    };
    const res = engine.evaluate({
      nowMs: 10_000,
      dsp: makeDsp({ effectiveSnrDb: 20 }),
      baseline,
      yamnet: makeYamnet({ Silence: 0.8 }),
      customFingerprint: noisyFp,
    });
    expect(res.alert).toBeNull();
    expect(res.evaluations.custom.reason).toContain('too noisy');
  });

  it('produces 0 knock alerts on keyboard typing and mouse clicks while passing wooden door knocks', () => {
    const quietBase = createDefaultBaseline(-68);
    const engine = new HybridFusionEngine();

    for (const clip of [
      generateKeyboardTyping(1.6, 0.55, 48000),
      generateMouseClicks(1.2, 0.55, 48000),
    ]) {
      engine.resetState();
      const frames = analyzeClipDspFrames(clip, 48000, quietBase, 10_000);
      let dspPulse = false;
      for (const f of frames) {
        if (engine.recordDspImpulse(f)) dspPulse = true;
      }
      expect(dspPulse).toBe(false);

      const peakFrame = frames.reduce((a, b) => (b.effectiveSnrDb > a.effectiveSnrDb ? b : a));
      const res = engine.evaluate({
        nowMs: 11_000,
        dsp: peakFrame,
        baseline: quietBase,
        yamnet: makeYamnet({ Tap: 0.78, Wood: 0.52 }, 11_000),
        customFingerprint: null,
        dspDoublePulseDetected: dspPulse,
      });
      expect(res.alert).toBeNull();
      expect(res.evaluations.knock.passed).toBe(false);
    }

    // Real wooden door knock passes both DSP double-pulse and low-mid YAMNet knock
    engine.resetState();
    const knockFrames = analyzeClipDspFrames(generateDoorKnock(1.6, 0.82, 48000), 48000, quietBase, 20_000);
    let knockPulse = false;
    for (const f of knockFrames) {
      if (engine.recordDspImpulse(f)) knockPulse = true;
    }
    expect(knockPulse).toBe(true);
    const peakKnock = knockFrames.reduce((a, b) => (b.effectiveSnrDb > a.effectiveSnrDb ? b : a));
    const knockRes = engine.evaluate({
      nowMs: 21_000,
      dsp: peakKnock,
      baseline: quietBase,
      yamnet: makeYamnet({ Silence: 0.6 }, 21_000),
      customFingerprint: null,
      dspDoublePulseDetected: knockPulse,
    });
    expect(knockRes.alert?.triggerId).toBe('knock');
  });

  it('rejects generic Tap/Wood YAMNet classifications without low-mid dominance >= 4 dB', () => {
    const engine = new HybridFusionEngine();
    const clickDsp = makeDsp({ crestFactorDb: 14, lowMidDominanceDb: 2.5, effectiveSnrDb: 24 });

    const tapRes = engine.evaluate({
      nowMs: 10_000,
      dsp: clickDsp,
      baseline,
      yamnet: makeYamnet({ Tap: 0.85, Wood: 0.65 }),
      customFingerprint: null,
    });
    expect(tapRes.alert).toBeNull();

    const woodKnockDsp = makeDsp({ crestFactorDb: 12, lowMidDominanceDb: 6.5, effectiveSnrDb: 24 });
    const passRes = engine.evaluate({
      nowMs: 10_500,
      dsp: woodKnockDsp,
      baseline,
      yamnet: makeYamnet({ Wood: 0.55 }, 10_500),
      customFingerprint: null,
    });
    expect(passRes.alert?.triggerId).toBe('knock');
  });

  it('supports reversible per-trigger sensitivityOffset (-0.20..+0.20), Undo, and never hard-kills knock detection', () => {
    const engine = new HybridFusionEngine();
    expect(MIN_THRESHOLD_OFFSET).toBe(-0.2);
    expect(MAX_THRESHOLD_OFFSET).toBe(0.2);

    expect(engine.setSensitivityOffset('knock', -0.35)).toBe(-0.2);
    expect(engine.setSensitivityOffset('knock', 0.35)).toBe(0.2);

    // At max +0.20 offset, real loud low-mid wooden knocks MUST STILL fire (no dead < 0.24 cutoff)
    const loudKnock = makeDsp({
      timestampMs: 10_000,
      crestFactorDb: 14,
      tonalityDb: 18,
      lowMidDominanceDb: 14,
      effectiveSnrDb: 26,
    });
    const maxOffsetDecision = engine.evaluate({
      nowMs: 10_000,
      dsp: loudKnock,
      baseline,
      yamnet: makeYamnet({ Silence: 0.7 }, 10_000),
      customFingerprint: null,
      dspDoublePulseDetected: true,
    });
    expect(maxOffsetDecision.alert?.triggerId).toBe('knock');

    // Reversible step tuning + undo
    engine.resetThresholdOffsets('knock');
    expect(engine.getConfig().thresholdOffsets.knock).toBe(0);
    expect(engine.recordFalseAlarm('knock', 0.04)).toBe(0.04);
    expect(engine.recordFalseAlarm('knock', 0.04)).toBe(0.08);
    expect(engine.undoFalseAlarm('knock', 0.04)).toBe(0.04);
    engine.resetThresholdOffsets();
    expect(engine.getConfig().thresholdOffsets.knock).toBe(0);
  });
});
