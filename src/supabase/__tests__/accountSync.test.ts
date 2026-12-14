import { describe, expect, it, vi } from 'vitest';
import { DSP_BAND_COUNT } from '../../audio/dspEngine';
import type { AlertEvent, CustomFingerprint } from '../../audio/types';
import {
  createDefaultLocalPreferences,
  type LocalHootSnapshot,
} from '../../storage/hootDb';
import { AccountSync, type CloudHydrationPayload } from '../accountSync';
import {
  createHootSupabaseGateway,
  formatSupabaseError,
  readDemoAccountConfig,
  readSupabaseEnvConfig,
  type AuthSessionUser,
  type CloudAlertRecord,
  type CloudCustomVectorRecord,
  type CloudPreferencesRecord,
  type HootSupabaseGateway,
} from '../client';

function makeFingerprint(overrides: Partial<CustomFingerprint> = {}): CustomFingerprint {
  return {
    id: 'fp-1',
    label: 'Kettle Whistle',
    createdAtMs: 1_750_000_000_000,
    vector: Array.from({ length: DSP_BAND_COUNT }, (_, i) => (i === 10 ? 0.92 : 0.04)),
    peakSnrDb: 21,
    activeFrameCount: 18,
    quality: 'good',
    qualityMessage: 'Clear sound captured.',
    ...overrides,
  };
}

function makeAlert(id: string, overrides: Partial<AlertEvent> = {}): AlertEvent {
  return {
    id,
    triggerId: 'knock',
    label: 'Door Knock',
    timestampMs: 1_750_000_001_000,
    confidence: 0.89,
    snrDb: 18.5,
    latencyMs: 6.1,
    matchedLabel: 'Knock',
    explanation: 'Door Knock • +19 dB • 89%',
    ...overrides,
  };
}

function makeLocalSnapshot(): LocalHootSnapshot {
  const fp = makeFingerprint();
  return {
    preferences: createDefaultLocalPreferences(),
    customFingerprints: [fp],
    customFingerprint: fp,
    recentAlerts: [makeAlert('evt-1'), makeAlert('evt-sim', { simulated: true })],
  };
}

function createFakeGateway(initialUser: AuthSessionUser | null = null) {
  let currentUser = initialUser;
  let storedPrefs: CloudPreferencesRecord | null = null;
  let storedVector: CloudCustomVectorRecord | null = null;
  let storedAlerts: CloudAlertRecord[] = [];
  const authListeners = new Set<(user: AuthSessionUser | null) => void>();

  const gateway: HootSupabaseGateway = {
    getSession: vi.fn(async () => currentUser),
    onAuthStateChange: vi.fn((listener: (user: AuthSessionUser | null) => void) => {
      authListeners.add(listener);
      return () => {
        authListeners.delete(listener);
      };
    }),
    signInWithPassword: vi.fn(async (email: string, _password: string) => {
      currentUser = { id: 'user-123', email };
      return { user: currentUser, error: null };
    }),
    signUp: vi.fn(async (email: string, _password: string) => {
      currentUser = { id: 'user-123', email };
      return { user: currentUser, needsConfirmation: false, error: null };
    }),
    signOut: vi.fn(async () => {
      currentUser = null;
      return { error: null };
    }),
    fetchPreferences: vi.fn(async () => storedPrefs),
    upsertPreferences: vi.fn(async (record: CloudPreferencesRecord) => {
      storedPrefs = record;
    }),
    fetchAlertLogs: vi.fn(async () => [...storedAlerts]),
    upsertAlertLog: vi.fn(async (record: CloudAlertRecord) => {
      storedAlerts = [record, ...storedAlerts.filter((a) => a.id !== record.id)];
    }),
    updateAlertFalseAlarm: vi.fn(async (_userId: string, alertId: string, flag: boolean) => {
      storedAlerts = storedAlerts.map((a) =>
        a.id === alertId ? { ...a, marked_false_alarm: flag } : a,
      );
    }),
    deleteAllAlertLogs: vi.fn(async () => {
      storedAlerts = [];
    }),
    fetchCustomVector: vi.fn(async () => storedVector),
    upsertCustomVector: vi.fn(async (record: CloudCustomVectorRecord) => {
      storedVector = record;
    }),
    deleteCustomVectors: vi.fn(async () => {
      storedVector = null;
    }),
    deleteMyAccount: vi.fn(async () => {
      storedPrefs = null;
      storedVector = null;
      storedAlerts = [];
    }),
  };

  return {
    gateway,
    getStoredPrefs: () => storedPrefs,
    setStoredPrefs: (p: CloudPreferencesRecord | null) => {
      storedPrefs = p;
    },
    getStoredVector: () => storedVector,
    getStoredAlerts: () => storedAlerts,
    emitAuthChange: (user: AuthSessionUser | null) => {
      currentUser = user;
      authListeners.forEach((fn) => fn(user));
    },
  };
}

