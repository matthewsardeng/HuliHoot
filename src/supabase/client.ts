import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { DSP_BAND_COUNT } from '../audio/dspEngine';
import {
  ENVIRONMENT_PRESETS,
  getCategoryForTrigger,
  migrateLegacyOffsetMap,
  migrateLegacyTriggerMap,
  type CustomSampleQuality,
  type EnvironmentPresetId,
  type SoundCategoryId,
  type TriggerId,
} from '../audio/types';
import {
  SENSITIVITY_MAX,
  SENSITIVITY_MIN,
  type AccentColorId,
  type AlertDeliveryConfig,
  type DeliveryOverrides,
  type HistoryLimit,
  type HootProfile,
  type OutputMode,
  type SensitivityOffsets,
} from '../contracts/hootContract';

export interface SupabaseEnvConfig {
  url: string;
  anonKey: string;
}

export interface DemoAccountConfig {
  email: string;
  password: string;
}

export interface AuthSessionUser {
  id: string;
  email: string | null;
}

export interface CloudPreferencesRecord {
  user_id: string;
  preset_id: EnvironmentPresetId;
  output_mode: OutputMode;
  enabled_triggers: Record<string, boolean>;
  sensitivity_offsets: SensitivityOffsets;
  cloud_sync_consent: boolean;
  updated_at: string;
  // Migration 002 optional v2 columns
  alert_delivery?: Partial<AlertDeliveryConfig>;
  delivery_overrides?: DeliveryOverrides;
  profiles?: HootProfile[];
  active_profile_id?: string;
  ignored_classes?: string[];
  added_library_sounds?: string[];
  accent_color?: AccentColorId;
  history_limit?: HistoryLimit;
  terms_accepted_at?: string | null;
}

export interface CloudAlertRecord {
  id: string;
  user_id: string;
  trigger_id: TriggerId;
  label: string;
  detected_at: string;
  confidence: number;
  snr_db: number;
  latency_ms: number;
  matched_label: string;
  explanation: string;
  simulated: boolean;
  marked_false_alarm: boolean;
  // Migration 002 optional v2 columns
  category_id?: SoundCategoryId;
  source_device_name?: string;
}

export interface CloudCustomVectorRecord {
  id: string;
  user_id: string;
  label: string;
  vector_32: number[];
  peak_snr_db: number;
  active_frame_count: number;
  quality: CustomSampleQuality;
  quality_message: string;
  created_at: string;
  updated_at: string;
}

export interface HootSupabaseGateway {
  getSession(): Promise<AuthSessionUser | null>;
  onAuthStateChange(listener: (user: AuthSessionUser | null) => void): () => void;
  signInWithPassword(
    email: string,
    password: string,
  ): Promise<{ user: AuthSessionUser | null; error: string | null }>;
  signUp(
    email: string,
    password: string,
  ): Promise<{ user: AuthSessionUser | null; needsConfirmation: boolean; error: string | null }>;
  signOut(): Promise<{ error: string | null }>;
  fetchPreferences(userId: string): Promise<CloudPreferencesRecord | null>;
  upsertPreferences(record: CloudPreferencesRecord): Promise<void>;
  fetchAlertLogs(userId: string, limit: number): Promise<CloudAlertRecord[]>;
  upsertAlertLog(record: CloudAlertRecord): Promise<void>;
  updateAlertFalseAlarm(userId: string, alertId: string, markedFalseAlarm: boolean): Promise<void>;
  deleteAllAlertLogs(userId: string): Promise<void>;
  fetchCustomVector(userId: string): Promise<CloudCustomVectorRecord | null>;
  fetchCustomVectors?(userId: string): Promise<CloudCustomVectorRecord[]>;
  upsertCustomVector(record: CloudCustomVectorRecord): Promise<void>;
  deleteCustomVector?(userId: string, id: string): Promise<void>;
  deleteCustomVectors(userId: string): Promise<void>;
  deleteMyAccount(): Promise<void>;
  getRealtimeClient?(): SupabaseClient | null;
}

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
const TRIGGER_ID_PATTERN = /^[a-z0-9_:-]{1,80}$/;

