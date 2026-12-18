import {
  BUILT_IN_TRIGGER_IDS,
  createDefaultEnabledTriggers,
  createDefaultSensitivityOffsets,
  DEFAULT_TRIGGER_COOLDOWN_MS,
  ENVIRONMENT_PRESETS,
  EXTRA_LIBRARY_MAP,
  EXTRA_YAMNET_LIBRARY,
  getCategoryForTrigger,
  getTriggerMeta,
  getTriggersForCategory,
  isCustomTriggerId,
  isEmergencyTrigger,
  migrateLegacyOffsetMap,
  migrateLegacyTriggerMap,
  SOUND_CATEGORIES,
  SOUND_CATEGORY_MAP,
  SOUND_DEFINITIONS,
  TRIGGER_META,
  type AlertEvent,
  type BuiltInTriggerId,
  type CustomFingerprint,
  type CustomTriggerId,
  type EnvironmentPresetId,
  type ExtraLibraryTriggerId,
  type SoundCategoryId,
  type SoundCategoryMeta,
  type SoundDefinition,
  type SuppressionStatus,
  type TriggerEvaluation,
  type TriggerId,
  type TriggerMeta,
  type YamnetCategoryScore,
} from '../audio/types';

export {
  BUILT_IN_TRIGGER_IDS,
  createDefaultEnabledTriggers,
  createDefaultSensitivityOffsets,
  DEFAULT_TRIGGER_COOLDOWN_MS,
  ENVIRONMENT_PRESETS,
  EXTRA_LIBRARY_MAP,
  EXTRA_YAMNET_LIBRARY,
  getCategoryForTrigger,
  getTriggerMeta,
  getTriggersForCategory,
  isCustomTriggerId,
  isEmergencyTrigger,
  migrateLegacyOffsetMap,
  migrateLegacyTriggerMap,
  SOUND_CATEGORIES,
  SOUND_CATEGORY_MAP,
  SOUND_DEFINITIONS,
  TRIGGER_META,
  type AlertEvent,
  type BuiltInTriggerId,
  type CustomFingerprint,
  type CustomTriggerId,
  type EnvironmentPresetId,
  type ExtraLibraryTriggerId,
  type SoundCategoryId,
  type SoundCategoryMeta,
  type SoundDefinition,
  type SuppressionStatus,
  type TriggerEvaluation,
  type TriggerId,
  type TriggerMeta,
  type YamnetCategoryScore,
};

export type MonitorStatus =
  | 'idle'
  | 'starting'
  | 'listening'
  | 'calibrating'
  | 'teaching'
  | 'recovering'
  | 'error';

export type ThemeMode = 'light' | 'dark';
export type AccentColorId = 'amber' | 'indigo' | 'sage' | 'coral' | 'ink';
export type OutputMode = 'visual' | 'chime';
export type VisualFlashMode = 'off' | 'edge_glow' | 'full_flash';
export type ChimeStyle = 'gentle' | 'crisp' | 'bell' | 'urgent' | 'pulse';
export type VibratePattern = 'short' | 'double' | 'urgent' | 'long';
export type AutoDismissSec = 0 | 5 | 10 | 20 | 30;
export type HistoryLimit = 50 | 200 | 500;
export type SensitivityOffsets = Record<TriggerId, number>;

export const SENSITIVITY_MIN = -0.2;
export const SENSITIVITY_MAX = 0.2;
export const SENSITIVITY_STEP = 0.04;

export interface AlertDeliveryConfig {
  screenCard: boolean;
  visualFlash: VisualFlashMode;
  chimeEnabled: boolean;
  chimeStyle: ChimeStyle;
  chimeVolume: number;
  vibrateEnabled: boolean;
  vibratePattern: VibratePattern;
  osNotification: boolean;
  osNotificationSound: boolean;
  osNotificationStack: boolean;
  tabFlash: boolean;
  autoDismissSec: AutoDismissSec;
  cooldownSec: number;
}

export const DEFAULT_ALERT_DELIVERY: AlertDeliveryConfig = {
  screenCard: true,
  visualFlash: 'edge_glow',
  chimeEnabled: false,
  chimeStyle: 'gentle',
  chimeVolume: 0.7,
  vibrateEnabled: true,
  vibratePattern: 'double',
  osNotification: true,
  osNotificationSound: true,
  osNotificationStack: false,
  tabFlash: true,
  autoDismissSec: 10,
  cooldownSec: 3,
};

