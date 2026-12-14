import { createDefaultBaseline, DSP_BAND_COUNT } from '../audio/dspEngine';
import {
  ENVIRONMENT_PRESETS,
  TRIGGER_META,
  type AlertEvent,
  type CustomFingerprint,
  type CustomSampleQuality,
  type EnvironmentPresetId,
  type RoomBaseline,
  type TriggerId,
} from '../audio/types';
import {
  SENSITIVITY_MAX,
  SENSITIVITY_MIN,
  type OutputMode,
  type SensitivityOffsets,
} from '../contracts/hootContract';

export const HOOT_DB_NAME = 'hoot-local-db';
export const HOOT_DB_VERSION = 1;
export const MAX_LOCAL_ALERTS = 50;

const STORE_PREFERENCES = 'preferences';
const STORE_CUSTOM_VECTORS = 'custom_vectors';
const STORE_ALERTS = 'alerts';
const PREFERENCES_KEY = 'current';
const PRIMARY_VECTOR_KEY = 'primary';

const VALID_TRIGGERS: readonly TriggerId[] = ['knock', 'doorbell', 'alarm', 'attention', 'custom'];
const VALID_QUALITIES: ReadonlySet<CustomSampleQuality> = new Set([
  'good',
  'too_quiet',
  'too_noisy',
  'too_short',
]);

export interface StoredLocalPreferences {
  presetId: EnvironmentPresetId;
  outputMode: OutputMode;
  enabledTriggers: Record<TriggerId, boolean>;
  sensitivityOffsets: SensitivityOffsets;
  baseline: RoomBaseline;
  cloudSyncConsent: boolean;
  updatedAtMs: number;
}

export interface LocalPreferencesPatch {
  presetId?: EnvironmentPresetId;
  outputMode?: OutputMode;
  enabledTriggers?: Partial<Record<TriggerId, boolean>>;
  sensitivityOffsets?: Partial<SensitivityOffsets>;
  baseline?: RoomBaseline;
  cloudSyncConsent?: boolean;
}

export interface LocalHootSnapshot {
  preferences: StoredLocalPreferences;
  customFingerprint: CustomFingerprint | null;
  recentAlerts: AlertEvent[];
}

export interface HootDbOptions {
  dbName?: string;
  indexedDB?: IDBFactory | null;
}

interface SerializedBaseline {
  calibratedAtMs: number;
  durationMs: number;
  frameCount: number;
  floorRmsDb: number;
  bandFloorDb: number[];
}

interface SerializedPreferences {
  presetId: EnvironmentPresetId;
  outputMode: OutputMode;
  enabledTriggers: Record<TriggerId, boolean>;
  sensitivityOffsets: SensitivityOffsets;
  baseline: SerializedBaseline;
  cloudSyncConsent: boolean;
  updatedAtMs: number;
}

function clampSensitivity(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(SENSITIVITY_MIN, Math.min(SENSITIVITY_MAX, Number(value.toFixed(3))));
}

function isEnvironmentPresetId(value: unknown): value is EnvironmentPresetId {
  return typeof value === 'string' && value in ENVIRONMENT_PRESETS;
}

function isOutputMode(value: unknown): value is OutputMode {
  return value === 'visual' || value === 'chime';
}

function isTriggerId(value: unknown): value is TriggerId {
  return typeof value === 'string' && (VALID_TRIGGERS as readonly string[]).includes(value);
}

export function createDefaultLocalPreferences(): StoredLocalPreferences {
  return {
    presetId: 'quiet',
    outputMode: 'visual',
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
    baseline: createDefaultBaseline(-65),
    cloudSyncConsent: false,
    updatedAtMs: 0,
  };
}

function serializeBaseline(baseline: RoomBaseline): SerializedBaseline {
  const bands: number[] = [];
  for (let i = 0; i < DSP_BAND_COUNT; i += 1) {
    const val = baseline.bandFloorDb[i];
    bands.push(typeof val === 'number' && Number.isFinite(val) ? val : baseline.floorRmsDb);
  }
  return {
    calibratedAtMs: Number.isFinite(baseline.calibratedAtMs) ? baseline.calibratedAtMs : 0,
    durationMs: Number.isFinite(baseline.durationMs) ? baseline.durationMs : 0,
    frameCount: Number.isFinite(baseline.frameCount) ? baseline.frameCount : 0,
    floorRmsDb: Number.isFinite(baseline.floorRmsDb) ? baseline.floorRmsDb : -65,
    bandFloorDb: bands,
  };
}

