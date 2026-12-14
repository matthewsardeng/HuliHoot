import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { DSP_BAND_COUNT } from '../audio/dspEngine';
import {
  ENVIRONMENT_PRESETS,
  type CustomSampleQuality,
  type EnvironmentPresetId,
  type TriggerId,
} from '../audio/types';
import {
  SENSITIVITY_MAX,
  SENSITIVITY_MIN,
  type OutputMode,
  type SensitivityOffsets,
} from '../contracts/hootContract';

export interface SupabaseEnvConfig {
  url: string;
  anonKey: string;
}

export interface AuthSessionUser {
  id: string;
  email: string | null;
}

export interface CloudPreferencesRecord {
  user_id: string;
  preset_id: EnvironmentPresetId;
  output_mode: OutputMode;
  enabled_triggers: Record<TriggerId, boolean>;
  sensitivity_offsets: SensitivityOffsets;
  cloud_sync_consent: boolean;
  updated_at: string;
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
  upsertCustomVector(record: CloudCustomVectorRecord): Promise<void>;
  deleteCustomVectors(userId: string): Promise<void>;
  deleteMyAccount(): Promise<void>;
}

const VALID_TRIGGERS: readonly TriggerId[] = ['knock', 'doorbell', 'alarm', 'attention', 'custom'];
const VALID_QUALITIES: ReadonlySet<CustomSampleQuality> = new Set([
  'good',
  'too_quiet',
  'too_noisy',
  'too_short',
]);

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

function sanitizePreferencesRow(raw: unknown): CloudPreferencesRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const row = raw as Record<string, unknown>;
  if (typeof row.user_id !== 'string' || !row.user_id) return null;

  const rawTriggers = (row.enabled_triggers ?? {}) as Partial<Record<TriggerId, unknown>>;
  const rawOffsets = (row.sensitivity_offsets ?? {}) as Partial<Record<TriggerId, unknown>>;

  return {
    user_id: row.user_id,
    preset_id: isEnvironmentPresetId(row.preset_id) ? row.preset_id : 'quiet',
    output_mode: isOutputMode(row.output_mode) ? row.output_mode : 'visual',
    enabled_triggers: {
      knock: typeof rawTriggers.knock === 'boolean' ? rawTriggers.knock : true,
      doorbell: typeof rawTriggers.doorbell === 'boolean' ? rawTriggers.doorbell : true,
      alarm: typeof rawTriggers.alarm === 'boolean' ? rawTriggers.alarm : true,
      attention: typeof rawTriggers.attention === 'boolean' ? rawTriggers.attention : false,
      custom: typeof rawTriggers.custom === 'boolean' ? rawTriggers.custom : true,
    },
    sensitivity_offsets: {
      knock: clampSensitivity(rawOffsets.knock),
      doorbell: clampSensitivity(rawOffsets.doorbell),
      alarm: clampSensitivity(rawOffsets.alarm),
      attention: clampSensitivity(rawOffsets.attention),
      custom: clampSensitivity(rawOffsets.custom),
    },
    cloud_sync_consent: Boolean(row.cloud_sync_consent),
    updated_at: typeof row.updated_at === 'string' ? row.updated_at : new Date().toISOString(),
  };
}

function sanitizeAlertRow(raw: unknown): CloudAlertRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const row = raw as Record<string, unknown>;
  if (typeof row.id !== 'string' || typeof row.user_id !== 'string') return null;

  return {
    id: row.id,
    user_id: row.user_id,
    trigger_id: isTriggerId(row.trigger_id) ? row.trigger_id : 'knock',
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
        return { user: null, error: error.message };
      }
      const user = data.user ? { id: data.user.id, email: data.user.email ?? null } : null;
      return { user, error: null };
    },

    async signUp(email: string, password: string) {
      const { data, error } = await client.auth.signUp({ email, password });
      if (error) {
        return { user: null, needsConfirmation: false, error: error.message };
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
      const { data, error } = await client
        .from('user_preferences')
        .select(
          'user_id, preset_id, output_mode, enabled_triggers, sensitivity_offsets, cloud_sync_consent, updated_at',
        )
        .eq('user_id', userId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return sanitizePreferencesRow(data);
    },

    async upsertPreferences(record: CloudPreferencesRecord): Promise<void> {
      const payload: CloudPreferencesRecord = {
        user_id: record.user_id,
        preset_id: record.preset_id,
        output_mode: record.output_mode,
        enabled_triggers: {
          knock: Boolean(record.enabled_triggers.knock),
          doorbell: Boolean(record.enabled_triggers.doorbell),
          alarm: Boolean(record.enabled_triggers.alarm),
          attention: Boolean(record.enabled_triggers.attention),
          custom: Boolean(record.enabled_triggers.custom),
        },
        sensitivity_offsets: {
          knock: clampSensitivity(record.sensitivity_offsets.knock),
          doorbell: clampSensitivity(record.sensitivity_offsets.doorbell),
          alarm: clampSensitivity(record.sensitivity_offsets.alarm),
          attention: clampSensitivity(record.sensitivity_offsets.attention),
          custom: clampSensitivity(record.sensitivity_offsets.custom),
        },
        cloud_sync_consent: Boolean(record.cloud_sync_consent),
        updated_at: record.updated_at,
      };
      const { error } = await client
        .from('user_preferences')
        .upsert(payload, { onConflict: 'user_id' });
      if (error) throw new Error(error.message);
    },

    async fetchAlertLogs(userId: string, limit: number): Promise<CloudAlertRecord[]> {
      const { data, error } = await client
        .from('alert_logs')
        .select(
          'id, user_id, trigger_id, label, detected_at, confidence, snr_db, latency_ms, matched_label, explanation, simulated, marked_false_alarm',
        )
        .eq('user_id', userId)
        .order('detected_at', { ascending: false })
        .limit(limit);
      if (error) throw new Error(error.message);
      if (!Array.isArray(data)) return [];
      return data
        .map((row) => sanitizeAlertRow(row))
        .filter((row): row is CloudAlertRecord => row !== null);
    },

    async upsertAlertLog(record: CloudAlertRecord): Promise<void> {
      const payload: CloudAlertRecord = {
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
      const { error } = await client
        .from('alert_logs')
        .upsert(payload, { onConflict: 'user_id,id' });
      if (error) throw new Error(error.message);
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
      const { data, error } = await client
        .from('custom_sound_vectors')
        .select(
          'id, user_id, label, vector_32, peak_snr_db, active_frame_count, quality, quality_message, created_at, updated_at',
        )
        .eq('user_id', userId)
        .order('updated_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return sanitizeCustomVectorRow(data);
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
  const resolved = config === undefined ? readSupabaseEnvConfig() : config;
  if (!resolved) return null;

  const client = createClient(resolved.url, resolved.anonKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
    },
  });
  return createGatewayFromClient(client);
}
