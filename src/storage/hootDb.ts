import { createDefaultBaseline, DSP_BAND_COUNT } from '../audio/dspEngine';
import { MAX_CUSTOM_FINGERPRINTS } from '../audio/fusionEngine';
import {
  CATALOG_VERSION,
  createDefaultEnabledTriggers,
  createDefaultSensitivityOffsets,
  ENVIRONMENT_PRESETS,
  getCategoryForTrigger,
  getTriggerMeta,
  migrateLegacyOffsetMap,
  migrateLegacyTriggerMap,
  type AlertEvent,
  type CustomFingerprint,
  type CustomSampleQuality,
  type EnvironmentPresetId,
  type RoomBaseline,
  type TriggerId,
} from '../audio/types';
import {
  DEFAULT_ALERT_DELIVERY,
  DEFAULT_DELIVERY_OVERRIDES,
  DEFAULT_PROFILES,
  DEFAULT_RELAY_STATE,
  DEFAULT_SNOOZE_STATE,
  SENSITIVITY_MAX,
  SENSITIVITY_MIN,
  type AccentColorId,
  type AlertDeliveryConfig,
  type DeliveryOverrides,
  type DeviceRole,
  type HistoryLimit,
  type HootProfile,
  type OutputMode,
  type SensitivityOffsets,
  type SnoozeState,
} from '../contracts/hootContract';

export const HOOT_DB_NAME = 'hoot-local-db';
export const HOOT_DB_VERSION = 2;
export const MAX_LOCAL_ALERTS = 200;

const STORE_PREFERENCES = 'preferences';
const STORE_CUSTOM_VECTORS = 'custom_vectors';
const STORE_ALERTS = 'alerts';
const PREFERENCES_KEY = 'current';
const PRIMARY_VECTOR_KEY = 'primary';
const VECTORS_LIST_KEY = 'list_v2';

const VALID_QUALITIES: ReadonlySet<CustomSampleQuality> = new Set([
  'good',
  'too_quiet',
  'too_noisy',
  'too_short',
]);

const VALID_ACCENTS: ReadonlySet<AccentColorId> = new Set([
  'amber',
  'indigo',
  'sage',
  'coral',
  'ink',
]);

const VALID_HISTORY_LIMITS: ReadonlySet<HistoryLimit> = new Set([50, 200, 500]);
const VALID_ROLES: ReadonlySet<DeviceRole> = new Set(['both', 'listener', 'receiver']);
const TRIGGER_ID_PATTERN = /^[a-z0-9_:-]{1,80}$/;

export interface StoredRelayPreferences {
  deviceName: string;
  role: DeviceRole;
  muteLocalWhileRelaying: boolean;
  autoPairEnabled: boolean;
}

export interface StoredLocalPreferences {
  presetId: EnvironmentPresetId;
  outputMode: OutputMode;
  enabledTriggers: Record<string, boolean>;
  sensitivityOffsets: SensitivityOffsets;
  baseline: RoomBaseline;
  cloudSyncConsent: boolean;
  delivery: AlertDeliveryConfig;
  deliveryOverrides: DeliveryOverrides;
  profiles: HootProfile[];
  activeProfileId: string;
  snooze: SnoozeState;
  ignoredYamnetClasses: string[];
  addedLibrarySounds: string[];
  accentColor: AccentColorId;
  showLiveHearingPill: boolean;
  preventSleep: boolean;
  historyLimit: HistoryLimit;
  relayPreferences: StoredRelayPreferences;
  updatedAtMs: number;
}

export interface LocalPreferencesPatch {
  presetId?: EnvironmentPresetId;
  outputMode?: OutputMode;
  enabledTriggers?: Partial<Record<string, boolean>>;
  sensitivityOffsets?: Partial<SensitivityOffsets>;
  baseline?: RoomBaseline;
  cloudSyncConsent?: boolean;
  delivery?: Partial<AlertDeliveryConfig>;
  deliveryOverrides?: DeliveryOverrides;
  profiles?: HootProfile[];
  activeProfileId?: string;
  snooze?: SnoozeState;
  ignoredYamnetClasses?: string[];
  addedLibrarySounds?: string[];
  accentColor?: AccentColorId;
  showLiveHearingPill?: boolean;
  preventSleep?: boolean;
  historyLimit?: HistoryLimit;
  relayPreferences?: Partial<StoredRelayPreferences>;
}

export interface LocalHootSnapshot {
  preferences: StoredLocalPreferences;
  customFingerprints: CustomFingerprint[];
  /** Legacy compatibility alias for customFingerprints[0] ?? null */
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
  calibratedFloorRmsDb?: number;
  calibratedBandFloorDb?: number[];
}