function deserializeBaseline(raw: unknown): RoomBaseline {
  const fallback = createDefaultBaseline(-65);
  if (!raw || typeof raw !== 'object') return fallback;
  const obj = raw as Partial<SerializedBaseline>;
  const floorRmsDb =
    typeof obj.floorRmsDb === 'number' && Number.isFinite(obj.floorRmsDb) ? obj.floorRmsDb : -65;
  const bandFloorDb = new Float32Array(DSP_BAND_COUNT);
  const rawBands = Array.isArray(obj.bandFloorDb) ? obj.bandFloorDb : null;
  for (let i = 0; i < DSP_BAND_COUNT; i += 1) {
    const val = rawBands?.[i];
    bandFloorDb[i] = typeof val === 'number' && Number.isFinite(val) ? val : floorRmsDb;
  }
  return {
    calibratedAtMs:
      typeof obj.calibratedAtMs === 'number' && Number.isFinite(obj.calibratedAtMs)
        ? obj.calibratedAtMs
        : 0,
    durationMs:
      typeof obj.durationMs === 'number' && Number.isFinite(obj.durationMs) ? obj.durationMs : 0,
    frameCount:
      typeof obj.frameCount === 'number' && Number.isFinite(obj.frameCount) ? obj.frameCount : 0,
    floorRmsDb,
    bandFloorDb,
  };
}

function serializePreferences(prefs: StoredLocalPreferences): SerializedPreferences {
  return {
    presetId: prefs.presetId,
    outputMode: prefs.outputMode,
    enabledTriggers: {
      knock: Boolean(prefs.enabledTriggers.knock),
      doorbell: Boolean(prefs.enabledTriggers.doorbell),
      alarm: Boolean(prefs.enabledTriggers.alarm),
      attention: Boolean(prefs.enabledTriggers.attention),
      custom: Boolean(prefs.enabledTriggers.custom),
    },
    sensitivityOffsets: {
      knock: clampSensitivity(prefs.sensitivityOffsets.knock),
      doorbell: clampSensitivity(prefs.sensitivityOffsets.doorbell),
      alarm: clampSensitivity(prefs.sensitivityOffsets.alarm),
      attention: clampSensitivity(prefs.sensitivityOffsets.attention),
      custom: clampSensitivity(prefs.sensitivityOffsets.custom),
    },
    baseline: serializeBaseline(prefs.baseline),
    cloudSyncConsent: Boolean(prefs.cloudSyncConsent),
    updatedAtMs: prefs.updatedAtMs,
  };
}

function deserializePreferences(raw: unknown): StoredLocalPreferences {
  const defaults = createDefaultLocalPreferences();
  if (!raw || typeof raw !== 'object') return defaults;
  const obj = raw as Partial<SerializedPreferences>;
  const rawTriggers = (obj.enabledTriggers ?? {}) as Partial<Record<TriggerId, unknown>>;
  const rawOffsets = (obj.sensitivityOffsets ?? {}) as Partial<Record<TriggerId, unknown>>;

  return {
    presetId: isEnvironmentPresetId(obj.presetId) ? obj.presetId : defaults.presetId,
    outputMode: isOutputMode(obj.outputMode) ? obj.outputMode : defaults.outputMode,
    enabledTriggers: {
      knock:
        typeof rawTriggers.knock === 'boolean' ? rawTriggers.knock : defaults.enabledTriggers.knock,
      doorbell:
        typeof rawTriggers.doorbell === 'boolean'
          ? rawTriggers.doorbell
          : defaults.enabledTriggers.doorbell,
      alarm:
        typeof rawTriggers.alarm === 'boolean' ? rawTriggers.alarm : defaults.enabledTriggers.alarm,
      attention:
        typeof rawTriggers.attention === 'boolean'
          ? rawTriggers.attention
          : defaults.enabledTriggers.attention,
      custom:
        typeof rawTriggers.custom === 'boolean'
          ? rawTriggers.custom
          : defaults.enabledTriggers.custom,
    },
    sensitivityOffsets: {
      knock: clampSensitivity(rawOffsets.knock),
      doorbell: clampSensitivity(rawOffsets.doorbell),
      alarm: clampSensitivity(rawOffsets.alarm),
      attention: clampSensitivity(rawOffsets.attention),
      custom: clampSensitivity(rawOffsets.custom),
    },
    baseline: deserializeBaseline(obj.baseline),
    cloudSyncConsent:
      typeof obj.cloudSyncConsent === 'boolean' ? obj.cloudSyncConsent : defaults.cloudSyncConsent,
    updatedAtMs:
      typeof obj.updatedAtMs === 'number' && Number.isFinite(obj.updatedAtMs) ? obj.updatedAtMs : 0,
  };
}

