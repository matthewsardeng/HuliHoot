import { describe, expect, it } from 'vitest';
import {
  analyzePcmFrame,
  computeRoomBaseline,
  cosineSimilarity,
  createDefaultBaseline,
  DSP_BAND_COUNT,
  DSP_FFT_SIZE,
  DspWindowTracker,
  extractCustomFingerprint,
  highPassFilter,
  matchCustomFingerprint,
  updateAdaptiveBaseline,
} from '../dspEngine';
import { analyzeClipDspFrames } from '../selfTestRunner';
import {
  generateAlarmBeep,
  generateChairThump,
  generateCustomMugClink,
  generateDeskBump,
  generateDoorKnock,
  generateFanNoise,
  generateKeyboardTyping,
  generateMouseClicks,
  generateSilence,
  mixPcm,
} from '../syntheticFixtures';
import { conditionYamnetBuffer, resampleTo16k, YAMNET_SAMPLE_RATE } from '../yamnetRunner';

describe('dspEngine', () => {
  it('subtracts steady fan/AC hum cleanly after 3-second per-band room calibration', () => {
    const initial = createDefaultBaseline(-70);
    const fanCal = generateFanNoise(3.0, 0.08, YAMNET_SAMPLE_RATE);
    const calFrames = analyzeClipDspFrames(fanCal, YAMNET_SAMPLE_RATE, initial, 0);
    const calibrated = computeRoomBaseline(calFrames, 3000, 3000);

    // Subsequent identical steady fan noise should stay well below the +8 dB trigger SNR gate
    const fanTest = generateFanNoise(1.2, 0.08, YAMNET_SAMPLE_RATE);
    const testFrames = analyzeClipDspFrames(fanTest, YAMNET_SAMPLE_RATE, calibrated, 4000);
    const maxSnr = Math.max(...testFrames.map((f) => f.effectiveSnrDb));

    expect(calibrated.frameCount).toBeGreaterThan(20);
    expect(calibrated.bandFloorDb.length).toBe(DSP_BAND_COUNT);
    expect(maxSnr).toBeLessThan(5);
  });

  it('detects narrowband high-SNR appliance alarm beep on top of calibrated fan noise', () => {
    const initial = createDefaultBaseline(-70);
    const fanCal = generateFanNoise(2.5, 0.06, YAMNET_SAMPLE_RATE);
    const calibrated = computeRoomBaseline(
      analyzeClipDspFrames(fanCal, YAMNET_SAMPLE_RATE, initial, 0),
      2500,
    );

    const mixed = mixPcm(
      generateFanNoise(1.5, 0.06, YAMNET_SAMPLE_RATE),
      generateAlarmBeep(1.5, 0.45, YAMNET_SAMPLE_RATE),
    );
    const frames = analyzeClipDspFrames(mixed, YAMNET_SAMPLE_RATE, calibrated, 3000);
    const peakBandSnr = Math.max(...frames.map((f) => f.bandSnrDb));
    const peakTonality = Math.max(...frames.map((f) => f.tonalityDb));

    expect(peakBandSnr).toBeGreaterThan(15);
    expect(peakTonality).toBeGreaterThan(12);
  });

  it('measures high crest factor for sharp door knocks vs low crest factor for steady fan', () => {
    const base = createDefaultBaseline(-68);
    const knockFrames = analyzeClipDspFrames(
      generateDoorKnock(1.4, 0.8, YAMNET_SAMPLE_RATE),
      YAMNET_SAMPLE_RATE,
      base,
      1000,
    );
    const fanFrames = analyzeClipDspFrames(
      generateFanNoise(1.4, 0.08, YAMNET_SAMPLE_RATE),
      YAMNET_SAMPLE_RATE,
      base,
      1000,
    );

    const maxKnockCrest = Math.max(...knockFrames.map((f) => f.crestFactorDb));
    const avgFanCrest =
      fanFrames.reduce((acc, f) => acc + f.crestFactorDb, 0) / fanFrames.length;

    expect(maxKnockCrest).toBeGreaterThan(10);
    expect(maxKnockCrest).toBeGreaterThan(avgFanCrest + 2);
  });

  it('flags clipping/saturation when audio hits full scale (>= 0.98)', () => {
    const base = createDefaultBaseline(-65);
    const clipped = new Float32Array(DSP_FFT_SIZE);
    for (let i = 0; i < clipped.length; i++) {
      clipped[i] = Math.sin((2 * Math.PI * 440 * i) / YAMNET_SAMPLE_RATE) * 0.995;
    }
    const clean = new Float32Array(DSP_FFT_SIZE);
    for (let i = 0; i < clean.length; i++) {
      clean[i] = Math.sin((2 * Math.PI * 440 * i) / YAMNET_SAMPLE_RATE) * 0.4;
    }

    expect(analyzePcmFrame(clipped, YAMNET_SAMPLE_RATE, base, 1000).isClipping).toBe(true);
    expect(analyzePcmFrame(clean, YAMNET_SAMPLE_RATE, base, 1000).isClipping).toBe(false);
  });

  it('adapts baseline gently on quiet drift but ignores high-SNR transient spikes', () => {
    const base = createDefaultBaseline(-60);
    const knockFrames = analyzeClipDspFrames(
      generateDoorKnock(1.0, 0.85, YAMNET_SAMPLE_RATE),
      YAMNET_SAMPLE_RATE,
      base,
      1000,
    );
    const loudestKnock = knockFrames.reduce((a, b) =>
      b.effectiveSnrDb > a.effectiveSnrDb ? b : a,
    );

    const afterKnock = updateAdaptiveBaseline(base, loudestKnock, 0.1);
    expect(afterKnock.floorRmsDb).toBe(base.floorRmsDb);

    // Quiet ambient frame should move baseline slightly downward
    const quietFrame = analyzePcmFrame(
      generateSilence(0.1, YAMNET_SAMPLE_RATE),
      YAMNET_SAMPLE_RATE,
      base,
      2000,
    );
    const afterQuiet = updateAdaptiveBaseline(base, quietFrame, 0.1);
    expect(afterQuiet.floorRmsDb).toBeLessThan(base.floorRmsDb);
  });

  it('extracts a 2-second 32-band custom fingerprint that matches target and rejects unrelated noise', () => {
    const base = createDefaultBaseline(-68);
    const teachPcm = generateCustomMugClink(2.0, 0.55, YAMNET_SAMPLE_RATE);
    const teachFrames = analyzeClipDspFrames(teachPcm, YAMNET_SAMPLE_RATE, base, 1000);
    const fp = extractCustomFingerprint(teachFrames, base, 'My Mug', 3000);

    expect(fp.quality).toBe('good');
    expect(fp.vector.length).toBe(DSP_BAND_COUNT);
    expect(cosineSimilarity(fp.vector, fp.vector)).toBeCloseTo(1, 5);

    // Match against another mug clink capture
    const probeFrames = analyzeClipDspFrames(
      generateCustomMugClink(1.6, 0.45, YAMNET_SAMPLE_RATE),
      YAMNET_SAMPLE_RATE,
      base,
      5000,
    );
    const bestTargetSim = Math.max(...probeFrames.map((f) => matchCustomFingerprint(f, base, fp)));
    expect(bestTargetSim).toBeGreaterThanOrEqual(0.86);

    // Reject unrelated low-frequency fan noise
    const fanFrames = analyzeClipDspFrames(
      generateFanNoise(1.6, 0.12, YAMNET_SAMPLE_RATE),
      YAMNET_SAMPLE_RATE,
      base,
      7000,
    );
    const bestFanSim = Math.max(...fanFrames.map((f) => matchCustomFingerprint(f, base, fp)));
    expect(bestFanSim).toBeLessThan(0.7);
  });

  it('reports honest quality feedback when custom recording is too quiet or too short', () => {
    const base = createDefaultBaseline(-60);
    const silenceFrames = analyzeClipDspFrames(
      generateSilence(1.5, YAMNET_SAMPLE_RATE),
      YAMNET_SAMPLE_RATE,
      base,
      1000,
    );
    const quietFp = extractCustomFingerprint(silenceFrames, base, 'Quiet', 2500);
    expect(quietFp.quality).toBe('too_quiet');

    const shortFp = extractCustomFingerprint(silenceFrames.slice(0, 2), base, 'Short', 2600);
    expect(shortFp.quality).toBe('too_short');
  });

  it('resamples 48 kHz and 44.1 kHz mono audio cleanly down to 16 kHz', () => {
    const buf48 = new Float32Array(48000);
    for (let i = 0; i < buf48.length; i++) {
      buf48[i] = Math.sin((2 * Math.PI * 1000 * i) / 48000);
    }
    const resampled48 = resampleTo16k(buf48, 48000);
    expect(resampled48.length).toBe(16000);
    expect(Number.isNaN(resampled48[100])).toBe(false);

    const buf441 = new Float32Array(44100);
    for (let i = 0; i < buf441.length; i++) {
      buf441[i] = Math.sin((2 * Math.PI * 1000 * i) / 44100);
    }
    const resampled441 = resampleTo16k(buf441, 44100);
    expect(Math.abs(resampled441.length - 16000)).toBeLessThanOrEqual(2);
  });

  it('DspWindowTracker preserves transient knock & short custom sound metrics across a 300ms hop and ages them out after 975ms', () => {
    const base = createDefaultBaseline(-68);
    const tracker = new DspWindowTracker(975);

    // 48 kHz brief knock at t=1000ms followed by silence at t=1300ms (when YAMNet hop fires)
    const knockChunk = generateDoorKnock(0.3, 0.85, 48000).subarray(
      Math.floor(0.15 * 48000),
      Math.floor(0.15 * 48000) + DSP_FFT_SIZE,
    );
    const silentChunk = generateSilence(0.03, 48000).subarray(0, DSP_FFT_SIZE);

    const knockFrame = analyzePcmFrame(knockChunk, 48000, base, 1000);
    const silentFrame = analyzePcmFrame(silentChunk, 48000, base, 1300);
    expect(silentFrame.effectiveSnrDb).toBeLessThan(3);

    tracker.push(knockFrame, 0.94);
    tracker.push(silentFrame, 0.12);

    const aligned = tracker.summarize(1300, silentFrame);
    expect(aligned.dsp.effectiveSnrDb).toBeGreaterThan(15);
    expect(aligned.dsp.crestFactorDb).toBeGreaterThan(8);
    expect(aligned.bestCustomSimilarity).toBeCloseTo(0.94, 4);

    // Once >975ms elapse, the old knock expires and window returns to quiet room
    const laterSilent = analyzePcmFrame(silentChunk, 48000, base, 2100);
    tracker.push(laterSilent, 0.1);
    const aged = tracker.summarize(2100, laterSilent);
    expect(aged.dsp.effectiveSnrDb).toBeLessThan(3);
    expect(aged.bestCustomSimilarity).toBe(0);
  });

  it('rejects too_noisy custom fingerprints instead of matching broadband room noise', () => {
    const base = createDefaultBaseline(-68);
    const fp = {
      id: 'custom-noisy',
      label: 'Noisy',
      createdAtMs: 1000,
      vector: new Array(DSP_BAND_COUNT).fill(1 / Math.sqrt(DSP_BAND_COUNT)),
      peakSnrDb: 11,
      activeFrameCount: 20,
      quality: 'too_noisy' as const,
      qualityMessage: 'Background noise too broad',
    };
    const frame = analyzePcmFrame(generateFanNoise(0.1, 0.1, YAMNET_SAMPLE_RATE), YAMNET_SAMPLE_RATE, base, 2000);
    expect(matchCustomFingerprint(frame, base, fp)).toBe(0);
  });

  it('does not triple-count duplicate low-frequency single-bin bands at 48 kHz in bandSnrDb', () => {
    const sr = 48000;
    const base = createDefaultBaseline(-60);
    // Pure 93.75 Hz tone hits exactly FFT bin 2 (which bands 0, 1, 2 all share at 48 kHz / 1024 FFT)
    const tone94 = new Float32Array(DSP_FFT_SIZE);
    for (let i = 0; i < tone94.length; i++) {
      tone94[i] = 0.25 * Math.sin((2 * Math.PI * 93.75 * i) / sr);
    }
    const frame = analyzePcmFrame(tone94, sr, base, 1000);
    // Single bin excess is ~50 dB, while all other distinct bands are at -100 dB (< floor -70 dB).
    // If bands 0,1,2 were triple-counted, bandSnrDb would equal ~50 dB; deduplicated it must be ~1/3.
    const bin2Excess = frame.bandDb[0] - base.bandFloorDb[0];
    expect(frame.bandSnrDb).toBeLessThan(bin2Excess * 0.65);
  });

  it('scores positive lowMidDominanceDb (>= 4 dB) for wooden knocks and rejects typing/mouse clicks at 16 kHz and 48 kHz', () => {
    for (const sr of [YAMNET_SAMPLE_RATE, 48000]) {
      const base = createDefaultBaseline(-68);
      const knockFrames = analyzeClipDspFrames(generateDoorKnock(1.4, 0.8, sr), sr, base, 1000);
      const loudestKnock = knockFrames.reduce((a, b) =>
        b.effectiveSnrDb > a.effectiveSnrDb ? b : a,
      );
      expect(loudestKnock.lowMidDominanceDb).toBeGreaterThanOrEqual(4);

      const typingFrames = analyzeClipDspFrames(
        generateKeyboardTyping(1.4, 0.55, sr),
        sr,
        base,
        2000,
      );
      const loudestTyping = typingFrames.reduce((a, b) =>
        b.effectiveSnrDb > a.effectiveSnrDb ? b : a,
      );
      expect(loudestTyping.lowMidDominanceDb).toBeLessThan(0);

      const clickFrames = analyzeClipDspFrames(generateMouseClicks(1.2, 0.5, sr), sr, base, 3000);
      const loudestClick = clickFrames.reduce((a, b) =>
        b.effectiveSnrDb > a.effectiveSnrDb ? b : a,
      );
      expect(loudestClick.lowMidDominanceDb).toBeLessThan(0);

      // On top of calibrated steady fan hum, high-frequency typing still stays below 4 dB
      const fanCal = generateFanNoise(2.2, 0.06, sr);
      const fanBase = computeRoomBaseline(analyzeClipDspFrames(fanCal, sr, base, 0), 2200, 2200);
      const fanPlusClick = mixPcm(
        generateFanNoise(1.2, 0.06, sr),
        generateMouseClicks(1.2, 0.45, sr),
      );
      const fanClickFrames = analyzeClipDspFrames(fanPlusClick, sr, fanBase, 4000);
      const peakFanClick = fanClickFrames.reduce((a, b) =>
        b.effectiveSnrDb > a.effectiveSnrDb ? b : a,
      );
      expect(peakFanClick.lowMidDominanceDb).toBeLessThan(4);
    }
  });

  it('DspWindowTracker carries peak SNR frame lowMidDominanceDb without cross-frame leakage', () => {
    const base = createDefaultBaseline(-68);
    const tracker = new DspWindowTracker(975);
    const clickFrames = analyzeClipDspFrames(generateMouseClicks(1.0, 0.6, 48000), 48000, base, 1000);
    const loudestClick = clickFrames.reduce((a, b) =>
      b.effectiveSnrDb > a.effectiveSnrDb ? b : a,
    );
    const quietFrame = analyzePcmFrame(generateSilence(0.03, 48000).subarray(0, DSP_FFT_SIZE), 48000, base, 1200);

    tracker.push(loudestClick, 0);
    tracker.push(quietFrame, 0);

    const summary = tracker.summarize(1250, quietFrame);
    expect(summary.dsp.lowMidDominanceDb).toBeLessThan(0);
  });

  it('highPassFilter strips sub-100 Hz desk bumps and chair thumps without mutating input or killing 1 kHz tones', () => {
    const sr = YAMNET_SAMPLE_RATE;
    const raw50 = new Float32Array(DSP_FFT_SIZE);
    const raw1000 = new Float32Array(DSP_FFT_SIZE);
    for (let i = 0; i < DSP_FFT_SIZE; i++) {
      raw50[i] = 0.6 * Math.sin((2 * Math.PI * 50 * i) / sr);
      raw1000[i] = 0.6 * Math.sin((2 * Math.PI * 1000 * i) / sr);
    }
    const raw50Copy = new Float32Array(raw50);
    const hp50 = highPassFilter(raw50, sr, 100);
    const hp1000 = highPassFilter(raw1000, sr, 100);

    // Input must never be mutated
    expect(raw50).toEqual(raw50Copy);

    const rms = (buf: Float32Array) => {
      let s = 0;
      for (let i = 64; i < buf.length; i++) s += buf[i] * buf[i];
      return Math.sqrt(s / (buf.length - 64));
    };

    // 50 Hz rumble attenuated by > 6 dB; 1000 Hz preserved within 0.5 dB
    const atten50Db = 20 * Math.log10(rms(hp50) / rms(raw50));
    const atten1000Db = 20 * Math.log10(rms(hp1000) / rms(raw1000));
    expect(atten50Db).toBeLessThan(-6);
    expect(atten1000Db).toBeGreaterThan(-0.5);

    // Desk bumps and chair thumps have substantially reduced energy after HPF
    const desk = generateDeskBump(1.2, 0.78, sr);
    const chair = generateChairThump(1.2, 0.72, sr);
    expect(rms(highPassFilter(desk, sr, 100))).toBeLessThan(rms(desk) * 0.6);
    expect(rms(highPassFilter(chair, sr, 100))).toBeLessThan(rms(chair) * 0.6);
  });

  it('updateAdaptiveBaseline never drops more than 2 dB below a user-calibrated baseline', () => {
    const initial = createDefaultBaseline(-70);
    const fanCal = generateFanNoise(2.0, 0.08, YAMNET_SAMPLE_RATE);
    const calibrated = computeRoomBaseline(
      analyzeClipDspFrames(fanCal, YAMNET_SAMPLE_RATE, initial, 0),
      2000,
      2000,
    );
    expect(calibrated.calibratedFloorRmsDb).toBe(calibrated.floorRmsDb);
    expect(calibrated.calibratedBandFloorDb).toBeDefined();

    // Feed 60 very quiet silence frames to try to pull the EMA down
    let current = calibrated;
    const quietFrame = analyzePcmFrame(
      generateSilence(0.1, YAMNET_SAMPLE_RATE),
      YAMNET_SAMPLE_RATE,
      calibrated,
      5000,
    );
    for (let i = 0; i < 60; i++) {
      current = updateAdaptiveBaseline(current, quietFrame, 0.25);
    }

    expect(current.floorRmsDb).toBeGreaterThanOrEqual((calibrated.calibratedFloorRmsDb ?? -100) - 2.001);
    for (let b = 0; b < DSP_BAND_COUNT; b++) {
      expect(current.bandFloorDb[b]).toBeGreaterThanOrEqual(
        (calibrated.calibratedBandFloorDb?.[b] ?? -100) - 2.001,
      );
    }
  });

  it('DspWindowTracker.summarize reads crestFactorDb, lowMidDominanceDb, rmsSnrDb, and bandSnrDb coherently from peakSnrEntry', () => {
    const tracker = new DspWindowTracker(975);
    const highCrestMinorFrame = {
      timestampMs: 1000,
      rmsDb: -54,
      peak: 0.2,
      isClipping: false,
      crestFactorDb: 18,
      tonalityDb: 5,
      lowMidDominanceDb: -6,
      bandDb: new Float32Array(DSP_BAND_COUNT).fill(-60),
      rmsSnrDb: 7,
      bandSnrDb: 8,
      effectiveSnrDb: 8,
      floorRmsDb: -68,
    };
    const loudDullFrame = {
      timestampMs: 1100,
      rmsDb: -32,
      peak: 0.15,
      isClipping: false,
      crestFactorDb: 4.5,
      tonalityDb: 6,
      lowMidDominanceDb: 7,
      bandDb: new Float32Array(DSP_BAND_COUNT).fill(-40),
      rmsSnrDb: 20,
      bandSnrDb: 22,
      effectiveSnrDb: 22,
      floorRmsDb: -68,
    };

    tracker.push(highCrestMinorFrame, 0);
    tracker.push(loudDullFrame, 0);

    const summary = tracker.summarize(1150, loudDullFrame);
    // Must take crestFactorDb coherently from loudDullFrame (4.5), NOT 18 from the unrelated frame!
    expect(summary.dsp.crestFactorDb).toBe(4.5);
    expect(summary.dsp.lowMidDominanceDb).toBe(7);
    expect(summary.dsp.rmsSnrDb).toBe(20);
    expect(summary.dsp.bandSnrDb).toBe(22);
    expect(tracker.getPeakEffectiveSnrDb(1150, 0)).toBe(22);
  });

  it('conditionYamnetBuffer boosts far-away above-floor signals without amplifying silence or steady fan noise', () => {
    const quietBuf = new Float32Array(1600).fill(0.02);
    const untouchedLowSnr = conditionYamnetBuffer(quietBuf, 4.0);
    expect(untouchedLowSnr.gain).toBe(1);
    expect(untouchedLowSnr.samples).toBe(quietBuf);

    const thermalFloor = new Float32Array(1600).fill(0.001);
    const untouchedFloor = conditionYamnetBuffer(thermalFloor, 20);
    expect(untouchedFloor.gain).toBe(1);

    const farSignal = new Float32Array(1600);
    for (let i = 0; i < farSignal.length; i++) {
      farSignal[i] = 0.03 * Math.sin((2 * Math.PI * 1000 * i) / YAMNET_SAMPLE_RATE);
    }
    const boosted = conditionYamnetBuffer(farSignal, 16);
    expect(boosted.gain).toBe(6);
    let maxAbs = 0;
    for (let i = 0; i < boosted.samples.length; i++) {
      maxAbs = Math.max(maxAbs, Math.abs(boosted.samples[i]));
    }
    expect(maxAbs).toBeCloseTo(0.18, 2);

    const closeSignal = new Float32Array(1600).fill(0.35);
    const untouchedLoud = conditionYamnetBuffer(closeSignal, 30);
    expect(untouchedLoud.gain).toBe(1);
    expect(untouchedLoud.samples).toBe(closeSignal);
  });
});