interface SerializedPreferences {
  presetId: EnvironmentPresetId;
  outputMode: OutputMode;
  enabledTriggers: Record<string, boolean>;
  sensitivityOffsets: SensitivityOffsets;
  baseline: SerializedBaseline;
  cloudSyncConsent: boolean;
  delivery: AlertDeliveryConfig;
  deliveryOverrides: DeliveryOverrides;
  profiles: HootProfile[];
  activeProfileId: string;
  snooze: SnoozeState;
  ignoredYamnetClasses: string[];
  addedLibrarySounds: string[];
  accentColor: AccentColorId;
  showLiveHearingPill: boolean;
  preventSleep?: boolean;
  historyLimit: HistoryLimit;
  relayPreferences: StoredRelayPreferences;
  updatedAtMs: number;
  catalogVersion?: number;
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

function isAccentColorId(value: unknown): value is AccentColorId {
  return typeof value === 'string' && VALID_ACCENTS.has(value as AccentColorId);
}

function isHistoryLimit(value: unknown): value is HistoryLimit {
  return typeof value === 'number' && VALID_HISTORY_LIMITS.has(value as HistoryLimit);
}

function isDeviceRole(value: unknown): value is DeviceRole {
  return typeof value === 'string' && VALID_ROLES.has(value as DeviceRole);
}

function isValidTriggerId(value: unknown): value is TriggerId {
  return typeof value === 'string' && TRIGGER_ID_PATTERN.test(value);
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

function cloneDeliveryOverrides(overrides: DeliveryOverrides): DeliveryOverrides {
  const categories: DeliveryOverrides['categories'] = {};
  for (const [k, v] of Object.entries(overrides.categories ?? {})) {
    if (v && typeof v === 'object') {
      categories[k as keyof DeliveryOverrides['categories']] = { ...v };
    }
  }
  const triggers: DeliveryOverrides['triggers'] = {};
  for (const [k, v] of Object.entries(overrides.triggers ?? {})) {
    if (v && typeof v === 'object') {
      triggers[k] = { ...v };
    }
  }
  return { categories, triggers };
}

function sanitizeDelivery(raw: unknown, fallbackOutputMode?: OutputMode): AlertDeliveryConfig {
  const base: AlertDeliveryConfig = {
    ...DEFAULT_ALERT_DELIVERY,
    ...(fallbackOutputMode !== undefined ? { chimeEnabled: fallbackOutputMode === 'chime' } : {}),
  };
  if (!raw || typeof raw !== 'object') return base;
  const obj = raw as Partial<AlertDeliveryConfig>;
  return {
    screenCard: typeof obj.screenCard === 'boolean' ? obj.screenCard : base.screenCard,
    visualFlash:
      obj.visualFlash === 'off' || obj.visualFlash === 'edge_glow' || obj.visualFlash === 'full_flash'
        ? obj.visualFlash
        : base.visualFlash,
    chimeEnabled: typeof obj.chimeEnabled === 'boolean' ? obj.chimeEnabled : base.chimeEnabled,
    chimeStyle:
      obj.chimeStyle === 'gentle' ||
      obj.chimeStyle === 'crisp' ||
      obj.chimeStyle === 'bell' ||
      obj.chimeStyle === 'urgent' ||
      obj.chimeStyle === 'pulse'
        ? obj.chimeStyle
        : base.chimeStyle,
    chimeVolume:
      typeof obj.chimeVolume === 'number' && Number.isFinite(obj.chimeVolume)
        ? Math.max(0.1, Math.min(1.0, obj.chimeVolume))
        : base.chimeVolume,
    vibrateEnabled:
      typeof obj.vibrateEnabled === 'boolean' ? obj.vibrateEnabled : base.vibrateEnabled,
    vibratePattern:
      obj.vibratePattern === 'short' ||
      obj.vibratePattern === 'double' ||
      obj.vibratePattern === 'urgent' ||
      obj.vibratePattern === 'long'
        ? obj.vibratePattern
        : base.vibratePattern,
    osNotification:
      typeof obj.osNotification === 'boolean' ? obj.osNotification : base.osNotification,
    osNotificationSound:
      typeof obj.osNotificationSound === 'boolean'
        ? obj.osNotificationSound
        : base.osNotificationSound,
    osNotificationStack:
      typeof obj.osNotificationStack === 'boolean'
        ? obj.osNotificationStack
        : base.osNotificationStack,
    tabFlash: typeof obj.tabFlash === 'boolean' ? obj.tabFlash : base.tabFlash,
    autoDismissSec:
      obj.autoDismissSec === 0 ||
      obj.autoDismissSec === 5 ||
      obj.autoDismissSec === 10 ||
      obj.autoDismissSec === 20 ||
      obj.autoDismissSec === 30
        ? obj.autoDismissSec
        : base.autoDismissSec,
    cooldownSec:
      typeof obj.cooldownSec === 'number' && Number.isFinite(obj.cooldownSec) && obj.cooldownSec >= 0
        ? obj.cooldownSec
        : base.cooldownSec,
  };
}

function sanitizeSnooze(raw: unknown): SnoozeState {
  const base: SnoozeState = {
    ...DEFAULT_SNOOZE_STATE,
    quietHours: { ...DEFAULT_SNOOZE_STATE.quietHours },
  };
  if (!raw || typeof raw !== 'object') return base;
  const obj = raw as Partial<SnoozeState>;
  const qh = (obj.quietHours ?? {}) as Partial<SnoozeState['quietHours']>;
  return {
    untilMs:
      typeof obj.untilMs === 'number' && Number.isFinite(obj.untilMs) ? obj.untilMs : null,
    allowEmergencies:
      typeof obj.allowEmergencies === 'boolean' ? obj.allowEmergencies : base.allowEmergencies,
    quietHours: {
      enabled: typeof qh.enabled === 'boolean' ? qh.enabled : base.quietHours.enabled,
      start: typeof qh.start === 'string' && /^\d{2}:\d{2}$/.test(qh.start) ? qh.start : base.quietHours.start,
      end: typeof qh.end === 'string' && /^\d{2}:\d{2}$/.test(qh.end) ? qh.end : base.quietHours.end,
      allowEmergencies:
        typeof qh.allowEmergencies === 'boolean'
          ? qh.allowEmergencies
          : base.quietHours.allowEmergencies,
    },
  };
}

function sanitizeRelayPreferences(raw: unknown): StoredRelayPreferences {
  const base: StoredRelayPreferences = {
    deviceName: DEFAULT_RELAY_STATE.deviceName,
    role: DEFAULT_RELAY_STATE.role,
    muteLocalWhileRelaying: DEFAULT_RELAY_STATE.muteLocalWhileRelaying,
    autoPairEnabled: DEFAULT_RELAY_STATE.autoPairEnabled,
  };
  if (!raw || typeof raw !== 'object') return base;
  const obj = raw as Partial<StoredRelayPreferences>;
  return {
    deviceName:
      typeof obj.deviceName === 'string' && obj.deviceName.trim()
        ? obj.deviceName.trim()
        : base.deviceName,
    role: isDeviceRole(obj.role) ? obj.role : base.role,
    muteLocalWhileRelaying:
      typeof obj.muteLocalWhileRelaying === 'boolean'
        ? obj.muteLocalWhileRelaying
        : base.muteLocalWhileRelaying,
    autoPairEnabled:
      typeof obj.autoPairEnabled === 'boolean' ? obj.autoPairEnabled : base.autoPairEnabled,
  };
}

function sanitizeProfiles(raw: unknown): HootProfile[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    return cloneDefaultProfiles();
  }
  const valid: HootProfile[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const p = item as Partial<HootProfile>;
    if (typeof p.id !== 'string' || !p.id || typeof p.name !== 'string' || !p.name) continue;
    const builtInDefault = DEFAULT_PROFILES.find((d) => d.id === p.id);
    const resolvedName = p.builtIn && builtInDefault ? builtInDefault.name : p.name;
    valid.push({
      id: p.id,
      name: resolvedName,
      icon: typeof p.icon === 'string' ? p.icon : 'spark',
      ...(p.builtIn ? { builtIn: true } : {}),
      presetId: isEnvironmentPresetId(p.presetId) ? p.presetId : 'quiet',
      enabledTriggers: migrateLegacyTriggerMap(p.enabledTriggers),
      delivery: sanitizeDelivery(p.delivery),
      ...(p.deliveryOverrides
        ? { deliveryOverrides: cloneDeliveryOverrides(p.deliveryOverrides) }
        : {}),
    });
  }
  return valid.length > 0 ? valid : cloneDefaultProfiles();
}

export function createDefaultLocalPreferences(): StoredLocalPreferences {
  return {
    presetId: 'quiet',
    outputMode: 'visual',
    enabledTriggers: createDefaultEnabledTriggers(),
    sensitivityOffsets: createDefaultSensitivityOffsets(),
    baseline: createDefaultBaseline(-65),
    cloudSyncConsent: false,
    delivery: { ...DEFAULT_ALERT_DELIVERY },
    deliveryOverrides: cloneDeliveryOverrides(DEFAULT_DELIVERY_OVERRIDES),
    profiles: cloneDefaultProfiles(),
    activeProfileId: 'everyday',
    snooze: {
      ...DEFAULT_SNOOZE_STATE,
      quietHours: { ...DEFAULT_SNOOZE_STATE.quietHours },
    },
    ignoredYamnetClasses: [],
    addedLibrarySounds: [],
    accentColor: 'amber',
    showLiveHearingPill: false,
    preventSleep: true,
    historyLimit: 200,
    relayPreferences: {
      deviceName: DEFAULT_RELAY_STATE.deviceName,
      role: DEFAULT_RELAY_STATE.role,
      muteLocalWhileRelaying: DEFAULT_RELAY_STATE.muteLocalWhileRelaying,
      autoPairEnabled: DEFAULT_RELAY_STATE.autoPairEnabled,
    },
    updatedAtMs: 0,
  };
}

function serializeBaseline(baseline: RoomBaseline): SerializedBaseline {
  const bands: number[] = [];
  for (let i = 0; i < DSP_BAND_COUNT; i += 1) {
    const val = baseline.bandFloorDb[i];
    bands.push(typeof val === 'number' && Number.isFinite(val) ? val : baseline.floorRmsDb);
  }
  const out: SerializedBaseline = {
    calibratedAtMs: Number.isFinite(baseline.calibratedAtMs) ? baseline.calibratedAtMs : 0,
    durationMs: Number.isFinite(baseline.durationMs) ? baseline.durationMs : 0,
    frameCount: Number.isFinite(baseline.frameCount) ? baseline.frameCount : 0,
    floorRmsDb: Number.isFinite(baseline.floorRmsDb) ? baseline.floorRmsDb : -65,
    bandFloorDb: bands,
  };
  if (
    typeof baseline.calibratedFloorRmsDb === 'number' &&
    Number.isFinite(baseline.calibratedFloorRmsDb)
  ) {
    out.calibratedFloorRmsDb = baseline.calibratedFloorRmsDb;
  }
  if (baseline.calibratedBandFloorDb && baseline.calibratedBandFloorDb.length === DSP_BAND_COUNT) {
    const calBands: number[] = [];
    for (let i = 0; i < DSP_BAND_COUNT; i += 1) {
      const val = baseline.calibratedBandFloorDb[i];
      calBands.push(
        typeof val === 'number' && Number.isFinite(val) ? val : out.calibratedFloorRmsDb ?? out.floorRmsDb,
      );
    }
    out.calibratedBandFloorDb = calBands;
  }
  return out;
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
  const result: RoomBaseline = {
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
  if (
    typeof obj.calibratedFloorRmsDb === 'number' &&
    Number.isFinite(obj.calibratedFloorRmsDb)
  ) {
    result.calibratedFloorRmsDb = obj.calibratedFloorRmsDb;
  }
  if (Array.isArray(obj.calibratedBandFloorDb) && obj.calibratedBandFloorDb.length === DSP_BAND_COUNT) {
    const calBands = new Float32Array(DSP_BAND_COUNT);
    for (let i = 0; i < DSP_BAND_COUNT; i += 1) {
      const val = obj.calibratedBandFloorDb[i];
      calBands[i] = typeof val === 'number' && Number.isFinite(val) ? val : floorRmsDb;
    }
    result.calibratedBandFloorDb = calBands;
  }
  return result;
}

function sanitizeTriggerMap(raw: unknown): Record<string, boolean> {
  if (!raw || typeof raw !== 'object') return createDefaultEnabledTriggers();
  const clean: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'boolean') clean[k] = v;
  }
  return migrateLegacyTriggerMap(clean);
}

