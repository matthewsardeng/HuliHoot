import type { SupabaseClient } from '@supabase/supabase-js';
import { getCategoryForTrigger, type AlertEvent, type CustomFingerprint } from '../audio/types';
import type { AccountState } from '../contracts/hootContract';
import {
  createDefaultLocalPreferences,
  MAX_LOCAL_ALERTS,
  type LocalHootSnapshot,
  type LocalPreferencesPatch,
  type StoredLocalPreferences,
} from '../storage/hootDb';
import {
  createHootSupabaseGateway,
  validateVector32,
  type AuthSessionUser,
  type CloudAlertRecord,
  type CloudCustomVectorRecord,
  type CloudPreferencesRecord,
  type HootSupabaseGateway,
} from './client';

export interface CloudHydrationPayload {
  preferences: LocalPreferencesPatch | null;
  customFingerprints: CustomFingerprint[];
  /** Legacy compatibility alias for customFingerprints[0] ?? null */
  customFingerprint: CustomFingerprint | null;
  recentAlerts: AlertEvent[];
}

export interface AccountSyncOptions {
  gateway?: HootSupabaseGateway | null;
  isOnline?: () => boolean;
  initialCloudSyncConsent?: boolean;
  onStateChange?: (state: AccountState) => void;
  onRemoteHydrate?: (payload: CloudHydrationPayload) => void;
  onUserChange?: (userId: string | null) => void;
}

function createInitialAccountState(configured: boolean): AccountState {
  return {
    configured,
    status: 'guest',
    email: null,
    cloudSyncConsent: false,
    syncStatus: 'idle',
    lastSyncedAtMs: null,
    errorMessage: null,
    noticeMessage: null,
  };
}

function toIsoTimestamp(ms: number): string {
  const safe = Number.isFinite(ms) && ms >= 1_000_000_000_000 ? ms : Date.now();
  return new Date(safe).toISOString();
}

function toCloudPreferences(
  userId: string,
  prefs: StoredLocalPreferences,
  cloudSyncConsent: boolean,
): CloudPreferencesRecord {
  return {
    user_id: userId,
    preset_id: prefs.presetId,
    output_mode: prefs.delivery.chimeEnabled ? 'chime' : 'visual',
    enabled_triggers: { ...prefs.enabledTriggers },
    sensitivity_offsets: { ...prefs.sensitivityOffsets },
    cloud_sync_consent: cloudSyncConsent,
    updated_at: new Date().toISOString(),
    alert_delivery: { ...prefs.delivery },
    delivery_overrides: prefs.deliveryOverrides,
    profiles: prefs.profiles,
    active_profile_id: prefs.activeProfileId,
    ignored_classes: [...prefs.ignoredYamnetClasses],
    added_library_sounds: [...prefs.addedLibrarySounds],
    accent_color: prefs.accentColor,
    history_limit: prefs.historyLimit,
  };
}

function toCloudAlert(userId: string, event: AlertEvent): CloudAlertRecord {
  return {
    id: event.id,
    user_id: userId,
    trigger_id: event.triggerId,
    category_id: event.categoryId ?? getCategoryForTrigger(event.triggerId),
    label: event.label,
    detected_at: toIsoTimestamp(event.timestampMs),
    confidence: Math.max(0, Math.min(1, Number.isFinite(event.confidence) ? event.confidence : 0)),
    snr_db: Number.isFinite(event.snrDb) ? event.snrDb : 0,
    latency_ms: Number.isFinite(event.latencyMs) ? event.latencyMs : 0,
    matched_label: String(event.matchedLabel ?? ''),
    explanation: String(event.explanation ?? ''),
    simulated: Boolean(event.simulated),
    marked_false_alarm: Boolean(event.markedFalseAlarm),
    source_device_name: event.sourceDeviceName ?? '',
  };
}

