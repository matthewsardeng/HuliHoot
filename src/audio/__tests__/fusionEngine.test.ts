import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ALERT_DELIVERY,
  DEFAULT_DELIVERY_OVERRIDES,
  resolveDeliveryForAlert,
} from '../../contracts/hootContract';
import {
  createDefaultBaseline,
  DSP_BAND_COUNT,
  extractCustomFingerprint,
} from '../dspEngine';
import {
  CROSS_TRIGGER_REFRACTORY_MS,
  FALSE_ALARM_BUMP,
  HybridFusionEngine,
  MAX_THRESHOLD_OFFSET,
  MIN_THRESHOLD_OFFSET,
  SELF_MUTE_DURATION_MS,
} from '../fusionEngine';
import { analyzeClipDspFrames } from '../selfTestRunner';
import {
  BUILT_IN_TRIGGER_IDS,
  EXTRA_YAMNET_LIBRARY,
  migrateLegacyOffsetMap,
  migrateLegacyTriggerMap,
} from '../soundCatalog';
import {
  generateChairThump,
  generateCustomMugClink,
  generateDeskBump,
  generateDoorKnock,
  generateKeyboardTyping,
  generateMouseClicks,
  generateSpeechPlosives,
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

describe('HybridFusionEngine (v2)', () => {
  const baseline = createDefaultBaseline(-60);

  it('exposes 23 verified built-in triggers and 14 curated extra library sounds', () => {
    expect(BUILT_IN_TRIGGER_IDS).toHaveLength(23);
    expect(EXTRA_YAMNET_LIBRARY).toHaveLength(14);
    expect(CROSS_TRIGGER_REFRACTORY_MS).toBe(400);
  });

  it('NEVER fires Door Knock from blind DSP double-pulse when YAMNet Knock is 0', () => {
    const engine = new HybridFusionEngine();
    const silentYamnet = makeYamnet({ Silence: 0.9 }, 10_000);

    const first = engine.evaluate({
      nowMs: 10_000,
      dsp: makeDsp({ timestampMs: 10_000, crestFactorDb: 12.5, tonalityDb: 7, effectiveSnrDb: 20 }),
      baseline,
      yamnet: silentYamnet,
      dspDoublePulseDetected: false,
    });
    expect(first.alert).toBeNull();

    const second = engine.evaluate({
      nowMs: 10_300,
      dsp: makeDsp({ timestampMs: 10_300, crestFactorDb: 12.2, tonalityDb: 6, effectiveSnrDb: 20 }),
      baseline,
      yamnet: makeYamnet({ Silence: 0.7, 'Thump, thud': 0.85, Wood: 0.8, Tap: 0.9, Slam: 0.75 }, 10_300),
      dspDoublePulseDetected: true,
    });
    expect(second.alert).toBeNull();
    expect(second.evaluations.knock.passed).toBe(false);
  });

  it('NEVER triggers Door Knock on desk bumps, chair thumps, speech plosives, keyboard typing, or mouse clicks', () => {
    const quietBase = createDefaultBaseline(-68);
    const engine = new HybridFusionEngine();

    const negativeCases = [
      {
        name: 'desk-bump',
        pcm: generateDeskBump(1.6, 0.78, 48000),
        yamnet: makeYamnet({ 'Thump, thud': 0.82, Wood: 0.55 }, 11_000),
      },
      {
        name: 'chair-thump',
        pcm: generateChairThump(1.6, 0.72, 48000),
        yamnet: makeYamnet({ 'Thump, thud': 0.76, Slam: 0.45 }, 11_000),
      },
      {
        name: 'speech-plosives',
        pcm: generateSpeechPlosives(1.8, 0.55, 48000),
        yamnet: makeYamnet({ Speech: 0.72, Knock: 0.52 }, 11_000),
      },
      {
        name: 'keyboard-typing',
        pcm: generateKeyboardTyping(1.6, 0.55, 48000),
        yamnet: makeYamnet({ Typing: 0.65, 'Computer keyboard': 0.58, Tap: 0.78, Knock: 0.5 }, 11_000),
      },
      {
        name: 'mouse-clicks',
        pcm: generateMouseClicks(1.2, 0.55, 48000),
        yamnet: makeYamnet({ Clicking: 0.62, Tap: 0.75, Wood: 0.52 }, 11_000),
      },
    ];

    for (const tc of negativeCases) {
      engine.resetState();
      const frames = analyzeClipDspFrames(tc.pcm, 48000, quietBase, 10_000);
      let dspPulse = false;
      for (const f of frames) {
        if (engine.recordDspImpulse(f)) dspPulse = true;
      }
      const peakFrame = frames.reduce((a, b) => (b.effectiveSnrDb > a.effectiveSnrDb ? b : a));
      const res = engine.evaluate({
        nowMs: 11_000,
        dsp: peakFrame,
        baseline: quietBase,
        yamnet: tc.yamnet,
        dspDoublePulseDetected: dspPulse,
      });
      expect(res.alert, `Unexpected alert for ${tc.name}`).toBeNull();
    }
  });

  it('triggers Door Knock on real YAMNet Knock + corroborated double-pulse OR strong YAMNet Knock', () => {
    const quietBase = createDefaultBaseline(-68);
    const engine = new HybridFusionEngine();

    const knockFrames = analyzeClipDspFrames(
      generateDoorKnock(1.6, 0.82, 48000),
      48000,
      quietBase,
      20_000,
    );
    let knockPulse = false;
    for (const f of knockFrames) {
      if (engine.recordDspImpulse(f)) knockPulse = true;
    }
    expect(knockPulse).toBe(true);
    const peakKnock = knockFrames.reduce((a, b) => (b.effectiveSnrDb > a.effectiveSnrDb ? b : a));

    // Moderate Knock (0.50 >= 0.48) WITHOUT double-pulse waits for corroboration
    const uncorroborated = engine.evaluate({
      nowMs: 21_000,
      dsp: peakKnock,
      baseline: quietBase,
      yamnet: makeYamnet({ Knock: 0.5 }, 21_000),
      dspDoublePulseDetected: false,
    });
    expect(uncorroborated.alert).toBeNull();

    // Moderate Knock (0.50 >= 0.48) WITH double-pulse fires knock
    const corroborated = engine.evaluate({
      nowMs: 21_200,
      dsp: peakKnock,
      baseline: quietBase,
      yamnet: makeYamnet({ Knock: 0.5 }, 21_200),
      dspDoublePulseDetected: true,
    });
    expect(corroborated.alert?.triggerId).toBe('knock');
    expect(corroborated.alert?.categoryId).toBe('doors');

    // Strong Knock (0.65 >= 0.48 + 0.14 = 0.62) fires even on single-hit without double-pulse
    const engine2 = new HybridFusionEngine();
    const strongSingle = engine2.evaluate({
      nowMs: 25_000,
      dsp: peakKnock,
      baseline: quietBase,
      yamnet: makeYamnet({ Knock: 0.65 }, 25_000),
      dspDoublePulseDetected: false,
    });
    expect(strongSingle.alert?.triggerId).toBe('knock');

    // Door boost (+0.22 * Door) ONLY applies when Knock >= 0.24
    const engine3 = new HybridFusionEngine();
    const doorOnly = engine3.evaluate({
      nowMs: 30_000,
      dsp: peakKnock,
      baseline: quietBase,
      yamnet: makeYamnet({ Door: 0.95, Knock: 0.1 }, 30_000),
      dspDoublePulseDetected: true,
    });
    expect(doorOnly.alert).toBeNull();

    const knockWithDoor = engine3.evaluate({
      nowMs: 30_500,
      dsp: peakKnock,
      baseline: quietBase,
      yamnet: makeYamnet({ Knock: 0.36, Door: 0.7 }, 30_500), // 0.36 + 0.22*0.7 = 0.514 >= 0.48
      dspDoublePulseDetected: true,
    });
    expect(knockWithDoor.alert?.triggerId).toBe('knock');
  });

  it('requires 2 consecutive frames for moderate smoke_fire / alarm_beep scores, or 1 strong frame', () => {
    const engine = new HybridFusionEngine();
    const dsp = makeDsp({ tonalityDb: 16, effectiveSnrDb: 20 });

    const f1 = engine.evaluate({
      nowMs: 10_000,
      dsp,
      baseline,
      yamnet: makeYamnet({ 'Beep, bleep': 0.42 }, 10_000),
    });
    expect(f1.alert).toBeNull();
    expect(f1.evaluations.alarm_beep.reason).toContain('1/2');

    const f2 = engine.evaluate({
      nowMs: 10_400,
      dsp,
      baseline,
      yamnet: makeYamnet({ 'Beep, bleep': 0.43 }, 10_400),
    });
    expect(f2.alert?.triggerId).toBe('alarm_beep');
    expect(f2.alert?.categoryId).toBe('alarms');

    // Single strong smoke detector fires immediately
    const engine2 = new HybridFusionEngine();
    const high = engine2.evaluate({
      nowMs: 10_000,
      dsp,
      baseline,
      yamnet: makeYamnet({ 'Smoke detector, smoke alarm': 0.72 }, 10_000),
    });
    expect(high.alert?.triggerId).toBe('smoke_fire');
    expect(high.alert?.categoryId).toBe('emergency');
  });

  it('yields general siren to specific ambulance/police/fire_truck when >= 0.25', () => {
    const engine = new HybridFusionEngine();
    const dsp = makeDsp({ tonalityDb: 16, effectiveSnrDb: 22 });
    const res = engine.evaluate({
      nowMs: 10_000,
      dsp,
      baseline,
      yamnet: makeYamnet({ 'Ambulance (siren)': 0.7, Siren: 0.85 }, 10_000),
    });
    expect(res.alert?.triggerId).toBe('ambulance');
    expect(res.evaluations.siren.reason).toContain('Yielded');
  });

  it('skips disabled triggers completely (0% false-alarm surface)', () => {
    const engine = new HybridFusionEngine();
    const dsp = makeDsp({ crestFactorDb: 12, effectiveSnrDb: 22, tonalityDb: 14 });

    // People and home_pets are disabled by default
    const disabledRes = engine.evaluate({
      nowMs: 10_000,
      dsp,
      baseline,
      yamnet: makeYamnet({ Clapping: 0.95, Bark: 0.92, Whistle: 0.9, 'Baby cry, infant cry': 0.9 }),
    });
    expect(disabledRes.alert).toBeNull();
    expect(disabledRes.evaluations.clap_snap).toBeUndefined();
    expect(disabledRes.evaluations.dog_bark).toBeUndefined();

    // Enabling clap_snap allows it to fire
    engine.setTriggerEnabled('clap_snap', true);
    const enabledRes = engine.evaluate({
      nowMs: 10_500,
      dsp,
      baseline,
      yamnet: makeYamnet({ Clapping: 0.85 }),
    });
    expect(enabledRes.alert?.triggerId).toBe('clap_snap');
    expect(enabledRes.alert?.categoryId).toBe('people');
  });

  it('supports ignoredYamnetClasses (+0.18 boost at >= 0.28; suppresses non-emergency when top-1 >= 0.40)', () => {
    const engine = new HybridFusionEngine({
      ignoredYamnetClasses: ['Television'],
    });
    const dsp = makeDsp({ tonalityDb: 16, effectiveSnrDb: 22 });

    // Top-1 ignored class >= 0.40 suppresses non-emergency Doorbell
    const suppressed = engine.evaluate({
      nowMs: 10_000,
      dsp,
      baseline,
      yamnet: makeYamnet({ Television: 0.72, Doorbell: 0.65 }),
    });
    expect(suppressed.alert).toBeNull();
    expect(suppressed.suppression.active).toBe(true);

    // Emergency smoke_fire STILL breaks through even when top-1 is ignored
    const emergency = engine.evaluate({
      nowMs: 10_500,
      dsp,
      baseline,
      yamnet: makeYamnet({ Television: 0.72, 'Smoke detector, smoke alarm': 0.92 }),
    });
    expect(emergency.alert?.triggerId).toBe('smoke_fire');
  });

  it('supports addedLibrarySounds from EXTRA_YAMNET_LIBRARY', () => {
    const engine = new HybridFusionEngine();
    const dsp = makeDsp({ tonalityDb: 14, effectiveSnrDb: 20 });

    // Not added yet -> 0 alerts
    const before = engine.evaluate({
      nowMs: 10_000,
      dsp,
      baseline,
      yamnet: makeYamnet({ 'Steam whistle': 0.85 }),
    });
    expect(before.alert).toBeNull();

    // Add and enable steam_whistle -> fires
    engine.setAddedLibrarySounds(['steam_whistle']);
    engine.setTriggerEnabled('steam_whistle', true);
    const after = engine.evaluate({
      nowMs: 10_500,
      dsp,
      baseline,
      yamnet: makeYamnet({ 'Steam whistle': 0.85 }),
    });
    expect(after.alert?.triggerId).toBe('steam_whistle');
    expect(after.alert?.categoryId).toBe('library');
  });

  it('supports multi-custom fingerprints emitting custom:<id> as well as legacy single customFingerprint', () => {
    const quietBase = createDefaultBaseline(-68);
    const teachPcm = generateCustomMugClink(2.0, 0.55, YAMNET_SAMPLE_RATE);
    const teachFrames = analyzeClipDspFrames(teachPcm, YAMNET_SAMPLE_RATE, quietBase, 1000);
    const fp = {
      ...extractCustomFingerprint(teachFrames, quietBase, 'Mug Clink', 3000),
      id: 'mug-1',
    };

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
      yamnet: makeYamnet({ Silence: 0.6 }, 6000),
      customFingerprints: [fp],
    });
    expect(res.customSimilarity).toBeGreaterThanOrEqual(0.86);
    expect(res.alert?.triggerId).toBe('custom:mug-1');
    expect(res.alert?.categoryId).toBe('custom');
    expect(res.alert?.label).toBe('Mug Clink');
  });

  it('enforces 3-second default cooldown, 1.5s self-mute, and reversible sensitivity offsets', () => {
    const engine = new HybridFusionEngine();
    const yamnet = makeYamnet({ Doorbell: 0.78 });
    const dsp = makeDsp({ tonalityDb: 16, effectiveSnrDb: 20 });

    expect(engine.evaluate({ nowMs: 10_000, dsp, baseline, yamnet }).alert?.triggerId).toBe(
      'doorbell',
    );
    expect(engine.evaluate({ nowMs: 12_000, dsp, baseline, yamnet }).alert).toBeNull();
    expect(engine.evaluate({ nowMs: 13_100, dsp, baseline, yamnet }).alert?.triggerId).toBe(
      'doorbell',
    );

    engine.activateSelfMute(20_000);
    expect(engine.evaluate({ nowMs: 20_500, dsp, baseline, yamnet }).selfMuted).toBe(true);
    expect(
      engine.evaluate({
        nowMs: 20_000 + SELF_MUTE_DURATION_MS + 50,
        dsp,
        baseline,
        yamnet,
      }).alert?.triggerId,
    ).toBe('doorbell');

    expect(MIN_THRESHOLD_OFFSET).toBe(-0.2);
    expect(MAX_THRESHOLD_OFFSET).toBe(0.2);
    expect(engine.recordFalseAlarm('doorbell')).toBe(FALSE_ALARM_BUMP);
    expect(engine.undoFalseAlarm('doorbell')).toBe(0);
  });

  it('migrates legacy v1 trigger/offset maps and layers delivery overrides correctly', () => {
    const migratedTriggers = migrateLegacyTriggerMap({
      knock: true,
      doorbell: false,
      alarm: true,
      attention: true,
      custom: true,
    });
    expect(migratedTriggers.knock).toBe(true);
    expect(migratedTriggers.doorbell).toBe(false);
    expect(migratedTriggers.phone_ring).toBe(false);
    expect(migratedTriggers.smoke_fire).toBe(true);
    expect(migratedTriggers.whistle).toBe(true);
    expect(migratedTriggers.clap_snap).toBe(true);

    const migratedOffsets = migrateLegacyOffsetMap({ doorbell: 0.08 });
    expect(migratedOffsets.doorbell).toBe(0.08);
    expect(migratedOffsets.phone_ring).toBe(0.08);

    const emergencyDelivery = resolveDeliveryForAlert(
      DEFAULT_ALERT_DELIVERY,
      DEFAULT_DELIVERY_OVERRIDES,
      'smoke_fire',
    );
    expect(emergencyDelivery.visualFlash).toBe('full_flash');
    expect(emergencyDelivery.autoDismissSec).toBe(0);

    const triggerOverridden = resolveDeliveryForAlert(
      DEFAULT_ALERT_DELIVERY,
      {
        categories: DEFAULT_DELIVERY_OVERRIDES.categories,
        triggers: { knock: { chimeEnabled: true, chimeStyle: 'bell' } },
      },
      'knock',
    );
    expect(triggerOverridden.chimeEnabled).toBe(true);
    expect(triggerOverridden.chimeStyle).toBe('bell');
  });
});
