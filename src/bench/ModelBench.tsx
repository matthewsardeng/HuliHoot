import {
  Activity,
  AlertTriangle,
  Bell,
  CheckCircle2,
  ClipboardCopy,
  Cpu,
  FileAudio,
  FlaskConical,
  Hand,
  Mic,
  MicOff,
  Play,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Volume2,
  WifiOff,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  analyzePcmFrame,
  computeRoomBaseline,
  createDefaultBaseline,
  DSP_BAND_COUNT,
  DspWindowTracker,
  extractCustomFingerprint,
  matchCustomFingerprint,
  updateAdaptiveBaseline,
} from '../audio/dspEngine';
import { HybridFusionEngine } from '../audio/fusionEngine';
import { MicStreamManager, type MicError } from '../audio/micStream';
import {
  evaluateAudioClipWithModel,
  runRealModelSelfTest,
  type ModelSelfTestCaseResult,
  type ModelSelfTestSummary,
} from '../audio/selfTestRunner';
import {
  ENVIRONMENT_PRESETS,
  TRIGGER_META,
  type AlertEvent,
  type CustomFingerprint,
  type DspFrameMetrics,
  type EnvironmentPresetId,
  type FusionDecision,
  type RoomBaseline,
  type TriggerId,
  type YamnetFrame,
} from '../audio/types';
import { YamnetRunner, type YamnetInitInfo } from '../audio/yamnetRunner';
import { BRAND } from '../config/brand';

type ScorecardStatus = 'untested' | 'pass' | 'fail';

interface ScorecardItem {
  id: string;
  title: string;
  criterion: string;
}

const HARDWARE_SCORECARD_ITEMS: ScorecardItem[] = [
  {
    id: 'quiet-15s',
    title: '1. Quiet Baseline (15s)',
    criterion: '0 false alerts in a quiet room after calibration.',
  },
  {
    id: 'fan-15s',
    title: '2. Steady Fan / AC Noise (15s)',
    criterion: '0 false alerts after 3s room calibration.',
  },
  {
    id: 'music-15s',
    title: '3. Music / Video on Speakers (15s)',
    criterion: '<= 1 false alert & Background Suppression badge activates.',
  },
  {
    id: 'knocks-5x',
    title: '4. Real Door / Desk Knocks (5x)',
    criterion: '>= 4/5 detected with < 1.2s latency.',
  },
  {
    id: 'ring-beep-5x',
    title: '5. Real Ringtone / Beep / Clap (5x)',
    criterion: '>= 4/5 detected with correct trigger icon.',
  },
  {
    id: 'custom-offline',
    title: '6. Custom 2s Sound + Airplane Mode Reload',
    criterion: 'Loads offline (0 bytes sent) & detects learned sound >= 2/3 tries.',
  },
];

type DeviceProfile = 'laptop' | 'android';

interface ScorecardState {
  laptop: Record<string, { status: ScorecardStatus; notes: string }>;
  android: Record<string, { status: ScorecardStatus; notes: string }>;
}

const SCORECARD_STORAGE_KEY = 'hoot_phase1_scorecard_v1';

function loadInitialScorecard(): ScorecardState {
  const emptyProfile = (): Record<string, { status: ScorecardStatus; notes: string }> =>
    Object.fromEntries(
      HARDWARE_SCORECARD_ITEMS.map((item) => [item.id, { status: 'untested', notes: '' }]),
    );
  try {
    const raw = localStorage.getItem(SCORECARD_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ScorecardState>;
      return {
        laptop: { ...emptyProfile(), ...(parsed.laptop ?? {}) },
        android: { ...emptyProfile(), ...(parsed.android ?? {}) },
      };
    }
  } catch {
    // Ignore storage errors in private browsing
  }
  return { laptop: emptyProfile(), android: emptyProfile() };
}

function formatDb(val: number): string {
  return `${val.toFixed(1)} dB`;
}

function triggerIcon(id: TriggerId) {
  switch (id) {
    case 'knock':
      return <Volume2 className="h-4 w-4" aria-hidden="true" />;
    case 'doorbell':
      return <Bell className="h-4 w-4" aria-hidden="true" />;
    case 'alarm':
      return <AlertTriangle className="h-4 w-4" aria-hidden="true" />;
    case 'attention':
      return <Hand className="h-4 w-4" aria-hidden="true" />;
    case 'custom':
      return <Sparkles className="h-4 w-4" aria-hidden="true" />;
  }
}

