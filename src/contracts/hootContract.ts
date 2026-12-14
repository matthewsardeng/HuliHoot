import {
  ENVIRONMENT_PRESETS,
  TRIGGER_META,
  type AlertEvent,
  type BuiltInTriggerId,
  type CustomFingerprint,
  type EnvironmentPresetId,
  type SuppressionStatus,
  type TriggerEvaluation,
  type TriggerId,
  type YamnetCategoryScore,
} from '../audio/types';

export {
  ENVIRONMENT_PRESETS,
  TRIGGER_META,
  type AlertEvent,
  type BuiltInTriggerId,
  type CustomFingerprint,
  type EnvironmentPresetId,
  type SuppressionStatus,
  type TriggerEvaluation,
  type TriggerId,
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

export type ThemeMode = 'light' | 'dark' | 'high-contrast';
export type OutputMode = 'visual' | 'chime';
export type SensitivityOffsets = Record<TriggerId, number>;

export const SENSITIVITY_MIN = -0.2;
export const SENSITIVITY_MAX = 0.2;
export const SENSITIVITY_STEP = 0.04;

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

export interface TelemetrySnapshot {
  rmsDb: number;
  floorRmsDb: number;
  snrDb: number;
  levelNormalized: number;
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
}

export interface HootSnapshot {
  status: MonitorStatus;
  modelReady: boolean;
  modelLoadMs: number | null;
  offlineReady: boolean;
  isOnline: boolean;
  micError: MicErrorState | null;
  presetId: EnvironmentPresetId;
  outputMode: OutputMode;
  standbyActive: boolean;
  wakeLockActive: boolean;
  enabledTriggers: Record<TriggerId, boolean>;
  sensitivityOffsets: SensitivityOffsets;
  customFingerprint: CustomFingerprint | null;
  calibration: CalibrationState;
  teach: TeachState;
  telemetry: TelemetrySnapshot;
  activeAlert: AlertEvent | null;
  recentAlerts: AlertEvent[];
  account: AccountState;
  isMock: boolean;
}

export interface HootActions {
  arm(): Promise<void>;
  disarm(): void;
  calibrateRoom(): Promise<void>;
  startTeachSound(label: string): Promise<void>;
  clearCustomSound(): Promise<void>;
  setPreset(presetId: EnvironmentPresetId): void;
  setTriggerEnabled(id: TriggerId, enabled: boolean): void;
  setSensitivityOffset(id: TriggerId, offset: number): void;
  resetSensitivity(id?: TriggerId): void;
  setOutputMode(mode: OutputMode): void;
  setStandbyActive(active: boolean): Promise<void>;
  dismissActiveAlert(): void;
  markFalseAlarm(alertId: string): void;
  undoFalseAlarm(alertId: string): void;
  clearLocalAlerts(): Promise<void>;
  triggerSimulatedAlert(id: TriggerId): void;
  signInWithEmail(email: string, password: string): Promise<void>;
  signUpWithEmail(email: string, password: string): Promise<void>;
  signOut(): Promise<void>;
  setCloudSyncConsent(enabled: boolean): Promise<void>;
  exportUserData(): Promise<string>;
  deleteCloudLogs(): Promise<void>;
  deleteAccount(): Promise<void>;
}

export interface HootController {
  getSnapshot(): HootSnapshot;
  subscribe(listener: () => void): () => void;
  actions: HootActions;
  dispose(): void;
}