function sanitizeOffsetMap(raw: unknown): SensitivityOffsets {
  if (!raw || typeof raw !== 'object') return createDefaultSensitivityOffsets();
  const clean: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'number' && Number.isFinite(v)) clean[k] = v;
  }
  const migrated = migrateLegacyOffsetMap(clean);
  const clamped: SensitivityOffsets = {};
  for (const [k, v] of Object.entries(migrated)) {
    clamped[k] = clampSensitivity(v);
  }
  return clamped;
}

function serializePreferences(prefs: StoredLocalPreferences): SerializedPreferences {
  return {
    presetId: prefs.presetId,
    outputMode: prefs.delivery.chimeEnabled ? 'chime' : 'visual',
    enabledTriggers: { ...prefs.enabledTriggers },
    sensitivityOffsets: sanitizeOffsetMap(prefs.sensitivityOffsets),
    baseline: serializeBaseline(prefs.baseline),
    cloudSyncConsent: Boolean(prefs.cloudSyncConsent),
    delivery: sanitizeDelivery(prefs.delivery),
    deliveryOverrides: cloneDeliveryOverrides(prefs.deliveryOverrides),
    profiles: prefs.profiles.map((p) => ({
      ...p,
      enabledTriggers: { ...p.enabledTriggers },
      delivery: { ...p.delivery },
      ...(p.deliveryOverrides
        ? { deliveryOverrides: cloneDeliveryOverrides(p.deliveryOverrides) }
        : {}),
    })),
    activeProfileId: prefs.activeProfileId || 'everyday',
    snooze: sanitizeSnooze(prefs.snooze),
    ignoredYamnetClasses: Array.from(new Set(prefs.ignoredYamnetClasses)),
    addedLibrarySounds: Array.from(new Set(prefs.addedLibrarySounds)),
    accentColor: isAccentColorId(prefs.accentColor) ? prefs.accentColor : 'amber',
    showLiveHearingPill: Boolean(prefs.showLiveHearingPill),
    preventSleep: typeof prefs.preventSleep === 'boolean' ? prefs.preventSleep : true,
    historyLimit: isHistoryLimit(prefs.historyLimit) ? prefs.historyLimit : 200,
    relayPreferences: sanitizeRelayPreferences(prefs.relayPreferences),
    updatedAtMs: prefs.updatedAtMs,
    catalogVersion: CATALOG_VERSION,
  };
}