const V1_PREFS_SELECT =
  'user_id, preset_id, output_mode, enabled_triggers, sensitivity_offsets, cloud_sync_consent, updated_at';
const V2_PREFS_SELECT = `${V1_PREFS_SELECT}, alert_delivery, delivery_overrides, profiles, active_profile_id, ignored_classes, added_library_sounds, accent_color, history_limit, terms_accepted_at`;

const V1_ALERTS_SELECT =
  'id, user_id, trigger_id, label, detected_at, confidence, snr_db, latency_ms, matched_label, explanation, simulated, marked_false_alarm';
const V2_ALERTS_SELECT = `${V1_ALERTS_SELECT}, category_id, source_device_name`;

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

function isValidTriggerId(value: unknown): value is TriggerId {
  return typeof value === 'string' && TRIGGER_ID_PATTERN.test(value);
}

function isMissingColumnError(error: { message?: string; code?: string } | null | undefined): boolean {
  if (!error) return false;
  if (error.code === '42703' || error.code === 'PGRST204') return true;
  const msg = (error.message ?? '').toLowerCase();
  return msg.includes('column') && (msg.includes('does not exist') || msg.includes('schema cache'));
}

export function validateVector32(vector: readonly number[]): number[] {
  if (!Array.isArray(vector) || vector.length !== DSP_BAND_COUNT) {
    throw new Error(`Custom vector must have exactly ${DSP_BAND_COUNT} bands.`);
  }
  const clean: number[] = [];
  for (let i = 0; i < DSP_BAND_COUNT; i += 1) {
    const val = vector[i];
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      throw new Error('Custom vector must contain only finite numbers.');
    }
    clean.push(val);
  }
  return clean;
}

export function readSupabaseEnvConfig(
  env?: Record<string, string | undefined>,
): SupabaseEnvConfig | null {
  const source = env ?? (import.meta.env as Record<string, string | undefined>);
  const url = (source.VITE_SUPABASE_URL ?? '').trim();
  const anonKey = (source.VITE_SUPABASE_ANON_KEY ?? '').trim();
  if (!url || !anonKey) return null;

  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
  } catch {
    return null;
  }

  return { url, anonKey };
}

export function isSupabaseConfigured(env?: Record<string, string | undefined>): boolean {
  return readSupabaseEnvConfig(env) !== null;
}

export function readDemoAccountConfig(
  env?: Record<string, string | undefined>,
): DemoAccountConfig | null {
  const source = env ?? (import.meta.env as Record<string, string | undefined>);
  const email = (source.VITE_DEMO_EMAIL ?? '').trim();
  const password = (source.VITE_DEMO_PASSWORD ?? '').trim();
  if (!email || !email.includes('@') || !password) return null;
  return { email, password };
}

export function formatSupabaseError(raw: string, context: 'auth' | 'sync' = 'auth'): string {
  const msg = raw.trim();
  const lower = msg.toLowerCase();
  if (lower.includes('invalid login credentials')) {
    return 'Incorrect email or password.';
  }
  if (lower.includes('email not confirmed')) {
    return 'Check your email to confirm your account, then sign in.';
  }
  if (lower.includes('user already registered') || lower.includes('already been registered')) {
    return 'An account with this email already exists. Try signing in instead.';
  }
  if (lower.includes('rate limit') || lower.includes('too many requests')) {
    return 'Too many attempts. Please wait a minute and try again.';
  }
  if (
    lower.includes('pgrst205') ||
    lower.includes('schema cache') ||
    (lower.includes('relation') && lower.includes('does not exist'))
  ) {
    return 'Cloud sync tables are not set up on Supabase yet.';
  }
  if (!msg) {
    return context === 'sync' ? 'Cloud sync failed. Try again.' : 'Authentication failed. Try again.';
  }
  return msg;
}

let cachedClientUrl: string | null = null;
let cachedClient: SupabaseClient | null = null;

/**
 * Returns a shared SupabaseClient instance when configured (used by both
 * AccountSync and DeviceRelay for Realtime Broadcast + Presence).
 */