export function ModelBench() {
  // Engine refs (mutable audio processing stays outside React render loop)
  const yamnetRef = useRef<YamnetRunner | null>(null);
  const fusionRef = useRef<HybridFusionEngine | null>(null);
  const micRef = useRef<MicStreamManager | null>(null);
  const baselineRef = useRef<RoomBaseline>(createDefaultBaseline(-65));
  const customFpRef = useRef<CustomFingerprint | null>(null);
  const dspWindowRef = useRef<DspWindowTracker>(new DspWindowTracker(975));
  const dspDoublePulsePendingRef = useRef(false);

  // Calibration & custom sound capture buffers
  const calModeRef = useRef<{ active: boolean; endAtMs: number; frames: DspFrameMetrics[] }>({
    active: false,
    endAtMs: 0,
    frames: [],
  });
  const teachModeRef = useRef<{
    active: boolean;
    endAtMs: number;
    label: string;
    frames: DspFrameMetrics[];
  }>({
    active: false,
    endAtMs: 0,
    label: 'Custom Sound',
    frames: [],
  });

  // UI State
  const [modelState, setModelState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [modelInfo, setModelInfo] = useState<YamnetInitInfo | null>(null);
  const [modelError, setModelError] = useState<string | null>(null);
  const [swReady, setSwReady] = useState<boolean>(false);
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );

  const [micStatus, setMicStatus] = useState<'idle' | 'arming' | 'armed' | 'recovering' | 'error'>(
    'idle',
  );
  const [micDeviceLabel, setMicDeviceLabel] = useState<string>('');
  const [micError, setMicError] = useState<MicError | null>(null);

  const [liveDsp, setLiveDsp] = useState<DspFrameMetrics | null>(null);
  const [liveYamnet, setLiveYamnet] = useState<YamnetFrame | null>(null);
  const [liveDecision, setLiveDecision] = useState<FusionDecision | null>(null);
  const [baselineInfo, setBaselineInfo] = useState<RoomBaseline>(baselineRef.current);
  const [customFp, setCustomFp] = useState<CustomFingerprint | null>(null);
  const [customLabelInput, setCustomLabelInput] = useState('My Sound');

  const [calProgress, setCalProgress] = useState<number | null>(null);
  const [teachProgress, setTeachProgress] = useState<number | null>(null);

  const [presetId, setPresetId] = useState<EnvironmentPresetId>('quiet');
  const [enabledTriggers, setEnabledTriggers] = useState<Record<TriggerId, boolean>>({
    knock: true,
    doorbell: true,
    alarm: true,
    attention: false,
    custom: true,
  });
  const [thresholdOffsets, setThresholdOffsets] = useState<Record<TriggerId, number>>({
    knock: 0,
    doorbell: 0,
    alarm: 0,
    attention: 0,
    custom: 0,
  });

  const [activeAlert, setActiveAlert] = useState<AlertEvent | null>(null);
  const [evidenceLog, setEvidenceLog] = useState<AlertEvent[]>([]);

  // Automated self-test & file probe state
  const [selfTestRunning, setSelfTestRunning] = useState(false);
  const [selfTestSummary, setSelfTestSummary] = useState<ModelSelfTestSummary | null>(null);
  const [fileProbeResult, setFileProbeResult] = useState<ModelSelfTestCaseResult | null>(null);
  const [fileProbeError, setFileProbeError] = useState<string | null>(null);

  // 6-Case Hardware Scorecard state
  const [deviceProfile, setDeviceProfile] = useState<DeviceProfile>('laptop');
  const [scorecard, setScorecard] = useState<ScorecardState>(loadInitialScorecard);
  const [copiedReport, setCopiedReport] = useState(false);

  // Persist scorecard edits
  useEffect(() => {
    try {
      localStorage.setItem(SCORECARD_STORAGE_KEY, JSON.stringify(scorecard));
    } catch {
      // Ignore storage errors
    }
  }, [scorecard]);

  // Monitor online/offline status & Service Worker readiness
  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    if ('serviceWorker' in navigator) {
      void navigator.serviceWorker.ready.then(() => setSwReady(true));
    }
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Initialize real MediaPipe YAMNet WASM model from self-hosted /models/
  useEffect(() => {
    const runner = new YamnetRunner();
    const fusion = new HybridFusionEngine();
    yamnetRef.current = runner;
    fusionRef.current = fusion;

    let cancelled = false;
    setModelState('loading');
    setModelError(null);

    void runner
      .init()
      .then((info) => {
        if (cancelled) return;
        setModelInfo(info);
        setModelState('ready');
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : String(err);
        setModelError(msg);
        setModelState('error');
      });

    return () => {
      cancelled = true;
      void micRef.current?.disarm();
      runner.dispose();
    };
  }, []);

  // Dismiss active visual alert banner after 4.5s
  useEffect(() => {
    if (!activeAlert) return;
    const timer = window.setTimeout(() => setActiveAlert(null), 4500);
    return () => window.clearTimeout(timer);
  }, [activeAlert]);

  const lastUiPaintRef = useRef<number>(0);

  const handlePcmChunk = useCallback(
    (samples: Float32Array, sampleRate: number, timestampMs: number) => {
      const fusion = fusionRef.current;
      const yamnet = yamnetRef.current;
      if (!fusion || !yamnet) return;

      const dsp = analyzePcmFrame(samples, sampleRate, baselineRef.current, timestampMs);

      // 1. Handle 3-second Room Calibration mode
      if (calModeRef.current.active) {
        calModeRef.current.frames.push(dsp);
        const remaining = calModeRef.current.endAtMs - timestampMs;
        const pct = Math.min(100, Math.max(0, Math.round(((3000 - remaining) / 3000) * 100)));
        setCalProgress(pct);
        if (timestampMs >= calModeRef.current.endAtMs) {
          const nextBaseline = computeRoomBaseline(calModeRef.current.frames, timestampMs, 3000);
          baselineRef.current = nextBaseline;
          setBaselineInfo(nextBaseline);
          calModeRef.current = { active: false, endAtMs: 0, frames: [] };
          setCalProgress(null);
          dspWindowRef.current.reset();
          yamnet.resetRingBuffer();
          dspDoublePulsePendingRef.current = false;
        }
        if (timestampMs - lastUiPaintRef.current >= 90) {
          lastUiPaintRef.current = timestampMs;
          setLiveDsp(dsp);
        }
        return;
      }

      // 2. Handle 2-second Custom Sound teaching mode
      if (teachModeRef.current.active) {
        teachModeRef.current.frames.push(dsp);
        const remaining = teachModeRef.current.endAtMs - timestampMs;
        const pct = Math.min(100, Math.max(0, Math.round(((2000 - remaining) / 2000) * 100)));
        setTeachProgress(pct);
        if (timestampMs >= teachModeRef.current.endAtMs) {
          const fp = extractCustomFingerprint(
            teachModeRef.current.frames,
            baselineRef.current,
            teachModeRef.current.label,
            timestampMs,
          );
          customFpRef.current = fp;
          setCustomFp(fp);
          teachModeRef.current = { active: false, endAtMs: 0, label: 'Custom Sound', frames: [] };
          setTeachProgress(null);
          dspWindowRef.current.reset();
          yamnet.resetRingBuffer();
          dspDoublePulsePendingRef.current = false;
          // Brief 600ms settle mute so trailing echo of the taught sample doesn't immediately trigger
          fusion.activateSelfMute(timestampMs, 600);
        }
        if (timestampMs - lastUiPaintRef.current >= 90) {
          lastUiPaintRef.current = timestampMs;
          setLiveDsp(dsp);
        }
        return;
      }

      // 3. Normal live monitoring: adaptive baseline, rolling 975ms DSP window & fast DSP double-pulse
      baselineRef.current = updateAdaptiveBaseline(baselineRef.current, dsp);
      const frameCustomSim = matchCustomFingerprint(dsp, baselineRef.current, customFpRef.current);
      dspWindowRef.current.push(dsp, frameCustomSim);
      if (fusion.recordDspImpulse(dsp)) {
        dspDoublePulsePendingRef.current = true;
      }

      if (timestampMs - lastUiPaintRef.current >= 90) {
        lastUiPaintRef.current = timestampMs;
        setLiveDsp(dsp);
        setBaselineInfo(baselineRef.current);
      }

      // 4. Push into 16 kHz YAMNet ring buffer & classify every ~300ms using aligned 975ms DSP window
      const yamnetFrame = yamnet.pushAndMaybeClassify(samples, sampleRate, timestampMs, 300);
      if (yamnetFrame) {
        const windowSummary = dspWindowRef.current.summarize(timestampMs, dsp);
        const decision = fusion.evaluate({
          nowMs: timestampMs,
          dsp: windowSummary.dsp,
          baseline: baselineRef.current,
          yamnet: yamnetFrame,
          customFingerprint: customFpRef.current,
          dspDoublePulseDetected: dspDoublePulsePendingRef.current,
          customSimilarityOverride: windowSummary.bestCustomSimilarity,
        });
        dspDoublePulsePendingRef.current = false;
        setLiveYamnet(yamnetFrame);
        setLiveDecision(decision);

        if (decision.alert) {
          setActiveAlert(decision.alert);
          setEvidenceLog((prev) => [decision.alert!, ...prev].slice(0, 30));
          // Distinct Android tactile pulse if supported
          if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
            const pattern =
              decision.alert.triggerId === 'alarm'
                ? [160, 80, 160, 80, 220]
                : decision.alert.triggerId === 'knock'
                  ? [110, 70, 110]
                  : [200, 90, 90];
            navigator.vibrate(pattern);
          }
        }
      }
    },
    [],
  );

  const toggleMicArm = async () => {
    setMicError(null);
    if (micRef.current?.isArmed()) {
      await micRef.current.disarm();
      yamnetRef.current?.resetRingBuffer();
      dspWindowRef.current.reset();
      dspDoublePulsePendingRef.current = false;
      calModeRef.current.active = false;
      teachModeRef.current.active = false;
      setCalProgress(null);
      setTeachProgress(null);
      setLiveDsp(null);
      return;
    }

    const manager = new MicStreamManager({
      onPcmChunk: handlePcmChunk,
      onStatusChange: (status) => setMicStatus(status),
      onDeviceChange: (label) => setMicDeviceLabel(label),
      onError: (err) => setMicError(err),
    });
    micRef.current = manager;

    try {
      await manager.arm();
    } catch {
      // Error surfaced cleanly via onError callback
    }
  };

  const startCalibration = () => {
    if (micStatus !== 'armed') return;
    const now = performance.now();
    calModeRef.current = { active: true, endAtMs: now + 3000, frames: [] };
    setCalProgress(0);
  };

  const startTeachCustom = () => {
    if (micStatus !== 'armed') return;
    const now = performance.now();
    teachModeRef.current = {
      active: true,
      endAtMs: now + 2000,
      label: customLabelInput.trim() || 'Custom Sound',
      frames: [],
    };
    setTeachProgress(0);
  };

  const handlePresetChange = (next: EnvironmentPresetId) => {
    setPresetId(next);
    fusionRef.current?.setPreset(next);
  };

  const handleToggleTrigger = (id: TriggerId) => {
    setEnabledTriggers((prev) => {
      const nextVal = !prev[id];
      fusionRef.current?.setTriggerEnabled(id, nextVal);
      return { ...prev, [id]: nextVal };
    });
  };

  const handleFalseAlarm = (eventId: string, triggerId: TriggerId) => {
    const alreadyMarked =
      (activeAlert?.id === eventId && activeAlert.markedFalseAlarm) ||
      evidenceLog.some((item) => item.id === eventId && item.markedFalseAlarm);
    if (alreadyMarked) return;

    const nextOffset = fusionRef.current?.recordFalseAlarm(triggerId) ?? 0;
    setThresholdOffsets((prev) => ({ ...prev, [triggerId]: nextOffset }));
    setActiveAlert((prev) =>
      prev && prev.id === eventId ? { ...prev, markedFalseAlarm: true } : prev,
    );
    setEvidenceLog((prev) =>
      prev.map((item) => (item.id === eventId ? { ...item, markedFalseAlarm: true } : item)),
    );
  };

  const handleResetTunings = () => {
    fusionRef.current?.resetThresholdOffsets();
    setThresholdOffsets({ knock: 0, doorbell: 0, alarm: 0, attention: 0, custom: 0 });
  };

  const handleRunSelfTest = () => {
    const yamnet = yamnetRef.current;
    if (!yamnet || !yamnet.isReady()) return;
    setSelfTestRunning(true);
    // Yield one frame so the button loading state paints cleanly before WASM compute
    window.setTimeout(() => {
      try {
        const summary = runRealModelSelfTest(yamnet);
        setSelfTestSummary(summary);
      } finally {
        setSelfTestRunning(false);
      }
    }, 20);
  };

  const handleAudioFileUpload = async (file: File | null) => {
    if (!file) return;
    const yamnet = yamnetRef.current;
    if (!yamnet || !yamnet.isReady()) return;

    setFileProbeError(null);
    setFileProbeResult(null);
    try {
      const arrBuf = await file.arrayBuffer();
      const ctx = new AudioContext();
      try {
        const decoded = await ctx.decodeAudioData(arrBuf);
        // Downmix all channels to mono so panned stereo audio is preserved
        const mono = new Float32Array(decoded.length);
        const chCount = decoded.numberOfChannels;
        for (let c = 0; c < chCount; c++) {
          const chData = decoded.getChannelData(c);
          for (let i = 0; i < decoded.length; i++) {
            mono[i] += chData[i] / chCount;
          }
        }
        const res = evaluateAudioClipWithModel({
          id: `file-${Date.now()}`,
          label: file.name,
          expectedOutcome: 'User uploaded real clip',
          expectedTriggerId: null,
          pcm: mono,
          sampleRate: decoded.sampleRate,
          yamnet,
          baseline: createDefaultBaseline(-65),
          customFingerprint: customFpRef.current,
          enableAttention: true,
        });
        setFileProbeResult(res);
      } finally {
        await ctx.close();
      }
    } catch (err) {
      setFileProbeError(
        err instanceof Error ? `Could not decode audio file: ${err.message}` : 'Decode failed.',
      );
    }
  };

  const updateScorecard = (
    id: string,
    patch: Partial<{ status: ScorecardStatus; notes: string }>,
  ) => {
    setScorecard((prev) => ({
      ...prev,
      [deviceProfile]: {
        ...prev[deviceProfile],
        [id]: {
          ...prev[deviceProfile][id],
          ...patch,
        },
      },
    }));
  };

  const scorecardCounts = useMemo(() => {
    const entries = Object.values(scorecard[deviceProfile]);
    return {
      pass: entries.filter((e) => e.status === 'pass').length,
      fail: entries.filter((e) => e.status === 'fail').length,
      total: HARDWARE_SCORECARD_ITEMS.length,
    };
  }, [scorecard, deviceProfile]);

  const copyScorecardMarkdown = async () => {
    const lines = [
      `## ${BRAND.name} Phase 1 Hardware Scorecard (${deviceProfile.toUpperCase()})`,
      `- Model Load: ${modelInfo ? `${modelInfo.loadTimeMs} ms` : 'n/a'} | Self-Test: ${
        selfTestSummary
          ? `${selfTestSummary.passedCases}/${selfTestSummary.totalCases} (avg ${selfTestSummary.avgLatencyMs} ms)`
          : 'not run'
      }`,
      '',
      '| Test Case | Status | Notes |',
      '| :--- | :--- | :--- |',
      ...HARDWARE_SCORECARD_ITEMS.map((item) => {
        const entry = scorecard[deviceProfile][item.id];
        return `| ${item.title} | ${entry.status.toUpperCase()} | ${entry.notes || '—'} |`;
      }),
    ];
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopiedReport(true);
      window.setTimeout(() => setCopiedReport(false), 2000);
    } catch {
      // Clipboard may be restricted on non-HTTPS origins
    }
  };

  const snrPercent = liveDsp ? Math.min(100, Math.max(0, (liveDsp.effectiveSnrDb / 35) * 100)) : 0;

  return (
    <div
      className="min-h-screen bg-[#F7F6F2] text-[#171717]"
      style={
        activeAlert
          ? {
              boxShadow: `inset 0 0 0 8px ${TRIGGER_META[activeAlert.triggerId].accentHex}`,
            }
          : undefined
      }
    >
      {/* Top Privacy & Hardware Control Bar */}
      <header className="sticky top-0 z-20 border-b border-[#E2DFD7] bg-[#F7F6F2]/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-[#171717] bg-white">
              <span className="h-3.5 w-3.5 rounded-full bg-[#D97706]" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base font-semibold tracking-tight">{BRAND.name}</h1>
                <span className="rounded-md border border-[#E2DFD7] bg-white px-2 py-0.5 font-mono text-[11px] font-medium text-[#57534E]">
                  Phase 1 Model Bench
                </span>
              </div>
              <p className="text-xs text-[#57534E]">
                Hybrid YAMNet WASM + Deterministic DSP Verification Surface
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span
              data-testid="privacy-pill"
              className="inline-flex items-center gap-1.5 rounded-full border border-[#D6D3CB] bg-white px-3 py-1 text-xs font-medium text-[#171717]"
            >
              <ShieldCheck className="h-3.5 w-3.5 text-[#0F766E]" aria-hidden="true" />
              On-Device RAM Only · 0 B Sent
            </span>
            <span
              data-testid="offline-status-pill"
              className="inline-flex items-center gap-1.5 rounded-full border border-[#D6D3CB] bg-white px-3 py-1 text-xs font-medium text-[#57534E]"
            >
              <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
              {!isOnline ? 'Offline Mode' : swReady ? 'Offline Ready' : 'Caching PWA'}
            </span>
            <button
              type="button"
              data-testid="arm-mic-btn"
              onClick={() => void toggleMicArm()}
              disabled={modelState !== 'ready' || micStatus === 'arming'}
              className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#171717] disabled:cursor-not-allowed disabled:opacity-50 ${
                micStatus === 'armed' || micStatus === 'recovering'
                  ? 'bg-[#B91C1C] text-white hover:bg-[#991B1B]'
                  : 'bg-[#171717] text-white hover:bg-[#2E2E2E]'
              }`}
            >
              {micStatus === 'armed' || micStatus === 'recovering' ? (
                <>
                  <MicOff className="h-4 w-4" aria-hidden="true" />
                  Hard-Mute (track.stop)
                </>
              ) : (
                <>
                  <Mic className="h-4 w-4" aria-hidden="true" />
                  {micStatus === 'arming' ? 'Arming Mic…' : 'Arm Live Mic'}
                </>
              )}
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-5 px-4 py-5">
        {/* Live Alert Banner (ARIA Live Assertive) */}
        <div aria-live="assertive" className="min-h-[1px]">
          {activeAlert && (
            <div
              data-testid="active-alert-banner"
              className="hoot-edge-glow flex flex-wrap items-center justify-between gap-3 rounded-xl border-2 bg-white px-4 py-3 shadow-sm"
              style={{ borderColor: TRIGGER_META[activeAlert.triggerId].accentHex }}
            >
              <div className="flex items-center gap-3">
                <div
                  className="flex h-10 w-10 items-center justify-center rounded-lg text-white"
                  style={{ backgroundColor: TRIGGER_META[activeAlert.triggerId].accentHex }}
                >
                  {triggerIcon(activeAlert.triggerId)}
                </div>
                <div>
                  <p className="text-sm font-bold text-[#171717]">
                    DETECTED: {activeAlert.label}
                  </p>
                  <p className="text-xs text-[#57534E]">{activeAlert.explanation}</p>
                </div>
              </div>
              <button
                type="button"
                disabled={activeAlert.markedFalseAlarm}
                onClick={() => handleFalseAlarm(activeAlert.id, activeAlert.triggerId)}
                className="rounded-lg border border-[#D6D3CB] bg-[#F7F6F2] px-3 py-1.5 text-xs font-semibold text-[#171717] hover:bg-[#ECEAE3] disabled:opacity-50"
              >
                {activeAlert.markedFalseAlarm ? 'Tuned +8%' : 'False alarm? (+8% threshold)'}
              </button>
            </div>
          )}
        </div>

        {/* Model Load Status / Error Notices */}
        <section className="grid gap-4 md:grid-cols-3">
          <div className="rounded-xl border border-[#E2DFD7] bg-white p-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold tracking-wide text-[#57534E] uppercase">
                Local Edge-AI Model
              </span>
              <Cpu className="h-4 w-4 text-[#57534E]" aria-hidden="true" />
            </div>
            <div className="mt-2 flex items-center gap-2">
              <span
                data-testid="model-status"
                className={`inline-block h-2.5 w-2.5 rounded-full ${
                  modelState === 'ready'
                    ? 'bg-[#0F766E]'
                    : modelState === 'error'
                      ? 'bg-[#B91C1C]'
                      : 'animate-pulse bg-[#D97706]'
                }`}
              />
              <span className="text-sm font-semibold">
                {modelState === 'ready'
                  ? 'YAMNet WASM Ready'
                  : modelState === 'error'
                    ? 'Model Load Failed'
                    : 'Loading Local WASM + TFLite…'}
              </span>
            </div>
            <p className="mt-1 font-mono text-xs text-[#57534E]">
              {modelInfo
                ? `Loaded /models/yamnet.tflite in ${modelInfo.loadTimeMs} ms`
                : modelError || 'Self-hosted 521-class model (0 CDN requests)'}
            </p>
          </div>

          <div className="rounded-xl border border-[#E2DFD7] bg-white p-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold tracking-wide text-[#57534E] uppercase">
                Microphone Hardware
              </span>
              <Activity className="h-4 w-4 text-[#57534E]" aria-hidden="true" />
            </div>
            <p className="mt-2 text-sm font-semibold">
              {micStatus === 'armed'
                ? 'Armed (Raw PCM, NS/AGC Off)'
                : micStatus === 'recovering'
                  ? 'Recovering Audio Device…'
                  : micStatus === 'error'
                    ? 'Mic Unavailable'
                    : 'Hard-Muted (OS Mic Off)'}
            </p>
            <p className="mt-1 truncate font-mono text-xs text-[#57534E]">
              {micDeviceLabel || 'Click "Arm Live Mic" or run Self-Test below'}
            </p>
          </div>

          <div className="rounded-xl border border-[#E2DFD7] bg-white p-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold tracking-wide text-[#57534E] uppercase">
                Room Floor & Preset
              </span>
              <span className="font-mono text-xs font-semibold text-[#171717]">
                {formatDb(baselineInfo.floorRmsDb)}
              </span>
            </div>
            <div className="mt-2 flex gap-1.5">
              {(Object.keys(ENVIRONMENT_PRESETS) as EnvironmentPresetId[]).map((id) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => handlePresetChange(id)}
                  className={`flex-1 rounded-lg border px-2 py-1.5 text-xs font-medium transition ${
                    presetId === id
                      ? 'border-[#171717] bg-[#171717] text-white'
                      : 'border-[#E2DFD7] bg-[#F7F6F2] text-[#171717] hover:bg-[#ECEAE3]'
                  }`}
                >
                  {ENVIRONMENT_PRESETS[id].label}
                </button>
              ))}
            </div>
            <p className="mt-1.5 text-[11px] text-[#57534E]">
              {baselineInfo.frameCount > 0
                ? `Calibrated 32-band floor (${baselineInfo.frameCount} frames)`
                : 'Default floor — click "Calibrate 3s" once mic is armed'}
            </p>
          </div>
        </section>

        {micError && (
          <div className="rounded-xl border border-[#FCA5A5] bg-[#FEF2F2] px-4 py-3 text-sm text-[#991B1B]">
            <strong>Microphone Notice:</strong> {micError.message}
          </div>
        )}

        {/* Section A: Automated & Audio-File Real YAMNet Model Tester (Human + Agent) */}
        <section className="rounded-xl border border-[#E2DFD7] bg-white p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <FlaskConical className="h-4 w-4 text-[#B45309]" aria-hidden="true" />
                <h2 className="text-sm font-bold tracking-tight">
                  Lightweight Real-Model Verification (Agent + Human Probe)
                </h2>
              </div>
              <p className="mt-1 text-xs text-[#57534E]">
                Feeds deterministic PCM clips or your own real audio files directly through the
                compiled local <strong>MediaPipe YAMNet WASM + DSP + Hybrid Fusion</strong>{' '}
                pipeline — no mocks.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="run-selftest-btn"
                onClick={handleRunSelfTest}
                disabled={modelState !== 'ready' || selfTestRunning}
                className="inline-flex items-center gap-2 rounded-lg bg-[#171717] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#2E2E2E] disabled:opacity-50"
              >
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
                {selfTestRunning ? 'Running YAMNet WASM…' : 'Run 8-Case Real YAMNet Self-Test'}
              </button>

              <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-[#D6D3CB] bg-[#F7F6F2] px-3 py-2 text-xs font-semibold text-[#171717] hover:bg-[#ECEAE3]">
                <FileAudio className="h-3.5 w-3.5" aria-hidden="true" />
                Test Audio File (.wav/.mp3)
                <input
                  type="file"
                  accept="audio/*"
                  className="sr-only"
                  disabled={modelState !== 'ready'}
                  onChange={(e) => {
                    const selected = e.target.files?.[0] ?? null;
                    e.currentTarget.value = '';
                    void handleAudioFileUpload(selected);
                  }}
                />
              </label>
            </div>
          </div>

          {fileProbeError && (
            <p className="mt-3 rounded-lg border border-[#FCA5A5] bg-[#FEF2F2] px-3 py-2 text-xs text-[#991B1B]">
              {fileProbeError}
            </p>
          )}

          {fileProbeResult && (
            <div
              data-testid="file-probe-result"
              className="mt-3 rounded-lg border border-[#E2DFD7] bg-[#F7F6F2] p-3 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold">File Probe: {fileProbeResult.label}</span>
                <span className="font-mono text-[#57534E]">
                  Trigger:{' '}
                  <strong className="text-[#171717]">
                    {fileProbeResult.allAlerts.length > 0
                      ? Array.from(new Set(fileProbeResult.allAlerts.map((a) => a.triggerId))).join(
                          ', ',
                        )
                      : 'None'}
                  </strong>{' '}
                  · SNR +{fileProbeResult.peakSnrDb} dB · {fileProbeResult.latencyMs} ms
                </span>
              </div>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {fileProbeResult.topCategories.slice(0, 5).map((cat) => (
                  <span
                    key={cat.categoryName}
                    className="rounded border border-[#D6D3CB] bg-white px-2 py-0.5 font-mono text-[11px]"
                  >
                    {cat.categoryName}: {Math.round(cat.score * 100)}%
                  </span>
                ))}
              </div>
            </div>
          )}

          {selfTestSummary && (
            <div data-testid="selftest-results" className="mt-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E2DFD7] bg-[#F7F6F2] px-3 py-2 text-xs">
                <span data-testid="selftest-score" className="font-semibold">
                  Result: {selfTestSummary.passedCases} / {selfTestSummary.totalCases} Cases Passed
                </span>
                <span data-testid="selftest-latency" className="font-mono text-[#57534E]">
                  Avg Real WASM Inference Latency: {selfTestSummary.avgLatencyMs} ms
                </span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#E2DFD7] text-[11px] text-[#57534E] uppercase">
                      <th className="py-2 pr-3">Scenario</th>
                      <th className="py-2 pr-3">Expected</th>
                      <th className="py-2 pr-3">Detected</th>
                      <th className="py-2 pr-3">Raw Top YAMNet Classes</th>
                      <th className="py-2 pr-3">SNR / Sim</th>
                      <th className="py-2 text-right">Latency</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#ECEAE3]">
                    {selfTestSummary.results.map((row) => (
                      <tr key={row.id} data-testid={`selftest-row-${row.id}`}>
                        <td className="py-2.5 pr-3 font-medium">
                          <span className="inline-flex items-center gap-1.5">
                            {row.passed ? (
                              <CheckCircle2
                                className="h-4 w-4 shrink-0 text-[#0F766E]"
                                aria-label="Passed"
                              />
                            ) : (
                              <XCircle
                                className="h-4 w-4 shrink-0 text-[#B91C1C]"
                                aria-label="Failed"
                              />
                            )}
                            {row.label}
                          </span>
                        </td>
                        <td className="py-2.5 pr-3 text-[#57534E]">{row.expectedOutcome}</td>
                        <td className="py-2.5 pr-3 font-mono font-semibold">
                          {row.detectedTriggerId ? (
                            <span
                              style={{ color: TRIGGER_META[row.detectedTriggerId].accentHex }}
                            >
                              {row.detectedTriggerId} ({row.matchedLabel})
                            </span>
                          ) : (
                            <span className="text-[#57534E]">
                              none{row.suppressionReason ? ' · Guard Active' : ''}
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 pr-3 font-mono text-[11px] text-[#57534E]">
                          {row.topCategories
                            .slice(0, 3)
                            .map((c) => `${c.categoryName} ${Math.round(c.score * 100)}%`)
                            .join(', ') || '—'}
                        </td>
                        <td className="py-2.5 pr-3 font-mono text-[11px]">
                          +{row.peakSnrDb} dB
                          {row.id === 'custom-mug-clink' ? ` · ${(row.customSimilarity * 100).toFixed(0)}%` : ''}
                        </td>
                        <td className="py-2.5 text-right font-mono text-[11px]">
                          {row.latencyMs} ms
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </section>

        {/* Section B: Live Microphone Diagnostics (Left: Telemetry & YAMNet, Right: Calibration, Triggers & Log) */}
        <div className="grid gap-5 lg:grid-cols-12">
          {/* Left Column: Live DSP + Raw Top-5 YAMNet */}
          <section className="space-y-4 lg:col-span-7">
            <div className="rounded-xl border border-[#E2DFD7] bg-white p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-bold">Live Acoustic Signal vs. Room Floor</h2>
                <div className="flex flex-wrap gap-2">
                  {liveDsp?.isClipping && (
                    <span className="rounded-full bg-[#FEF2F2] px-2.5 py-0.5 text-[11px] font-semibold text-[#B91C1C]">
                      Clipping / Overload Guard
                    </span>
                  )}
                  {liveDecision?.suppression.active && (
                    <span className="rounded-full bg-[#FEF3C7] px-2.5 py-0.5 text-[11px] font-semibold text-[#92400E]">
                      {liveDecision.suppression.reason}
                    </span>
                  )}
                </div>
              </div>

              <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-lg border border-[#ECEAE3] bg-[#F7F6F2] p-2.5">
                  <div className="text-[11px] text-[#57534E]">Room Floor</div>
                  <div className="font-mono text-sm font-bold">
                    {formatDb(baselineInfo.floorRmsDb)}
                  </div>
                </div>
                <div className="rounded-lg border border-[#ECEAE3] bg-[#F7F6F2] p-2.5">
                  <div className="text-[11px] text-[#57534E]">Live RMS</div>
                  <div className="font-mono text-sm font-bold">
                    {liveDsp ? formatDb(liveDsp.rmsDb) : '—'}
                  </div>
                </div>
                <div className="rounded-lg border border-[#ECEAE3] bg-[#F7F6F2] p-2.5">
                  <div className="text-[11px] text-[#57534E]">Effective SNR</div>
                  <div className="font-mono text-sm font-bold text-[#0F766E]">
                    {liveDsp ? `+${liveDsp.effectiveSnrDb.toFixed(1)} dB` : '—'}
                  </div>
                </div>
                <div className="rounded-lg border border-[#ECEAE3] bg-[#F7F6F2] p-2.5">
                  <div className="text-[11px] text-[#57534E]">Crest / Tonality</div>
                  <div className="font-mono text-sm font-bold">
                    {liveDsp
                      ? `${liveDsp.crestFactorDb.toFixed(0)} / ${liveDsp.tonalityDb.toFixed(0)} dB`
                      : '—'}
                  </div>
                </div>
              </div>

              {/* SNR Headroom Bar */}
              <div className="mt-3">
                <div className="flex justify-between text-[11px] text-[#57534E]">
                  <span>Signal Above Floor (Gate: +{ENVIRONMENT_PRESETS[presetId].minSnrDb} dB)</span>
                  <span className="font-mono">{liveDsp ? `+${liveDsp.effectiveSnrDb.toFixed(1)} dB` : '0.0 dB'}</span>
                </div>
                <div className="mt-1 h-2.5 w-full overflow-hidden rounded-full bg-[#ECEAE3]">
                  <div
                    className="h-full rounded-full bg-[#171717] transition-all duration-75"
                    style={{ width: `${snrPercent}%` }}
                  />
                </div>
              </div>

              {/* 3s Calibration + 2s Teach Custom Sound Controls */}
              <div className="mt-4 grid gap-3 border-t border-[#ECEAE3] pt-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={startCalibration}
                    disabled={micStatus !== 'armed' || calProgress !== null}
                    className="w-full rounded-lg border border-[#171717] bg-white px-3 py-2 text-xs font-semibold text-[#171717] hover:bg-[#F7F6F2] disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {calProgress !== null
                      ? `Calibrating Room (${calProgress}%)…`
                      : 'Calibrate 3s Room Floor'}
                  </button>
                  <p className="text-[11px] text-[#57534E]">
                    Stay quiet for 3s so Hoot learns your room&apos;s AC, fan, or hum per band.
                  </p>
                </div>

                <div className="space-y-2">
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={customLabelInput}
                      onChange={(e) => setCustomLabelInput(e.target.value)}
                      maxLength={24}
                      aria-label="Custom sound label"
                      className="w-28 flex-1 rounded-lg border border-[#D6D3CB] bg-[#F7F6F2] px-2.5 py-1.5 text-xs"
                      placeholder="Sound name"
                    />
                    <button
                      type="button"
                      onClick={startTeachCustom}
                      disabled={micStatus !== 'armed' || teachProgress !== null}
                      className="rounded-lg bg-[#0369A1] px-3 py-2 text-xs font-semibold text-white hover:bg-[#075985] disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      {teachProgress !== null ? `Listening ${teachProgress}%` : 'Teach 2s Sound'}
                    </button>
                  </div>
                  {customFp ? (
                    <p
                      className={`text-[11px] font-medium ${
                        customFp.quality === 'good' ? 'text-[#0F766E]' : 'text-[#B45309]'
                      }`}
                    >
                      {customFp.qualityMessage} ({DSP_BAND_COUNT}-band local vector only)
                    </p>
                  ) : (
                    <p className="text-[11px] text-[#57534E]">
                      Stores an irreversible 32-band math vector in memory — zero raw audio saved.
                    </p>
                  )}
                </div>
              </div>
            </div>

            {/* Raw Top-5 YAMNet Classes */}
            <div className="rounded-xl border border-[#E2DFD7] bg-white p-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold">Live YAMNet Top-5 Classes (521-Class Model)</h2>
                <span className="font-mono text-xs text-[#57534E]">
                  {liveYamnet ? `${liveYamnet.latencyMs} ms inference` : 'Waiting for audio…'}
                </span>
              </div>

              <div className="mt-3 space-y-2.5">
                {(liveYamnet?.topCategories ?? []).length === 0 ? (
                  <p className="py-4 text-center text-xs text-[#57534E]">
                    Arm the live microphone to inspect real-time YAMNet class probabilities.
                  </p>
                ) : (
                  liveYamnet!.topCategories.map((cat) => (
                    <div key={cat.categoryName} className="space-y-1">
                      <div className="flex justify-between text-xs">
                        <span className="font-medium text-[#171717]">{cat.categoryName}</span>
                        <span className="font-mono text-[#57534E]">
                          {(cat.score * 100).toFixed(1)}%
                        </span>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-[#ECEAE3]">
                        <div
                          className="h-full rounded-full bg-[#D97706] transition-all duration-150"
                          style={{ width: `${Math.min(100, Math.round(cat.score * 100))}%` }}
                        />
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </section>

          {/* Right Column: Curated Triggers + Evidence Log */}
          <section className="space-y-4 lg:col-span-5">
            <div className="rounded-xl border border-[#E2DFD7] bg-white p-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold">Curated Triggers & Live Gates</h2>
                <button
                  type="button"
                  onClick={handleResetTunings}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-[#57534E] hover:text-[#171717]"
                >
                  <RotateCcw className="h-3 w-3" aria-hidden="true" />
                  Reset Tunings
                </button>
              </div>
              <div className="mt-3 space-y-2">
                {(Object.keys(TRIGGER_META) as TriggerId[]).map((id) => {
                  const meta = TRIGGER_META[id];
                  const evalItem = liveDecision?.evaluations[id];
                  const offset = thresholdOffsets[id];
                  return (
                    <div
                      key={id}
                      className="flex items-center justify-between gap-2 rounded-lg border border-[#ECEAE3] bg-[#F7F6F2] px-3 py-2"
                    >
                      <div className="flex items-center gap-2.5">
                        <span
                          className="flex h-7 w-7 items-center justify-center rounded-md text-white"
                          style={{ backgroundColor: meta.accentHex }}
                        >
                          {triggerIcon(id)}
                        </span>
                        <div>
                          <div className="flex items-center gap-1.5 text-xs font-semibold">
                            <span>{meta.label}</span>
                            {offset > 0 && (
                              <span className="rounded bg-white px-1.5 py-0.5 font-mono text-[10px] text-[#B45309]">
                                +{Math.round(offset * 100)}% tuned
                              </span>
                            )}
                          </div>
                          <div className="font-mono text-[11px] text-[#57534E]">
                            {evalItem
                              ? `${Math.round(evalItem.rawScore * 100)}% / ${Math.round(
                                  evalItem.effectiveThreshold * 100,
                                )}% · ${evalItem.reason}`
                              : `Base threshold ${Math.round(meta.baseThreshold * 100)}%`}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={enabledTriggers[id]}
                        onClick={() => handleToggleTrigger(id)}
                        className={`rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                          enabledTriggers[id]
                            ? 'bg-[#171717] text-white'
                            : 'border border-[#D6D3CB] bg-white text-[#57534E]'
                        }`}
                      >
                        {enabledTriggers[id] ? 'ON' : 'OFF'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Evidence Log */}
            <div className="rounded-xl border border-[#E2DFD7] bg-white p-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold">Live Evidence Log ({evidenceLog.length})</h2>
                {evidenceLog.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setEvidenceLog([])}
                    className="text-[11px] font-medium text-[#57534E] hover:text-[#171717]"
                  >
                    Clear
                  </button>
                )}
              </div>
              <div className="mt-3 max-h-60 space-y-2 overflow-y-auto">
                {evidenceLog.length === 0 ? (
                  <p className="py-4 text-center text-xs text-[#57534E]">
                    No live alerts triggered yet.
                  </p>
                ) : (
                  evidenceLog.map((evt) => (
                    <div
                      key={evt.id}
                      className="flex items-start justify-between gap-2 rounded-lg border border-[#ECEAE3] bg-[#F7F6F2] p-2.5 text-xs"
                    >
                      <div>
                        <p className="font-semibold text-[#171717]">{evt.label}</p>
                        <p className="font-mono text-[11px] text-[#57534E]">{evt.explanation}</p>
                      </div>
                      <button
                        type="button"
                        disabled={evt.markedFalseAlarm}
                        onClick={() => handleFalseAlarm(evt.id, evt.triggerId)}
                        className="shrink-0 rounded border border-[#D6D3CB] bg-white px-2 py-1 text-[11px] font-medium hover:bg-[#ECEAE3] disabled:opacity-50"
                      >
                        {evt.markedFalseAlarm ? 'Tuned +8%' : 'False alarm?'}
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          </section>
        </div>

        {/* Section C: Interactive 6-Case Real Hardware Scorecard (Laptop & Android Vercel HTTPS) */}
        <section className="rounded-xl border border-[#E2DFD7] bg-white p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold">
                Phase 1 Go/No-Go Hardware Scorecard ({scorecardCounts.pass}/{scorecardCounts.total}{' '}
                Pass)
              </h2>
              <p className="text-xs text-[#57534E]">
                Record real microphone benchmarks on Laptop and installed Android PWA before
                starting Phase 3 UI.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-lg border border-[#E2DFD7] bg-[#F7F6F2] p-0.5 text-xs">
                {(['laptop', 'android'] as DeviceProfile[]).map((dev) => (
                  <button
                    key={dev}
                    type="button"
                    onClick={() => setDeviceProfile(dev)}
                    className={`rounded-md px-3 py-1 font-semibold capitalize ${
                      deviceProfile === dev
                        ? 'bg-[#171717] text-white'
                        : 'text-[#57534E] hover:text-[#171717]'
                    }`}
                  >
                    {dev}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => void copyScorecardMarkdown()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#D6D3CB] bg-[#F7F6F2] px-3 py-1.5 text-xs font-semibold hover:bg-[#ECEAE3]"
              >
                <ClipboardCopy className="h-3.5 w-3.5" aria-hidden="true" />
                {copiedReport ? 'Copied Markdown!' : 'Copy Markdown'}
              </button>
            </div>
          </div>

          <div className="mt-4 grid gap-3 md:grid-cols-2">
            {HARDWARE_SCORECARD_ITEMS.map((item) => {
              const entry = scorecard[deviceProfile][item.id];
              return (
                <div
                  key={item.id}
                  className="rounded-lg border border-[#ECEAE3] bg-[#F7F6F2] p-3 text-xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-semibold text-[#171717]">{item.title}</p>
                      <p className="mt-0.5 text-[11px] text-[#57534E]">{item.criterion}</p>
                    </div>
                    <div className="flex shrink-0 gap-1">
                      {(['pass', 'fail', 'untested'] as ScorecardStatus[]).map((st) => (
                        <button
                          key={st}
                          type="button"
                          onClick={() => updateScorecard(item.id, { status: st })}
                          className={`rounded px-2 py-1 text-[10px] font-bold uppercase ${
                            entry.status === st
                              ? st === 'pass'
                                ? 'bg-[#0F766E] text-white'
                                : st === 'fail'
                                  ? 'bg-[#B91C1C] text-white'
                                  : 'bg-[#171717] text-white'
                              : 'border border-[#D6D3CB] bg-white text-[#57534E]'
                          }`}
                        >
                          {st === 'untested' ? '—' : st}
                        </button>
                      ))}
                    </div>
                  </div>
                  <input
                    type="text"
                    value={entry.notes}
                    onChange={(e) => updateScorecard(item.id, { notes: e.target.value })}
                    placeholder="Optional latency / threshold observation…"
                    className="mt-2 w-full rounded border border-[#E2DFD7] bg-white px-2.5 py-1 text-[11px]"
                  />
                </div>
              );
            })}
          </div>
        </section>

        {/* Honest Assistive Disclaimer Footer */}
        <footer className="pb-6 text-center text-[11px] text-[#57534E]">
          <p>{BRAND.disclaimer}</p>
        </footer>
      </main>
    </div>
  );
}