function keepCustomKeys<T>(
  defaults: Record<string, T>,
  raw: unknown,
  isValue: (v: unknown) => v is T,
): Record<string, T> {
  const result = { ...defaults };
  if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (k.startsWith('custom') && isValue(v)) result[k] = v;
    }
  }
  return result;
}

function resetProfilesToCatalog(raw: unknown): HootProfile[] {
  const userProfiles = sanitizeProfiles(raw).filter(
    (p) => !p.builtIn && !DEFAULT_PROFILES.some((d) => d.id === p.id),
  );
  return [...cloneDefaultProfiles(), ...userProfiles];
}

function deserializePreferences(raw: unknown): StoredLocalPreferences {
  const defaults = createDefaultLocalPreferences();
  if (!raw || typeof raw !== 'object') return defaults;
  const obj = raw as Partial<SerializedPreferences>;

  const legacyOutputMode = isOutputMode(obj.outputMode) ? obj.outputMode : defaults.outputMode;
  const delivery = sanitizeDelivery(obj.delivery, obj.delivery ? undefined : legacyOutputMode);
  const outputMode: OutputMode = delivery.chimeEnabled ? 'chime' : 'visual';
  const catalogIsCurrent = obj.catalogVersion === CATALOG_VERSION;

  return {
    presetId: isEnvironmentPresetId(obj.presetId) ? obj.presetId : defaults.presetId,
    outputMode,
    enabledTriggers: catalogIsCurrent
      ? sanitizeTriggerMap(obj.enabledTriggers)
      : keepCustomKeys(
          createDefaultEnabledTriggers(),
          obj.enabledTriggers,
          (v): v is boolean => typeof v === 'boolean',
        ),
    sensitivityOffsets: catalogIsCurrent
      ? sanitizeOffsetMap(obj.sensitivityOffsets)
      : keepCustomKeys(
          createDefaultSensitivityOffsets(),
          obj.sensitivityOffsets,
          (v): v is number => typeof v === 'number' && Number.isFinite(v),
        ),
    baseline: deserializeBaseline(obj.baseline),
    cloudSyncConsent:
      typeof obj.cloudSyncConsent === 'boolean' ? obj.cloudSyncConsent : defaults.cloudSyncConsent,
    delivery,
    deliveryOverrides: obj.deliveryOverrides
      ? cloneDeliveryOverrides(obj.deliveryOverrides)
      : cloneDeliveryOverrides(DEFAULT_DELIVERY_OVERRIDES),
    profiles: catalogIsCurrent ? sanitizeProfiles(obj.profiles) : resetProfilesToCatalog(obj.profiles),
    activeProfileId:
      typeof obj.activeProfileId === 'string' && obj.activeProfileId
        ? obj.activeProfileId
        : defaults.activeProfileId,
    snooze: sanitizeSnooze(obj.snooze),
    ignoredYamnetClasses: Array.isArray(obj.ignoredYamnetClasses)
      ? Array.from(new Set(obj.ignoredYamnetClasses.filter((c): c is string => typeof c === 'string' && c.length > 0)))
      : [],
    addedLibrarySounds: Array.isArray(obj.addedLibrarySounds)
      ? Array.from(new Set(obj.addedLibrarySounds.filter((s): s is string => typeof s === 'string' && s.length > 0)))
      : [],
    accentColor: isAccentColorId(obj.accentColor) ? obj.accentColor : defaults.accentColor,
    showLiveHearingPill:
      typeof obj.showLiveHearingPill === 'boolean'
        ? obj.showLiveHearingPill
        : defaults.showLiveHearingPill,
    preventSleep:
      typeof obj.preventSleep === 'boolean' ? obj.preventSleep : defaults.preventSleep,
    historyLimit: isHistoryLimit(obj.historyLimit) ? obj.historyLimit : defaults.historyLimit,
    relayPreferences: sanitizeRelayPreferences(obj.relayPreferences),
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
      ...(prefs.baseline.calibratedBandFloorDb
        ? { calibratedBandFloorDb: new Float32Array(prefs.baseline.calibratedBandFloorDb) }
        : {}),
    },
    cloudSyncConsent: Boolean(prefs.cloudSyncConsent),
    delivery: { ...prefs.delivery },
    deliveryOverrides: cloneDeliveryOverrides(prefs.deliveryOverrides),
    profiles: prefs.profiles.map((p) => ({
      ...p,
      enabledTriggers: { ...p.enabledTriggers },
      delivery: { ...p.delivery },
      ...(p.deliveryOverrides
        ? { deliveryOverrides: cloneDeliveryOverrides(p.deliveryOverrides) }
        : {}),
    })),
    activeProfileId: prefs.activeProfileId,
    snooze: {
      ...prefs.snooze,
      quietHours: { ...prefs.snooze.quietHours },
    },
    ignoredYamnetClasses: [...prefs.ignoredYamnetClasses],
    addedLibrarySounds: [...prefs.addedLibrarySounds],
    accentColor: prefs.accentColor,
    showLiveHearingPill: prefs.showLiveHearingPill,
    preventSleep: prefs.preventSleep,
    historyLimit: prefs.historyLimit,
    relayPreferences: { ...prefs.relayPreferences },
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
    ...(typeof fp.icon === 'string' && fp.icon ? { icon: fp.icon } : {}),
    ...(typeof fp.enabled === 'boolean' ? { enabled: fp.enabled } : {}),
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
  const triggerId: TriggerId = isValidTriggerId(event.triggerId) ? event.triggerId : 'knock';
  const meta = getTriggerMeta(triggerId);
  const clean: AlertEvent = {
    id: String(event.id || `evt-${Date.now()}`),
    triggerId,
    categoryId: event.categoryId ?? getCategoryForTrigger(triggerId),
    label: String(event.label || meta.label),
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
  if (typeof event.sourceDeviceName === 'string' && event.sourceDeviceName) {
    clean.sourceDeviceName = event.sourceDeviceName;
  }
  if (typeof event.remote === 'boolean') {
    clean.remote = event.remote;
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
  private memoryFingerprints: CustomFingerprint[] = [];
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

      const nextEnabled: Record<string, boolean> = { ...current.enabledTriggers };
      if (partial.enabledTriggers) {
        if (typeof partial.enabledTriggers.attention === 'boolean') {
          const val = partial.enabledTriggers.attention;
          for (const k of ['clap_snap']) {
            if (typeof partial.enabledTriggers[k] !== 'boolean') {
              nextEnabled[k] = val;
            }
          }
        }
        if (typeof partial.enabledTriggers.alarm === 'boolean') {
          const val = partial.enabledTriggers.alarm;
          for (const k of ['emergency_siren', 'alarm_beep', 'buzzer']) {
            if (typeof partial.enabledTriggers[k] !== 'boolean') {
              nextEnabled[k] = val;
            }
          }
        }
        for (const [k, v] of Object.entries(partial.enabledTriggers)) {
          if (typeof v === 'boolean' && k !== 'alarm' && k !== 'attention') {
            nextEnabled[k] = v;
          }
        }
      }

      const nextOffsets: SensitivityOffsets = { ...current.sensitivityOffsets };
      if (partial.sensitivityOffsets) {
        for (const [k, v] of Object.entries(partial.sensitivityOffsets)) {
          if (typeof v === 'number' && Number.isFinite(v)) {
            nextOffsets[k] = clampSensitivity(v);
          }
        }
      }

      let nextDelivery: AlertDeliveryConfig = { ...current.delivery };
      if (partial.delivery) {
        nextDelivery = sanitizeDelivery({ ...nextDelivery, ...partial.delivery });
      }
      if (
        partial.outputMode &&
        isOutputMode(partial.outputMode) &&
        partial.delivery?.chimeEnabled === undefined
      ) {
        nextDelivery = {
          ...nextDelivery,
          chimeEnabled: partial.outputMode === 'chime',
        };
      }

      const merged: StoredLocalPreferences = {
        presetId:
          partial.presetId && isEnvironmentPresetId(partial.presetId)
            ? partial.presetId
            : current.presetId,
        outputMode: nextDelivery.chimeEnabled ? 'chime' : 'visual',
        enabledTriggers: nextEnabled,
        sensitivityOffsets: nextOffsets,
        baseline: partial.baseline
          ? deserializeBaseline(serializeBaseline(partial.baseline))
          : current.baseline,
        cloudSyncConsent:
          typeof partial.cloudSyncConsent === 'boolean'
            ? partial.cloudSyncConsent
            : current.cloudSyncConsent,
        delivery: nextDelivery,
        deliveryOverrides: partial.deliveryOverrides
          ? cloneDeliveryOverrides(partial.deliveryOverrides)
          : cloneDeliveryOverrides(current.deliveryOverrides),
        profiles: partial.profiles ? sanitizeProfiles(partial.profiles) : current.profiles,
        activeProfileId:
          typeof partial.activeProfileId === 'string' && partial.activeProfileId
            ? partial.activeProfileId
            : current.activeProfileId,
        snooze: partial.snooze ? sanitizeSnooze(partial.snooze) : current.snooze,
        ignoredYamnetClasses: partial.ignoredYamnetClasses
          ? Array.from(new Set(partial.ignoredYamnetClasses))
          : [...current.ignoredYamnetClasses],
        addedLibrarySounds: partial.addedLibrarySounds
          ? Array.from(new Set(partial.addedLibrarySounds))
          : [...current.addedLibrarySounds],
        accentColor:
          partial.accentColor && isAccentColorId(partial.accentColor)
            ? partial.accentColor
            : current.accentColor,
        showLiveHearingPill:
          typeof partial.showLiveHearingPill === 'boolean'
            ? partial.showLiveHearingPill
            : current.showLiveHearingPill,
        preventSleep:
          typeof partial.preventSleep === 'boolean'
            ? partial.preventSleep
            : current.preventSleep,
        historyLimit:
          partial.historyLimit && isHistoryLimit(partial.historyLimit)
            ? partial.historyLimit
            : current.historyLimit,
        relayPreferences: partial.relayPreferences
          ? sanitizeRelayPreferences({
              ...current.relayPreferences,
              ...partial.relayPreferences,
            })
          : { ...current.relayPreferences },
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

  async loadCustomFingerprints(): Promise<CustomFingerprint[]> {
    const database = await this.getDatabase();
    if (!database) {
      return this.memoryFingerprints.map((fp) => sanitizeCustomFingerprint(fp));
    }
    try {
      const tx = database.transaction(STORE_CUSTOM_VECTORS, 'readonly');
      const store = tx.objectStore(STORE_CUSTOM_VECTORS);
      const rawList = await requestToPromise(store.get(VECTORS_LIST_KEY));
      if (Array.isArray(rawList)) {
        const cleaned = rawList
          .map((item) => tryDeserializeFingerprint(item))
          .filter((item): item is CustomFingerprint => item !== null)
          .slice(0, MAX_CUSTOM_FINGERPRINTS);
        this.memoryFingerprints = cleaned;
        return cleaned.map((fp) => sanitizeCustomFingerprint(fp));
      }

      // Migrate legacy v1 'primary' single fingerprint seamlessly
      const legacyRaw = await requestToPromise(store.get(PRIMARY_VECTOR_KEY));
      const legacyFp = tryDeserializeFingerprint(legacyRaw);
      this.memoryFingerprints = legacyFp ? [legacyFp] : [];
      return this.memoryFingerprints.map((fp) => sanitizeCustomFingerprint(fp));
    } catch {
      this.degradeToMemory();
      return this.memoryFingerprints.map((fp) => sanitizeCustomFingerprint(fp));
    }
  }

  async saveCustomFingerprints(fingerprints: CustomFingerprint[]): Promise<void> {
    const sanitized = fingerprints
      .slice(0, MAX_CUSTOM_FINGERPRINTS)
      .map((fp) => sanitizeCustomFingerprint(fp));

    await this.enqueueWrite(async () => {
      this.memoryFingerprints = sanitized;
      const database = await this.getDatabase();
      if (!database) return;
      try {
        const tx = database.transaction(STORE_CUSTOM_VECTORS, 'readwrite');
        const store = tx.objectStore(STORE_CUSTOM_VECTORS);
        store.put(sanitized, VECTORS_LIST_KEY);
        if (sanitized[0]) {
          store.put(sanitized[0], PRIMARY_VECTOR_KEY);
        } else {
          store.delete(PRIMARY_VECTOR_KEY);
        }
        await transactionDone(tx);
      } catch {
        this.degradeToMemory();
      }
    });
  }

  async deleteCustomFingerprint(id: string): Promise<void> {
    const current = await this.loadCustomFingerprints();
    const next = current.filter((fp) => fp.id !== id);
    await this.saveCustomFingerprints(next);
  }

  async loadCustomFingerprint(): Promise<CustomFingerprint | null> {
    const list = await this.loadCustomFingerprints();
    return list[0] ?? null;
  }

  async saveCustomFingerprint(fingerprint: CustomFingerprint | null): Promise<void> {
    if (!fingerprint) {
      await this.saveCustomFingerprints([]);
      return;
    }
    const sanitized = sanitizeCustomFingerprint(fingerprint);
    const existing = await this.loadCustomFingerprints();
    const filtered = existing.filter((fp) => fp.id !== sanitized.id);
    const next = [...filtered, sanitized].slice(-MAX_CUSTOM_FINGERPRINTS);
    await this.saveCustomFingerprints(next);
  }

  async loadAlerts(limit?: number): Promise<AlertEvent[]> {
    const effectiveLimit = limit ?? this.memoryPrefs.historyLimit ?? MAX_LOCAL_ALERTS;
    const database = await this.getDatabase();
    if (!database) {
      return sortAlertsDesc(this.memoryAlerts).slice(0, effectiveLimit);
    }
    try {
      const tx = database.transaction(STORE_ALERTS, 'readonly');
      const rawAll = await requestToPromise(tx.objectStore(STORE_ALERTS).getAll());
      const cleaned = rawAll
        .filter((item): item is AlertEvent => Boolean(item && typeof item === 'object'))
        .map((item) => sanitizeAlertEvent(item));
      this.memoryAlerts = sortAlertsDesc(cleaned).slice(0, effectiveLimit);
      return this.memoryAlerts.map((item) => ({ ...item }));
    } catch {
      this.degradeToMemory();
      return sortAlertsDesc(this.memoryAlerts).slice(0, effectiveLimit);
    }
  }

  async saveAlert(event: AlertEvent, limit?: number): Promise<AlertEvent> {
    const sanitized = sanitizeAlertEvent(event);

    await this.enqueueWrite(async () => {
      const effectiveLimit = limit ?? this.memoryPrefs.historyLimit ?? MAX_LOCAL_ALERTS;
      const existing = await this.loadAlerts(effectiveLimit);
      const withoutDup = existing.filter((item) => item.id !== sanitized.id);
      const next = sortAlertsDesc([sanitized, ...withoutDup]);
      const kept = next.slice(0, effectiveLimit);
      const evicted = next.slice(effectiveLimit);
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

  async deleteLocalAlert(alertId: string): Promise<void> {
    await this.enqueueWrite(async () => {
      this.memoryAlerts = this.memoryAlerts.filter((item) => item.id !== alertId);
      const database = await this.getDatabase();
      if (!database) return;
      try {
        const tx = database.transaction(STORE_ALERTS, 'readwrite');
        tx.objectStore(STORE_ALERTS).delete(alertId);
        await transactionDone(tx);
      } catch {
        this.degradeToMemory();
      }
    });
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
    const preferences = await this.loadPreferences();
    const [customFingerprints, recentAlerts] = await Promise.all([
      this.loadCustomFingerprints(),
      this.loadAlerts(preferences.historyLimit),
    ]);
    return {
      preferences,
      customFingerprints,
      customFingerprint: customFingerprints[0] ?? null,
      recentAlerts,
    };
  }

  async exportMetadataJson(): Promise<string> {
    await this.writeQueue;
    const state = await this.loadAll();
    return JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        note: 'Metadata only — no raw audio is ever recorded or stored.',
        preferences: serializePreferences(state.preferences),
        customFingerprints: state.customFingerprints,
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