export function getHootSupabaseClient(config?: SupabaseEnvConfig | null): SupabaseClient | null {
  const resolved = config === undefined ? readSupabaseEnvConfig() : config;
  if (!resolved) return null;

  const cacheKey = `${resolved.url}|${resolved.anonKey}`;
  if (cachedClient && cachedClientUrl === cacheKey) {
    return cachedClient;
  }

  cachedClient = createClient(resolved.url, resolved.anonKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
    },
  });
  cachedClientUrl = cacheKey;
  return cachedClient;
}

function sanitizePreferencesRow(raw: unknown): CloudPreferencesRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const row = raw as Record<string, unknown>;
  if (typeof row.user_id !== 'string' || !row.user_id) return null;

  const rawTriggers = (row.enabled_triggers ?? {}) as Record<string, unknown>;
  const cleanTriggers: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(rawTriggers)) {
    if (typeof v === 'boolean') cleanTriggers[k] = v;
  }

  const rawOffsets = (row.sensitivity_offsets ?? {}) as Record<string, unknown>;
  const cleanOffsets: Record<string, number> = {};
  for (const [k, v] of Object.entries(rawOffsets)) {
    if (typeof v === 'number' && Number.isFinite(v)) cleanOffsets[k] = clampSensitivity(v);
  }

  const record: CloudPreferencesRecord = {
    user_id: row.user_id,
    preset_id: isEnvironmentPresetId(row.preset_id) ? row.preset_id : 'quiet',
    output_mode: isOutputMode(row.output_mode) ? row.output_mode : 'visual',
    enabled_triggers: migrateLegacyTriggerMap(cleanTriggers),
    sensitivity_offsets: migrateLegacyOffsetMap(cleanOffsets),
    cloud_sync_consent: Boolean(row.cloud_sync_consent),
    updated_at: typeof row.updated_at === 'string' ? row.updated_at : new Date().toISOString(),
  };

  if (row.alert_delivery && typeof row.alert_delivery === 'object') {
    record.alert_delivery = row.alert_delivery as Partial<AlertDeliveryConfig>;
  }
  if (row.delivery_overrides && typeof row.delivery_overrides === 'object') {
    record.delivery_overrides = row.delivery_overrides as DeliveryOverrides;
  }
  if (Array.isArray(row.profiles)) {
    record.profiles = row.profiles as HootProfile[];
  }
  if (typeof row.active_profile_id === 'string' && row.active_profile_id) {
    record.active_profile_id = row.active_profile_id;
  }
  if (Array.isArray(row.ignored_classes)) {
    record.ignored_classes = row.ignored_classes.filter(
      (c): c is string => typeof c === 'string' && c.length > 0,
    );
  }
  if (Array.isArray(row.added_library_sounds)) {
    record.added_library_sounds = row.added_library_sounds.filter(
      (s): s is string => typeof s === 'string' && s.length > 0,
    );
  }
  if (typeof row.accent_color === 'string' && VALID_ACCENTS.has(row.accent_color as AccentColorId)) {
    record.accent_color = row.accent_color as AccentColorId;
  }
  if (
    typeof row.history_limit === 'number' &&
    VALID_HISTORY_LIMITS.has(row.history_limit as HistoryLimit)
  ) {
    record.history_limit = row.history_limit as HistoryLimit;
  }
  if (typeof row.terms_accepted_at === 'string') {
    record.terms_accepted_at = row.terms_accepted_at;
  }

  return record;
}

