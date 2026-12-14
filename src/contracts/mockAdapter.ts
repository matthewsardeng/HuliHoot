import {
  SENSITIVITY_MAX,
  SENSITIVITY_MIN,
  SENSITIVITY_STEP,
  TRIGGER_META,
  type AlertEvent,
  type CustomFingerprint,
  type EnvironmentPresetId,
  type HootActions,
  type HootController,
  type HootSnapshot,
  type OutputMode,
  type TriggerId,
} from './hootContract';

function clampSensitivity(value: number): number {
  return Math.max(SENSITIVITY_MIN, Math.min(SENSITIVITY_MAX, Number(value.toFixed(2))));
}

function createInitialSnapshot(): HootSnapshot {
  return {
    status: 'idle',
    modelReady: true,
    modelLoadMs: 640,
    offlineReady: true,
    isOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
    micError: null,
    presetId: 'quiet',
    outputMode: 'visual',
    standbyActive: false,
    wakeLockActive: false,
    enabledTriggers: {
      knock: TRIGGER_META.knock.defaultEnabled,
      doorbell: TRIGGER_META.doorbell.defaultEnabled,
      alarm: TRIGGER_META.alarm.defaultEnabled,
      attention: TRIGGER_META.attention.defaultEnabled,
      custom: TRIGGER_META.custom.defaultEnabled,
    },
    sensitivityOffsets: {
      knock: 0,
      doorbell: 0,
      alarm: 0,
      attention: 0,
      custom: 0,
    },
    customFingerprint: null,
    calibration: {
      active: false,
      progress: 0,
      floorRmsDb: -58.4,
      calibratedAtMs: null,
    },
    teach: {
      active: false,
      progress: 0,
      label: '',
      lastResult: null,
    },
    telemetry: {
      rmsDb: -58.4,
      floorRmsDb: -58.4,
      snrDb: 0,
      levelNormalized: 0.08,
      isClipping: false,
      latencyMs: 14.2,
      workerActive: true,
      topCategories: [{ categoryName: 'Silence', score: 0.72 }],
      suppression: {
        active: false,
        reason: null,
        matchedClass: null,
        score: 0,
        thresholdBoost: 0,
      },
      evaluations: null,
    },
    activeAlert: null,
    recentAlerts: [],
    account: {
      configured: true,
      status: 'guest',
      email: null,
      cloudSyncConsent: false,
      syncStatus: 'idle',
      lastSyncedAtMs: null,
      errorMessage: null,
    },
    isMock: true,
  };
}

export class MockHootAdapter implements HootController {
  private snapshot: HootSnapshot = createInitialSnapshot();
  private listeners = new Set<() => void>();
  private timers: number[] = [];
  private meterTimer: number | null = null;
  private eventSeq = 0;