export interface DeliveryOverrides {
  categories: Partial<Record<SoundCategoryId, Partial<AlertDeliveryConfig>>>;
  triggers: Partial<Record<string, Partial<AlertDeliveryConfig>>>;
}

export const DEFAULT_DELIVERY_OVERRIDES: DeliveryOverrides = {
  categories: {
    emergency: {
      visualFlash: 'full_flash',
      chimeStyle: 'urgent',
      vibratePattern: 'urgent',
      autoDismissSec: 0,
    },
  },
  triggers: {},
};

/**
 * Resolves the effective AlertDeliveryConfig for a specific alert by layering:
 *   globalDelivery -> category override -> trigger-specific override.
 */
export function resolveDeliveryForAlert(
  globalDelivery: AlertDeliveryConfig,
  overrides: DeliveryOverrides | undefined | null,
  triggerId: TriggerId,
  categoryId?: SoundCategoryId,
): AlertDeliveryConfig {
  const resolvedCategory = categoryId ?? getCategoryForTrigger(triggerId);
  const catOverride = overrides?.categories?.[resolvedCategory];
  const trigOverride = overrides?.triggers?.[triggerId];
  return {
    ...globalDelivery,
    ...(catOverride ?? {}),
    ...(trigOverride ?? {}),
  };
}

export interface HootProfile {
  id: string;
  name: string;
  icon: string;
  builtIn?: boolean;
  presetId: EnvironmentPresetId;
  enabledTriggers: Record<string, boolean>;
  delivery: AlertDeliveryConfig;
  deliveryOverrides?: DeliveryOverrides;
}

export const DEFAULT_PROFILES: readonly HootProfile[] = [
  {
    id: 'everyday',
    name: 'Everyday',
    icon: 'sun',
    builtIn: true,
    presetId: 'quiet',
    enabledTriggers: createDefaultEnabledTriggers(),
    delivery: { ...DEFAULT_ALERT_DELIVERY },
    deliveryOverrides: {
      categories: { ...DEFAULT_DELIVERY_OVERRIDES.categories },
      triggers: {},
    },
  },
  {
    id: 'gaming',
    name: 'Gaming',
    icon: 'headphones',
    builtIn: true,
    presetId: 'fan_ac',
    enabledTriggers: {
      ...createDefaultEnabledTriggers(),
      knock: true,
      doorbell: true,
      phone_ring: true,
    },
    delivery: {
      ...DEFAULT_ALERT_DELIVERY,
      visualFlash: 'full_flash',
      chimeEnabled: true,
      chimeStyle: 'crisp',
      osNotification: true,
      tabFlash: true,
    },
    deliveryOverrides: {
      categories: { ...DEFAULT_DELIVERY_OVERRIDES.categories },
      triggers: {},
    },
  },
  {
    id: 'night',
    name: 'Sleep',
    icon: 'moon',
    builtIn: true,
    presetId: 'quiet',
    enabledTriggers: {
      ...createDefaultEnabledTriggers(),
      emergency_siren: true,
      buzzer: true,
      alarm_beep: false,
      clap_snap: false,
      phone_ring: false,
    },
    delivery: {
      ...DEFAULT_ALERT_DELIVERY,
      visualFlash: 'full_flash',
      chimeEnabled: true,
      chimeStyle: 'urgent',
      chimeVolume: 0.85,
      vibrateEnabled: true,
      vibratePattern: 'urgent',
      autoDismissSec: 0,
    },
    deliveryOverrides: {
      categories: { ...DEFAULT_DELIVERY_OVERRIDES.categories },
      triggers: {},
    },
  },
  {
    id: 'focus',
    name: 'Deep Focus',
    icon: 'target',
    builtIn: true,
    presetId: 'fan_ac',
    enabledTriggers: {
      ...createDefaultEnabledTriggers(),
      emergency_siren: true,
      knock: true,
      doorbell: true,
      alarm_beep: true,
      clap_snap: false,
      phone_ring: false,
      buzzer: false,
    },
    delivery: {
      ...DEFAULT_ALERT_DELIVERY,
      visualFlash: 'edge_glow',
      chimeEnabled: false,
      autoDismissSec: 10,
    },
    deliveryOverrides: {
      categories: { ...DEFAULT_DELIVERY_OVERRIDES.categories },
      triggers: {},
    },
  },
];

export interface QuietHoursConfig {
  enabled: boolean;
  /** 24-hour HH:MM string, e.g. "22:00" */
  start: string;
  /** 24-hour HH:MM string, e.g. "07:00" */
  end: string;
  allowEmergencies: boolean;
}

