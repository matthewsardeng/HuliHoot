import { AlertDispatcher } from '../alerts/alertDispatcher';
import type { MicError, MicErrorCode } from '../audio/micStream';
import {
  TRIGGER_META,
  type AlertEvent,
  type EnvironmentPresetId,
  type SuppressionStatus,
  type TriggerId,
} from '../audio/types';
import {
  SENSITIVITY_MAX,
  SENSITIVITY_MIN,
  SENSITIVITY_STEP,
  type AccountState,
  type HootActions,
  type HootController,
  type HootSnapshot,
  type MicErrorState,
  type OutputMode,
  type TelemetrySnapshot,
} from '../contracts/hootContract';
import {
  createDefaultLocalPreferences,
  HootDb,
  MAX_LOCAL_ALERTS,
  type LocalHootSnapshot,
  type StoredLocalPreferences,
} from '../storage/hootDb';
import { AccountSync, type CloudHydrationPayload } from '../supabase/accountSync';
import { SoundMonitor, type SoundMonitorState } from './soundMonitor';

export interface LiveHootAdapterOptions {
  monitor?: SoundMonitor;
  dispatcher?: AlertDispatcher;
  db?: HootDb;
  accountSync?: AccountSync;
  autoInitModel?: boolean;
  scheduleFrame?: (cb: () => void) => number;
  cancelFrame?: (id: number) => void;
  windowTarget?: Window | null;
  navigatorTarget?: Navigator | null;
}

type DirtyField =
  | 'presetId'
  | 'outputMode'
  | 'enabledTriggers'
  | 'sensitivityOffsets'
  | 'baseline'
  | 'customFingerprint'
  | 'alertsCleared'
  | 'cloudSyncConsent';

const EMPTY_SUPPRESSION: SuppressionStatus = {
  active: false,
  reason: null,
  matchedClass: null,
  score: 0,
  thresholdBoost: 0,
};

function clampSensitivity(value: number): number {
  return Math.max(SENSITIVITY_MIN, Math.min(SENSITIVITY_MAX, Number(value.toFixed(3))));
}

function getMicRecoveryHint(code: MicErrorCode): string {
  switch (code) {
    case 'permission_denied':
      return 'Allow microphone access in your browser site settings, then tap Start Listening again.';
    case 'no_device':
      return 'Connect a microphone or check your system audio input settings.';
    case 'not_supported':
      return 'Open Hoot over HTTPS (or localhost) in a modern browser with microphone support.';
    case 'stream_error':
    default:
      return 'Check that no other app has exclusive microphone control, then try again.';
  }
}

function mapMicError(err: MicError | null): MicErrorState | null {
  if (!err) return null;
  return {
    code: err.code,
    message: err.message,
    recoveryHint: getMicRecoveryHint(err.code),
  };
}

function mapTelemetry(state: SoundMonitorState): TelemetrySnapshot {
  const rmsDb = state.liveDsp ? state.liveDsp.rmsDb : state.baseline.floorRmsDb;
  const snrDb = state.liveDsp ? state.liveDsp.effectiveSnrDb : 0;
  const levelNormalized = state.liveDsp
    ? Math.max(0, Math.min(1, (rmsDb + 80) / 65))
    : 0;

  return {
    rmsDb,
    floorRmsDb: state.baseline.floorRmsDb,
    snrDb,
    levelNormalized,
    isClipping: state.liveDsp?.isClipping ?? false,
    latencyMs: state.liveYamnet?.latencyMs ?? 0,
    workerActive: state.workerActive,
    topCategories: state.liveYamnet?.topCategories ?? [],
    suppression: state.liveDecision?.suppression ?? EMPTY_SUPPRESSION,
    evaluations: state.liveDecision?.evaluations ?? null,
  };
}

function resolveOnline(nav: Navigator | null): boolean {
  return nav !== null && typeof nav.onLine === 'boolean' ? nav.onLine : true;
}

function createUniqueAlertId(seq: number): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `sim-${crypto.randomUUID()}`;
  }
  return `sim-${Date.now()}-${seq}`;
}

