import { AlertDispatcher } from '../alerts/alertDispatcher';
import type { MicError, MicErrorCode } from '../audio/micStream';
import {
  getCategoryForTrigger,
  getTriggerMeta,
  getTriggersForCategory,
  isEmergencyTrigger,
  type AlertEvent,
  type EnvironmentPresetId,
  type ExtraLibraryTriggerId,
  type SoundCategoryId,
  type SuppressionStatus,
  type TriggerId,
} from '../audio/types';
import {
  DEFAULT_ALERT_DELIVERY,
  DEFAULT_DELIVERY_OVERRIDES,
  DEFAULT_PROFILES,
  DEFAULT_SNOOZE_STATE,
  resolveDeliveryForAlert,
  SENSITIVITY_MAX,
  SENSITIVITY_MIN,
  SENSITIVITY_STEP,
  type AccentColorId,
  type AccountState,
  type AlertDeliveryConfig,
  type DeliveryOverrides,
  type DeviceRole,
  type HistoryLimit,
  type HootActions,
  type HootController,
  type HootProfile,
  type HootSnapshot,
  type MicErrorState,
  type OutputMode,
  type QuietHoursConfig,
  type RelayMode,
  type RelayState,
  type SnoozeState,
  type TelemetrySnapshot,
} from '../contracts/hootContract';
import { DeviceRelay, normalizeRoomCode } from '../relay/deviceRelay';
import {
  createDefaultLocalPreferences,
  HootDb,
  type LocalHootSnapshot,
  type StoredLocalPreferences,
} from '../storage/hootDb';
import { AccountSync, type CloudHydrationPayload } from '../supabase/accountSync';
import { SoundMonitor, type SoundMonitorState } from './soundMonitor';

export const MAX_ACTIVE_ALERTS = 5;