function fromCloudAlert(record: CloudAlertRecord): AlertEvent {
  const parsedMs = Date.parse(record.detected_at);
  return {
    id: record.id,
    triggerId: record.trigger_id,
    categoryId: record.category_id ?? getCategoryForTrigger(record.trigger_id),
    label: record.label,
    timestampMs: Number.isFinite(parsedMs) ? parsedMs : Date.now(),
    confidence: record.confidence,
    snrDb: record.snr_db,
    latencyMs: record.latency_ms,
    matchedLabel: record.matched_label,
    explanation: record.explanation,
    ...(record.simulated ? { simulated: true } : {}),
    ...(record.marked_false_alarm ? { markedFalseAlarm: true } : {}),
    ...(record.source_device_name ? { sourceDeviceName: record.source_device_name } : {}),
  };
}

function toCloudVector(userId: string, fp: CustomFingerprint): CloudCustomVectorRecord {
  const nowIso = new Date().toISOString();
  return {
    id: fp.id || 'primary',
    user_id: userId,
    label: fp.label.trim() || 'Custom Sound',
    vector_32: validateVector32(fp.vector),
    peak_snr_db: Number.isFinite(fp.peakSnrDb) ? fp.peakSnrDb : 0,
    active_frame_count: Number.isFinite(fp.activeFrameCount)
      ? Math.max(0, Math.round(fp.activeFrameCount))
      : 0,
    quality: fp.quality,
    quality_message: String(fp.qualityMessage ?? ''),
    created_at: toIsoTimestamp(fp.createdAtMs),
    updated_at: nowIso,
  };
}

function fromCloudVector(record: CloudCustomVectorRecord): CustomFingerprint {
  const createdMs = Date.parse(record.created_at);
  return {
    id: record.id,
    label: record.label,
    createdAtMs: Number.isFinite(createdMs) ? createdMs : Date.now(),
    vector: validateVector32(record.vector_32),
    peakSnrDb: record.peak_snr_db,
    activeFrameCount: record.active_frame_count,
    quality: record.quality,
    qualityMessage: record.quality_message,
    enabled: true,
  };
}

function sanitizeExportPreferences(prefs: StoredLocalPreferences) {
  return {
    presetId: prefs.presetId,
    outputMode: prefs.outputMode,
    enabledTriggers: { ...prefs.enabledTriggers },
    sensitivityOffsets: { ...prefs.sensitivityOffsets },
    delivery: { ...prefs.delivery },
    deliveryOverrides: prefs.deliveryOverrides,
    activeProfileId: prefs.activeProfileId,
    ignoredYamnetClasses: [...prefs.ignoredYamnetClasses],
    addedLibrarySounds: [...prefs.addedLibrarySounds],
    accentColor: prefs.accentColor,
    historyLimit: prefs.historyLimit,
    cloudSyncConsent: Boolean(prefs.cloudSyncConsent),
    baseline: {
      calibratedAtMs: prefs.baseline.calibratedAtMs,
      durationMs: prefs.baseline.durationMs,
      frameCount: prefs.baseline.frameCount,
      floorRmsDb: prefs.baseline.floorRmsDb,
      bandFloorDb: Array.from(prefs.baseline.bandFloorDb),
    },
    updatedAtMs: prefs.updatedAtMs,
  };
}

function sanitizeExportFingerprint(fp: CustomFingerprint | null): CustomFingerprint | null {
  if (!fp) return null;
  try {
    return {
      id: fp.id,
      label: fp.label,
      createdAtMs: fp.createdAtMs,
      vector: validateVector32(fp.vector),
      peakSnrDb: fp.peakSnrDb,
      activeFrameCount: fp.activeFrameCount,
      quality: fp.quality,
      qualityMessage: fp.qualityMessage,
      ...(fp.icon ? { icon: fp.icon } : {}),
      enabled: fp.enabled ?? true,
    };
  } catch {
    return null;
  }
}