export class LiveHootAdapter implements HootController {
  private readonly monitor: SoundMonitor;
  private readonly dispatcher: AlertDispatcher;
  private readonly db: HootDb;
  private readonly accountSync: AccountSync;
  private readonly win: Window | null;
  private readonly nav: Navigator | null;
  private readonly scheduleFrameFn: (cb: () => void) => number;
  private readonly cancelFrameFn: (id: number) => void;
  private readonly listeners = new Set<() => void>();
  private readonly dirtyFields = new Set<DirtyField>();
  private readonly falseAlarmDeltas = new Map<string, number>();

  private snapshot: HootSnapshot;
  private outputMode: OutputMode = 'visual';
  private standbyActive = false;
  private wakeLockActive = false;
  private offlineReady = false;
  private isOnline: boolean;
  private activeAlert: AlertEvent | null = null;
  private recentAlerts: AlertEvent[] = [];
  private accountState: AccountState;

  private pendingFrameId: number | null = null;
  private pendingFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  private simulatedSeq = 0;
  private disposed = false;
  private swControllerBound = false;
  private unsubscribeMonitor: (() => void) | null = null;
  private unsubscribeAlerts: (() => void) | null = null;
  private readonly hydrationPromise: Promise<void>;

  private readonly handleOnline = (): void => {
    if (this.disposed) return;
    this.isOnline = true;
    this.accountSync.setOnline(true);
    this.rebuildAndEmitImmediate();
  };

  private readonly handleOffline = (): void => {
    if (this.disposed) return;
    this.isOnline = false;
    this.accountSync.setOnline(false);
    this.rebuildAndEmitImmediate();
  };

  private readonly handleSwControllerChange = (): void => {
    if (this.disposed || this.offlineReady) return;
    this.offlineReady = true;
    this.rebuildAndEmitImmediate();
  };

  constructor(options: LiveHootAdapterOptions = {}) {
    this.win =
      options.windowTarget !== undefined
        ? options.windowTarget
        : typeof window !== 'undefined'
          ? window
          : null;
    this.nav =
      options.navigatorTarget !== undefined
        ? options.navigatorTarget
        : typeof navigator !== 'undefined'
          ? navigator
          : null;

    this.isOnline = resolveOnline(this.nav);

    this.scheduleFrameFn =
      options.scheduleFrame ??
      ((cb: () => void) => {
        if (this.win && typeof this.win.requestAnimationFrame === 'function') {
          return this.win.requestAnimationFrame(cb);
        }
        return setTimeout(cb, 16) as unknown as number;
      });

    this.cancelFrameFn =
      options.cancelFrame ??
      ((id: number) => {
        if (this.win && typeof this.win.cancelAnimationFrame === 'function') {
          this.win.cancelAnimationFrame(id);
          return;
        }
        clearTimeout(id as unknown as ReturnType<typeof setTimeout>);
      });

    this.monitor = options.monitor ?? new SoundMonitor();
    this.db = options.db ?? new HootDb();
    this.dispatcher =
      options.dispatcher ??
      new AlertDispatcher({
        onSelfMute: (durationMs) => this.monitor.activateSelfMute(durationMs),
        onWakeLockChange: (active) => {
          if (this.disposed || this.wakeLockActive === active) return;
          this.wakeLockActive = active;
          this.rebuildAndEmitImmediate();
        },
      });

    this.accountSync =
      options.accountSync ??
      new AccountSync({
        isOnline: () => this.isOnline,
        onStateChange: (nextAccount) => {
          if (this.disposed) return;
          this.accountState = nextAccount;
          this.rebuildAndEmitImmediate();
        },
        onRemoteHydrate: (payload) => {
          this.applyRemoteHydration(payload);
        },
      });

    this.accountState = this.accountSync.getState();
    this.snapshot = this.buildSnapshot();

    let prevMonitorState = this.monitor.getState();
    this.unsubscribeMonitor = this.monitor.subscribe(() => {
      if (this.disposed) return;
      const nextState = this.monitor.getState();
      const discreteChange =
        nextState.status !== prevMonitorState.status ||
        nextState.modelReady !== prevMonitorState.modelReady ||
        nextState.micError !== prevMonitorState.micError ||
        nextState.presetId !== prevMonitorState.presetId ||
        nextState.customFingerprint !== prevMonitorState.customFingerprint ||
        nextState.calibration.active !== prevMonitorState.calibration.active ||
        nextState.teach.active !== prevMonitorState.teach.active;
      prevMonitorState = nextState;

      if (discreteChange) {
        this.rebuildAndEmitImmediate();
      } else {
        this.scheduleThrottledEmit();
      }
    });

    this.unsubscribeAlerts = this.monitor.onAlert((alert) => {
      this.handleRealAlert(alert);
    });

    if (this.win) {
      this.win.addEventListener('online', this.handleOnline);
      this.win.addEventListener('offline', this.handleOffline);
    }

    this.hydrationPromise = this.hydrate();

    if (options.autoInitModel !== false) {
      void this.monitor.init().catch(() => undefined);
    }
  }