function sanitizeAlertRow(raw: unknown): CloudAlertRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const row = raw as Record<string, unknown>;
  if (typeof row.id !== 'string' || typeof row.user_id !== 'string') return null;

  const triggerId: TriggerId = isValidTriggerId(row.trigger_id) ? row.trigger_id : 'knock';
  return {
    id: row.id,
    user_id: row.user_id,
    trigger_id: triggerId,
    label: typeof row.label === 'string' ? row.label : 'Sound Alert',
    detected_at: typeof row.detected_at === 'string' ? row.detected_at : new Date().toISOString(),
    confidence:
      typeof row.confidence === 'number' && Number.isFinite(row.confidence) ? row.confidence : 0,
    snr_db: typeof row.snr_db === 'number' && Number.isFinite(row.snr_db) ? row.snr_db : 0,
    latency_ms:
      typeof row.latency_ms === 'number' && Number.isFinite(row.latency_ms) ? row.latency_ms : 0,
    matched_label: typeof row.matched_label === 'string' ? row.matched_label : '',
    explanation: typeof row.explanation === 'string' ? row.explanation : '',
    simulated: Boolean(row.simulated),
    marked_false_alarm: Boolean(row.marked_false_alarm),
    category_id:
      typeof row.category_id === 'string' && row.category_id
        ? (row.category_id as SoundCategoryId)
        : getCategoryForTrigger(triggerId),
    source_device_name: typeof row.source_device_name === 'string' ? row.source_device_name : '',
  };
}

function sanitizeCustomVectorRow(raw: unknown): CloudCustomVectorRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const row = raw as Record<string, unknown>;
  if (typeof row.id !== 'string' || typeof row.user_id !== 'string') return null;
  if (!Array.isArray(row.vector_32)) return null;

  let vector: number[];
  try {
    vector = validateVector32(row.vector_32 as number[]);
  } catch {
    return null;
  }

  const quality: CustomSampleQuality =
    typeof row.quality === 'string' && VALID_QUALITIES.has(row.quality as CustomSampleQuality)
      ? (row.quality as CustomSampleQuality)
      : 'good';

  return {
    id: row.id,
    user_id: row.user_id,
    label: typeof row.label === 'string' && row.label.trim() ? row.label.trim() : 'Custom Sound',
    vector_32: vector,
    peak_snr_db:
      typeof row.peak_snr_db === 'number' && Number.isFinite(row.peak_snr_db)
        ? row.peak_snr_db
        : 0,
    active_frame_count:
      typeof row.active_frame_count === 'number' && Number.isFinite(row.active_frame_count)
        ? Math.max(0, Math.round(row.active_frame_count))
        : 0,
    quality,
    quality_message: typeof row.quality_message === 'string' ? row.quality_message : '',
    created_at: typeof row.created_at === 'string' ? row.created_at : new Date().toISOString(),
    updated_at: typeof row.updated_at === 'string' ? row.updated_at : new Date().toISOString(),
  };
}