function clonePreferences(prefs: StoredLocalPreferences): StoredLocalPreferences {
  return {
    presetId: prefs.presetId,
    outputMode: prefs.outputMode,
    enabledTriggers: { ...prefs.enabledTriggers },
    sensitivityOffsets: { ...prefs.sensitivityOffsets },
    baseline: {
      ...prefs.baseline,
      bandFloorDb: new Float32Array(prefs.baseline.bandFloorDb),
    },
    cloudSyncConsent: Boolean(prefs.cloudSyncConsent),
    updatedAtMs: prefs.updatedAtMs,
  };
}

function sanitizeCustomFingerprint(fp: CustomFingerprint): CustomFingerprint {
  if (!Array.isArray(fp.vector) || fp.vector.length !== DSP_BAND_COUNT) {
    throw new Error(
      `Custom fingerprint vector must contain exactly ${DSP_BAND_COUNT} spectral bands.`,
    );
  }
  const cleanVector: number[] = [];
  for (let i = 0; i < DSP_BAND_COUNT; i += 1) {
    const v = fp.vector[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      throw new Error('Custom fingerprint vector must contain only finite numbers.');
    }
    cleanVector.push(v);
  }

  return {
    id: String(fp.id || `fp-${Date.now()}`),
    label: String(fp.label || 'Custom Sound').trim() || 'Custom Sound',
    createdAtMs: Number.isFinite(fp.createdAtMs) ? fp.createdAtMs : Date.now(),
    vector: cleanVector,
    peakSnrDb: Number.isFinite(fp.peakSnrDb) ? fp.peakSnrDb : 0,
    activeFrameCount: Number.isFinite(fp.activeFrameCount) ? Math.max(0, fp.activeFrameCount) : 0,
    quality: VALID_QUALITIES.has(fp.quality) ? fp.quality : 'good',
    qualityMessage: String(fp.qualityMessage ?? ''),
  };
}

function tryDeserializeFingerprint(raw: unknown): CustomFingerprint | null {
  if (!raw || typeof raw !== 'object') return null;
  try {
    return sanitizeCustomFingerprint(raw as CustomFingerprint);
  } catch {
    return null;
  }
}

function sanitizeAlertEvent(event: AlertEvent): AlertEvent {
  const triggerId: TriggerId = isTriggerId(event.triggerId) ? event.triggerId : 'knock';
  const clean: AlertEvent = {
    id: String(event.id || `evt-${Date.now()}`),
    triggerId,
    label: String(event.label || TRIGGER_META[triggerId].label),
    timestampMs: Number.isFinite(event.timestampMs) ? event.timestampMs : Date.now(),
    confidence: Number.isFinite(event.confidence) ? event.confidence : 0,
    snrDb: Number.isFinite(event.snrDb) ? event.snrDb : 0,
    latencyMs: Number.isFinite(event.latencyMs) ? event.latencyMs : 0,
    matchedLabel: String(event.matchedLabel ?? ''),
    explanation: String(event.explanation ?? ''),
  };
  if (typeof event.simulated === 'boolean') {
    clean.simulated = event.simulated;
  }
  if (typeof event.markedFalseAlarm === 'boolean') {
    clean.markedFalseAlarm = event.markedFalseAlarm;
  }
  return clean;
}