function sanitizeExportAlerts(alerts: AlertEvent[]): AlertEvent[] {
  return alerts.map((event) => ({
    id: event.id,
    triggerId: event.triggerId,
    ...(event.categoryId ? { categoryId: event.categoryId } : {}),
    label: event.label,
    timestampMs: event.timestampMs,
    confidence: event.confidence,
    snrDb: event.snrDb,
    latencyMs: event.latencyMs,
    matchedLabel: event.matchedLabel,
    explanation: event.explanation,
    ...(typeof event.simulated === 'boolean' ? { simulated: event.simulated } : {}),
    ...(typeof event.markedFalseAlarm === 'boolean'
      ? { markedFalseAlarm: event.markedFalseAlarm }
      : {}),
    ...(event.sourceDeviceName ? { sourceDeviceName: event.sourceDeviceName } : {}),
  }));
}

export class AccountSync {
  private readonly gateway: HootSupabaseGateway | null;
  private readonly isOnlineFn: () => boolean;
  private readonly onStateChange?: (state: AccountState) => void;
  private readonly onRemoteHydrate?: (payload: CloudHydrationPayload) => void;
  private readonly onUserChange?: (userId: string | null) => void;

  private state: AccountState;
  private userId: string | null = null;
  private localConsentHint: boolean;
  private unsubscribeAuth: (() => void) | null = null;
  private initialized = false;
  private disposed = false;

  constructor(options: AccountSyncOptions = {}) {
    this.gateway =
      options.gateway !== undefined ? options.gateway : createHootSupabaseGateway();
    this.isOnlineFn =
      options.isOnline ??
      (() =>
        typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean'
          ? navigator.onLine
          : true);
    this.localConsentHint = Boolean(options.initialCloudSyncConsent);
    this.onStateChange = options.onStateChange;
    this.onRemoteHydrate = options.onRemoteHydrate;
    this.onUserChange = options.onUserChange;
    this.state = createInitialAccountState(this.gateway !== null);
  }

  getState(): AccountState {
    return this.state;
  }

  getUserId(): string | null {
    return this.userId;
  }

  getRealtimeClient(): SupabaseClient | null {
    return this.gateway?.getRealtimeClient?.() ?? null;
  }

  clearNotice(): void {
    if (this.disposed || this.state.noticeMessage === null) return;
    this.patch({ noticeMessage: null });
  }

  setLocalConsentHint(consent: boolean): void {
    this.localConsentHint = Boolean(consent);
  }

  async init(): Promise<void> {
    if (this.disposed || this.initialized || !this.gateway) return;
    this.initialized = true;

    this.unsubscribeAuth = this.gateway.onAuthStateChange((user) => {
      if (this.disposed) return;
      if (!user) {
        this.setUserId(null);
        this.patch({
          status: 'guest',
          email: null,
          cloudSyncConsent: false,
          syncStatus: 'idle',
          errorMessage: null,
        });
        return;
      }
      if (this.userId !== user.id) {
        this.setUserId(user.id);
        this.patch({
          status: 'authenticated',
          email: user.email,
          errorMessage: null,
          noticeMessage: null,
        });
      }
    });

    try {
      const sessionUser = await this.gateway.getSession();
      if (this.disposed || !sessionUser) return;
      await this.handleAuthenticatedUser(sessionUser, true);
    } catch (err) {
      if (this.disposed) return;
      this.patch({
        status: 'guest',
        email: null,
        cloudSyncConsent: false,
        syncStatus: this.isOnlineFn() ? 'error' : 'offline',
        errorMessage: err instanceof Error ? err.message : 'Unable to restore account session.',
      });
    }
  }

  setOnline(online: boolean): void {
    if (this.disposed) return;
    if (this.state.status !== 'authenticated') return;

    if (!online) {
      this.patch({ syncStatus: 'offline' });
    } else if (this.state.syncStatus === 'offline') {
      this.patch({ syncStatus: 'idle', errorMessage: null });
    }
  }