  readonly actions: HootActions = {
    arm: async () => {
      this.patch({ status: 'starting', micError: null });
      await this.delay(180);
      this.patch({ status: 'listening' });
      this.startAmbientMeter();
    },

    disarm: () => {
      this.stopTimers();
      this.patch({
        status: 'idle',
        standbyActive: false,
        wakeLockActive: false,
        calibration: { ...this.snapshot.calibration, active: false, progress: 0 },
        teach: { ...this.snapshot.teach, active: false, progress: 0 },
        telemetry: { ...this.snapshot.telemetry, snrDb: 0, levelNormalized: 0.04 },
      });
    },

    calibrateRoom: async () => {
      if (this.snapshot.status === 'idle') {
        await this.actions.arm();
      }
      this.patch({
        status: 'calibrating',
        calibration: { ...this.snapshot.calibration, active: true, progress: 0 },
      });
      for (let step = 1; step <= 10; step += 1) {
        await this.delay(250);
        if (this.snapshot.status !== 'calibrating') return;
        this.patch({
          calibration: {
            ...this.snapshot.calibration,
            active: step < 10,
            progress: step / 10,
            floorRmsDb: -56.2,
            calibratedAtMs: step === 10 ? Date.now() : this.snapshot.calibration.calibratedAtMs,
          },
          status: step === 10 ? 'listening' : 'calibrating',
        });
      }
    },

    startTeachSound: async (label: string) => {
      const cleanLabel = label.trim() || 'Custom sound';
      if (this.snapshot.status === 'idle') {
        await this.actions.arm();
      }
      this.patch({
        status: 'teaching',
        teach: { active: true, progress: 0, label: cleanLabel, lastResult: null },
      });
      for (let step = 1; step <= 8; step += 1) {
        await this.delay(220);
        if (this.snapshot.status !== 'teaching') return;
        if (step === 8) {
          const fp: CustomFingerprint = {
            id: `mock-fp-${Date.now()}`,
            label: cleanLabel,
            createdAtMs: Date.now(),
            vector: Array.from({ length: 32 }, (_, idx) => (idx === 14 ? 0.85 : 0.08)),
            peakSnrDb: 22.4,
            activeFrameCount: 24,
            quality: 'good',
            qualityMessage: 'Clear sound captured.',
          };
          this.patch({
            status: 'listening',
            customFingerprint: fp,
            teach: { active: false, progress: 1, label: cleanLabel, lastResult: fp },
          });
        } else {
          this.patch({
            teach: { ...this.snapshot.teach, progress: step / 8 },
          });
        }
      }
    },

    clearCustomSound: async () => {
      this.patch({
        customFingerprint: null,
        teach: { active: false, progress: 0, label: '', lastResult: null },
      });
    },

    setPreset: (presetId: EnvironmentPresetId) => {
      this.patch({ presetId });
    },

    setTriggerEnabled: (id: TriggerId, enabled: boolean) => {
      this.patch({
        enabledTriggers: { ...this.snapshot.enabledTriggers, [id]: enabled },
      });
    },

    setSensitivityOffset: (id: TriggerId, offset: number) => {
      this.patch({
        sensitivityOffsets: {
          ...this.snapshot.sensitivityOffsets,
          [id]: clampSensitivity(offset),
        },
      });
    },

    resetSensitivity: (id?: TriggerId) => {
      if (id) {
        this.patch({
          sensitivityOffsets: { ...this.snapshot.sensitivityOffsets, [id]: 0 },
        });
        return;
      }
      this.patch({
        sensitivityOffsets: { knock: 0, doorbell: 0, alarm: 0, attention: 0, custom: 0 },
      });
    },

    setOutputMode: (outputMode: OutputMode) => {
      this.patch({ outputMode });
    },

    setStandbyActive: async (standbyActive: boolean) => {
      this.patch({ standbyActive, wakeLockActive: standbyActive });
    },

    dismissActiveAlert: () => {
      this.patch({ activeAlert: null });
    },

    markFalseAlarm: (alertId: string) => {
      const target = this.snapshot.recentAlerts.find((evt) => evt.id === alertId);
      if (!target || target.markedFalseAlarm) return;
      const nextOffset = clampSensitivity(
        (this.snapshot.sensitivityOffsets[target.triggerId] ?? 0) + SENSITIVITY_STEP,
      );
      const updated = this.snapshot.recentAlerts.map((evt) =>
        evt.id === alertId ? { ...evt, markedFalseAlarm: true } : evt,
      );
      this.patch({
        sensitivityOffsets: { ...this.snapshot.sensitivityOffsets, [target.triggerId]: nextOffset },
        recentAlerts: updated,
        activeAlert:
          this.snapshot.activeAlert?.id === alertId
            ? { ...this.snapshot.activeAlert, markedFalseAlarm: true }
            : this.snapshot.activeAlert,
      });
    },

    undoFalseAlarm: (alertId: string) => {
      const target = this.snapshot.recentAlerts.find((evt) => evt.id === alertId);
      if (!target || !target.markedFalseAlarm) return;
      const nextOffset = clampSensitivity(
        (this.snapshot.sensitivityOffsets[target.triggerId] ?? 0) - SENSITIVITY_STEP,
      );
      const updated = this.snapshot.recentAlerts.map((evt) =>
        evt.id === alertId ? { ...evt, markedFalseAlarm: false } : evt,
      );
      this.patch({
        sensitivityOffsets: { ...this.snapshot.sensitivityOffsets, [target.triggerId]: nextOffset },
        recentAlerts: updated,
        activeAlert:
          this.snapshot.activeAlert?.id === alertId
            ? { ...this.snapshot.activeAlert, markedFalseAlarm: false }
            : this.snapshot.activeAlert,
      });
    },

    clearLocalAlerts: async () => {
      this.patch({ recentAlerts: [], activeAlert: null });
    },

    triggerSimulatedAlert: (id: TriggerId) => {
      this.eventSeq += 1;
      const now = Date.now();
      const label =
        id === 'custom' && this.snapshot.customFingerprint
          ? this.snapshot.customFingerprint.label
          : TRIGGER_META[id].label;
      const event: AlertEvent = {
        id: `mock-evt-${now}-${this.eventSeq}`,
        triggerId: id,
        label,
        timestampMs: now,
        confidence: 0.88,
        snrDb: 18.5,
        latencyMs: 14.2,
        matchedLabel: label,
        explanation: `${label} • +19 dB above room floor • 88%`,
        simulated: true,
      };
      this.patch({
        activeAlert: event,
        recentAlerts: [event, ...this.snapshot.recentAlerts].slice(0, 30),
      });
    },

    signInWithEmail: async (email: string) => {
      this.patch({
        account: { ...this.snapshot.account, status: 'signing_in', errorMessage: null },
      });
      await this.delay(250);
      this.patch({
        account: {
          ...this.snapshot.account,
          status: 'authenticated',
          email: email.trim(),
          syncStatus: this.snapshot.account.cloudSyncConsent ? 'synced' : 'idle',
        },
      });
    },

    signUpWithEmail: async (email: string) => {
      await this.actions.signInWithEmail(email, '');
    },

    signOut: async () => {
      this.patch({
        account: {
          ...this.snapshot.account,
          status: 'guest',
          email: null,
          cloudSyncConsent: false,
          syncStatus: 'idle',
          errorMessage: null,
        },
      });
    },

    setCloudSyncConsent: async (enabled: boolean) => {
      this.patch({
        account: {
          ...this.snapshot.account,
          cloudSyncConsent: enabled,
          syncStatus: enabled ? 'synced' : 'idle',
          lastSyncedAtMs: enabled ? Date.now() : this.snapshot.account.lastSyncedAtMs,
        },
      });
    },

    exportUserData: async () =>
      JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          note: 'Metadata only — no raw audio is ever recorded or stored.',
          presetId: this.snapshot.presetId,
          sensitivityOffsets: this.snapshot.sensitivityOffsets,
          customVector: this.snapshot.customFingerprint,
          recentAlerts: this.snapshot.recentAlerts,
        },
        null,
        2,
      ),

    deleteCloudLogs: async () => {
      this.patch({
        recentAlerts: [],
        activeAlert: null,
        account: { ...this.snapshot.account, lastSyncedAtMs: Date.now() },
      });
    },

    deleteAccount: async () => {
      await this.actions.clearLocalAlerts();
      await this.actions.signOut();
    },
  };

  getSnapshot = (): HootSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  dispose(): void {
    this.stopTimers();
    this.listeners.clear();
  }

  private patch(next: Partial<HootSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...next };
    this.listeners.forEach((listener) => listener());
  }

  private startAmbientMeter(): void {
    this.stopMeter();
    let tick = 0;
    this.meterTimer = window.setInterval(() => {
      tick += 1;
      const wave = 0.12 + 0.08 * Math.sin(tick * 0.45) + 0.04 * Math.cos(tick * 0.9);
      const snr = Math.max(0, Number((wave * 18).toFixed(1)));
      this.patch({
        telemetry: {
          ...this.snapshot.telemetry,
          rmsDb: Number((-58 + snr).toFixed(1)),
          snrDb: snr,
          levelNormalized: Math.min(1, Math.max(0.05, wave)),
        },
      });
    }, 120);
  }

  private stopMeter(): void {
    if (this.meterTimer !== null) {
      window.clearInterval(this.meterTimer);
      this.meterTimer = null;
    }
  }

  private stopTimers(): void {
    this.stopMeter();
    this.timers.forEach((id) => window.clearTimeout(id));
    this.timers = [];
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const id = window.setTimeout(resolve, ms);
      this.timers.push(id);
    });
  }
}