  getSnapshot = (): HootSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getMonitor(): SoundMonitor {
    return this.monitor;
  }

  whenHydrated(): Promise<void> {
    return this.hydrationPromise;
  }

  readonly actions: HootActions = {
    arm: async () => {
      if (this.disposed) return;
      await this.monitor.arm();
      if (
        !this.disposed &&
        this.monitor.getState().status !== 'error' &&
        this.dispatcher.getNotificationPermission() === 'default'
      ) {
        void this.dispatcher.requestNotificationPermission();
      }
    },

    disarm: () => {
      if (this.disposed) return;
      this.standbyActive = false;
      this.wakeLockActive = false;
      void this.dispatcher.setWakeLockDesired(false);
      void this.monitor.disarm();
      this.rebuildAndEmitImmediate();
    },

    calibrateRoom: async () => {
      if (this.disposed) return;
      const baseline = await this.monitor.calibrateRoom();
      if (this.disposed) return;
      if (!baseline) {
        const state = this.monitor.getState();
        const reason = state.micError?.message ?? state.modelError;
        if (reason) {
          throw new Error(reason);
        }
        return;
      }
      this.dirtyFields.add('baseline');
      void this.db.savePreferences({ baseline });
      this.rebuildAndEmitImmediate();
    },

    startTeachSound: async (label: string) => {
      if (this.disposed) return;
      const fp = await this.monitor.startTeachSound(label);
      if (this.disposed) return;
      if (!fp) {
        const state = this.monitor.getState();
        const reason = state.micError?.message ?? state.modelError;
        if (reason) {
          throw new Error(reason);
        }
        return;
      }
      if (fp.quality !== 'good') return;
      this.dirtyFields.add('customFingerprint');
      await this.db.saveCustomFingerprint(fp);
      void this.accountSync.syncCustomFingerprint(fp);
      this.rebuildAndEmitImmediate();
    },

    clearCustomSound: async () => {
      if (this.disposed) return;
      this.dirtyFields.add('customFingerprint');
      this.monitor.clearCustomSound();
      await this.db.saveCustomFingerprint(null);
      void this.accountSync.syncCustomFingerprint(null);
      this.rebuildAndEmitImmediate();
    },

    setPreset: (presetId: EnvironmentPresetId) => {
      if (this.disposed) return;
      this.dirtyFields.add('presetId');
      this.monitor.setPreset(presetId);
      void this.db.savePreferences({ presetId }).then((saved) => {
        void this.accountSync.syncPreferences(saved);
      });
      this.rebuildAndEmitImmediate();
    },

    setTriggerEnabled: (id: TriggerId, enabled: boolean) => {
      if (this.disposed) return;
      this.dirtyFields.add('enabledTriggers');
      this.monitor.setTriggerEnabled(id, enabled);
      void this.db.savePreferences({ enabledTriggers: { [id]: enabled } }).then((saved) => {
        void this.accountSync.syncPreferences(saved);
      });
      this.rebuildAndEmitImmediate();
    },

    setSensitivityOffset: (id: TriggerId, offset: number) => {
      if (this.disposed) return;
      this.dirtyFields.add('sensitivityOffsets');
      const clamped = this.monitor.setSensitivityOffset(id, clampSensitivity(offset));
      void this.db.savePreferences({ sensitivityOffsets: { [id]: clamped } }).then((saved) => {
        void this.accountSync.syncPreferences(saved);
      });
      this.rebuildAndEmitImmediate();
    },

    resetSensitivity: (id?: TriggerId) => {
      if (this.disposed) return;
      this.dirtyFields.add('sensitivityOffsets');
      this.monitor.resetSensitivity(id);
      const nextOffsets = this.monitor.getState().sensitivityOffsets;
      void this.db.savePreferences({ sensitivityOffsets: nextOffsets }).then((saved) => {
        void this.accountSync.syncPreferences(saved);
      });
      this.rebuildAndEmitImmediate();
    },

    setOutputMode: (mode: OutputMode) => {
      if (this.disposed) return;
      this.dirtyFields.add('outputMode');
      this.outputMode = mode;
      void this.db.savePreferences({ outputMode: mode }).then((saved) => {
        void this.accountSync.syncPreferences(saved);
      });
      this.rebuildAndEmitImmediate();
    },

    setStandbyActive: async (active: boolean) => {
      if (this.disposed) return;
      this.standbyActive = active;
      this.wakeLockActive = await this.dispatcher.setWakeLockDesired(active);
      if (this.disposed) return;
      this.rebuildAndEmitImmediate();
    },

    dismissActiveAlert: () => {
      if (this.disposed) return;
      this.activeAlert = null;
      this.dispatcher.dismiss();
      this.rebuildAndEmitImmediate();
    },

    markFalseAlarm: (alertId: string) => {
      if (this.disposed) return;
      const target = this.recentAlerts.find((evt) => evt.id === alertId);
      if (!target || target.markedFalseAlarm) return;

      this.dirtyFields.add('sensitivityOffsets');
      const { appliedDelta } = this.monitor.markFalseAlarm(target.triggerId, SENSITIVITY_STEP);
      this.falseAlarmDeltas.set(alertId, appliedDelta);

      this.recentAlerts = this.recentAlerts.map((evt) =>
        evt.id === alertId ? { ...evt, markedFalseAlarm: true } : evt,
      );
      if (this.activeAlert?.id === alertId) {
        this.activeAlert = { ...this.activeAlert, markedFalseAlarm: true };
      }

      const nextOffsets = this.monitor.getState().sensitivityOffsets;
      void this.db.setAlertFalseAlarm(alertId, true);
      void this.db.savePreferences({ sensitivityOffsets: nextOffsets }).then((saved) => {
        void this.accountSync.syncPreferences(saved);
      });
      if (!target.simulated) {
        void this.accountSync.syncAlertFalseAlarm(alertId, true);
      }

      this.rebuildAndEmitImmediate();
    },

    undoFalseAlarm: (alertId: string) => {
      if (this.disposed) return;
      const target = this.recentAlerts.find((evt) => evt.id === alertId);
      if (!target || !target.markedFalseAlarm) return;

      this.dirtyFields.add('sensitivityOffsets');
      const delta = this.falseAlarmDeltas.get(alertId) ?? SENSITIVITY_STEP;
      this.falseAlarmDeltas.delete(alertId);
      this.monitor.undoFalseAlarm(target.triggerId, delta);

      this.recentAlerts = this.recentAlerts.map((evt) =>
        evt.id === alertId ? { ...evt, markedFalseAlarm: false } : evt,
      );
      if (this.activeAlert?.id === alertId) {
        this.activeAlert = { ...this.activeAlert, markedFalseAlarm: false };
      }

      const nextOffsets = this.monitor.getState().sensitivityOffsets;
      void this.db.setAlertFalseAlarm(alertId, false);
      void this.db.savePreferences({ sensitivityOffsets: nextOffsets }).then((saved) => {
        void this.accountSync.syncPreferences(saved);
      });
      if (!target.simulated) {
        void this.accountSync.syncAlertFalseAlarm(alertId, false);
      }

      this.rebuildAndEmitImmediate();
    },

    clearLocalAlerts: async () => {
      if (this.disposed) return;
      this.dirtyFields.add('alertsCleared');
      this.activeAlert = null;
      this.recentAlerts = [];
      this.falseAlarmDeltas.clear();
      this.dispatcher.dismiss();
      await this.db.clearLocalAlerts();
      if (this.disposed) return;
      this.rebuildAndEmitImmediate();
    },

    triggerSimulatedAlert: (id: TriggerId) => {
      if (this.disposed) return;
      const monitorState = this.monitor.getState();
      const label =
        id === 'custom' && monitorState.customFingerprint
          ? monitorState.customFingerprint.label
          : TRIGGER_META[id].label;
      const event: AlertEvent = {
        id: createUniqueAlertId(++this.simulatedSeq),
        triggerId: id,
        label,
        timestampMs: Date.now(),
        confidence: 0.9,
        snrDb: 18.5,
        latencyMs: monitorState.liveYamnet?.latencyMs ?? 0,
        matchedLabel: label,
        explanation: `${label} (Test Alert)`,
        simulated: true,
      };
      this.activeAlert = event;
      this.recentAlerts = [event, ...this.recentAlerts].slice(0, MAX_LOCAL_ALERTS);
      void this.db.saveAlert(event);
      void this.dispatcher.dispatch(event, { outputMode: this.outputMode });
      this.rebuildAndEmitImmediate();
    },

    signInWithEmail: async (email: string, password: string) => {
      if (this.disposed) return;
      await this.accountSync.signInWithEmail(email, password);
      this.syncAccountSnapshot();
    },

    signUpWithEmail: async (email: string, password: string) => {
      if (this.disposed) return;
      await this.accountSync.signUpWithEmail(email, password);
      this.syncAccountSnapshot();
    },

    signOut: async () => {
      if (this.disposed) return;
      this.dirtyFields.add('cloudSyncConsent');
      await this.accountSync.signOut();
      await this.db.savePreferences({ cloudSyncConsent: false });
      this.syncAccountSnapshot();
    },

    setCloudSyncConsent: async (enabled: boolean) => {
      if (this.disposed) return;
      this.dirtyFields.add('cloudSyncConsent');
      const localSnapshot = this.buildCurrentLocalSnapshot();
      await this.accountSync.setCloudSyncConsent(enabled, localSnapshot);
      const actualConsent = this.accountSync.getState().cloudSyncConsent;
      await this.db.savePreferences({ cloudSyncConsent: actualConsent });
      this.syncAccountSnapshot();
    },

    exportUserData: async () => {
      const localSnapshot = this.buildCurrentLocalSnapshot();
      return this.accountSync.exportUserData(localSnapshot);
    },

    deleteCloudLogs: async () => {
      if (this.disposed) return;
      await this.accountSync.deleteCloudLogs();
      this.syncAccountSnapshot();
    },

    deleteAccount: async () => {
      if (this.disposed) return;
      await this.accountSync.deleteAccount();
      if (this.disposed) return;
      if (this.accountSync.getState().status === 'guest') {
        await this.actions.clearLocalAlerts();
        await this.db.savePreferences({ cloudSyncConsent: false });
      }
      this.syncAccountSnapshot();
    },
  };

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelScheduledFrame();