export interface SnoozeState {
  untilMs: number | null;
  allowEmergencies: boolean;
  quietHours: QuietHoursConfig;
}

export const DEFAULT_SNOOZE_STATE: SnoozeState = {
  untilMs: null,
  allowEmergencies: true,
  quietHours: {
    enabled: false,
    start: '22:00',
    end: '07:00',
    allowEmergencies: true,
  },
};

export type DeviceRole = 'both' | 'listener' | 'receiver';
export type RelayMode = 'off' | 'account' | 'room';
export type RelayStatus = 'disconnected' | 'connecting' | 'connected' | 'local_only' | 'error';

export interface RelayPeer {
  id: string;
  name: string;
  role: DeviceRole;
  listening: boolean;
  lastSeenMs: number;
}

export interface RelayState {
  role: DeviceRole;
  deviceName: string;
  mode: RelayMode;
  autoPairEnabled: boolean;
  roomCode: string | null;
  status: RelayStatus;
  peers: RelayPeer[];
  muteLocalWhileRelaying: boolean;
  errorMessage: string | null;
}

export const DEFAULT_RELAY_STATE: RelayState = {
  role: 'both',
  deviceName: 'This Device',
  mode: 'off',
  autoPairEnabled: true,
  roomCode: null,
  status: 'disconnected',
  peers: [],
  muteLocalWhileRelaying: false,
  errorMessage: null,
};

export interface MicErrorState {
  code: string;
  message: string;
  recoveryHint: string;
}

export interface CalibrationState {
  active: boolean;
  progress: number;
  floorRmsDb: number;
  calibratedAtMs: number | null;
}

export interface TeachState {
  active: boolean;
  progress: number;
  label: string;
  lastResult: CustomFingerprint | null;
}

export interface MicCheckClip {
  capturedAtMs: number;
  durationMs: number;
  sampleRate: number;
  /** Exact 16 kHz mono PCM captured from the live mic (volatile RAM only) */
  rawSamples: Float32Array;
  /** Gain-conditioned 16 kHz mono PCM fed to the detector (volatile RAM only) */
  modelSamples: Float32Array;
  appliedGain: number;
  peakLevel: number;
  isClipping: boolean;
  topCategories: YamnetCategoryScore[];
  matchedTriggerLabel: string | null;
}

export interface MicCheckState {
  active: boolean;
  progress: number;
  clip: MicCheckClip | null;
}

export interface TelemetrySnapshot {
  rmsDb: number;
  floorRmsDb: number;
  snrDb: number;
  levelNormalized: number;
  /** 48 normalized (0..1) spectral wave bar heights for the live sound-wave visualizer */
  waveBands?: readonly number[];
  isClipping: boolean;
  latencyMs: number;
  workerActive: boolean;
  topCategories: YamnetCategoryScore[];
  suppression: SuppressionStatus;
  evaluations: Record<TriggerId, TriggerEvaluation> | null;
}

export interface AccountState {
  configured: boolean;
  status: 'guest' | 'signing_in' | 'authenticated';
  email: string | null;
  cloudSyncConsent: boolean;
  syncStatus: 'idle' | 'syncing' | 'synced' | 'offline' | 'error';
  lastSyncedAtMs: number | null;
  errorMessage: string | null;
  noticeMessage: string | null;
}

export interface HootSnapshot {
  status: MonitorStatus;
  modelReady: boolean;
  modelLoadMs: number | null;
  offlineReady: boolean;
  isOnline: boolean;
  micError: MicErrorState | null;
  presetId: EnvironmentPresetId;
  /** Legacy compatibility field synced with delivery.chimeEnabled */
  outputMode: OutputMode;
  standbyActive: boolean;
  preventSleep: boolean;
  wakeLockActive: boolean;
  notificationPermission: NotificationPermission | 'unsupported';
  enabledTriggers: Record<string, boolean>;
  sensitivityOffsets: SensitivityOffsets;
  addedLibrarySounds: string[];
  ignoredYamnetClasses: string[];
  customFingerprints: CustomFingerprint[];
  /** Legacy compatibility alias for customFingerprints[0] ?? null */
  customFingerprint: CustomFingerprint | null;
  calibration: CalibrationState;
  teach: TeachState;
  micCheck: MicCheckState;
  telemetry: TelemetrySnapshot;
  activeAlerts: AlertEvent[];
  /** Legacy compatibility alias for activeAlerts[0] ?? null */
  activeAlert: AlertEvent | null;
  recentAlerts: AlertEvent[];
  historyLimit: HistoryLimit;
  delivery: AlertDeliveryConfig;
  deliveryOverrides: DeliveryOverrides;
  profiles: HootProfile[];
  activeProfileId: string;
  snooze: SnoozeState;
  relay: RelayState;
  accentColor: AccentColorId;
  showLiveHearingPill: boolean;
  account: AccountState;
  isMock: boolean;
}