export interface LiveHootAdapterOptions {
  monitor?: SoundMonitor;
  dispatcher?: AlertDispatcher;
  db?: HootDb;
  accountSync?: AccountSync;
  relay?: DeviceRelay;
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
  | 'customFingerprints'
  | 'alertsCleared'
  | 'cloudSyncConsent'
  | 'delivery'
  | 'deliveryOverrides'
  | 'profiles'
  | 'activeProfileId'
  | 'snooze'
  | 'ignoredYamnetClasses'
  | 'addedLibrarySounds'
  | 'accentColor'
  | 'showLiveHearingPill'
  | 'preventSleep'
  | 'historyLimit'
  | 'relayPreferences';

const EMPTY_SUPPRESSION: SuppressionStatus = {
  active: false,
  reason: null,
  matchedClass: null,
  score: 0,
  thresholdBoost: 0,
};

const ACCENT_HEX_MAP: Record<AccentColorId, string> = {
  amber: '#B45309',
  indigo: '#4338CA',
  sage: '#0F766E',
  coral: '#C2410C',
  ink: '#1C1917',
};

function clampSensitivity(value: number): number {
  return Math.max(SENSITIVITY_MIN, Math.min(SENSITIVITY_MAX, Number(value.toFixed(3))));
}

function parseMinutesOfDay(hhmm: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (!Number.isFinite(h) || !Number.isFinite(m) || h < 0 || h > 23 || m < 0 || m > 59) {
    return null;
  }
  return h * 60 + m;
}

export function isWithinQuietHours(quietHours: QuietHoursConfig, now = new Date()): boolean {
  if (!quietHours.enabled) return false;
  const startMin = parseMinutesOfDay(quietHours.start);
  const endMin = parseMinutesOfDay(quietHours.end);
  if (startMin === null || endMin === null || startMin === endMin) return false;

  const nowMin = now.getHours() * 60 + now.getMinutes();
  if (startMin < endMin) {
    return nowMin >= startMin && nowMin < endMin;
  }
  // Overnight span e.g. 22:00 -> 07:00
  return nowMin >= startMin || nowMin < endMin;
}

export function shouldSuppressAlertForSnooze(
  snooze: SnoozeState,
  triggerId: TriggerId,
  nowMs = Date.now(),
): boolean {
  const emergency = isEmergencyTrigger(triggerId);

  if (snooze.untilMs !== null && nowMs < snooze.untilMs) {
    if (!(emergency && snooze.allowEmergencies)) {
      return true;
    }
  }

  if (isWithinQuietHours(snooze.quietHours, new Date(nowMs))) {
    if (!(emergency && snooze.quietHours.allowEmergencies)) {
      return true;
    }
  }

  return false;
}

function getMicRecoveryHint(code: MicErrorCode): string {
  switch (code) {
    case 'permission_denied':
      return 'Allow microphone access in your browser site settings, then tap Start Listening again.';
    case 'no_device':
      return 'Connect a microphone or check your system audio input settings.';
    case 'not_supported':
      return 'Open HuliHoot over HTTPS (or localhost) in a modern browser with microphone support.';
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

const WAVE_BAR_COUNT = 48;
// Multi-cluster organic silhouette (3 dramatic peak lobes separated by low valleys, tapering at edges)
const WAVE_SILHOUETTE: readonly number[] = [
  0.14, 0.22, 0.34, 0.26, 0.44, 0.62, 0.84, 0.96, 0.78, 0.94, 0.68, 0.56,
  0.64, 0.46, 0.36, 0.58, 0.82, 0.66, 0.42, 0.26, 0.52, 0.76, 0.90, 0.68,
  0.96, 0.84, 0.56, 0.22, 0.14, 0.42, 0.64, 0.48, 0.34, 0.28, 0.56, 0.78,
  0.92, 1.00, 0.74, 0.90, 0.86, 0.62, 0.46, 0.52, 0.36, 0.28, 0.20, 0.12,
];

function computeWaveBands(state: SoundMonitorState, levelNormalized: number): readonly number[] {
  const dsp = state.liveDsp;
  if (!dsp) {
    return Array.from({ length: WAVE_BAR_COUNT }, () => 0);
  }
  const bands = dsp.bandDb;
  const floor = state.baseline.bandFloorDb;
  const hasBands = bands && bands.length >= 32 && floor && floor.length >= 32;
  const out: number[] = new Array(WAVE_BAR_COUNT);
  const phase = Math.floor((dsp.timestampMs / 85) % 32);
  const boostedLevel = Math.min(1, Math.pow(Math.max(0, levelNormalized), 0.62) * 1.15);

  for (let i = 0; i < WAVE_BAR_COUNT; i += 1) {
    let energy = boostedLevel;
    if (hasBands) {
      const bandIdx = (Math.floor((i * 32) / WAVE_BAR_COUNT) + phase) % 32;
      const excessDb = Math.max(0, bands[bandIdx] - floor[bandIdx]);
      const bandNorm = Math.min(1, Math.pow(Math.min(1, excessDb / 22), 0.58) * 1.18);
      energy = Math.min(1, bandNorm * 0.78 + boostedLevel * 0.42);
    }
    const shaped = energy * WAVE_SILHOUETTE[i];
    out[i] = Math.max(0.06, Math.min(1, Number(shaped.toFixed(3))));
  }
  return out;
}

function mapTelemetry(state: SoundMonitorState): TelemetrySnapshot {
  const rmsDb = state.liveDsp ? state.liveDsp.rmsDb : state.baseline.floorRmsDb;
  const snrDb = state.liveDsp ? state.liveDsp.effectiveSnrDb : 0;
  const levelNormalized = state.liveDsp
    ? Math.max(0, Math.min(1, (rmsDb + 80) / 65))
    : 0;
  const waveBands = computeWaveBands(state, levelNormalized);

  return {
    rmsDb,
    floorRmsDb: state.baseline.floorRmsDb,
    snrDb,
    levelNormalized,
    waveBands,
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

function cloneDefaultProfiles(): HootProfile[] {
  return DEFAULT_PROFILES.map((p) => ({
    ...p,
    enabledTriggers: { ...p.enabledTriggers },
    delivery: { ...p.delivery },
    ...(p.deliveryOverrides
      ? {
          deliveryOverrides: {
            categories: { ...p.deliveryOverrides.categories },
            triggers: { ...p.deliveryOverrides.triggers },
          },
        }
      : {}),
  }));
}

export class LiveHootAdapter implements HootController {
  private readonly monitor: SoundMonitor;
  private readonly dispatcher: AlertDispatcher;
  private readonly db: HootDb;
  private readonly accountSync: AccountSync;
  private readonly relay: DeviceRelay;
  private readonly win: Window | null;
  private readonly nav: Navigator | null;
  private readonly scheduleFrameFn: (cb: () => void) => number;
  private readonly cancelFrameFn: (id: number) => void;
  private readonly listeners = new Set<() => void>();
  private readonly dirtyFields = new Set<DirtyField>();
  private readonly falseAlarmDeltas = new Map<string, number>();
  private readonly autoDismissTimers = new Map<string, ReturnType<typeof setTimeout>>();

  private snapshot: HootSnapshot;
  private delivery: AlertDeliveryConfig = { ...DEFAULT_ALERT_DELIVERY };
  private deliveryOverrides: DeliveryOverrides = {
    categories: { ...DEFAULT_DELIVERY_OVERRIDES.categories },
    triggers: {},
  };
  private profiles: HootProfile[] = cloneDefaultProfiles();
  private activeProfileId = 'everyday';
  private snooze: SnoozeState = {
    ...DEFAULT_SNOOZE_STATE,
    quietHours: { ...DEFAULT_SNOOZE_STATE.quietHours },
  };
  private accentColor: AccentColorId = 'amber';
  private showLiveHearingPill = false;
  private preventSleep = true;
  private historyLimit: HistoryLimit = 200;
  private standbyActive = false;
  private wakeLockActive = false;
  private notificationPermission: NotificationPermission | 'unsupported' = 'unsupported';
  private offlineReady = false;
  private isOnline: boolean;
  private activeAlerts: AlertEvent[] = [];
  private recentAlerts: AlertEvent[] = [];
  private accountState: AccountState;
  private relayState: RelayState;

  private pendingFrameId: number | null = null;
  private pendingFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  private simulatedSeq = 0;
  private disposed = false;
  private swControllerBound = false;
  private unsubscribeMonitor: (() => void) | null = null;
  private unsubscribeAlerts: (() => void) | null = null;
  private unsubscribeRelayState: (() => void) | null = null;
  private unsubscribeRelayAlerts: (() => void) | null = null;
  private unsubscribeRelayDismiss: (() => void) | null = null;
  private readonly hydrationPromise: Promise<void>;

  private readonly handleOnline = (): void => {
    if (this.disposed) return;
    this.isOnline = true;
    this.accountSync.setOnline(true);
    void this.relay.reconnectIfNeeded();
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

  private readonly handleVisibilityChange = (): void => {
    if (this.disposed) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      const nextPerm = this.dispatcher.getNotificationPermission();
      if (nextPerm !== this.notificationPermission) {
        this.notificationPermission = nextPerm;
        this.rebuildAndEmitImmediate();
      }
      if (this.isOnline) {
        void this.relay.reconnectIfNeeded();
      }
      void this.syncWakeLock();
    }
  };

  private readonly handleSwMessage = (event: MessageEvent): void => {
    if (this.disposed) return;
    const data = event?.data as
      | { type?: string; alertId?: string | null; minutes?: number }
      | null
      | undefined;
    if (!data?.type) return;
    if (data.type === 'HOOT_STOP_LISTENING') {
      this.actions.disarm();
    } else if (data.type === 'HOOT_DISMISS_ALERT') {
      if (typeof data.alertId === 'string' && data.alertId) {
        this.actions.dismissAlert(data.alertId);
      } else {
        this.actions.dismissActiveAlert();
      }
    } else if (data.type === 'HOOT_SNOOZE') {
      const minutes =
        typeof data.minutes === 'number' && Number.isFinite(data.minutes) && data.minutes > 0
          ? data.minutes
          : 15;
      this.actions.snoozeFor(minutes);
      if (typeof data.alertId === 'string' && data.alertId) {
        this.actions.dismissAlert(data.alertId);
      }
    }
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
        onUserChange: (userId) => {
          if (this.disposed) return;
          void this.relay.setAccountContext(userId);
        },
      });

    this.relay =
      options.relay ??
      new DeviceRelay({
        getSupabaseClient: () => this.accountSync.getRealtimeClient(),
      });

    this.accountState = this.accountSync.getState();
    this.relayState = this.relay.getState();
    this.notificationPermission = this.dispatcher.getNotificationPermission();
    this.snapshot = this.buildSnapshot();

    this.unsubscribeRelayState = this.relay.subscribe((nextRelay) => {
      if (this.disposed) return;
      this.relayState = nextRelay;
      void this.syncWakeLock();
      this.rebuildAndEmitImmediate();
    });

    this.unsubscribeRelayAlerts = this.relay.onRemoteAlert((remoteAlert) => {
      this.handleRemoteAlert(remoteAlert);
    });

    this.unsubscribeRelayDismiss = this.relay.onRemoteDismiss((dismissEvent) => {
      if (this.disposed) return;
      if (dismissEvent.scope === 'all') {
        this.applyDismissAllAlerts(false);
      } else {
        this.applyDismissAlert(dismissEvent.alertId, false);
      }
    });

    let prevMonitorState = this.monitor.getState();
    this.unsubscribeMonitor = this.monitor.subscribe(() => {
      if (this.disposed) return;
      const nextState = this.monitor.getState();
      const isListeningNow =
        nextState.status === 'listening' ||
        nextState.status === 'calibrating' ||
        nextState.status === 'teaching';
      const wasListening =
        prevMonitorState.status === 'listening' ||
        prevMonitorState.status === 'calibrating' ||
        prevMonitorState.status === 'teaching';
      if (isListeningNow !== wasListening) {
        this.relay.setListening(isListeningNow);
        void this.syncWakeLock();
      }

      const discreteChange =
        nextState.status !== prevMonitorState.status ||
        nextState.modelReady !== prevMonitorState.modelReady ||
        nextState.micError !== prevMonitorState.micError ||
        nextState.presetId !== prevMonitorState.presetId ||
        nextState.customFingerprints !== prevMonitorState.customFingerprints ||
        nextState.calibration.active !== prevMonitorState.calibration.active ||
        nextState.teach.active !== prevMonitorState.teach.active ||
        nextState.micCheck.active !== prevMonitorState.micCheck.active ||
        nextState.micCheck.progress !== prevMonitorState.micCheck.progress ||
        nextState.micCheck.clip !== prevMonitorState.micCheck.clip;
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

    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', this.handleVisibilityChange);
    }

    if (typeof this.nav?.serviceWorker?.addEventListener === 'function') {
      this.nav.serviceWorker.addEventListener('message', this.handleSwMessage);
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

  getRelay(): DeviceRelay {
    return this.relay;
  }

  whenHydrated(): Promise<void> {
    return this.hydrationPromise;
  }

  readonly actions: HootActions = {
    arm: async () => {
      if (this.disposed || this.relayState.role === 'receiver') return;
      await this.monitor.arm();
      if (!this.disposed && this.monitor.getState().status !== 'error') {
        void this.syncWakeLock();
        if (this.dispatcher.getNotificationPermission() === 'default') {
          void this.actions.requestNotificationPermission();
        }
      }
    },

    disarm: () => {
      if (this.disposed) return;
      this.standbyActive = false;
      void this.dispatcher.clearListeningNotification();
      void this.monitor.disarm();
      void this.syncWakeLock(true);
      this.rebuildAndEmitImmediate();
    },

    calibrateRoom: async () => {
      if (this.disposed) return;
      if (this.relayState.role === 'receiver') {
        throw new Error('Microphone is off in Receiver Only mode.');
      }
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

    startMicCheck: async () => {
      if (this.disposed) return;
      if (this.relayState.role === 'receiver') {
        throw new Error('Microphone is off in Receiver Only mode.');
      }
      const clip = await this.monitor.startMicCheck(3000);
      if (this.disposed) return;
      if (!clip) {
        const state = this.monitor.getState();
        const reason = state.micError?.message ?? state.modelError;
        if (reason) {
          throw new Error(reason);
        }
        return;
      }
      this.rebuildAndEmitImmediate();
    },

    clearMicCheck: () => {
      if (this.disposed) return;
      this.monitor.clearMicCheck();
      this.rebuildAndEmitImmediate();
    },

    muteForPlayback: (durationMs: number) => {
      if (this.disposed) return;
      this.monitor.activateSelfMute(Math.max(400, durationMs));
    },

    startTeachSound: async (label: string, icon?: string) => {
      if (this.disposed) return;
      if (this.relayState.role === 'receiver') {
        throw new Error('Microphone is off in Receiver Only mode.');
      }
      const fp = await this.monitor.startTeachSound(label, 2000, icon);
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
      this.dirtyFields.add('customFingerprints');
      const allFps = this.monitor.getState().customFingerprints;
      await this.db.saveCustomFingerprints(allFps);
      void this.accountSync.syncCustomFingerprint(fp);
      this.rebuildAndEmitImmediate();
    },

    deleteCustomSound: async (id: string) => {
      if (this.disposed) return;
      this.dirtyFields.add('customFingerprints');
      this.monitor.removeCustomSound(id);
      const allFps = this.monitor.getState().customFingerprints;
      await this.db.saveCustomFingerprints(allFps);
      void this.accountSync.deleteCustomFingerprint(id);
      this.rebuildAndEmitImmediate();
    },

    renameCustomSound: async (id: string, label: string, icon?: string) => {
      if (this.disposed) return;
      this.dirtyFields.add('customFingerprints');
      const updated = this.monitor.renameCustomSound(id, label, icon);
      await this.db.saveCustomFingerprints(updated);
      const target = updated.find((fp) => fp.id === id);
      if (target) {
        void this.accountSync.syncCustomFingerprint(target);
      }
      this.rebuildAndEmitImmediate();
    },

    setCustomSoundEnabled: (id: string, enabled: boolean) => {
      if (this.disposed) return;
      this.dirtyFields.add('customFingerprints');
      this.dirtyFields.add('enabledTriggers');
      const updated = this.monitor.setCustomSoundEnabled(id, enabled);
      void this.db.saveCustomFingerprints(updated);
      void this.db.savePreferences({ enabledTriggers: { [`custom:${id}`]: enabled } }).then((saved) => {
        void this.accountSync.syncPreferences(saved);
      });
      this.rebuildAndEmitImmediate();
    },

    clearCustomSound: async () => {
      if (this.disposed) return;
      this.dirtyFields.add('customFingerprints');
      this.monitor.clearCustomSound();
      await this.db.saveCustomFingerprints([]);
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

    setCategoryEnabled: (categoryId: SoundCategoryId, enabled: boolean) => {
      if (this.disposed) return;
      this.dirtyFields.add('enabledTriggers');
      const triggers = getTriggersForCategory(categoryId);
      const patch: Record<string, boolean> = {};
      for (const def of triggers) {
        this.monitor.setTriggerEnabled(def.id, enabled);
        patch[def.id] = enabled;
      }
      if (categoryId === 'custom') {
        for (const fp of this.monitor.getState().customFingerprints) {
          this.monitor.setCustomSoundEnabled(fp.id, enabled);
          patch[`custom:${fp.id}`] = enabled;
        }
        patch.custom = enabled;
        this.monitor.setTriggerEnabled('custom', enabled);
      }
      void this.db.savePreferences({ enabledTriggers: patch }).then((saved) => {
        void this.accountSync.syncPreferences(saved);
      });
      this.rebuildAndEmitImmediate();
    },

    addLibrarySound: (id: ExtraLibraryTriggerId) => {
      if (this.disposed) return;
      this.dirtyFields.add('addedLibrarySounds');
      this.dirtyFields.add('enabledTriggers');
      const current = this.monitor.getState().addedLibrarySounds;
      const next = Array.from(new Set([...current, id]));
      this.monitor.setAddedLibrarySounds(next);
      this.monitor.setTriggerEnabled(id, true);
      void this.db
        .savePreferences({ addedLibrarySounds: next, enabledTriggers: { [id]: true } })
        .then((saved) => {
          void this.accountSync.syncPreferences(saved);
        });
      this.rebuildAndEmitImmediate();
    },

    removeLibrarySound: (id: ExtraLibraryTriggerId) => {
      if (this.disposed) return;
      this.dirtyFields.add('addedLibrarySounds');
      this.dirtyFields.add('enabledTriggers');
      const current = this.monitor.getState().addedLibrarySounds;
      const next = current.filter((item) => item !== id);
      this.monitor.setAddedLibrarySounds(next);
      this.monitor.setTriggerEnabled(id, false);
      void this.db
        .savePreferences({ addedLibrarySounds: next, enabledTriggers: { [id]: false } })
        .then((saved) => {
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
      this.dirtyFields.add('delivery');
      this.delivery = {
        ...this.delivery,
        chimeEnabled: mode === 'chime',
      };
      void this.db
        .savePreferences({ outputMode: mode, delivery: this.delivery })
        .then((saved) => {
          void this.accountSync.syncPreferences(saved);
        });
      this.rebuildAndEmitImmediate();
    },

    updateDelivery: (patch: Partial<AlertDeliveryConfig>) => {
      if (this.disposed) return;
      this.dirtyFields.add('delivery');
      this.dirtyFields.add('outputMode');
      this.delivery = { ...this.delivery, ...patch };
      if (typeof patch.cooldownSec === 'number' && Number.isFinite(patch.cooldownSec)) {
        this.monitor.setCooldownMs(Math.max(0, patch.cooldownSec * 1000));
      }
      if (patch.osNotification === true && this.dispatcher.getNotificationPermission() === 'default') {
        void this.actions.requestNotificationPermission();
      }
      const nextOutputMode: OutputMode = this.delivery.chimeEnabled ? 'chime' : 'visual';
      void this.db
        .savePreferences({ delivery: this.delivery, outputMode: nextOutputMode })
        .then((saved) => {
          void this.accountSync.syncPreferences(saved);
        });
      this.rebuildAndEmitImmediate();
    },

    setCategoryDeliveryOverride: (
      categoryId: SoundCategoryId,
      patch: Partial<AlertDeliveryConfig> | null,
    ) => {
      if (this.disposed) return;
      this.dirtyFields.add('deliveryOverrides');
      const nextCategories = { ...this.deliveryOverrides.categories };
      if (patch === null) {
        delete nextCategories[categoryId];
      } else {
        nextCategories[categoryId] = { ...(nextCategories[categoryId] ?? {}), ...patch };
      }
      this.deliveryOverrides = {
        ...this.deliveryOverrides,
        categories: nextCategories,
      };
      void this.db
        .savePreferences({ deliveryOverrides: this.deliveryOverrides })
        .then((saved) => {
          void this.accountSync.syncPreferences(saved);
        });
      this.rebuildAndEmitImmediate();
    },

    setTriggerDeliveryOverride: (
      triggerId: TriggerId,
      patch: Partial<AlertDeliveryConfig> | null,
    ) => {
      if (this.disposed) return;
      this.dirtyFields.add('deliveryOverrides');
      const nextTriggers = { ...this.deliveryOverrides.triggers };
      if (patch === null) {
        delete nextTriggers[triggerId];
      } else {
        nextTriggers[triggerId] = { ...(nextTriggers[triggerId] ?? {}), ...patch };
      }
      this.deliveryOverrides = {
        ...this.deliveryOverrides,
        triggers: nextTriggers,
      };
      void this.db
        .savePreferences({ deliveryOverrides: this.deliveryOverrides })
        .then((saved) => {
          void this.accountSync.syncPreferences(saved);
        });
      this.rebuildAndEmitImmediate();
    },

    clearDeliveryOverrides: () => {
      if (this.disposed) return;
      this.dirtyFields.add('deliveryOverrides');
      this.deliveryOverrides = { categories: {}, triggers: {} };
      void this.db
        .savePreferences({ deliveryOverrides: this.deliveryOverrides })
        .then((saved) => {
          void this.accountSync.syncPreferences(saved);
        });
      this.rebuildAndEmitImmediate();
    },

    testAlertDelivery: (triggerId?: TriggerId) => {
      this.actions.triggerSimulatedAlert(triggerId ?? 'doorbell');
    },

    requestNotificationPermission: async () => {
      if (this.disposed) return this.notificationPermission;
      const perm = await this.dispatcher.requestNotificationPermission();
      if (this.disposed) return perm;
      this.notificationPermission = perm;
      this.rebuildAndEmitImmediate();
      return perm;
    },

    sendTestSystemNotification: async () => {
      if (this.disposed) return false;
      if (this.dispatcher.getNotificationPermission() === 'default') {
        await this.actions.requestNotificationPermission();
      }
      if (this.disposed) return false;
      const perm = this.dispatcher.getNotificationPermission();
      if (perm !== this.notificationPermission) {
        this.notificationPermission = perm;
        this.rebuildAndEmitImmediate();
      }
      if (perm !== 'granted') return false;
      const meta = getTriggerMeta('doorbell', this.monitor.getState().customFingerprints);
      const testEvent: AlertEvent = {
        id: createUniqueAlertId(++this.simulatedSeq),
        triggerId: 'doorbell',
        categoryId: meta.categoryId,
        label: meta.label,
        timestampMs: Date.now(),
        confidence: 0.95,
        snrDb: 18.5,
        latencyMs: 0,
        matchedLabel: meta.label,
        explanation: `${meta.label} (System Notification Test)`,
        simulated: true,
      };
      return this.dispatcher.sendSystemNotification(testEvent, {
        ...this.delivery,
        osNotification: true,
      });
    },

    setPreventSleep: (enabled: boolean) => {
      if (this.disposed) return;
      this.dirtyFields.add('preventSleep');
      this.preventSleep = enabled;
      void this.db.savePreferences({ preventSleep: enabled });
      void this.syncWakeLock();
      this.rebuildAndEmitImmediate();
    },

    setStandbyActive: async (active: boolean) => {
      if (this.disposed) return;
      this.standbyActive = active;
      await this.syncWakeLock();
      if (this.disposed) return;
      this.rebuildAndEmitImmediate();
    },

    dismissAlert: (alertId: string) => {
      if (this.disposed) return;
      this.applyDismissAlert(alertId, true);
    },

    dismissAllAlerts: () => {
      if (this.disposed) return;
      this.applyDismissAllAlerts(true);
    },

    dismissActiveAlert: () => {
      if (this.disposed) return;
      const head = this.activeAlerts[0];
      if (head) {
        this.actions.dismissAlert(head.id);
      } else {
        this.dispatcher.dismiss();
        this.rebuildAndEmitImmediate();
      }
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
      this.activeAlerts = this.activeAlerts.map((evt) =>
        evt.id === alertId ? { ...evt, markedFalseAlarm: true } : evt,
      );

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
      this.activeAlerts = this.activeAlerts.map((evt) =>
        evt.id === alertId ? { ...evt, markedFalseAlarm: false } : evt,
      );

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

    deleteLocalAlert: async (alertId: string) => {
      if (this.disposed) return;
      this.clearAutoDismissTimer(alertId);
      this.activeAlerts = this.activeAlerts.filter((evt) => evt.id !== alertId);
      this.recentAlerts = this.recentAlerts.filter((evt) => evt.id !== alertId);
      this.falseAlarmDeltas.delete(alertId);
      await this.db.deleteLocalAlert(alertId);
      if (this.disposed) return;
      this.rebuildAndEmitImmediate();
    },

    clearLocalAlerts: async () => {
      if (this.disposed) return;
      this.dirtyFields.add('alertsCleared');
      this.clearAllAutoDismissTimers();
      this.activeAlerts = [];
      this.recentAlerts = [];
      this.falseAlarmDeltas.clear();
      this.dispatcher.dismiss();
      await this.db.clearLocalAlerts();
      if (this.disposed) return;
      this.rebuildAndEmitImmediate();
    },

    setHistoryLimit: (limit: HistoryLimit) => {
      if (this.disposed) return;
      this.dirtyFields.add('historyLimit');
      this.historyLimit = limit;
      if (this.recentAlerts.length > limit) {
        this.recentAlerts = this.recentAlerts.slice(0, limit);
      }
      void this.db.savePreferences({ historyLimit: limit }).then((saved) => {
        void this.accountSync.syncPreferences(saved);
      });
      this.rebuildAndEmitImmediate();
    },

    triggerSimulatedAlert: (id: TriggerId) => {
      if (this.disposed) return;
      const monitorState = this.monitor.getState();
      const meta = getTriggerMeta(id, monitorState.customFingerprints);
      const event: AlertEvent = {
        id: createUniqueAlertId(++this.simulatedSeq),
        triggerId: id,
        categoryId: meta.categoryId,
        label: meta.label,
        timestampMs: Date.now(),
        confidence: 0.9,
        snrDb: 18.5,
        latencyMs: monitorState.liveYamnet?.latencyMs ?? 0,
        matchedLabel: meta.label,
        explanation: `${meta.label} (Test Alert)`,
        simulated: true,
      };
      this.enqueueAndDispatchAlert(event, { publishToRelay: true, syncToCloud: false });
    },

    selectProfile: (profileId: string) => {
      if (this.disposed) return;
      const profile = this.profiles.find((p) => p.id === profileId);
      if (!profile) return;

      this.dirtyFields.add('activeProfileId');
      this.dirtyFields.add('presetId');
      this.dirtyFields.add('enabledTriggers');
      this.dirtyFields.add('delivery');
      this.dirtyFields.add('outputMode');

      this.activeProfileId = profile.id;
      const preserveOsNotif = profile.builtIn
        ? {
            osNotification: this.delivery.osNotification,
            osNotificationSound: this.delivery.osNotificationSound,
            osNotificationStack: this.delivery.osNotificationStack,
          }
        : {};
      this.delivery = { ...profile.delivery, ...preserveOsNotif };
      if (profile.deliveryOverrides) {
        this.dirtyFields.add('deliveryOverrides');
        this.deliveryOverrides = profile.builtIn
          ? {
              categories: {
                ...profile.deliveryOverrides.categories,
                ...this.deliveryOverrides.categories,
              },
              triggers: {
                ...profile.deliveryOverrides.triggers,
                ...this.deliveryOverrides.triggers,
              },
            }
          : {
              categories: { ...profile.deliveryOverrides.categories },
              triggers: { ...profile.deliveryOverrides.triggers },
            };
      }

      this.monitor.setPreset(profile.presetId);
      this.monitor.setCooldownMs(Math.max(0, profile.delivery.cooldownSec * 1000));
      for (const [tid, enabled] of Object.entries(profile.enabledTriggers)) {
        this.monitor.setTriggerEnabled(tid, enabled);
      }

      void this.db
        .savePreferences({
          activeProfileId: profile.id,
          presetId: profile.presetId,
          enabledTriggers: profile.enabledTriggers,
          delivery: this.delivery,
          deliveryOverrides: this.deliveryOverrides,
          outputMode: this.delivery.chimeEnabled ? 'chime' : 'visual',
        })
        .then((saved) => {
          void this.accountSync.syncPreferences(saved);
        });
      this.rebuildAndEmitImmediate();
    },

    saveCustomProfile: (profile: Omit<HootProfile, 'builtIn'>) => {
      if (this.disposed) return;
      this.dirtyFields.add('profiles');
      const cleanProfile: HootProfile = {
        ...profile,
        builtIn: false,
        enabledTriggers: { ...profile.enabledTriggers },
        delivery: { ...profile.delivery },
      };
      const exists = this.profiles.some((p) => p.id === cleanProfile.id);
      this.profiles = exists
        ? this.profiles.map((p) => (p.id === cleanProfile.id ? cleanProfile : p))
        : [...this.profiles, cleanProfile];
      void this.db.savePreferences({ profiles: this.profiles }).then((saved) => {
        void this.accountSync.syncPreferences(saved);
      });
      this.rebuildAndEmitImmediate();
    },

    deleteCustomProfile: (profileId: string) => {
      if (this.disposed) return;
      const target = this.profiles.find((p) => p.id === profileId);
      if (!target || target.builtIn) return;
      this.dirtyFields.add('profiles');
      this.profiles = this.profiles.filter((p) => p.id !== profileId);
      if (this.activeProfileId === profileId) {
        this.activeProfileId = 'everyday';
      }
      void this.db
        .savePreferences({ profiles: this.profiles, activeProfileId: this.activeProfileId })
        .then((saved) => {
          void this.accountSync.syncPreferences(saved);
        });
      this.rebuildAndEmitImmediate();
    },

    snoozeFor: (minutes: number, allowEmergencies?: boolean) => {
      if (this.disposed) return;
      this.dirtyFields.add('snooze');
      const clampedMinutes = Math.max(1, minutes);
      this.snooze = {
        ...this.snooze,
        untilMs: Date.now() + clampedMinutes * 60_000,
        allowEmergencies: allowEmergencies ?? this.snooze.allowEmergencies,
      };
      void this.db.savePreferences({ snooze: this.snooze });
      this.rebuildAndEmitImmediate();
    },

    cancelSnooze: () => {
      if (this.disposed) return;
      this.dirtyFields.add('snooze');
      this.snooze = { ...this.snooze, untilMs: null };
      void this.db.savePreferences({ snooze: this.snooze });
      this.rebuildAndEmitImmediate();
    },

    updateQuietHours: (patch: Partial<QuietHoursConfig>) => {
      if (this.disposed) return;
      this.dirtyFields.add('snooze');
      this.snooze = {
        ...this.snooze,
        quietHours: { ...this.snooze.quietHours, ...patch },
      };
      void this.db.savePreferences({ snooze: this.snooze });
      this.rebuildAndEmitImmediate();
    },

    addIgnoredYamnetClass: (className: string) => {
      if (this.disposed) return;
      const trimmed = className.trim();
      if (!trimmed) return;
      this.dirtyFields.add('ignoredYamnetClasses');
      const next = Array.from(new Set([...this.monitor.getState().ignoredYamnetClasses, trimmed]));
      this.monitor.setIgnoredYamnetClasses(next);
      void this.db.savePreferences({ ignoredYamnetClasses: next }).then((saved) => {
        void this.accountSync.syncPreferences(saved);
      });
      this.rebuildAndEmitImmediate();
    },

    removeIgnoredYamnetClass: (className: string) => {
      if (this.disposed) return;
      this.dirtyFields.add('ignoredYamnetClasses');
      const next = this.monitor.getState().ignoredYamnetClasses.filter((c) => c !== className);
      this.monitor.setIgnoredYamnetClasses(next);
      void this.db.savePreferences({ ignoredYamnetClasses: next }).then((saved) => {
        void this.accountSync.syncPreferences(saved);
      });
      this.rebuildAndEmitImmediate();
    },

    clearIgnoredYamnetClasses: () => {
      if (this.disposed) return;
      this.dirtyFields.add('ignoredYamnetClasses');
      this.monitor.setIgnoredYamnetClasses([]);
      void this.db.savePreferences({ ignoredYamnetClasses: [] }).then((saved) => {
        void this.accountSync.syncPreferences(saved);
      });
      this.rebuildAndEmitImmediate();
    },

    setAccentColor: (accent: AccentColorId) => {
      if (this.disposed) return;
      this.dirtyFields.add('accentColor');
      this.accentColor = accent;
      void this.db.savePreferences({ accentColor: accent }).then((saved) => {
        void this.accountSync.syncPreferences(saved);
      });
      this.rebuildAndEmitImmediate();
    },

    setShowLiveHearingPill: (show: boolean) => {
      if (this.disposed) return;
      this.dirtyFields.add('showLiveHearingPill');
      this.showLiveHearingPill = show;
      void this.db.savePreferences({ showLiveHearingPill: show });
      this.rebuildAndEmitImmediate();
    },

    setRelayRole: (role: DeviceRole) => {
      if (this.disposed) return;
      this.dirtyFields.add('relayPreferences');
      this.relay.setRole(role);
      if (role === 'receiver') {
        const monitorStatus = this.monitor.getState().status;
        if (monitorStatus !== 'idle' && monitorStatus !== 'error') {
          void this.dispatcher.clearListeningNotification();
          void this.monitor.disarm();
        }
      }
      void this.db.savePreferences({ relayPreferences: { role } });
    },

    setRelayDeviceName: (name: string) => {
      if (this.disposed) return;
      this.dirtyFields.add('relayPreferences');
      this.relay.setDeviceName(name);
      void this.db.savePreferences({ relayPreferences: { deviceName: name } });
    },

    setRelayMode: (mode: RelayMode) => {
      if (this.disposed) return;
      this.dirtyFields.add('relayPreferences');
      if (mode === 'account') {
        void this.db.savePreferences({ relayPreferences: { autoPairEnabled: true } });
      } else if (mode === 'off') {
        void this.db.savePreferences({ relayPreferences: { autoPairEnabled: false } });
      }
      void this.relay.setMode(mode);
    },

    setAutoPairEnabled: (enabled: boolean) => {
      if (this.disposed) return;
      this.dirtyFields.add('relayPreferences');
      void this.db.savePreferences({ relayPreferences: { autoPairEnabled: enabled } });
      void this.relay.setAutoPairEnabled(enabled);
    },

    createRelayRoom: async () => {
      if (this.disposed) return '';
      return this.relay.createRoom();
    },

    joinRelayRoom: async (code: string) => {
      if (this.disposed) return;
      await this.relay.joinRoom(code);
    },

    leaveRelayRoom: () => {
      if (this.disposed) return;
      void this.relay.leaveRoom();
    },

    setMuteLocalWhileRelaying: (mute: boolean) => {
      if (this.disposed) return;
      this.dirtyFields.add('relayPreferences');
      this.relay.setMuteLocalWhileRelaying(mute);
      void this.db.savePreferences({ relayPreferences: { muteLocalWhileRelaying: mute } });
    },

    signInWithEmail: async (
      email: string,
      password: string,
      options?: { autoEnableSync?: boolean },
    ) => {
      if (this.disposed) return;
      await this.accountSync.signInWithEmail(email, password);
      this.syncAccountSnapshot();
      if (!this.disposed && this.accountSync.getState().status === 'authenticated') {
        this.dirtyFields.add('relayPreferences');
        await this.relay.setAutoPairEnabled(true);
        await this.relay.setAccountContext(this.accountSync.getUserId());
        void this.db.savePreferences({ relayPreferences: { autoPairEnabled: true } });
        if (options?.autoEnableSync && !this.accountSync.getState().cloudSyncConsent) {
          await this.actions.setCloudSyncConsent(true);
        }
      }
    },

    signUpWithEmail: async (email: string, password: string) => {
      if (this.disposed) return;
      await this.accountSync.signUpWithEmail(email, password);
      this.syncAccountSnapshot();
      if (!this.disposed && this.accountSync.getState().status === 'authenticated') {
        this.dirtyFields.add('relayPreferences');
        await this.relay.setAutoPairEnabled(true);
        await this.relay.setAccountContext(this.accountSync.getUserId());
        void this.db.savePreferences({ relayPreferences: { autoPairEnabled: true } });
        if (!this.accountSync.getState().cloudSyncConsent) {
          await this.actions.setCloudSyncConsent(true);
        }
      }
    },

    signOut: async () => {
      if (this.disposed) return;
      this.dirtyFields.add('cloudSyncConsent');
      this.dirtyFields.add('relayPreferences');
      await this.accountSync.signOut();
      await this.relay.setAccountContext(null);
      await this.relay.setAutoPairEnabled(true);
      await this.db.savePreferences({
        cloudSyncConsent: false,
        relayPreferences: { autoPairEnabled: true },
      });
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

    clearAccountNotice: () => {
      if (this.disposed) return;
      this.accountSync.clearNotice();
      this.syncAccountSnapshot();
    },

    resetPreferences: async () => {
      if (this.disposed) return;
      const defaults = createDefaultLocalPreferences();
      this.monitor.setPreset(defaults.presetId);
      for (const [id, enabled] of Object.entries(defaults.enabledTriggers)) {
        this.monitor.setTriggerEnabled(id as TriggerId, enabled);
      }
      this.monitor.resetSensitivity();
      this.monitor.setIgnoredYamnetClasses([]);
      this.monitor.setAddedLibrarySounds([]);
      this.delivery = { ...defaults.delivery };
      this.deliveryOverrides = { categories: {}, triggers: {} };
      this.profiles = defaults.profiles.map((p) => ({ ...p }));
      this.activeProfileId = defaults.activeProfileId;
      this.accentColor = defaults.accentColor;
      this.historyLimit = defaults.historyLimit;
      this.preventSleep = defaults.preventSleep;
      this.syncWakeLock();
      this.rebuildAndEmitImmediate();
      const saved = await this.db.savePreferences({
        presetId: defaults.presetId,
        outputMode: defaults.outputMode,
        enabledTriggers: { ...defaults.enabledTriggers },
        sensitivityOffsets: {},
        delivery: { ...defaults.delivery },
        deliveryOverrides: { categories: {}, triggers: {} },
        profiles: this.profiles,
        activeProfileId: defaults.activeProfileId,
        ignoredYamnetClasses: [],
        addedLibrarySounds: [],
        accentColor: defaults.accentColor,
        historyLimit: defaults.historyLimit,
        preventSleep: defaults.preventSleep,
      });
      void this.accountSync.syncPreferences(saved);
    },
  };

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelScheduledFrame();
    this.clearAllAutoDismissTimers();

    if (this.win) {
      this.win.removeEventListener('online', this.handleOnline);
      this.win.removeEventListener('offline', this.handleOffline);
    }

    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    }

    if (typeof this.nav?.serviceWorker?.removeEventListener === 'function') {
      this.nav.serviceWorker.removeEventListener('message', this.handleSwMessage);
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
    this.unsubscribeRelayState?.();
    this.unsubscribeRelayState = null;
    this.unsubscribeRelayAlerts?.();
    this.unsubscribeRelayAlerts = null;
    this.unsubscribeRelayDismiss?.();
    this.unsubscribeRelayDismiss = null;

    this.relay.dispose();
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
      if (!this.dirtyFields.has('addedLibrarySounds')) {
        monitorPatch.addedLibrarySounds = prefs.addedLibrarySounds;
      }
      if (!this.dirtyFields.has('ignoredYamnetClasses')) {
        monitorPatch.ignoredYamnetClasses = prefs.ignoredYamnetClasses;
      }
      if (!this.dirtyFields.has('baseline') && prefs.baseline.calibratedAtMs > 0) {
        monitorPatch.baseline = prefs.baseline;
      }
      if (!this.dirtyFields.has('customFingerprints') && local.customFingerprints.length > 0) {
        monitorPatch.customFingerprints = local.customFingerprints;
      }
      if (!this.dirtyFields.has('delivery')) {
        this.delivery = { ...prefs.delivery };
        monitorPatch.cooldownMs = Math.max(0, prefs.delivery.cooldownSec * 1000);
      } else if (!this.dirtyFields.has('outputMode')) {
        this.delivery = { ...this.delivery, chimeEnabled: prefs.outputMode === 'chime' };
      }
      this.monitor.loadPersistedConfig(monitorPatch);

      if (!this.dirtyFields.has('deliveryOverrides')) {
        this.deliveryOverrides = prefs.deliveryOverrides;
      }
      if (!this.dirtyFields.has('profiles')) {
        this.profiles = prefs.profiles;
      }
      if (!this.dirtyFields.has('activeProfileId')) {
        this.activeProfileId = prefs.activeProfileId;
      }
      if (!this.dirtyFields.has('snooze')) {
        this.snooze = prefs.snooze;
      }
      if (!this.dirtyFields.has('accentColor')) {
        this.accentColor = prefs.accentColor;
      }
      if (!this.dirtyFields.has('showLiveHearingPill')) {
        this.showLiveHearingPill = prefs.showLiveHearingPill;
      }
      if (!this.dirtyFields.has('preventSleep')) {
        this.preventSleep = prefs.preventSleep;
      }
      if (!this.dirtyFields.has('historyLimit')) {
        this.historyLimit = prefs.historyLimit;
      }
      if (!this.dirtyFields.has('relayPreferences') && prefs.updatedAtMs > 0) {
        this.relay.setDeviceName(prefs.relayPreferences.deviceName);
        this.relay.setRole(prefs.relayPreferences.role);
        this.relay.setMuteLocalWhileRelaying(prefs.relayPreferences.muteLocalWhileRelaying);
        await this.relay.setAutoPairEnabled(prefs.relayPreferences.autoPairEnabled);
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
          .slice(0, this.historyLimit);
      }

      this.rebuildAndEmitImmediate();
    } catch {
      // HootDb already degrades to in-memory; never block app startup
    }

    await this.checkOfflineReady();
    if (this.disposed) return;

    // Clean up any stale sticky "listening" shade notification left by an older build
    void this.dispatcher.clearListeningNotification();

    await this.handleUrlDeepLinks();
    if (this.disposed) return;

    await this.accountSync.init();
    if (this.disposed) return;
    await this.relay.setAccountContext(this.accountSync.getUserId());
    this.syncAccountSnapshot();
    await this.syncWakeLock();
  }

  private async handleUrlDeepLinks(): Promise<void> {
    if (this.disposed || !this.win?.location?.search) return;
    try {
      const params = new URLSearchParams(this.win.location.search);
      const pairParam = params.get('pair');
      if (pairParam) {
        const normalized = normalizeRoomCode(pairParam);
        await this.relay.joinRoom(normalized ?? pairParam);
        if (this.win?.location?.href && this.win.history?.replaceState) {
          const cleaned = new URL(this.win.location.href);
          cleaned.searchParams.delete('pair');
          this.win.history.replaceState(null, '', cleaned.toString());
        }
      }
      const action = params.get('action');
      if (action === 'standby') {
        await this.actions.setStandbyActive(true);
      }
    } catch {
      // Ignore malformed search params
    }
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
      if (payload.preferences.delivery && !this.dirtyFields.has('delivery')) {
        this.delivery = { ...this.delivery, ...payload.preferences.delivery };
        monitorPatch.cooldownMs = Math.max(0, this.delivery.cooldownSec * 1000);
        dbPatch.delivery = this.delivery;
        dbPatch.outputMode = this.delivery.chimeEnabled ? 'chime' : 'visual';
      } else if (payload.preferences.outputMode && !this.dirtyFields.has('outputMode')) {
        this.delivery = {
          ...this.delivery,
          chimeEnabled: payload.preferences.outputMode === 'chime',
        };
        dbPatch.outputMode = payload.preferences.outputMode;
        dbPatch.delivery = this.delivery;
      }
      if (payload.preferences.deliveryOverrides && !this.dirtyFields.has('deliveryOverrides')) {
        this.deliveryOverrides = payload.preferences.deliveryOverrides;
        dbPatch.deliveryOverrides = payload.preferences.deliveryOverrides;
      }
      if (payload.preferences.profiles && !this.dirtyFields.has('profiles')) {
        this.profiles = payload.preferences.profiles;
        dbPatch.profiles = payload.preferences.profiles;
      }
      if (payload.preferences.activeProfileId && !this.dirtyFields.has('activeProfileId')) {
        this.activeProfileId = payload.preferences.activeProfileId;
        dbPatch.activeProfileId = payload.preferences.activeProfileId;
      }
      if (payload.preferences.enabledTriggers && !this.dirtyFields.has('enabledTriggers')) {
        monitorPatch.enabledTriggers = payload.preferences.enabledTriggers;
        dbPatch.enabledTriggers = payload.preferences.enabledTriggers;
      }
      if (payload.preferences.sensitivityOffsets && !this.dirtyFields.has('sensitivityOffsets')) {
        monitorPatch.sensitivityOffsets = payload.preferences.sensitivityOffsets;
        dbPatch.sensitivityOffsets = payload.preferences.sensitivityOffsets;
      }
      if (payload.preferences.ignoredYamnetClasses && !this.dirtyFields.has('ignoredYamnetClasses')) {
        monitorPatch.ignoredYamnetClasses = payload.preferences.ignoredYamnetClasses;
        dbPatch.ignoredYamnetClasses = payload.preferences.ignoredYamnetClasses;
      }
      if (payload.preferences.addedLibrarySounds && !this.dirtyFields.has('addedLibrarySounds')) {
        monitorPatch.addedLibrarySounds = payload.preferences.addedLibrarySounds;
        dbPatch.addedLibrarySounds = payload.preferences.addedLibrarySounds;
      }
      if (payload.preferences.accentColor && !this.dirtyFields.has('accentColor')) {
        this.accentColor = payload.preferences.accentColor;
        dbPatch.accentColor = payload.preferences.accentColor;
      }
      if (payload.preferences.historyLimit && !this.dirtyFields.has('historyLimit')) {
        this.historyLimit = payload.preferences.historyLimit;
        dbPatch.historyLimit = payload.preferences.historyLimit;
      }
    }

    const remoteVectors =
      payload.customFingerprints?.length > 0
        ? payload.customFingerprints
        : payload.customFingerprint
          ? [payload.customFingerprint]
          : [];
    if (remoteVectors.length > 0 && !this.dirtyFields.has('customFingerprints')) {
      monitorPatch.customFingerprints = remoteVectors;
      void this.db.saveCustomFingerprints(remoteVectors);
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
        .slice(0, this.historyLimit);
      this.recentAlerts = merged;
    }

    this.rebuildAndEmitImmediate();
  }

  private handleRealAlert(alert: AlertEvent): void {
    if (this.disposed) return;
    if (shouldSuppressAlertForSnooze(this.snooze, alert.triggerId, alert.timestampMs)) {
      return;
    }
    const enriched: AlertEvent = {
      ...alert,
      categoryId: alert.categoryId ?? getCategoryForTrigger(alert.triggerId),
    };
    this.enqueueAndDispatchAlert(enriched, { publishToRelay: true, syncToCloud: true });
  }

  private handleRemoteAlert(remoteAlert: AlertEvent): void {
    if (this.disposed) return;
    if (shouldSuppressAlertForSnooze(this.snooze, remoteAlert.triggerId)) {
      return;
    }
    const enriched: AlertEvent = {
      ...remoteAlert,
      categoryId: remoteAlert.categoryId ?? getCategoryForTrigger(remoteAlert.triggerId),
      remote: true,
    };
    this.enqueueAndDispatchAlert(enriched, { publishToRelay: false, syncToCloud: false });
  }

  private enqueueAndDispatchAlert(
    alert: AlertEvent,
    opts: { publishToRelay: boolean; syncToCloud: boolean },
  ): void {
    const resolvedDelivery = resolveDeliveryForAlert(
      this.delivery,
      this.deliveryOverrides,
      alert.triggerId,
      alert.categoryId,
    );

    const isRelayActive =
      this.relayState.status === 'connected' || this.relayState.status === 'local_only';
    const muteLocal =
      !alert.remote &&
      (this.relayState.role === 'listener' || this.relayState.role === 'both') &&
      this.relayState.muteLocalWhileRelaying &&
      isRelayActive;

    this.recentAlerts = [
      alert,
      ...this.recentAlerts.filter((evt) => evt.id !== alert.id),
    ].slice(0, this.historyLimit);

    if (resolvedDelivery.screenCard && !muteLocal) {
      const deduped = [alert, ...this.activeAlerts.filter((evt) => evt.id !== alert.id)];
      const evicted = deduped.slice(MAX_ACTIVE_ALERTS);
      for (const old of evicted) {
        this.clearAutoDismissTimer(old.id);
      }
      this.activeAlerts = deduped.slice(0, MAX_ACTIVE_ALERTS);
      this.scheduleAutoDismiss(alert.id, resolvedDelivery.autoDismissSec);
    }

    void this.db.saveAlert(alert, this.historyLimit);

    if (!muteLocal) {
      void this.dispatcher.dispatch(alert, {
        ...resolvedDelivery,
        accentHex: ACCENT_HEX_MAP[this.accentColor],
      });
    }

    if (opts.publishToRelay && !alert.remote) {
      void this.relay.publishAlert(alert);
    }

    if (opts.syncToCloud && !alert.simulated) {
      void this.accountSync.syncAlert(alert);
    }

    this.rebuildAndEmitImmediate();
  }

  private shouldHoldWakeLock(forceNotListening = false): boolean {
    if (!this.preventSleep) return false;
    const status = this.monitor.getState().status;
    const isListening =
      !forceNotListening &&
      (status === 'listening' ||
        status === 'calibrating' ||
        status === 'teaching' ||
        status === 'starting');
    const isPaired =
      this.relayState.status === 'connected' ||
      this.relayState.status === 'local_only' ||
      this.relayState.peers.length > 0;
    return isListening || isPaired || this.standbyActive;
  }

  private async syncWakeLock(forceNotListening = false): Promise<boolean> {
    if (this.disposed) return false;
    const desired = this.shouldHoldWakeLock(forceNotListening);
    if (!desired && this.wakeLockActive) {
      this.wakeLockActive = false;
      this.rebuildAndEmitImmediate();
    }
    const active = await this.dispatcher.setWakeLockDesired(desired);
    if (this.disposed) return false;
    if (this.wakeLockActive !== active) {
      this.wakeLockActive = active;
      this.rebuildAndEmitImmediate();
    }
    return active;
  }

  private applyDismissAlert(alertId: string, broadcastToPeers: boolean): void {
    this.clearAutoDismissTimer(alertId);
    const nextActive = this.activeAlerts.filter((evt) => evt.id !== alertId);
    this.activeAlerts = nextActive;
    void this.dispatcher.dismissAlertNotification(alertId);
    if (nextActive.length === 0) {
      this.dispatcher.dismiss();
    }
    if (broadcastToPeers) {
      void this.relay.publishDismiss(alertId);
    }
    this.rebuildAndEmitImmediate();
  }

  private applyDismissAllAlerts(broadcastToPeers: boolean): void {
    this.clearAllAutoDismissTimers();
    this.activeAlerts = [];
    this.dispatcher.dismiss();
    void this.dispatcher.dismissAllAlertNotifications();
    if (broadcastToPeers) {
      void this.relay.publishDismiss();
    }
    this.rebuildAndEmitImmediate();
  }

  private scheduleAutoDismiss(alertId: string, autoDismissSec: number): void {
    this.clearAutoDismissTimer(alertId);
    if (!Number.isFinite(autoDismissSec) || autoDismissSec <= 0) return;

    const timerId = setTimeout(() => {
      this.autoDismissTimers.delete(alertId);
      if (this.disposed) return;
      const next = this.activeAlerts.filter((evt) => evt.id !== alertId);
      if (next.length !== this.activeAlerts.length) {
        this.activeAlerts = next;
        if (next.length === 0) {
          this.dispatcher.dismiss();
        }
        this.rebuildAndEmitImmediate();
      }
    }, autoDismissSec * 1000);

    this.autoDismissTimers.set(alertId, timerId);
  }

  private clearAutoDismissTimer(alertId: string): void {
    const existing = this.autoDismissTimers.get(alertId);
    if (existing !== undefined) {
      clearTimeout(existing);
      this.autoDismissTimers.delete(alertId);
    }
  }

  private clearAllAutoDismissTimers(): void {
    for (const timerId of this.autoDismissTimers.values()) {
      clearTimeout(timerId);
    }
    this.autoDismissTimers.clear();
  }

  private buildCurrentLocalSnapshot(): LocalHootSnapshot {
    const monitorState = this.monitor.getState();
    const defaults = createDefaultLocalPreferences();
    const preferences: StoredLocalPreferences = {
      presetId: monitorState.presetId ?? defaults.presetId,
      outputMode: this.delivery.chimeEnabled ? 'chime' : 'visual',
      enabledTriggers: { ...monitorState.enabledTriggers },
      sensitivityOffsets: { ...monitorState.sensitivityOffsets },
      baseline: monitorState.baseline,
      cloudSyncConsent: this.accountState.cloudSyncConsent,
      delivery: { ...this.delivery },
      deliveryOverrides: this.deliveryOverrides,
      profiles: this.profiles,
      activeProfileId: this.activeProfileId,
      snooze: this.snooze,
      ignoredYamnetClasses: [...monitorState.ignoredYamnetClasses],
      addedLibrarySounds: [...monitorState.addedLibrarySounds],
      accentColor: this.accentColor,
      showLiveHearingPill: this.showLiveHearingPill,
      preventSleep: this.preventSleep,
      historyLimit: this.historyLimit,
      relayPreferences: {
        deviceName: this.relayState.deviceName,
        role: this.relayState.role,
        muteLocalWhileRelaying: this.relayState.muteLocalWhileRelaying,
        autoPairEnabled: this.relayState.autoPairEnabled,
      },
      updatedAtMs: Date.now(),
    };
    return {
      preferences,
      customFingerprints: monitorState.customFingerprints,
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
      outputMode: this.delivery.chimeEnabled ? 'chime' : 'visual',
      standbyActive: this.standbyActive,
      preventSleep: this.preventSleep,
      wakeLockActive: this.wakeLockActive,
      notificationPermission: this.notificationPermission,
      enabledTriggers: m.enabledTriggers,
      sensitivityOffsets: m.sensitivityOffsets,
      addedLibrarySounds: m.addedLibrarySounds,
      ignoredYamnetClasses: m.ignoredYamnetClasses,
      customFingerprints: m.customFingerprints,
      customFingerprint: m.customFingerprint,
      calibration: m.calibration,
      teach: m.teach,
      micCheck: m.micCheck,
      telemetry: mapTelemetry(m),
      activeAlerts: this.activeAlerts,
      activeAlert: this.activeAlerts[0] ?? null,
      recentAlerts: this.recentAlerts,
      historyLimit: this.historyLimit,
      delivery: this.delivery,
      deliveryOverrides: this.deliveryOverrides,
      profiles: this.profiles,
      activeProfileId: this.activeProfileId,
      snooze: this.snooze,
      relay: this.relayState,
      accentColor: this.accentColor,
      showLiveHearingPill: this.showLiveHearingPill,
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
