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
  createDefaultEnabledTriggers,
  EXTRA_YAMNET_LIBRARY,
  migrateLegacyOffsetMap,
  migrateLegacyTriggerMap,
} from '../soundCatalog';
import {
  generateChairThump,
  generateCustomMugClink,
  generateDeskBump,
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

  it('exposes 7 curated core triggers (4 on, 3 off) and 23 extra library sounds', () => {
    expect(BUILT_IN_TRIGGER_IDS).toEqual([
      'emergency_siren',
      'doorbell',
      'alarm_beep',
      'clap_snap',
      'phone_ring',
      'buzzer',
      'knock',
    ]);
    const defaults = createDefaultEnabledTriggers();
    expect(BUILT_IN_TRIGGER_IDS.filter((id) => defaults[id])).toEqual([
      'emergency_siren',
      'doorbell',
      'alarm_beep',
      'clap_snap',
    ]);
    expect(EXTRA_YAMNET_LIBRARY).toHaveLength(23);
    expect(CROSS_TRIGGER_REFRACTORY_MS).toBe(400);
  });

  it('NEVER fires Door Knock from blind DSP double-pulse when YAMNet hears no knock or thud', () => {
    const engine = new HybridFusionEngine({ enabledTriggers: { knock: true } });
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
      yamnet: makeYamnet({ Silence: 0.7, Wood: 0.8, Tap: 0.9, Door: 0.85 }, 10_300),
      dspDoublePulseDetected: true,
    });
    expect(second.alert).toBeNull();
    expect(second.evaluations.knock.passed).toBe(false);
  });

  it('NEVER alerts on desk bumps, chair thumps, speech plosives, keyboard typing, or mouse clicks with default sounds', () => {
    const quietBase = createDefaultBaseline(-68);
    const engine = new HybridFusionEngine();
    const knockOn = new HybridFusionEngine({ enabledTriggers: { knock: true } });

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

      knockOn.resetState();
      const withKnock = knockOn.evaluate({
        nowMs: 11_000,
        dsp: peakFrame,
        baseline: quietBase,
        yamnet: tc.yamnet,
        dspDoublePulseDetected: dspPulse,
      });
      expect(withKnock.alert, `Knock fired for ${tc.name}`).toBeNull();
    }
  });

  it('triggers Door Knock on a corroborated YAMNet knock, a sharp short loud thud, or a strong single hit, only when turned on', () => {
    const quietBase = createDefaultBaseline(-68);
    const moderateKnockDsp = makeDsp({
      timestampMs: 21_000,
      crestFactorDb: 8.5,
      lowMidDominanceDb: 6,
      rmsSnrDb: 16,
      effectiveSnrDb: 18,
      tonalityDb: 8,
    });
    const sharpLoudKnockDsp = makeDsp({
      timestampMs: 22_000,
      crestFactorDb: 10.5,
      lowMidDominanceDb: 7,
      rmsSnrDb: 22,
      effectiveSnrDb: 24,
      tonalityDb: 10,
    });

    const offByDefault = new HybridFusionEngine();
    expect(
      offByDefault.evaluate({
        nowMs: 21_000,
        dsp: sharpLoudKnockDsp,
        baseline: quietBase,
        yamnet: makeYamnet({ Knock: 0.9 }, 21_000),
        dspDoublePulseDetected: true,
      }).alert,
    ).toBeNull();

    const engine = new HybridFusionEngine({ enabledTriggers: { knock: true } });

    const uncorroborated = engine.evaluate({
      nowMs: 21_000,
      dsp: moderateKnockDsp,
      baseline: quietBase,
      yamnet: makeYamnet({ Knock: 0.42 }, 21_000),
      dspDoublePulseDetected: false,
    });
    expect(uncorroborated.alert).toBeNull();

    const corroborated = engine.evaluate({
      nowMs: 21_200,
      dsp: moderateKnockDsp,
      baseline: quietBase,
      yamnet: makeYamnet({ Knock: 0.42 }, 21_200),
      dspDoublePulseDetected: true,
    });
    expect(corroborated.alert?.triggerId).toBe('knock');
    expect(corroborated.alert?.categoryId).toBe('doors');

    // Sudden short loud single thud fires in a quiet room via sharpSingleHit
    const sharpEngine = new HybridFusionEngine({ enabledTriggers: { knock: true } });
    const sharpSingle = sharpEngine.evaluate({
      nowMs: 22_000,
      dsp: sharpLoudKnockDsp,
      baseline: quietBase,
      yamnet: makeYamnet({ 'Thump, thud': 0.46 }, 22_000),
      dspDoublePulseDetected: false,
    });
    expect(sharpSingle.alert?.triggerId).toBe('knock');
    expect(sharpSingle.evaluations.knock.reason).toContain('sharp impulse');

    // Sharp single shortcut is disabled when background suppression is active
    const suppressedSharp = new HybridFusionEngine({ enabledTriggers: { knock: true } }).evaluate({
      nowMs: 22_500,
      dsp: sharpLoudKnockDsp,
      baseline: quietBase,
      yamnet: makeYamnet({ 'Thump, thud': 0.46, Music: 0.36 }, 22_500),
      dspDoublePulseDetected: false,
    });
    expect(suppressedSharp.alert).toBeNull();

    const engine2 = new HybridFusionEngine({ enabledTriggers: { knock: true } });
    const strongSingle = engine2.evaluate({
      nowMs: 25_000,
      dsp: moderateKnockDsp,
      baseline: quietBase,
      yamnet: makeYamnet({ 'Thump, thud': 0.54 }, 25_000),
      dspDoublePulseDetected: false,
    });
    expect(strongSingle.alert?.triggerId).toBe('knock');

    // Fast double-knock (90 ms apart) corroborates, while 40 ms decay does not self-corroborate
    const impulseEngine = new HybridFusionEngine({ enabledTriggers: { knock: true } });
    expect(impulseEngine.recordDspImpulse({ ...sharpLoudKnockDsp, timestampMs: 1000 })).toBe(false);
    expect(impulseEngine.recordDspImpulse({ ...sharpLoudKnockDsp, timestampMs: 1040 })).toBe(false);
    expect(impulseEngine.recordDspImpulse({ ...sharpLoudKnockDsp, timestampMs: 1090 })).toBe(true);

    const engine3 = new HybridFusionEngine({ enabledTriggers: { knock: true } });
    const weakTransient = engine3.evaluate({
      nowMs: 30_000,
      dsp: { ...sharpLoudKnockDsp, crestFactorDb: 7 },
      baseline: quietBase,
      yamnet: makeYamnet({ Knock: 0.9 }, 30_000),
      dspDoublePulseDetected: true,
    });
    expect(weakTransient.alert).toBeNull();
    expect(weakTransient.evaluations.knock.reason).toContain('non-impulsive');

    const quietKnock = engine3.evaluate({
      nowMs: 30_500,
      dsp: { ...sharpLoudKnockDsp, rmsSnrDb: 9 },
      baseline: quietBase,
      yamnet: makeYamnet({ Knock: 0.9 }, 30_500),
      dspDoublePulseDetected: true,
    });
    expect(quietKnock.alert).toBeNull();

    const highFreqTransient = engine3.evaluate({
      nowMs: 31_000,
      dsp: { ...sharpLoudKnockDsp, lowMidDominanceDb: 2 },
      baseline: quietBase,
      yamnet: makeYamnet({ Knock: 0.9 }, 31_000),
      dspDoublePulseDetected: true,
    });
    expect(highFreqTransient.alert).toBeNull();
  });

  it('requires 2 consecutive frames for moderate emergency / alarm_beep scores, or 1 strong frame', () => {
    const engine = new HybridFusionEngine();
    const dsp = makeDsp({ tonalityDb: 16, effectiveSnrDb: 20 });

    const f1 = engine.evaluate({
      nowMs: 10_000,
      dsp,
      baseline,
      yamnet: makeYamnet({ 'Beep, bleep': 0.52 }, 10_000),
    });
    expect(f1.alert).toBeNull();
    expect(f1.evaluations.alarm_beep.reason).toContain('1/2');

    const f2 = engine.evaluate({
      nowMs: 10_400,
      dsp,
      baseline,
      yamnet: makeYamnet({ 'Beep, bleep': 0.53 }, 10_400),
    });
    expect(f2.alert?.triggerId).toBe('alarm_beep');
    expect(f2.alert?.categoryId).toBe('alarms');

    // Emergency alarms fire immediately on frame 1 even for moderate or distant muffled scores
    const engine2 = new HybridFusionEngine();
    const immediateEmergency = engine2.evaluate({
      nowMs: 10_000,
      dsp: makeDsp({ tonalityDb: 5, effectiveSnrDb: 6 }),
      baseline,
      yamnet: makeYamnet({ 'Smoke detector, smoke alarm': 0.42 }, 10_000),
    });
    expect(immediateEmergency.alert?.triggerId).toBe('emergency_siren');
    expect(immediateEmergency.alert?.categoryId).toBe('emergency');

    // Echoed room ambience ('Inside, small room') does not suppress real alerts
    const echoedRoom = new HybridFusionEngine().evaluate({
      nowMs: 10_000,
      dsp: makeDsp({ tonalityDb: 6, effectiveSnrDb: 9 }),
      baseline,
      yamnet: makeYamnet({ 'Inside, small room': 0.8, 'Smoke detector, smoke alarm': 0.42 }, 10_000),
    });
    expect(echoedRoom.suppression.active).toBe(false);
    expect(echoedRoom.alert?.triggerId).toBe('emergency_siren');
  });

  it('folds smoke alarms and every siren into one emergency trigger', () => {
    for (const label of ['Ambulance (siren)', 'Police car (siren)', 'Civil defense siren', 'Fire alarm']) {
      const engine = new HybridFusionEngine();
      const res = engine.evaluate({
        nowMs: 10_000,
        dsp: makeDsp({ tonalityDb: 16, effectiveSnrDb: 22 }),
        baseline,
        yamnet: makeYamnet({ [label]: 0.82 }, 10_000),
      });
      expect(res.alert?.triggerId, label).toBe('emergency_siren');
    }
  });

  it('scores the best matching label only, without adding a second label on top', () => {
    const engine = new HybridFusionEngine();
    const dsp = makeDsp({ tonalityDb: 16, effectiveSnrDb: 22 });
    const res = engine.evaluate({
      nowMs: 10_000,
      dsp,
      baseline,
      yamnet: makeYamnet({ Doorbell: 0.45, 'Ding-dong': 0.44 }),
    });
    expect(res.evaluations.doorbell.rawScore).toBeCloseTo(0.45);
    expect(res.alert).toBeNull();
  });

  it('rejects non-emergency sounds when speech, music, typing or TV wins, but never emergencies', () => {
    const dsp = makeDsp({ tonalityDb: 16, effectiveSnrDb: 22, crestFactorDb: 12 });

    const top1Speech = new HybridFusionEngine().evaluate({
      nowMs: 10_000,
      dsp,
      baseline,
      yamnet: makeYamnet({ Speech: 0.6, Doorbell: 0.55 }),
    });
    expect(top1Speech.alert).toBeNull();
    expect(top1Speech.evaluations.doorbell.reason).toContain('Speech');

    const musicOutscores = new HybridFusionEngine().evaluate({
      nowMs: 10_000,
      dsp,
      baseline,
      yamnet: makeYamnet({ Clapping: 0.9, Music: 0.38, 'Beep, bleep': 0.33 }),
    });
    expect(musicOutscores.evaluations.alarm_beep.reason).toContain('Music');

    const alarmWithTv = new HybridFusionEngine();
    const tvFrame = makeYamnet({ Television: 0.7, 'Smoke detector, smoke alarm': 0.8 });
    const emergency = alarmWithTv.evaluate({ nowMs: 10_000, dsp, baseline, yamnet: tvFrame });
    expect(emergency.alert?.triggerId).toBe('emergency_siren');
  });

  it('only fires Clap & Finger Snap on a sharp impulse loud enough above the room', () => {
    const yamnet = makeYamnet({ Clapping: 0.85 });
    const soft = new HybridFusionEngine().evaluate({
      nowMs: 10_000,
      dsp: makeDsp({ crestFactorDb: 6, effectiveSnrDb: 22 }),
      baseline,
      yamnet,
    });
    expect(soft.alert).toBeNull();
    expect(soft.evaluations.clap_snap.reason).toContain('non-impulsive');

    const sharp = new HybridFusionEngine().evaluate({
      nowMs: 10_000,
      dsp: makeDsp({ crestFactorDb: 12, rmsSnrDb: 16, effectiveSnrDb: 22 }),
      baseline,
      yamnet,
    });
    expect(sharp.alert?.triggerId).toBe('clap_snap');
    expect(sharp.alert?.categoryId).toBe('people');

    // Far-away or echoed finger snap with lower frame-averaged rmsSnrDb still fires immediately
    const farSnap = new HybridFusionEngine().evaluate({
      nowMs: 10_000,
      dsp: makeDsp({ crestFactorDb: 7.0, rmsSnrDb: 5, bandSnrDb: 9, effectiveSnrDb: 9 }),
      baseline,
      yamnet: makeYamnet({ 'Finger snapping': 0.4 }),
    });
    expect(farSnap.alert?.triggerId).toBe('clap_snap');
  });

  it('skips disabled triggers completely (0% false-alarm surface)', () => {
    const engine = new HybridFusionEngine();
    const dsp = makeDsp({ crestFactorDb: 12, effectiveSnrDb: 22, tonalityDb: 14 });

    const disabledRes = engine.evaluate({
      nowMs: 10_000,
      dsp,
      baseline,
      yamnet: makeYamnet({ 'Telephone bell ringing': 0.9, Buzzer: 0.9, Bark: 0.92 }),
    });
    expect(disabledRes.alert).toBeNull();
    expect(disabledRes.evaluations.phone_ring).toBeUndefined();
    expect(disabledRes.evaluations.buzzer).toBeUndefined();
    expect(disabledRes.evaluations.dog_bark).toBeUndefined();

    engine.setTriggerEnabled('phone_ring', true);
    const enabledRes = engine.evaluate({
      nowMs: 10_500,
      dsp,
      baseline,
      yamnet: makeYamnet({ 'Telephone bell ringing': 0.9 }),
    });
    expect(enabledRes.alert?.triggerId).toBe('phone_ring');
    expect(enabledRes.alert?.categoryId).toBe('doors');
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

    // Emergency alerts still break through immediately even when top-1 is ignored
    const alarmFrame = makeYamnet({ Television: 0.72, 'Smoke detector, smoke alarm': 0.92 });
    const emergency = engine.evaluate({ nowMs: 10_500, dsp, baseline, yamnet: alarmFrame });
    expect(emergency.alert?.triggerId).toBe('emergency_siren');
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
    expect(migratedTriggers.emergency_siren).toBe(true);
    expect(migratedTriggers.clap_snap).toBe(true);

    const migratedV2 = migrateLegacyTriggerMap({
      smoke_fire: false,
      siren: true,
      microwave: false,
      alarm_clock: false,
      door_slam: true,
      dog_bark: true,
    });
    expect(migratedV2.emergency_siren).toBe(true);
    expect(migratedV2.alarm_beep).toBe(false);
    expect(migratedV2.knock).toBe(true);
    expect(migratedV2.dog_bark).toBe(true);
    expect(migratedV2).not.toHaveProperty('smoke_fire');

    const migratedOffsets = migrateLegacyOffsetMap({ doorbell: 0.08 });
    expect(migratedOffsets.doorbell).toBe(0.08);
    expect(migratedOffsets.phone_ring).toBe(0.08);

    const emergencyDelivery = resolveDeliveryForAlert(
      DEFAULT_ALERT_DELIVERY,
      DEFAULT_DELIVERY_OVERRIDES,
      'emergency_siren',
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