describe('Supabase config & Guest Mode privacy guarantees', () => {
  it('returns null config and null gateway when env vars are missing or invalid', () => {
    expect(readSupabaseEnvConfig({})).toBeNull();
    expect(readSupabaseEnvConfig({ VITE_SUPABASE_URL: '   ', VITE_SUPABASE_ANON_KEY: 'abc' })).toBeNull();
    expect(
      readSupabaseEnvConfig({ VITE_SUPABASE_URL: 'ftp://example.com', VITE_SUPABASE_ANON_KEY: 'abc' }),
    ).toBeNull();
    expect(
      readSupabaseEnvConfig({
        VITE_SUPABASE_URL: 'https://demo.supabase.co',
        VITE_SUPABASE_ANON_KEY: 'anon-key',
      }),
    ).toEqual({ url: 'https://demo.supabase.co', anonKey: 'anon-key' });
    expect(createHootSupabaseGateway(null)).toBeNull();
  });

  it('sends zero network requests in unconfigured Guest Mode and signed-out Guest Mode', async () => {
    const localSnapshot = makeLocalSnapshot();

    const unconfiguredSync = new AccountSync({ gateway: null });
    await unconfiguredSync.init();
    await unconfiguredSync.syncPreferences(localSnapshot.preferences);
    await unconfiguredSync.syncAlert(makeAlert('evt-guest-1'));
    await unconfiguredSync.syncAlertFalseAlarm('evt-guest-1', true);
    await unconfiguredSync.syncCustomFingerprint(makeFingerprint());
    await unconfiguredSync.setCloudSyncConsent(true, localSnapshot);
    await unconfiguredSync.deleteCloudLogs();
    const exported = JSON.parse(await unconfiguredSync.exportUserData(localSnapshot)) as Record<
      string,
      unknown
    >;
    await unconfiguredSync.deleteAccount();

    expect(unconfiguredSync.getState().configured).toBe(false);
    expect(unconfiguredSync.getState().status).toBe('guest');
    expect(unconfiguredSync.getState().cloudSyncConsent).toBe(false);
    expect(exported.note).toMatch(/no raw audio/i);
    expect(exported.cloud).toBeUndefined();

    const fake = createFakeGateway(null);
    const signedOutSync = new AccountSync({ gateway: fake.gateway });
    await signedOutSync.init();
    await signedOutSync.syncPreferences(localSnapshot.preferences);
    await signedOutSync.syncAlert(makeAlert('evt-guest-2'));
    await signedOutSync.syncCustomFingerprint(makeFingerprint());
    await signedOutSync.deleteCloudLogs();

    expect(fake.gateway.upsertPreferences).not.toHaveBeenCalled();
    expect(fake.gateway.upsertAlertLog).not.toHaveBeenCalled();
    expect(fake.gateway.upsertCustomVector).not.toHaveBeenCalled();
    expect(fake.gateway.deleteAllAlertLogs).not.toHaveBeenCalled();
    expect(fake.gateway.fetchPreferences).not.toHaveBeenCalled();
    signedOutSync.dispose();
  });

  it('blocks ALL cloud writes while authenticated with cloudSyncConsent = false', async () => {
    const fake = createFakeGateway();
    const sync = new AccountSync({ gateway: fake.gateway });
    await sync.init();
    await sync.signInWithEmail('matt@hoot.app', 'secret123');

    expect(sync.getState().status).toBe('authenticated');
    expect(sync.getState().cloudSyncConsent).toBe(false);

    const localSnapshot = makeLocalSnapshot();
    await sync.syncPreferences(localSnapshot.preferences);
    await sync.syncAlert(makeAlert('evt-blocked'));
    await sync.syncAlertFalseAlarm('evt-blocked', true);
    await sync.syncCustomFingerprint(makeFingerprint());
    await sync.syncCustomFingerprint(null);

    expect(fake.gateway.upsertPreferences).not.toHaveBeenCalled();
    expect(fake.gateway.upsertAlertLog).not.toHaveBeenCalled();
    expect(fake.gateway.updateAlertFalseAlarm).not.toHaveBeenCalled();
    expect(fake.gateway.upsertCustomVector).not.toHaveBeenCalled();
    expect(fake.gateway.deleteCustomVectors).not.toHaveBeenCalled();
    sync.dispose();
  });

  it('syncs metadata-only payloads after opting in, skips simulated alerts, and supports export/delete', async () => {
    const fake = createFakeGateway();
    const sync = new AccountSync({ gateway: fake.gateway });
    await sync.init();
    await sync.signInWithEmail('matt@hoot.app', 'secret123');

    const localSnapshot = makeLocalSnapshot();
    await sync.setCloudSyncConsent(true, localSnapshot);

    expect(sync.getState().cloudSyncConsent).toBe(true);
    expect(sync.getState().syncStatus).toBe('synced');
    expect(fake.gateway.upsertPreferences).toHaveBeenCalledTimes(1);
    expect(fake.gateway.upsertCustomVector).toHaveBeenCalledTimes(1);
    expect(fake.getStoredVector()?.vector_32).toHaveLength(DSP_BAND_COUNT);
    expect(fake.getStoredAlerts().map((a) => a.id)).toEqual(['evt-1']);

    await sync.syncAlert(makeAlert('evt-sim-2', { simulated: true }));
    expect(fake.gateway.upsertAlertLog).toHaveBeenCalledTimes(1);

    const taintedAlert = {
      ...makeAlert('evt-real-2'),
      rawAudio: new Float32Array([0.4, -0.4]),
      transcript: 'never store',
    } as unknown as AlertEvent;
    await sync.syncAlert(taintedAlert);
    const serialized = JSON.stringify(fake.getStoredAlerts());
    expect(serialized).not.toContain('rawAudio');
    expect(serialized).not.toContain('transcript');

    const exportedRaw = await sync.exportUserData(localSnapshot);
    expect(exportedRaw).not.toContain('rawAudio');
    const exported = JSON.parse(exportedRaw) as {
      cloud?: { alertLogs: CloudAlertRecord[] };
    };
    expect(exported.cloud?.alertLogs.length).toBe(2);

    await sync.setCloudSyncConsent(false, localSnapshot);
    expect(sync.getState().cloudSyncConsent).toBe(false);

    await sync.deleteCloudLogs();
    expect(fake.gateway.deleteAllAlertLogs).toHaveBeenCalledWith('user-123');
    expect(fake.getStoredAlerts()).toHaveLength(0);

    await sync.deleteAccount();
    expect(fake.gateway.deleteMyAccount).toHaveBeenCalledTimes(1);
    expect(fake.gateway.signOut).toHaveBeenCalledTimes(1);
    expect(sync.getState().status).toBe('guest');
    expect(sync.getState().email).toBeNull();
    sync.dispose();
  });

  it('degrades gracefully when offline and hydrates remote data when returning with consent enabled', async () => {
    let online = false;
    const fake = createFakeGateway({ id: 'user-99', email: 'offline@hoot.app' });
    const syncOffline = new AccountSync({
      gateway: fake.gateway,
      isOnline: () => online,
      initialCloudSyncConsent: true,
    });
    await syncOffline.init();
    expect(syncOffline.getState().status).toBe('authenticated');
    expect(syncOffline.getState().cloudSyncConsent).toBe(true);
    expect(syncOffline.getState().syncStatus).toBe('offline');

    await syncOffline.syncPreferences(createDefaultLocalPreferences());
    await syncOffline.syncAlert(makeAlert('evt-off'));
    expect(fake.gateway.upsertPreferences).not.toHaveBeenCalled();
    expect(fake.gateway.upsertAlertLog).not.toHaveBeenCalled();
    syncOffline.dispose();

    online = true;
    const hydratedPayloads: CloudHydrationPayload[] = [];
    fake.setStoredPrefs({
      user_id: 'user-99',
      preset_id: 'noisy_cafe',
      output_mode: 'chime',
      enabled_triggers: {
        knock: true,
        doorbell: true,
        alarm: true,
        attention: true,
        custom: true,
      },
      sensitivity_offsets: { knock: 0.08, doorbell: 0, alarm: 0, attention: 0, custom: 0 },
      cloud_sync_consent: true,
      updated_at: new Date().toISOString(),
    });
    const syncOnline = new AccountSync({
      gateway: fake.gateway,
      isOnline: () => online,
      onRemoteHydrate: (payload) => hydratedPayloads.push(payload),
    });
    await syncOnline.init();
    expect(syncOnline.getState().syncStatus).toBe('synced');
    expect(hydratedPayloads).toHaveLength(1);
    expect(hydratedPayloads[0].preferences?.presetId).toBe('noisy_cafe');
    expect(hydratedPayloads[0].preferences?.outputMode).toBe('chime');
    syncOnline.dispose();
  });

  it('places email-confirmation prompt in noticeMessage rather than errorMessage', async () => {
    const fake = createFakeGateway(null);
    fake.gateway.signUp = vi.fn(async () => ({
      user: null,
      needsConfirmation: true,
      error: null,
    }));
    const sync = new AccountSync({ gateway: fake.gateway, isOnline: () => true });
    await sync.init();

    await sync.signUpWithEmail('newuser@hoot.app', 'secret123');
    expect(sync.getState().errorMessage).toBeNull();
    expect(sync.getState().noticeMessage).toBe(
      'Check your email to confirm your account, then sign in.',
    );

    sync.clearNotice();
    expect(sync.getState().noticeMessage).toBeNull();
    sync.dispose();
  });

  it('reads optional demo account config and formats Supabase auth/sync errors cleanly', () => {
    expect(readDemoAccountConfig({})).toBeNull();
    expect(readDemoAccountConfig({ VITE_DEMO_EMAIL: 'bad-email', VITE_DEMO_PASSWORD: 'pw' })).toBeNull();
    expect(
      readDemoAccountConfig({
        VITE_DEMO_EMAIL: 'demo@hulihoot.app',
        VITE_DEMO_PASSWORD: 'demo-password-placeholder',
      }),
    ).toEqual({
      email: 'demo@hulihoot.app',
      password: 'demo-password-placeholder',
    });

    expect(formatSupabaseError('Invalid login credentials', 'auth')).toBe(
      'Incorrect email or password.',
    );
    expect(formatSupabaseError('Email not confirmed', 'auth')).toBe(
      'Check your email to confirm your account, then sign in.',
    );
    expect(formatSupabaseError("PGRST205 Could not find the table 'public.user_preferences'", 'sync')).toBe(
      'Cloud sync tables are not set up on Supabase yet.',
    );
  });
});