export interface HootActions {
  arm(): Promise<void>;
  disarm(): void;
  calibrateRoom(): Promise<void>;
  startMicCheck(): Promise<void>;
  clearMicCheck(): void;
  muteForPlayback(durationMs: number): void;
  startTeachSound(label: string, icon?: string): Promise<void>;
  deleteCustomSound(id: string): Promise<void>;
  renameCustomSound(id: string, label: string, icon?: string): Promise<void>;
  setCustomSoundEnabled(id: string, enabled: boolean): void;
  clearCustomSound(): Promise<void>;
  setPreset(presetId: EnvironmentPresetId): void;
  setTriggerEnabled(id: TriggerId, enabled: boolean): void;
  setCategoryEnabled(categoryId: SoundCategoryId, enabled: boolean): void;
  addLibrarySound(id: ExtraLibraryTriggerId): void;
  removeLibrarySound(id: ExtraLibraryTriggerId): void;
  setSensitivityOffset(id: TriggerId, offset: number): void;
  resetSensitivity(id?: TriggerId): void;
  resetPreferences(): Promise<void>;
  setOutputMode(mode: OutputMode): void;
  updateDelivery(patch: Partial<AlertDeliveryConfig>): void;
  setCategoryDeliveryOverride(
    categoryId: SoundCategoryId,
    patch: Partial<AlertDeliveryConfig> | null,
  ): void;
  setTriggerDeliveryOverride(
    triggerId: TriggerId,
    patch: Partial<AlertDeliveryConfig> | null,
  ): void;
  clearDeliveryOverrides(): void;
  testAlertDelivery(triggerId?: TriggerId): void;
  requestNotificationPermission(): Promise<NotificationPermission | 'unsupported'>;
  sendTestSystemNotification(): Promise<boolean>;
  setPreventSleep(enabled: boolean): void;
  setStandbyActive(active: boolean): Promise<void>;
  dismissAlert(alertId: string): void;
  dismissAllAlerts(): void;
  dismissActiveAlert(): void;
  markFalseAlarm(alertId: string): void;
  undoFalseAlarm(alertId: string): void;
  deleteLocalAlert(alertId: string): Promise<void>;
  clearLocalAlerts(): Promise<void>;
  setHistoryLimit(limit: HistoryLimit): void;
  triggerSimulatedAlert(id: TriggerId): void;
  selectProfile(profileId: string): void;
  saveCustomProfile(profile: Omit<HootProfile, 'builtIn'>): void;
  deleteCustomProfile(profileId: string): void;
  snoozeFor(minutes: number, allowEmergencies?: boolean): void;
  cancelSnooze(): void;
  updateQuietHours(patch: Partial<QuietHoursConfig>): void;
  addIgnoredYamnetClass(className: string): void;
  removeIgnoredYamnetClass(className: string): void;
  clearIgnoredYamnetClasses(): void;
  setAccentColor(accent: AccentColorId): void;
  setShowLiveHearingPill(show: boolean): void;
  setRelayRole(role: DeviceRole): void;
  setRelayDeviceName(name: string): void;
  setRelayMode(mode: RelayMode): void;
  setAutoPairEnabled(enabled: boolean): void;
  createRelayRoom(): Promise<string>;
  joinRelayRoom(code: string): Promise<void>;
  leaveRelayRoom(): void;
  setMuteLocalWhileRelaying(mute: boolean): void;
  signInWithEmail(
    email: string,
    password: string,
    options?: { autoEnableSync?: boolean },
  ): Promise<void>;
  signUpWithEmail(email: string, password: string): Promise<void>;
  signOut(): Promise<void>;
  setCloudSyncConsent(enabled: boolean): Promise<void>;
  exportUserData(): Promise<string>;
  deleteCloudLogs(): Promise<void>;
  deleteAccount(): Promise<void>;
  clearAccountNotice(): void;
}

export interface HootController {
  getSnapshot(): HootSnapshot;
  subscribe(listener: () => void): () => void;
  actions: HootActions;
  dispose(): void;
}