function createGatewayFromClient(client: SupabaseClient): HootSupabaseGateway {
  return {
    getRealtimeClient(): SupabaseClient {
      return client;
    },

    async getSession(): Promise<AuthSessionUser | null> {
      const { data, error } = await client.auth.getSession();
      if (error || !data.session?.user) return null;
      return { id: data.session.user.id, email: data.session.user.email ?? null };
    },

    onAuthStateChange(listener: (user: AuthSessionUser | null) => void): () => void {
      const { data } = client.auth.onAuthStateChange((_event, session) => {
        listener(session?.user ? { id: session.user.id, email: session.user.email ?? null } : null);
      });
      return () => {
        data.subscription.unsubscribe();
      };
    },

    async signInWithPassword(email: string, password: string) {
      const { data, error } = await client.auth.signInWithPassword({ email, password });
      if (error) {
        return { user: null, error: formatSupabaseError(error.message, 'auth') };
      }
      const user = data.user ? { id: data.user.id, email: data.user.email ?? null } : null;
      return { user, error: null };
    },

    async signUp(email: string, password: string) {
      const { data, error } = await client.auth.signUp({ email, password });
      if (error) {
        return {
          user: null,
          needsConfirmation: false,
          error: formatSupabaseError(error.message, 'auth'),
        };
      }
      const hasSession = Boolean(data.session && data.user);
      const user = hasSession && data.user ? { id: data.user.id, email: data.user.email ?? null } : null;
      return { user, needsConfirmation: !hasSession, error: null };
    },

    async signOut() {
      const { error } = await client.auth.signOut();
      return { error: error ? error.message : null };
    },

    async fetchPreferences(userId: string): Promise<CloudPreferencesRecord | null> {
      const v2Res = await client
        .from('user_preferences')
        .select(V2_PREFS_SELECT)
        .eq('user_id', userId)
        .maybeSingle();

      if (!v2Res.error) {
        return sanitizePreferencesRow(v2Res.data);
      }
      if (!isMissingColumnError(v2Res.error)) {
        throw new Error(formatSupabaseError(v2Res.error.message, 'sync'));
      }

      // Graceful fallback when remote DB only has 001 columns
      const v1Res = await client
        .from('user_preferences')
        .select(V1_PREFS_SELECT)
        .eq('user_id', userId)
        .maybeSingle();
      if (v1Res.error) throw new Error(v1Res.error.message);
      return sanitizePreferencesRow(v1Res.data);
    },

    async upsertPreferences(record: CloudPreferencesRecord): Promise<void> {
      const v1Payload = {
        user_id: record.user_id,
        preset_id: record.preset_id,
        output_mode: record.output_mode,
        enabled_triggers: { ...record.enabled_triggers },
        sensitivity_offsets: Object.fromEntries(
          Object.entries(record.sensitivity_offsets).map(([k, v]) => [k, clampSensitivity(v)]),
        ),
        cloud_sync_consent: Boolean(record.cloud_sync_consent),
        updated_at: record.updated_at,
      };

      const v2Payload = {
        ...v1Payload,
        ...(record.alert_delivery ? { alert_delivery: record.alert_delivery } : {}),
        ...(record.delivery_overrides ? { delivery_overrides: record.delivery_overrides } : {}),
        ...(record.profiles ? { profiles: record.profiles } : {}),
        ...(record.active_profile_id ? { active_profile_id: record.active_profile_id } : {}),
        ...(record.ignored_classes ? { ignored_classes: record.ignored_classes } : {}),
        ...(record.added_library_sounds
          ? { added_library_sounds: record.added_library_sounds }
          : {}),
        ...(record.accent_color ? { accent_color: record.accent_color } : {}),
        ...(record.history_limit ? { history_limit: record.history_limit } : {}),
        ...(record.terms_accepted_at !== undefined
          ? { terms_accepted_at: record.terms_accepted_at }
          : {}),
      };

      const { error } = await client
        .from('user_preferences')
        .upsert(v2Payload, { onConflict: 'user_id' });
      if (!error) return;
      if (!isMissingColumnError(error)) {
        throw new Error(formatSupabaseError(error.message, 'sync'));
      }

      // Safe fallback to 001 columns
      const fallback = await client
        .from('user_preferences')
        .upsert(v1Payload, { onConflict: 'user_id' });
      if (fallback.error) throw new Error(fallback.error.message);
    },

    async fetchAlertLogs(userId: string, limit: number): Promise<CloudAlertRecord[]> {
      const v2Res = await client
        .from('alert_logs')
        .select(V2_ALERTS_SELECT)
        .eq('user_id', userId)
        .order('detected_at', { ascending: false })
        .limit(limit);

      if (!v2Res.error) {
        if (!Array.isArray(v2Res.data)) return [];
        return v2Res.data
          .map((row) => sanitizeAlertRow(row))
          .filter((row): row is CloudAlertRecord => row !== null);
      }
      if (!isMissingColumnError(v2Res.error)) {
        throw new Error(formatSupabaseError(v2Res.error.message, 'sync'));
      }

      const v1Res = await client
        .from('alert_logs')
        .select(V1_ALERTS_SELECT)
        .eq('user_id', userId)
        .order('detected_at', { ascending: false })
        .limit(limit);
      if (v1Res.error) throw new Error(v1Res.error.message);
      if (!Array.isArray(v1Res.data)) return [];
      return v1Res.data
        .map((row) => sanitizeAlertRow(row))
        .filter((row): row is CloudAlertRecord => row !== null);
    },

    async upsertAlertLog(record: CloudAlertRecord): Promise<void> {
      const v1Payload = {
        id: record.id,
        user_id: record.user_id,
        trigger_id: record.trigger_id,
        label: record.label,
        detected_at: record.detected_at,
        confidence: Math.max(0, Math.min(1, record.confidence)),
        snr_db: record.snr_db,
        latency_ms: record.latency_ms,
        matched_label: record.matched_label,
        explanation: record.explanation,
        simulated: Boolean(record.simulated),
        marked_false_alarm: Boolean(record.marked_false_alarm),
      };

      const v2Payload = {
        ...v1Payload,
        category_id: record.category_id ?? getCategoryForTrigger(record.trigger_id),
        source_device_name: record.source_device_name ?? '',
      };

      const { error } = await client
        .from('alert_logs')
        .upsert(v2Payload, { onConflict: 'user_id,id' });
      if (!error) return;
      if (!isMissingColumnError(error)) {
        throw new Error(formatSupabaseError(error.message, 'sync'));
      }

      const fallback = await client
        .from('alert_logs')
        .upsert(v1Payload, { onConflict: 'user_id,id' });
      if (fallback.error) throw new Error(fallback.error.message);
    },

    async updateAlertFalseAlarm(
      userId: string,
      alertId: string,
      markedFalseAlarm: boolean,
    ): Promise<void> {
      const { error } = await client
        .from('alert_logs')
        .update({ marked_false_alarm: Boolean(markedFalseAlarm) })
        .eq('user_id', userId)
        .eq('id', alertId);
      if (error) throw new Error(error.message);
    },

    async deleteAllAlertLogs(userId: string): Promise<void> {
      const { error } = await client.from('alert_logs').delete().eq('user_id', userId);
      if (error) throw new Error(error.message);
    },

    async fetchCustomVector(userId: string): Promise<CloudCustomVectorRecord | null> {
      const list = await this.fetchCustomVectors!(userId);
      return list[0] ?? null;
    },

    async fetchCustomVectors(userId: string): Promise<CloudCustomVectorRecord[]> {
      const { data, error } = await client
        .from('custom_sound_vectors')
        .select(
          'id, user_id, label, vector_32, peak_snr_db, active_frame_count, quality, quality_message, created_at, updated_at',
        )
        .eq('user_id', userId)
        .order('updated_at', { ascending: false })
        .limit(8);
      if (error) throw new Error(error.message);
      if (!Array.isArray(data)) return [];
      return data
        .map((row) => sanitizeCustomVectorRow(row))
        .filter((row): row is CloudCustomVectorRecord => row !== null);
    },

    async upsertCustomVector(record: CloudCustomVectorRecord): Promise<void> {
      const payload: CloudCustomVectorRecord = {
        id: record.id,
        user_id: record.user_id,
        label: record.label,
        vector_32: validateVector32(record.vector_32),
        peak_snr_db: record.peak_snr_db,
        active_frame_count: Math.max(0, Math.round(record.active_frame_count)),
        quality: record.quality,
        quality_message: record.quality_message,
        created_at: record.created_at,
        updated_at: record.updated_at,
      };
      const { error } = await client
        .from('custom_sound_vectors')
        .upsert(payload, { onConflict: 'user_id,id' });
      if (error) throw new Error(error.message);
    },

    async deleteCustomVector(userId: string, id: string): Promise<void> {
      const { error } = await client
        .from('custom_sound_vectors')
        .delete()
        .eq('user_id', userId)
        .eq('id', id);
      if (error) throw new Error(error.message);
    },

    async deleteCustomVectors(userId: string): Promise<void> {
      const { error } = await client
        .from('custom_sound_vectors')
        .delete()
        .eq('user_id', userId);
      if (error) throw new Error(error.message);
    },

    async deleteMyAccount(): Promise<void> {
      const { error } = await client.rpc('delete_my_account');
      if (error) throw new Error(error.message);
    },
  };
}

export function createHootSupabaseGateway(
  config?: SupabaseEnvConfig | null,
): HootSupabaseGateway | null {
  const client = getHootSupabaseClient(config);
  if (!client) return null;
  return createGatewayFromClient(client);
}