function sortAlertsDesc(alerts: AlertEvent[]): AlertEvent[] {
  return [...alerts].sort((a, b) => {
    if (b.timestampMs !== a.timestampMs) {
      return b.timestampMs - a.timestampMs;
    }
    return b.id.localeCompare(a.id);
  });
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed.'));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed.'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted.'));
  });
}

export class HootDb {
  private readonly dbName: string;
  private readonly idbFactory: IDBFactory | null;

  private db: IDBDatabase | null = null;
  private openPromise: Promise<IDBDatabase | null> | null = null;
  private openGeneration = 0;
  private memoryOnly = false;
  private writeQueue: Promise<void> = Promise.resolve();

  private memoryPrefs: StoredLocalPreferences = createDefaultLocalPreferences();
  private memoryFingerprint: CustomFingerprint | null = null;
  private memoryAlerts: AlertEvent[] = [];

  constructor(options: HootDbOptions = {}) {
    this.dbName = options.dbName ?? HOOT_DB_NAME;
    if (options.indexedDB !== undefined) {
      this.idbFactory = options.indexedDB;
    } else {
      this.idbFactory = typeof indexedDB !== 'undefined' ? indexedDB : null;
    }
    if (!this.idbFactory) {
      this.memoryOnly = true;
    }
  }

  isPersistent(): boolean {
    return !this.memoryOnly && this.idbFactory !== null;
  }

  private async getDatabase(): Promise<IDBDatabase | null> {
    if (this.memoryOnly || !this.idbFactory) return null;
    if (this.db) return this.db;
    if (this.openPromise) return this.openPromise;

    const expectedGeneration = this.openGeneration;
    const pendingOpen = new Promise<IDBDatabase | null>((resolve) => {
      let settled = false;
      const finish = (value: IDBDatabase | null) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };

      let req: IDBOpenDBRequest;
      try {
        req = this.idbFactory!.open(this.dbName, HOOT_DB_VERSION);
      } catch {
        this.memoryOnly = true;
        finish(null);
        return;
      }

      req.onupgradeneeded = () => {
        const database = req.result;
        if (!database.objectStoreNames.contains(STORE_PREFERENCES)) {
          database.createObjectStore(STORE_PREFERENCES);
        }
        if (!database.objectStoreNames.contains(STORE_CUSTOM_VECTORS)) {
          database.createObjectStore(STORE_CUSTOM_VECTORS);
        }
        if (!database.objectStoreNames.contains(STORE_ALERTS)) {
          database.createObjectStore(STORE_ALERTS, { keyPath: 'id' });
        }
      };

      req.onsuccess = () => {
        const database = req.result;
        if (this.memoryOnly || this.openGeneration !== expectedGeneration || settled) {
          try {
            database.close();
          } catch {
            // Ignore close errors on stale connection
          }
          finish(null);
          return;
        }
        database.onversionchange = () => {
          database.close();
          if (this.db === database) {
            this.db = null;
          }
        };
        this.db = database;
        finish(database);
      };

      req.onerror = () => {
        this.memoryOnly = true;
        finish(null);
      };

      req.onblocked = () => {
        this.memoryOnly = true;
        finish(null);
      };
    }).finally(() => {
      if (this.openPromise === pendingOpen) {
        this.openPromise = null;
      }
    });