  async signInWithEmail(email: string, password: string): Promise<void> {
    if (this.disposed) return;
    if (!this.gateway) {
      this.patch({
        status: 'guest',
        errorMessage:
          'Cloud sync is not configured in this build. HuliHoot continues running 100% locally.',
        noticeMessage: null,
      });
      return;
    }

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !password) {
      this.patch({ errorMessage: 'Enter both email and password to sign in.', noticeMessage: null });
      return;
    }
    if (!this.isOnlineFn()) {
      this.patch({
        syncStatus: 'offline',
        errorMessage: 'You are offline. Reconnect to sign in, or continue in Guest Mode.',
        noticeMessage: null,
      });
      return;
    }

    this.patch({ status: 'signing_in', errorMessage: null, noticeMessage: null });
    try {
      const result = await this.gateway.signInWithPassword(trimmedEmail, password);
      if (this.disposed) return;
      if (result.error || !result.user) {
        this.patch({
          status: 'guest',
          email: null,
          cloudSyncConsent: false,
          syncStatus: 'error',
          errorMessage: result.error ?? 'Sign-in failed.',
        });
        return;
      }
      await this.handleAuthenticatedUser(result.user, false);
    } catch (err) {
      if (this.disposed) return;
      this.patch({
        status: 'guest',
        email: null,
        cloudSyncConsent: false,
        syncStatus: this.isOnlineFn() ? 'error' : 'offline',
        errorMessage: err instanceof Error ? err.message : 'Sign-in failed.',
      });
    }
  }

  async signUpWithEmail(email: string, password: string): Promise<void> {
    if (this.disposed) return;
    if (!this.gateway) {
      this.patch({
        status: 'guest',
        errorMessage:
          'Cloud sync is not configured in this build. HuliHoot continues running 100% locally.',
        noticeMessage: null,
      });
      return;
    }

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      this.patch({ errorMessage: 'Enter a valid email address.', noticeMessage: null });
      return;
    }
    if (password.length < 6) {
      this.patch({ errorMessage: 'Password must be at least 6 characters.', noticeMessage: null });
      return;
    }
    if (!this.isOnlineFn()) {
      this.patch({
        syncStatus: 'offline',
        errorMessage: 'You are offline. Reconnect to create an account.',
        noticeMessage: null,
      });
      return;
    }

    this.patch({ status: 'signing_in', errorMessage: null, noticeMessage: null });
    try {
      const result = await this.gateway.signUp(trimmedEmail, password);
      if (this.disposed) return;
      if (result.error) {
        this.patch({
          status: 'guest',
          email: null,
          cloudSyncConsent: false,
          syncStatus: 'error',
          errorMessage: result.error,
          noticeMessage: null,
        });
        return;
      }
      if (result.needsConfirmation || !result.user) {
        // Put email-confirmation prompt into noticeMessage, NEVER errorMessage
        this.patch({
          status: 'guest',
          email: null,
          cloudSyncConsent: false,
          syncStatus: 'idle',
          errorMessage: null,
          noticeMessage: 'Check your email to confirm your account, then sign in.',
        });
        return;
      }

      this.setUserId(result.user.id);
      this.patch({
        status: 'authenticated',
        email: result.user.email,
        cloudSyncConsent: false,
        syncStatus: 'idle',
        errorMessage: null,
        noticeMessage: null,
      });
    } catch (err) {
      if (this.disposed) return;
      this.patch({
        status: 'guest',
        email: null,
        cloudSyncConsent: false,
        syncStatus: this.isOnlineFn() ? 'error' : 'offline',
        errorMessage: err instanceof Error ? err.message : 'Account sign-up failed.',
        noticeMessage: null,
      });
    }
  }

  async signOut(): Promise<void> {
    if (this.disposed) return;
    if (this.gateway && this.userId) {
      try {
        await this.gateway.signOut();
      } catch {
        // Always reset local auth state even when offline
      }
    }
    this.setUserId(null);
    this.localConsentHint = false;
    this.patch({
      status: 'guest',
      email: null,
      cloudSyncConsent: false,
      syncStatus: 'idle',
      lastSyncedAtMs: null,
      errorMessage: null,
      noticeMessage: null,
    });
  }

  async setCloudSyncConsent(enabled: boolean, localSnapshot?: LocalHootSnapshot): Promise<void> {
    if (this.disposed) return;
    if (!this.gateway || !this.userId || this.state.status !== 'authenticated') {
      this.patch({ cloudSyncConsent: false });
      return;
    }

    this.localConsentHint = enabled;
    if (!this.isOnlineFn()) {
      this.patch({
        cloudSyncConsent: enabled,
        syncStatus: 'offline',
        errorMessage: null,
      });
      return;
    }

    this.patch({ cloudSyncConsent: enabled, syncStatus: 'syncing', errorMessage: null });
    try {
      const prefs = localSnapshot?.preferences ?? createDefaultLocalPreferences();
      await this.gateway.upsertPreferences(toCloudPreferences(this.userId, prefs, enabled));

      if (enabled && localSnapshot) {
        const vectors =
          localSnapshot.customFingerprints?.length > 0
            ? localSnapshot.customFingerprints
            : localSnapshot.customFingerprint
              ? [localSnapshot.customFingerprint]
              : [];
        for (const fp of vectors) {
          await this.gateway.upsertCustomVector(toCloudVector(this.userId, fp));
        }
        const limit = prefs.historyLimit ?? MAX_LOCAL_ALERTS;
        const realAlerts = localSnapshot.recentAlerts
          .filter((evt) => !evt.simulated)
          .slice(0, limit);
        for (const alert of realAlerts) {
          await this.gateway.upsertAlertLog(toCloudAlert(this.userId, alert));
        }
      }

      if (this.disposed) return;
      this.patch({
        cloudSyncConsent: enabled,
        syncStatus: enabled ? 'synced' : 'idle',
        lastSyncedAtMs: Date.now(),
        errorMessage: null,
      });
    } catch (err) {
      if (this.disposed) return;
      this.patch({
        syncStatus: this.isOnlineFn() ? 'error' : 'offline',
        errorMessage: err instanceof Error ? err.message : 'Failed to update cloud sync preference.',
      });
    }
  }

  async syncPreferences(prefs: StoredLocalPreferences): Promise<void> {
    if (!this.canWriteToCloud()) return;
    if (!this.isOnlineFn()) {
      this.patch({ syncStatus: 'offline' });
      return;
    }

    this.patch({ syncStatus: 'syncing', errorMessage: null });
    try {
      await this.gateway!.upsertPreferences(toCloudPreferences(this.userId!, prefs, true));
      if (this.disposed) return;
      this.patch({ syncStatus: 'synced', lastSyncedAtMs: Date.now(), errorMessage: null });
    } catch (err) {
      if (this.disposed) return;
      this.patch({
        syncStatus: this.isOnlineFn() ? 'error' : 'offline',
        errorMessage: err instanceof Error ? err.message : 'Failed to sync preferences.',
      });
    }
  }

  async syncAlert(event: AlertEvent): Promise<void> {
    if (event.simulated || !this.canWriteToCloud()) return;
    if (!this.isOnlineFn()) {
      this.patch({ syncStatus: 'offline' });
      return;
    }

    this.patch({ syncStatus: 'syncing', errorMessage: null });
    try {
      await this.gateway!.upsertAlertLog(toCloudAlert(this.userId!, event));
      if (this.disposed) return;
      this.patch({ syncStatus: 'synced', lastSyncedAtMs: Date.now(), errorMessage: null });
    } catch (err) {
      if (this.disposed) return;
      this.patch({
        syncStatus: this.isOnlineFn() ? 'error' : 'offline',
        errorMessage: err instanceof Error ? err.message : 'Failed to sync alert metadata.',
      });
    }
  }

  async syncAlertFalseAlarm(alertId: string, markedFalseAlarm: boolean): Promise<void> {
    if (!this.canWriteToCloud()) return;
    if (!this.isOnlineFn()) {
      this.patch({ syncStatus: 'offline' });
      return;
    }

    try {
      await this.gateway!.updateAlertFalseAlarm(this.userId!, alertId, markedFalseAlarm);
      if (this.disposed) return;
      this.patch({ syncStatus: 'synced', lastSyncedAtMs: Date.now(), errorMessage: null });
    } catch (err) {
      if (this.disposed) return;
      this.patch({
        syncStatus: this.isOnlineFn() ? 'error' : 'offline',
        errorMessage: err instanceof Error ? err.message : 'Failed to update alert status.',
      });
    }
  }

  async syncCustomFingerprint(fp: CustomFingerprint | null): Promise<void> {
    if (!this.canWriteToCloud()) return;
    if (!this.isOnlineFn()) {
      this.patch({ syncStatus: 'offline' });
      return;
    }

    this.patch({ syncStatus: 'syncing', errorMessage: null });
    try {
      if (fp) {
        await this.gateway!.upsertCustomVector(toCloudVector(this.userId!, fp));
      } else {
        await this.gateway!.deleteCustomVectors(this.userId!);
      }
      if (this.disposed) return;
      this.patch({ syncStatus: 'synced', lastSyncedAtMs: Date.now(), errorMessage: null });
    } catch (err) {
      if (this.disposed) return;
      this.patch({
        syncStatus: this.isOnlineFn() ? 'error' : 'offline',
        errorMessage: err instanceof Error ? err.message : 'Failed to sync custom sound vector.',
      });
    }
  }

  async deleteCustomFingerprint(id: string): Promise<void> {
    if (!this.canWriteToCloud()) return;
    if (!this.isOnlineFn()) {
      this.patch({ syncStatus: 'offline' });
      return;
    }

    this.patch({ syncStatus: 'syncing', errorMessage: null });
    try {
      if (this.gateway!.deleteCustomVector) {
        await this.gateway!.deleteCustomVector(this.userId!, id);
      }
      if (this.disposed) return;
      this.patch({ syncStatus: 'synced', lastSyncedAtMs: Date.now(), errorMessage: null });
    } catch (err) {
      if (this.disposed) return;
      this.patch({
        syncStatus: this.isOnlineFn() ? 'error' : 'offline',
        errorMessage: err instanceof Error ? err.message : 'Failed to delete custom sound vector.',
      });
    }
  }

  async deleteCloudLogs(): Promise<void> {
    if (this.disposed || !this.gateway || !this.userId || this.state.status !== 'authenticated') {
      return;
    }
    if (!this.isOnlineFn()) {
      this.patch({
        syncStatus: 'offline',
        errorMessage: 'Reconnect to delete cloud alert logs.',
      });
      return;
    }

    this.patch({ syncStatus: 'syncing', errorMessage: null });
    try {
      await this.gateway.deleteAllAlertLogs(this.userId);
      if (this.disposed) return;
      this.patch({
        syncStatus: this.state.cloudSyncConsent ? 'synced' : 'idle',
        lastSyncedAtMs: Date.now(),
        errorMessage: null,
      });
    } catch (err) {
      if (this.disposed) return;
      this.patch({
        syncStatus: this.isOnlineFn() ? 'error' : 'offline',
        errorMessage: err instanceof Error ? err.message : 'Failed to delete cloud logs.',
      });
    }
  }

  async deleteAccount(): Promise<void> {
    if (this.disposed) return;
    if (!this.gateway || !this.userId || this.state.status !== 'authenticated') {
      this.setUserId(null);
      this.localConsentHint = false;
      this.patch({
        status: 'guest',
        email: null,
        cloudSyncConsent: false,
        syncStatus: 'idle',
        lastSyncedAtMs: null,
        errorMessage: null,
        noticeMessage: null,
      });
      return;
    }
    if (!this.isOnlineFn()) {
      this.patch({
        syncStatus: 'offline',
        errorMessage: 'Reconnect to permanently delete your cloud account.',
      });
      return;
    }

    this.patch({ syncStatus: 'syncing', errorMessage: null });
    try {
      await this.gateway.deleteMyAccount();
      await this.gateway.signOut().catch(() => undefined);
      if (this.disposed) return;
      this.setUserId(null);
      this.localConsentHint = false;
      this.patch({
        status: 'guest',
        email: null,
        cloudSyncConsent: false,
        syncStatus: 'idle',
        lastSyncedAtMs: null,
        errorMessage: null,
        noticeMessage: null,
      });
    } catch (err) {
      if (this.disposed) return;
      this.patch({
        syncStatus: this.isOnlineFn() ? 'error' : 'offline',
        errorMessage: err instanceof Error ? err.message : 'Failed to delete cloud account.',
      });
    }
  }

  async exportUserData(localSnapshot: LocalHootSnapshot): Promise<string> {
    let cloudSection: {
      preferences: CloudPreferencesRecord | null;
      customVectors: CloudCustomVectorRecord[];
      customVector: CloudCustomVectorRecord | null;
      alertLogs: CloudAlertRecord[];
    } | null = null;

    if (
      this.gateway &&
      this.userId &&
      this.state.status === 'authenticated' &&
      this.state.cloudSyncConsent &&
      this.isOnlineFn()
    ) {
      try {
        const [preferences, customVectors, alertLogs] = await Promise.all([
          this.gateway.fetchPreferences(this.userId),
          this.fetchAllRemoteVectors(this.userId),
          this.gateway.fetchAlertLogs(
            this.userId,
            localSnapshot.preferences.historyLimit ?? MAX_LOCAL_ALERTS,
          ),
        ]);
        cloudSection = {
          preferences,
          customVectors,
          customVector: customVectors[0] ?? null,
          alertLogs,
        };
      } catch {
        cloudSection = null;
      }
    }

    const localVectors = (localSnapshot.customFingerprints ?? [])
      .map((fp) => sanitizeExportFingerprint(fp))
      .filter((fp): fp is CustomFingerprint => fp !== null);

    return JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        note: 'Metadata only — no raw audio is ever recorded or stored.',
        account: {
          status: this.state.status,
          email: this.state.email,
          cloudSyncConsent: this.state.cloudSyncConsent,
        },
        local: {
          preferences: sanitizeExportPreferences(localSnapshot.preferences),
          customFingerprints: localVectors,
          customFingerprint: localVectors[0] ?? sanitizeExportFingerprint(localSnapshot.customFingerprint),
          recentAlerts: sanitizeExportAlerts(localSnapshot.recentAlerts),
        },
        ...(cloudSection ? { cloud: cloudSection } : {}),
      },
      null,
      2,
    );
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribeAuth?.();
    this.unsubscribeAuth = null;
  }

  private setUserId(nextId: string | null): void {
    if (this.userId === nextId) return;
    this.userId = nextId;
    try {
      this.onUserChange?.(nextId);
    } catch {
      // Isolate listener errors
    }
  }

  private async fetchAllRemoteVectors(userId: string): Promise<CloudCustomVectorRecord[]> {
    if (!this.gateway) return [];
    if (this.gateway.fetchCustomVectors) {
      return this.gateway.fetchCustomVectors(userId);
    }
    const single = await this.gateway.fetchCustomVector(userId);
    return single ? [single] : [];
  }

  private canWriteToCloud(): boolean {
    return Boolean(
      !this.disposed &&
        this.gateway &&
        this.userId &&
        this.state.status === 'authenticated' &&
        this.state.cloudSyncConsent,
    );
  }

  private async handleAuthenticatedUser(
    user: AuthSessionUser,
    useLocalHintWhenOffline: boolean,
  ): Promise<void> {
    this.setUserId(user.id);

    if (!this.isOnlineFn()) {
      this.patch({
        status: 'authenticated',
        email: user.email,
        cloudSyncConsent: useLocalHintWhenOffline ? this.localConsentHint : false,
        syncStatus: 'offline',
        errorMessage: null,
        noticeMessage: null,
      });
      return;
    }

    this.patch({
      status: 'authenticated',
      email: user.email,
      syncStatus: 'syncing',
      errorMessage: null,
      noticeMessage: null,
    });

    try {
      const remotePrefs = await this.gateway!.fetchPreferences(user.id);
      if (this.disposed || this.userId !== user.id) return;

      const consent = remotePrefs?.cloud_sync_consent ?? false;
      this.localConsentHint = consent;

      if (consent) {
        const limit = remotePrefs?.history_limit ?? MAX_LOCAL_ALERTS;
        const [remoteVectors, remoteAlerts] = await Promise.all([
          this.fetchAllRemoteVectors(user.id),
          this.gateway!.fetchAlertLogs(user.id, limit),
        ]);
        if (this.disposed || this.userId !== user.id) return;

        const hydratedFingerprints = remoteVectors.map(fromCloudVector);

        this.onRemoteHydrate?.({
          preferences: remotePrefs
            ? {
                presetId: remotePrefs.preset_id,
                outputMode: remotePrefs.output_mode,
                enabledTriggers: remotePrefs.enabled_triggers,
                sensitivityOffsets: remotePrefs.sensitivity_offsets,
                cloudSyncConsent: true,
                ...(remotePrefs.alert_delivery ? { delivery: remotePrefs.alert_delivery } : {}),
                ...(remotePrefs.delivery_overrides
                  ? { deliveryOverrides: remotePrefs.delivery_overrides }
                  : {}),
                ...(remotePrefs.profiles ? { profiles: remotePrefs.profiles } : {}),
                ...(remotePrefs.active_profile_id
                  ? { activeProfileId: remotePrefs.active_profile_id }
                  : {}),
                ...(remotePrefs.ignored_classes
                  ? { ignoredYamnetClasses: remotePrefs.ignored_classes }
                  : {}),
                ...(remotePrefs.added_library_sounds
                  ? { addedLibrarySounds: remotePrefs.added_library_sounds }
                  : {}),
                ...(remotePrefs.accent_color ? { accentColor: remotePrefs.accent_color } : {}),
                ...(remotePrefs.history_limit ? { historyLimit: remotePrefs.history_limit } : {}),
              }
            : null,
          customFingerprints: hydratedFingerprints,
          customFingerprint: hydratedFingerprints[0] ?? null,
          recentAlerts: remoteAlerts.map(fromCloudAlert),
        });

        this.patch({
          status: 'authenticated',
          email: user.email,
          cloudSyncConsent: true,
          syncStatus: 'synced',
          lastSyncedAtMs: Date.now(),
          errorMessage: null,
          noticeMessage: null,
        });
        return;
      }

      this.patch({
        status: 'authenticated',
        email: user.email,
        cloudSyncConsent: false,
        syncStatus: 'idle',
        errorMessage: null,
        noticeMessage: null,
      });
    } catch (err) {
      if (this.disposed) return;
      this.patch({
        status: 'authenticated',
        email: user.email,
        cloudSyncConsent: false,
        syncStatus: this.isOnlineFn() ? 'error' : 'offline',
        errorMessage: err instanceof Error ? err.message : 'Unable to sync account preferences.',
      });
    }
  }

  private patch(next: Partial<AccountState>): void {
    this.state = { ...this.state, ...next };
    try {
      this.onStateChange?.(this.state);
    } catch {
      // Isolate listener errors
    }
  }
}