    if (this.win) {
      this.win.removeEventListener('online', this.handleOnline);
      this.win.removeEventListener('offline', this.handleOffline);
    }

    if (
      this.swControllerBound &&
      typeof this.nav?.serviceWorker?.removeEventListener === 'function'
    ) {
      this.nav.serviceWorker.removeEventListener(
        'controllerchange',
        this.handleSwControllerChange,
      );
      this.swControllerBound = false;
    }

    this.unsubscribeMonitor?.();
    this.unsubscribeMonitor = null;
    this.unsubscribeAlerts?.();
    this.unsubscribeAlerts = null;

    this.dispatcher.dispose();
    this.accountSync.dispose();
    this.db.close();
    void this.monitor.dispose();
    this.listeners.clear();
  }

  private async hydrate(): Promise<void> {
    try {
      const local = await this.db.loadAll();
      if (this.disposed) return;

      const prefs = local.preferences;
      this.accountSync.setLocalConsentHint(prefs.cloudSyncConsent);

      const monitorPatch: Parameters<SoundMonitor['loadPersistedConfig']>[0] = {};
      if (!this.dirtyFields.has('presetId')) {
        monitorPatch.presetId = prefs.presetId;
      }
      if (!this.dirtyFields.has('enabledTriggers')) {
        monitorPatch.enabledTriggers = prefs.enabledTriggers;
      }
      if (!this.dirtyFields.has('sensitivityOffsets')) {
        monitorPatch.sensitivityOffsets = prefs.sensitivityOffsets;
      }
      if (!this.dirtyFields.has('baseline') && prefs.baseline.calibratedAtMs > 0) {
        monitorPatch.baseline = prefs.baseline;
      }
      if (!this.dirtyFields.has('customFingerprint') && local.customFingerprint) {
        monitorPatch.customFingerprint = local.customFingerprint;
      }
      this.monitor.loadPersistedConfig(monitorPatch);

      if (!this.dirtyFields.has('outputMode')) {
        this.outputMode = prefs.outputMode;
      }
      if (!this.dirtyFields.has('alertsCleared') && local.recentAlerts.length > 0) {
        const merged = [...this.recentAlerts, ...local.recentAlerts];
        const seen = new Set<string>();
        this.recentAlerts = merged
          .filter((evt) => {
            if (seen.has(evt.id)) return false;
            seen.add(evt.id);
            return true;
          })
          .sort((a, b) => b.timestampMs - a.timestampMs)
          .slice(0, MAX_LOCAL_ALERTS);
      }

      this.rebuildAndEmitImmediate();
    } catch {
      // HootDb already degrades to in-memory; never block app startup
    }

    await this.checkOfflineReady();
    if (this.disposed) return;

    await this.accountSync.init();
    if (this.disposed) return;
    this.syncAccountSnapshot();
  }

  private async checkOfflineReady(): Promise<void> {
    if (!this.nav || !('serviceWorker' in this.nav) || !this.nav.serviceWorker) return;
    try {
      const sw = this.nav.serviceWorker;
      if (sw.controller) {
        this.offlineReady = true;
        this.rebuildAndEmitImmediate();
        return;
      }
      if (typeof sw.addEventListener === 'function' && !this.swControllerBound) {
        sw.addEventListener('controllerchange', this.handleSwControllerChange);
        this.swControllerBound = true;
      }
      const registration = await sw.getRegistration?.();
      if (this.disposed) return;
      if (registration?.active) {
        this.offlineReady = true;
        this.rebuildAndEmitImmediate();
        return;
      }
      if (typeof sw.ready?.then === 'function') {
        void sw.ready.then(
          (reg) => {
            if (this.disposed || this.offlineReady || !reg?.active) return;
            this.offlineReady = true;
            this.rebuildAndEmitImmediate();
          },
          () => undefined,
        );
      }
    } catch {
      // Service worker unavailable
    }
  }

  private applyRemoteHydration(payload: CloudHydrationPayload): void {
    if (this.disposed) return;

    const monitorPatch: Parameters<SoundMonitor['loadPersistedConfig']>[0] = {};
    const dbPatch: Parameters<HootDb['savePreferences']>[0] = { cloudSyncConsent: true };

    if (payload.preferences) {
      if (payload.preferences.presetId && !this.dirtyFields.has('presetId')) {
        monitorPatch.presetId = payload.preferences.presetId;
        dbPatch.presetId = payload.preferences.presetId;
      }
      if (payload.preferences.outputMode && !this.dirtyFields.has('outputMode')) {
        this.outputMode = payload.preferences.outputMode;
        dbPatch.outputMode = payload.preferences.outputMode;
      }
      if (payload.preferences.enabledTriggers && !this.dirtyFields.has('enabledTriggers')) {
        monitorPatch.enabledTriggers = payload.preferences.enabledTriggers;
        dbPatch.enabledTriggers = payload.preferences.enabledTriggers;
      }
      if (payload.preferences.sensitivityOffsets && !this.dirtyFields.has('sensitivityOffsets')) {
        monitorPatch.sensitivityOffsets = payload.preferences.sensitivityOffsets;
        dbPatch.sensitivityOffsets = payload.preferences.sensitivityOffsets;
      }
    }

    if (payload.customFingerprint && !this.dirtyFields.has('customFingerprint')) {
      monitorPatch.customFingerprint = payload.customFingerprint;
      void this.db.saveCustomFingerprint(payload.customFingerprint);
    }

    this.monitor.loadPersistedConfig(monitorPatch);
    void this.db.savePreferences(dbPatch);

    if (payload.recentAlerts.length > 0 && !this.dirtyFields.has('alertsCleared')) {
      const seen = new Set<string>();
      const merged = [...this.recentAlerts, ...payload.recentAlerts]
        .filter((evt) => {
          if (seen.has(evt.id)) return false;
          seen.add(evt.id);
          return true;
        })
        .sort((a, b) => b.timestampMs - a.timestampMs)
        .slice(0, MAX_LOCAL_ALERTS);
      this.recentAlerts = merged;
    }

    this.rebuildAndEmitImmediate();
  }

  private handleRealAlert(alert: AlertEvent): void {
    if (this.disposed) return;
    this.activeAlert = alert;
    this.recentAlerts = [
      alert,
      ...this.recentAlerts.filter((evt) => evt.id !== alert.id),
    ].slice(0, MAX_LOCAL_ALERTS);

    void this.db.saveAlert(alert);
    void this.dispatcher.dispatch(alert, { outputMode: this.outputMode });
    void this.accountSync.syncAlert(alert);
    this.rebuildAndEmitImmediate();
  }

  private buildCurrentLocalSnapshot(): LocalHootSnapshot {
    const monitorState = this.monitor.getState();
    const defaults = createDefaultLocalPreferences();
    const preferences: StoredLocalPreferences = {
      presetId: monitorState.presetId ?? defaults.presetId,
      outputMode: this.outputMode,
      enabledTriggers: { ...monitorState.enabledTriggers },
      sensitivityOffsets: { ...monitorState.sensitivityOffsets },
      baseline: monitorState.baseline,
      cloudSyncConsent: this.accountState.cloudSyncConsent,
      updatedAtMs: Date.now(),
    };
    return {
      preferences,
      customFingerprint: monitorState.customFingerprint,
      recentAlerts: this.recentAlerts,
    };
  }

  private buildSnapshot(): HootSnapshot {
    const m = this.monitor.getState();
    return {
      status: m.status,
      modelReady: m.modelReady,
      modelLoadMs: m.modelLoadMs,
      offlineReady: this.offlineReady,
      isOnline: this.isOnline,
      micError: mapMicError(m.micError),
      presetId: m.presetId,
      outputMode: this.outputMode,
      standbyActive: this.standbyActive,
      wakeLockActive: this.wakeLockActive,
      enabledTriggers: m.enabledTriggers,
      sensitivityOffsets: m.sensitivityOffsets,
      customFingerprint: m.customFingerprint,
      calibration: m.calibration,
      teach: m.teach,
      telemetry: mapTelemetry(m),
      activeAlert: this.activeAlert,
      recentAlerts: this.recentAlerts,
      account: this.accountState,
      isMock: false,
    };
  }

  private syncAccountSnapshot(): void {
    if (this.disposed) return;
    this.accountState = this.accountSync.getState();
    this.rebuildAndEmitImmediate();
  }

  private scheduleThrottledEmit(): void {
    if (this.disposed || this.pendingFrameId !== null || this.pendingFallbackTimer !== null) {
      return;
    }

    const isHidden =
      typeof document !== 'undefined' && document.visibilityState === 'hidden';
    if (isHidden) {
      this.pendingFallbackTimer = setTimeout(() => {
        this.pendingFallbackTimer = null;
        if (!this.disposed) {
          this.rebuildAndEmitImmediate();
        }
      }, 100);
      return;
    }

    this.pendingFrameId = this.scheduleFrameFn(() => {
      this.pendingFrameId = null;
      if (!this.disposed) {
        this.rebuildAndEmitImmediate();
      }
    });
  }

  private cancelScheduledFrame(): void {
    if (this.pendingFrameId !== null) {
      this.cancelFrameFn(this.pendingFrameId);
      this.pendingFrameId = null;
    }
    if (this.pendingFallbackTimer !== null) {
      clearTimeout(this.pendingFallbackTimer);
      this.pendingFallbackTimer = null;
    }
  }

  private rebuildAndEmitImmediate(): void {
    this.cancelScheduledFrame();
    this.snapshot = this.buildSnapshot();
    this.listeners.forEach((listener) => listener());
  }
}