    this.openPromise = pendingOpen;
    return pendingOpen;
  }

  private enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
    const next = this.writeQueue.then(task, task);
    this.writeQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private degradeToMemory(): void {
    this.openGeneration += 1;
    this.memoryOnly = true;
    this.openPromise = null;
    if (this.db) {
      try {
        this.db.close();
      } catch {
        // Ignore close errors after storage degradation
      }
      this.db = null;
    }
  }

  async loadPreferences(): Promise<StoredLocalPreferences> {
    const database = await this.getDatabase();
    if (!database) {
      return clonePreferences(this.memoryPrefs);
    }
    try {
      const tx = database.transaction(STORE_PREFERENCES, 'readonly');
      const raw = await requestToPromise(tx.objectStore(STORE_PREFERENCES).get(PREFERENCES_KEY));
      if (raw !== undefined) {
        this.memoryPrefs = deserializePreferences(raw);
      }
      return clonePreferences(this.memoryPrefs);
    } catch {
      this.degradeToMemory();
      return clonePreferences(this.memoryPrefs);
    }
  }

  async savePreferences(partial: LocalPreferencesPatch): Promise<StoredLocalPreferences> {
    return this.enqueueWrite(async () => {
      const current = await this.loadPreferences();
      const merged: StoredLocalPreferences = {
        presetId:
          partial.presetId && isEnvironmentPresetId(partial.presetId)
            ? partial.presetId
            : current.presetId,
        outputMode:
          partial.outputMode && isOutputMode(partial.outputMode)
            ? partial.outputMode
            : current.outputMode,
        enabledTriggers: partial.enabledTriggers
          ? { ...current.enabledTriggers, ...partial.enabledTriggers }
          : { ...current.enabledTriggers },
        sensitivityOffsets: partial.sensitivityOffsets
          ? {
              knock: clampSensitivity(
                partial.sensitivityOffsets.knock ?? current.sensitivityOffsets.knock,
              ),
              doorbell: clampSensitivity(
                partial.sensitivityOffsets.doorbell ?? current.sensitivityOffsets.doorbell,
              ),
              alarm: clampSensitivity(
                partial.sensitivityOffsets.alarm ?? current.sensitivityOffsets.alarm,
              ),
              attention: clampSensitivity(
                partial.sensitivityOffsets.attention ?? current.sensitivityOffsets.attention,
              ),
              custom: clampSensitivity(
                partial.sensitivityOffsets.custom ?? current.sensitivityOffsets.custom,
              ),
            }
          : { ...current.sensitivityOffsets },
        baseline: partial.baseline
          ? deserializeBaseline(serializeBaseline(partial.baseline))
          : current.baseline,
        cloudSyncConsent:
          typeof partial.cloudSyncConsent === 'boolean'
            ? partial.cloudSyncConsent
            : current.cloudSyncConsent,
        updatedAtMs: Date.now(),
      };

      this.memoryPrefs = clonePreferences(merged);

      const database = await this.getDatabase();
      if (database) {
        try {
          const tx = database.transaction(STORE_PREFERENCES, 'readwrite');
          tx.objectStore(STORE_PREFERENCES).put(serializePreferences(merged), PREFERENCES_KEY);
          await transactionDone(tx);
        } catch {
          this.degradeToMemory();
        }
      }

      return clonePreferences(merged);
    });
  }

  async loadCustomFingerprint(): Promise<CustomFingerprint | null> {
    const database = await this.getDatabase();
    if (!database) {
      return this.memoryFingerprint ? sanitizeCustomFingerprint(this.memoryFingerprint) : null;
    }
    try {
      const tx = database.transaction(STORE_CUSTOM_VECTORS, 'readonly');
      const raw = await requestToPromise(
        tx.objectStore(STORE_CUSTOM_VECTORS).get(PRIMARY_VECTOR_KEY),
      );
      this.memoryFingerprint = tryDeserializeFingerprint(raw);
      return this.memoryFingerprint ? sanitizeCustomFingerprint(this.memoryFingerprint) : null;
    } catch {
      this.degradeToMemory();
      return this.memoryFingerprint ? sanitizeCustomFingerprint(this.memoryFingerprint) : null;
    }
  }

  async saveCustomFingerprint(fingerprint: CustomFingerprint | null): Promise<void> {
    const sanitized = fingerprint ? sanitizeCustomFingerprint(fingerprint) : null;

    await this.enqueueWrite(async () => {
      this.memoryFingerprint = sanitized;
      const database = await this.getDatabase();
      if (!database) return;
      try {
        const tx = database.transaction(STORE_CUSTOM_VECTORS, 'readwrite');
        const store = tx.objectStore(STORE_CUSTOM_VECTORS);
        if (sanitized) {
          store.put(sanitized, PRIMARY_VECTOR_KEY);
        } else {
          store.delete(PRIMARY_VECTOR_KEY);
        }
        await transactionDone(tx);
      } catch {
        this.degradeToMemory();
      }
    });
  }

  async loadAlerts(): Promise<AlertEvent[]> {
    const database = await this.getDatabase();
    if (!database) {
      return sortAlertsDesc(this.memoryAlerts).slice(0, MAX_LOCAL_ALERTS);
    }
    try {
      const tx = database.transaction(STORE_ALERTS, 'readonly');
      const rawAll = await requestToPromise(tx.objectStore(STORE_ALERTS).getAll());
      const cleaned = rawAll
        .filter((item): item is AlertEvent => Boolean(item && typeof item === 'object'))
        .map((item) => sanitizeAlertEvent(item));
      this.memoryAlerts = sortAlertsDesc(cleaned).slice(0, MAX_LOCAL_ALERTS);
      return this.memoryAlerts.map((item) => ({ ...item }));
    } catch {
      this.degradeToMemory();
      return sortAlertsDesc(this.memoryAlerts).slice(0, MAX_LOCAL_ALERTS);
    }
  }

  async saveAlert(event: AlertEvent): Promise<AlertEvent> {
    const sanitized = sanitizeAlertEvent(event);

    await this.enqueueWrite(async () => {
      const existing = await this.loadAlerts();
      const withoutDup = existing.filter((item) => item.id !== sanitized.id);
      const next = sortAlertsDesc([sanitized, ...withoutDup]);
      const kept = next.slice(0, MAX_LOCAL_ALERTS);
      const evicted = next.slice(MAX_LOCAL_ALERTS);
      this.memoryAlerts = kept;

      const database = await this.getDatabase();
      if (!database) return;
      try {
        const tx = database.transaction(STORE_ALERTS, 'readwrite');
        const store = tx.objectStore(STORE_ALERTS);
        store.put(sanitized);
        for (const stale of evicted) {
          store.delete(stale.id);
        }
        await transactionDone(tx);
      } catch {
        this.degradeToMemory();
      }
    });

    return { ...sanitized };
  }

  async setAlertFalseAlarm(alertId: string, markedFalseAlarm: boolean): Promise<AlertEvent | null> {
    return this.enqueueWrite(async () => {
      const alerts = await this.loadAlerts();
      const target = alerts.find((item) => item.id === alertId);
      if (!target) return null;

      const updated: AlertEvent = sanitizeAlertEvent({ ...target, markedFalseAlarm });
      this.memoryAlerts = alerts.map((item) => (item.id === alertId ? updated : item));

      const database = await this.getDatabase();
      if (database) {
        try {
          const tx = database.transaction(STORE_ALERTS, 'readwrite');
          tx.objectStore(STORE_ALERTS).put(updated);
          await transactionDone(tx);
        } catch {
          this.degradeToMemory();
        }
      }

      return { ...updated };
    });
  }

  async clearLocalAlerts(): Promise<void> {
    await this.enqueueWrite(async () => {
      this.memoryAlerts = [];
      const database = await this.getDatabase();
      if (!database) return;
      try {
        const tx = database.transaction(STORE_ALERTS, 'readwrite');
        tx.objectStore(STORE_ALERTS).clear();
        await transactionDone(tx);
      } catch {
        this.degradeToMemory();
      }
    });
  }

  async loadAll(): Promise<LocalHootSnapshot> {
    const [preferences, customFingerprint, recentAlerts] = await Promise.all([
      this.loadPreferences(),
      this.loadCustomFingerprint(),
      this.loadAlerts(),
    ]);
    return { preferences, customFingerprint, recentAlerts };
  }

  async exportMetadataJson(): Promise<string> {
    await this.writeQueue;
    const state = await this.loadAll();
    return JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        note: 'Metadata only — no raw audio is ever recorded or stored.',
        preferences: serializePreferences(state.preferences),
        customFingerprint: state.customFingerprint,
        recentAlerts: state.recentAlerts,
      },
      null,
      2,
    );
  }

  close(): void {
    this.openGeneration += 1;
    this.openPromise = null;
    if (this.db) {
      try {
        this.db.close();
      } catch {
        // Ignore close errors
      }
      this.db = null;
    }
  }
}
