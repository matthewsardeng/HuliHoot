import {
  createDefaultEnabledTriggers,
  createDefaultSensitivityOffsets,
  DEFAULT_ALERT_DELIVERY,
  DEFAULT_DELIVERY_OVERRIDES,
  DEFAULT_PROFILES,
  DEFAULT_RELAY_STATE,
  DEFAULT_SNOOZE_STATE,
  getCategoryForTrigger,
  getTriggerMeta,
  getTriggersForCategory,
  SENSITIVITY_MAX,
  SENSITIVITY_MIN,
  SENSITIVITY_STEP,
  type AccentColorId,
  type AlertDeliveryConfig,
  type AlertEvent,
  type CustomFingerprint,
  type DeviceRole,
  type EnvironmentPresetId,
  type ExtraLibraryTriggerId,
  type HistoryLimit,
  type HootActions,
  type HootController,
  type HootProfile,
  type HootSnapshot,
  type OutputMode,
  type QuietHoursConfig,
  type RelayMode,
  type SoundCategoryId,
  type TriggerId,
} from './hootContract';

function clampSensitivity(value: number): number {
  return Math.max(SENSITIVITY_MIN, Math.min(SENSITIVITY_MAX, Number(value.toFixed(2))));
}

function generateMockRoomCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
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
    preventSleep: true,
    wakeLockActive: false,
    notificationPermission:
      typeof Notification !== 'undefined' ? Notification.permission : 'unsupported',
    enabledTriggers: createDefaultEnabledTriggers(),
    sensitivityOffsets: createDefaultSensitivityOffsets(),
    addedLibrarySounds: [],
    ignoredYamnetClasses: [],
    customFingerprints: [],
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
    micCheck: {
      active: false,
      progress: 0,
      clip: null,
    },
    telemetry: {
      rmsDb: -58.4,
      floorRmsDb: -58.4,
      snrDb: 0,
      levelNormalized: 0.08,
      waveBands: Array.from({ length: 48 }, () => 0),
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
    activeAlerts: [],
    activeAlert: null,
    recentAlerts: [],
    historyLimit: 200,
    delivery: { ...DEFAULT_ALERT_DELIVERY },
    deliveryOverrides: {
      categories: { ...DEFAULT_DELIVERY_OVERRIDES.categories },
      triggers: {},
    },
    profiles: DEFAULT_PROFILES.map((p) => ({
      ...p,
      enabledTriggers: { ...p.enabledTriggers },
      delivery: { ...p.delivery },
    })),
    activeProfileId: 'everyday',
    snooze: {
      ...DEFAULT_SNOOZE_STATE,
      quietHours: { ...DEFAULT_SNOOZE_STATE.quietHours },
    },
    relay: { ...DEFAULT_RELAY_STATE, peers: [] },
    accentColor: 'amber',
    showLiveHearingPill: false,
    account: {
      configured: true,
      status: 'guest',
      email: null,
      cloudSyncConsent: false,
      syncStatus: 'idle',
      lastSyncedAtMs: null,
      errorMessage: null,
      noticeMessage: null,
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
      this.patch({ status: 'listening', wakeLockActive: this.snapshot.preventSleep });
      this.startAmbientMeter();
    },

    disarm: () => {
      this.stopTimers();
      const paired =
        this.snapshot.relay.status === 'connected' ||
        this.snapshot.relay.status === 'local_only' ||
        this.snapshot.relay.peers.length > 0;
      this.patch({
        status: 'idle',
        standbyActive: false,
        wakeLockActive: this.snapshot.preventSleep && paired,
        calibration: { ...this.snapshot.calibration, active: false, progress: 0 },
        teach: { ...this.snapshot.teach, active: false, progress: 0 },
        micCheck: { active: false, progress: 0, clip: null },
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

    startMicCheck: async () => {
      if (this.snapshot.status === 'idle') {
        await this.actions.arm();
      }
      this.patch({
        micCheck: { active: true, progress: 0, clip: null },
      });
      for (let step = 1; step <= 6; step += 1) {
        await this.delay(180);
        if (!this.snapshot.micCheck.active) return;
        if (step === 6) {
          const sampleRate = 16000;
          const len = sampleRate * 3;
          const rawSamples = new Float32Array(len);
          for (let i = 0; i < len; i++) {
            const t = i / sampleRate;
            const env = t < 0.3 ? Math.sin((Math.PI * t) / 0.3) : 0;
            rawSamples[i] = Math.sin(2 * Math.PI * 520 * t) * env * 0.12;
          }
          const modelSamples = new Float32Array(len);
          for (let i = 0; i < len; i++) modelSamples[i] = rawSamples[i] * 3.5;
          this.patch({
            micCheck: {
              active: false,
              progress: 1,
              clip: {
                capturedAtMs: Date.now(),
                durationMs: 3000,
                sampleRate,
                rawSamples,
                modelSamples,
                appliedGain: 3.5,
                peakLevel: 0.12,
                isClipping: false,
                topCategories: [{ categoryName: 'Clapping', score: 0.78 }],
                matchedTriggerLabel: 'Clap & Finger Snap',
              },
            },
          });
        } else {
          this.patch({
            micCheck: { active: true, progress: step / 6, clip: null },
          });
        }
      }
    },

    clearMicCheck: () => {
      this.patch({
        micCheck: { active: false, progress: 0, clip: null },
      });
    },

    muteForPlayback: () => {
      // No-op in mock preview
    },

    startTeachSound: async (label: string, icon?: string) => {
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
            icon: icon ?? 'sparkles',
            enabled: true,
            createdAtMs: Date.now(),
            vector: Array.from({ length: 32 }, (_, idx) => (idx === 14 ? 0.85 : 0.08)),
            peakSnrDb: 22.4,
            activeFrameCount: 24,
            quality: 'good',
            qualityMessage: 'Clear sound captured.',
          };
          const nextList = [fp, ...this.snapshot.customFingerprints].slice(0, 8);
          this.patch({
            status: 'listening',
            customFingerprints: nextList,
            customFingerprint: nextList[0] ?? null,
            enabledTriggers: {
              ...this.snapshot.enabledTriggers,
              [`custom:${fp.id}`]: true,
            },
            teach: { active: false, progress: 1, label: cleanLabel, lastResult: fp },
          });
        } else {
          this.patch({
            teach: { ...this.snapshot.teach, progress: step / 8 },
          });
        }
      }
    },

    deleteCustomSound: async (id: string) => {
      const nextList = this.snapshot.customFingerprints.filter((fp) => fp.id !== id);
      const nextEnabled = { ...this.snapshot.enabledTriggers };
      delete nextEnabled[`custom:${id}`];
      this.patch({
        customFingerprints: nextList,
        customFingerprint: nextList[0] ?? null,
        enabledTriggers: nextEnabled,
      });
    },

    renameCustomSound: async (id: string, label: string, icon?: string) => {
      const clean = label.trim();
      if (!clean) return;
      const nextList = this.snapshot.customFingerprints.map((fp) =>
        fp.id === id ? { ...fp, label: clean, icon: icon ?? fp.icon } : fp,
      );
      this.patch({
        customFingerprints: nextList,
        customFingerprint: nextList[0] ?? null,
      });
    },

    setCustomSoundEnabled: (id: string, enabled: boolean) => {
      const nextList = this.snapshot.customFingerprints.map((fp) =>
        fp.id === id ? { ...fp, enabled } : fp,
      );
      this.patch({
        customFingerprints: nextList,
        customFingerprint: nextList[0] ?? null,
        enabledTriggers: {
          ...this.snapshot.enabledTriggers,
          [`custom:${id}`]: enabled,
        },
      });
    },

    clearCustomSound: async () => {
      this.patch({
        customFingerprints: [],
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

    setCategoryEnabled: (categoryId: SoundCategoryId, enabled: boolean) => {
      const next = { ...this.snapshot.enabledTriggers };
      if (categoryId === 'custom') {
        next.custom = enabled;
        const nextFps = this.snapshot.customFingerprints.map((fp) => {
          next[`custom:${fp.id}`] = enabled;
          return { ...fp, enabled };
        });
        this.patch({
          enabledTriggers: next,
          customFingerprints: nextFps,
          customFingerprint: nextFps[0] ?? null,
        });
        return;
      }
      const defs = getTriggersForCategory(categoryId);
      for (const def of defs) {
        if (categoryId === 'library' && !this.snapshot.addedLibrarySounds.includes(def.id)) {
          continue;
        }
        next[def.id] = enabled;
      }
      this.patch({ enabledTriggers: next });
    },

    addLibrarySound: (id: ExtraLibraryTriggerId) => {
      if (this.snapshot.addedLibrarySounds.includes(id)) return;
      this.patch({
        addedLibrarySounds: [...this.snapshot.addedLibrarySounds, id],
        enabledTriggers: { ...this.snapshot.enabledTriggers, [id]: true },
      });
    },

    removeLibrarySound: (id: ExtraLibraryTriggerId) => {
      const nextEnabled = { ...this.snapshot.enabledTriggers };
      delete nextEnabled[id];
      this.patch({
        addedLibrarySounds: this.snapshot.addedLibrarySounds.filter((x) => x !== id),
        enabledTriggers: nextEnabled,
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
        sensitivityOffsets: createDefaultSensitivityOffsets(),
      });
    },

    setOutputMode: (outputMode: OutputMode) => {
      this.patch({
        outputMode,
        delivery: {
          ...this.snapshot.delivery,
          chimeEnabled: outputMode === 'chime',
        },
      });
    },

    updateDelivery: (patch: Partial<AlertDeliveryConfig>) => {
      const next = { ...this.snapshot.delivery, ...patch };
      this.patch({
        delivery: next,
        outputMode: next.chimeEnabled ? 'chime' : 'visual',
      });
    },

    setCategoryDeliveryOverride: (
      categoryId: SoundCategoryId,
      patch: Partial<AlertDeliveryConfig> | null,
    ) => {
      const nextCategories = { ...this.snapshot.deliveryOverrides.categories };
      if (patch === null) {
        delete nextCategories[categoryId];
      } else {
        nextCategories[categoryId] = { ...(nextCategories[categoryId] ?? {}), ...patch };
      }
      this.patch({
        deliveryOverrides: {
          ...this.snapshot.deliveryOverrides,
          categories: nextCategories,
        },
      });
    },

    setTriggerDeliveryOverride: (
      triggerId: TriggerId,
      patch: Partial<AlertDeliveryConfig> | null,
    ) => {
      const nextTriggers = { ...this.snapshot.deliveryOverrides.triggers };
      if (patch === null) {
        delete nextTriggers[triggerId];
      } else {
        nextTriggers[triggerId] = { ...(nextTriggers[triggerId] ?? {}), ...patch };
      }
      this.patch({
        deliveryOverrides: {
          ...this.snapshot.deliveryOverrides,
          triggers: nextTriggers,
        },
      });
    },

    clearDeliveryOverrides: () => {
      this.patch({
        deliveryOverrides: { categories: {}, triggers: {} },
      });
    },

    testAlertDelivery: (triggerId?: TriggerId) => {
      this.actions.triggerSimulatedAlert(triggerId ?? 'doorbell');
    },

    requestNotificationPermission: async () => {
      const next: NotificationPermission = 'granted';
      this.patch({ notificationPermission: next });
      return next;
    },

    sendTestSystemNotification: async () => {
      this.patch({ notificationPermission: 'granted' });
      return true;
    },

    setPreventSleep: (preventSleep: boolean) => {
      const active =
        preventSleep &&
        (this.snapshot.standbyActive ||
          this.snapshot.status === 'listening' ||
          this.snapshot.relay.status === 'connected' ||
          this.snapshot.relay.status === 'local_only' ||
          this.snapshot.relay.peers.length > 0);
      this.patch({ preventSleep, wakeLockActive: active });
    },

    setStandbyActive: async (standbyActive: boolean) => {
      const active =
        this.snapshot.preventSleep &&
        (standbyActive ||
          this.snapshot.status === 'listening' ||
          this.snapshot.relay.status === 'connected' ||
          this.snapshot.relay.status === 'local_only' ||
          this.snapshot.relay.peers.length > 0);
      this.patch({ standbyActive, wakeLockActive: active });
    },

    dismissAlert: (alertId: string) => {
      const next = this.snapshot.activeAlerts.filter((a) => a.id !== alertId);
      this.patch({
        activeAlerts: next,
        activeAlert: next[0] ?? null,
      });
    },

    dismissAllAlerts: () => {
      this.patch({ activeAlerts: [], activeAlert: null });
    },

    dismissActiveAlert: () => {
      const next = this.snapshot.activeAlerts.slice(1);
      this.patch({
        activeAlerts: next,
        activeAlert: next[0] ?? null,
      });
    },

    markFalseAlarm: (alertId: string) => {
      const target = this.snapshot.recentAlerts.find((evt) => evt.id === alertId);
      if (!target || target.markedFalseAlarm) return;
      const nextOffset = clampSensitivity(
        (this.snapshot.sensitivityOffsets[target.triggerId] ?? 0) + SENSITIVITY_STEP,
      );
      const updatedRecent = this.snapshot.recentAlerts.map((evt) =>
        evt.id === alertId ? { ...evt, markedFalseAlarm: true } : evt,
      );
      const updatedActive = this.snapshot.activeAlerts.map((evt) =>
        evt.id === alertId ? { ...evt, markedFalseAlarm: true } : evt,
      );
      this.patch({
        sensitivityOffsets: { ...this.snapshot.sensitivityOffsets, [target.triggerId]: nextOffset },
        recentAlerts: updatedRecent,
        activeAlerts: updatedActive,
        activeAlert: updatedActive[0] ?? null,
      });
    },

    undoFalseAlarm: (alertId: string) => {
      const target = this.snapshot.recentAlerts.find((evt) => evt.id === alertId);
      if (!target || !target.markedFalseAlarm) return;
      const nextOffset = clampSensitivity(
        (this.snapshot.sensitivityOffsets[target.triggerId] ?? 0) - SENSITIVITY_STEP,
      );
      const updatedRecent = this.snapshot.recentAlerts.map((evt) =>
        evt.id === alertId ? { ...evt, markedFalseAlarm: false } : evt,
      );
      const updatedActive = this.snapshot.activeAlerts.map((evt) =>
        evt.id === alertId ? { ...evt, markedFalseAlarm: false } : evt,
      );
      this.patch({
        sensitivityOffsets: { ...this.snapshot.sensitivityOffsets, [target.triggerId]: nextOffset },
        recentAlerts: updatedRecent,
        activeAlerts: updatedActive,
        activeAlert: updatedActive[0] ?? null,
      });
    },

    deleteLocalAlert: async (alertId: string) => {
      const nextRecent = this.snapshot.recentAlerts.filter((evt) => evt.id !== alertId);
      const nextActive = this.snapshot.activeAlerts.filter((evt) => evt.id !== alertId);
      this.patch({
        recentAlerts: nextRecent,
        activeAlerts: nextActive,
        activeAlert: nextActive[0] ?? null,
      });
    },

    clearLocalAlerts: async () => {
      this.patch({ recentAlerts: [], activeAlerts: [], activeAlert: null });
    },

    setHistoryLimit: (historyLimit: HistoryLimit) => {
      this.patch({
        historyLimit,
        recentAlerts: this.snapshot.recentAlerts.slice(0, historyLimit),
      });
    },

    triggerSimulatedAlert: (id: TriggerId) => {
      this.eventSeq += 1;
      const now = Date.now();
      const meta = getTriggerMeta(id, this.snapshot.customFingerprints);
      const label = meta.label;
      const event: AlertEvent = {
        id: `mock-evt-${now}-${this.eventSeq}`,
        triggerId: id,
        categoryId: getCategoryForTrigger(id),
        label,
        timestampMs: now,
        confidence: 0.88,
        snrDb: 18.5,
        latencyMs: 14.2,
        matchedLabel: label,
        explanation: `${label} • +19 dB above room floor • 88%`,
        simulated: true,
      };
      const nextActive = [event, ...this.snapshot.activeAlerts].slice(0, 5);
      this.patch({
        activeAlerts: nextActive,
        activeAlert: nextActive[0] ?? null,
        recentAlerts: [event, ...this.snapshot.recentAlerts].slice(0, this.snapshot.historyLimit),
      });
    },

    selectProfile: (profileId: string) => {
      const profile = this.snapshot.profiles.find((p) => p.id === profileId);
      if (!profile) return;
      const preserveOsNotif = profile.builtIn
        ? {
            osNotification: this.snapshot.delivery.osNotification,
            osNotificationSound: this.snapshot.delivery.osNotificationSound,
            osNotificationStack: this.snapshot.delivery.osNotificationStack,
          }
        : {};
      const nextDelivery = { ...profile.delivery, ...preserveOsNotif };
      const nextOverrides = profile.deliveryOverrides
        ? profile.builtIn
          ? {
              categories: {
                ...profile.deliveryOverrides.categories,
                ...this.snapshot.deliveryOverrides.categories,
              },
              triggers: {
                ...profile.deliveryOverrides.triggers,
                ...this.snapshot.deliveryOverrides.triggers,
              },
            }
          : {
              categories: { ...profile.deliveryOverrides.categories },
              triggers: { ...profile.deliveryOverrides.triggers },
            }
        : this.snapshot.deliveryOverrides;
      this.patch({
        activeProfileId: profile.id,
        presetId: profile.presetId,
        enabledTriggers: { ...profile.enabledTriggers },
        delivery: nextDelivery,
        outputMode: nextDelivery.chimeEnabled ? 'chime' : 'visual',
        deliveryOverrides: nextOverrides,
      });
    },

    saveCustomProfile: (profile: Omit<HootProfile, 'builtIn'>) => {
      const existingIdx = this.snapshot.profiles.findIndex((p) => p.id === profile.id);
      const nextProfile: HootProfile = { ...profile, builtIn: false };
      const nextProfiles =
        existingIdx >= 0
          ? this.snapshot.profiles.map((p, idx) => (idx === existingIdx ? nextProfile : p))
          : [...this.snapshot.profiles, nextProfile];
      this.patch({
        profiles: nextProfiles,
        activeProfileId: nextProfile.id,
      });
    },

    deleteCustomProfile: (profileId: string) => {
      const target = this.snapshot.profiles.find((p) => p.id === profileId);
      if (!target || target.builtIn) return;
      const nextProfiles = this.snapshot.profiles.filter((p) => p.id !== profileId);
      this.patch({
        profiles: nextProfiles,
        activeProfileId:
          this.snapshot.activeProfileId === profileId ? 'everyday' : this.snapshot.activeProfileId,
      });
    },

    snoozeFor: (minutes: number, allowEmergencies = true) => {
      const untilMs = minutes > 0 ? Date.now() + minutes * 60_000 : null;
      this.patch({
        snooze: {
          ...this.snapshot.snooze,
          untilMs,
          allowEmergencies,
        },
      });
    },

    cancelSnooze: () => {
      this.patch({
        snooze: {
          ...this.snapshot.snooze,
          untilMs: null,
        },
      });
    },

    updateQuietHours: (patch: Partial<QuietHoursConfig>) => {
      this.patch({
        snooze: {
          ...this.snapshot.snooze,
          quietHours: {
            ...this.snapshot.snooze.quietHours,
            ...patch,
          },
        },
      });
    },

    addIgnoredYamnetClass: (className: string) => {
      const clean = className.trim();
      if (!clean || this.snapshot.ignoredYamnetClasses.includes(clean)) return;
      this.patch({
        ignoredYamnetClasses: [...this.snapshot.ignoredYamnetClasses, clean],
      });
    },

    removeIgnoredYamnetClass: (className: string) => {
      this.patch({
        ignoredYamnetClasses: this.snapshot.ignoredYamnetClasses.filter((c) => c !== className),
      });
    },

    clearIgnoredYamnetClasses: () => {
      this.patch({ ignoredYamnetClasses: [] });
    },

    setAccentColor: (accentColor: AccentColorId) => {
      this.patch({ accentColor });
    },

    setShowLiveHearingPill: (showLiveHearingPill: boolean) => {
      this.patch({ showLiveHearingPill });
    },

    setRelayRole: (role: DeviceRole) => {
      this.patch({
        relay: { ...this.snapshot.relay, role },
      });
    },

    setRelayDeviceName: (deviceName: string) => {
      const clean = deviceName.trim() || 'This Device';
      this.patch({
        relay: { ...this.snapshot.relay, deviceName: clean },
      });
    },

    setRelayMode: (mode: RelayMode) => {
      this.patch({
        relay: {
          ...this.snapshot.relay,
          mode,
          autoPairEnabled: mode === 'account' ? true : mode === 'off' ? false : this.snapshot.relay.autoPairEnabled,
          status: mode === 'off' ? 'disconnected' : 'local_only',
          errorMessage: null,
        },
      });
    },

    setAutoPairEnabled: (enabled: boolean) => {
      const current = this.snapshot.relay;
      if (!enabled && current.mode === 'account') {
        this.patch({
          relay: {
            ...current,
            autoPairEnabled: false,
            mode: 'off',
            roomCode: null,
            status: 'disconnected',
            peers: [],
            errorMessage: null,
          },
        });
        return;
      }
      if (enabled && current.mode === 'off' && this.snapshot.account.status === 'authenticated') {
        this.patch({
          relay: {
            ...current,
            autoPairEnabled: true,
            mode: 'account',
            roomCode: null,
            status: 'connected',
            errorMessage: null,
          },
        });
        return;
      }
      this.patch({
        relay: {
          ...current,
          autoPairEnabled: enabled,
        },
      });
    },

    createRelayRoom: async () => {
      const roomCode = generateMockRoomCode();
      this.patch({
        relay: {
          ...this.snapshot.relay,
          mode: 'room',
          roomCode,
          status: 'connected',
          errorMessage: null,
        },
        wakeLockActive: this.snapshot.preventSleep,
      });
      return roomCode;
    },

    joinRelayRoom: async (code: string) => {
      const normalized = code.trim().toUpperCase();
      this.patch({
        relay: {
          ...this.snapshot.relay,
          mode: 'room',
          roomCode: normalized || null,
          status: normalized ? 'connected' : 'error',
          errorMessage: normalized ? null : 'Enter a valid room code.',
        },
        wakeLockActive: this.snapshot.preventSleep && Boolean(normalized),
      });
    },

    leaveRelayRoom: () => {
      const returnToAccount =
        this.snapshot.relay.mode === 'room' &&
        this.snapshot.account.status === 'authenticated' &&
        this.snapshot.relay.autoPairEnabled;
      this.patch({
        relay: {
          ...this.snapshot.relay,
          mode: returnToAccount ? 'account' : 'off',
          roomCode: null,
          status: returnToAccount ? 'connected' : 'disconnected',
          peers: [],
          errorMessage: null,
        },
      });
    },

    setMuteLocalWhileRelaying: (muteLocalWhileRelaying: boolean) => {
      this.patch({
        relay: { ...this.snapshot.relay, muteLocalWhileRelaying },
      });
    },

    signInWithEmail: async (
      email: string,
      _password: string,
      options?: { autoEnableSync?: boolean },
    ) => {
      this.patch({
        account: {
          ...this.snapshot.account,
          status: 'signing_in',
          errorMessage: null,
          noticeMessage: null,
        },
      });
      await this.delay(250);
      const nextConsent = Boolean(options?.autoEnableSync || this.snapshot.account.cloudSyncConsent);
      this.patch({
        account: {
          ...this.snapshot.account,
          status: 'authenticated',
          email: email.trim(),
          cloudSyncConsent: nextConsent,
          syncStatus: nextConsent ? 'synced' : 'idle',
          lastSyncedAtMs: nextConsent ? Date.now() : this.snapshot.account.lastSyncedAtMs,
        },
        relay:
          this.snapshot.relay.mode === 'room'
            ? { ...this.snapshot.relay, autoPairEnabled: true }
            : {
                ...this.snapshot.relay,
                mode: 'account',
                autoPairEnabled: true,
                status: 'connected',
                errorMessage: null,
              },
      });
    },

    signUpWithEmail: async (email: string) => {
      await this.actions.signInWithEmail(email, '', { autoEnableSync: true });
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
          noticeMessage: null,
        },
        relay:
          this.snapshot.relay.mode === 'account'
            ? {
                ...this.snapshot.relay,
                mode: 'off',
                autoPairEnabled: true,
                status: 'disconnected',
                peers: [],
                errorMessage: null,
              }
            : { ...this.snapshot.relay, autoPairEnabled: true },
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
          note: 'Metadata only: no raw audio is ever recorded or stored.',
          presetId: this.snapshot.presetId,
          enabledTriggers: this.snapshot.enabledTriggers,
          sensitivityOffsets: this.snapshot.sensitivityOffsets,
          addedLibrarySounds: this.snapshot.addedLibrarySounds,
          ignoredYamnetClasses: this.snapshot.ignoredYamnetClasses,
          customFingerprints: this.snapshot.customFingerprints,
          delivery: this.snapshot.delivery,
          deliveryOverrides: this.snapshot.deliveryOverrides,
          activeProfileId: this.snapshot.activeProfileId,
          recentAlerts: this.snapshot.recentAlerts,
        },
        null,
        2,
      ),

    deleteCloudLogs: async () => {
      this.patch({
        recentAlerts: [],
        activeAlerts: [],
        activeAlert: null,
        account: { ...this.snapshot.account, lastSyncedAtMs: Date.now() },
      });
    },

    deleteAccount: async () => {
      await this.actions.clearLocalAlerts();
      await this.actions.signOut();
    },

    clearAccountNotice: () => {
      this.patch({
        account: { ...this.snapshot.account, noticeMessage: null },
      });
    },

    resetPreferences: async () => {
      this.patch({
        presetId: 'quiet',
        enabledTriggers: createDefaultEnabledTriggers(),
        sensitivityOffsets: {},
        delivery: { ...DEFAULT_ALERT_DELIVERY },
        deliveryOverrides: { categories: {}, triggers: {} },
        profiles: DEFAULT_PROFILES.map((p) => ({ ...p })),
        activeProfileId: 'everyday',
        ignoredYamnetClasses: [],
        addedLibrarySounds: [],
        accentColor: 'amber',
        historyLimit: 200,
        preventSleep: true,
      });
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
