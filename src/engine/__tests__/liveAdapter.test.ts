import { describe, expect, it, vi } from 'vitest';
import { AlertDispatcher } from '../../alerts/alertDispatcher';
import { createDefaultBaseline, DSP_BAND_COUNT, DSP_FFT_SIZE } from '../../audio/dspEngine';
import type { MicStreamCallbacks } from '../../audio/micStream';
import { generateDoorKnock } from '../../audio/syntheticFixtures';
import type { CustomFingerprint, YamnetFrame } from '../../audio/types';
import { HootDb } from '../../storage/hootDb';
import { AccountSync } from '../../supabase/accountSync';
import type { HootSupabaseGateway } from '../../supabase/client';
import type { YamnetLike } from '../audioPipeline';
import { LiveHootAdapter, shouldSuppressAlertForSnooze } from '../liveAdapter';
import { DeviceRelay } from '../../relay/deviceRelay';
import { SoundMonitor, type MicController } from '../soundMonitor';

class FakeMic implements MicController {
  private armed = false;
  private readonly callbacks: MicStreamCallbacks;

  constructor(callbacks: MicStreamCallbacks) {
    this.callbacks = callbacks;
  }

  isArmed(): boolean {
    return this.armed;
  }

  async arm(): Promise<void> {
    this.armed = true;
    this.callbacks.onStatusChange?.('armed');
  }

  async disarm(): Promise<void> {
    this.armed = false;
    this.callbacks.onStatusChange?.('idle');
  }

  emitPcm(samples: Float32Array, sampleRate: number, timestampMs: number): void {
    this.callbacks.onPcmChunk(samples, sampleRate, timestampMs);
  }
}

function createFakeYamnet(): YamnetLike {
  let ready = false;
  return {
    isReady: () => ready,
    init: async () => {
      ready = true;
      return { loadTimeMs: 3, wasmRoot: '/models', modelPath: '/models/yamnet.tflite' };
    },
    resetRingBuffer: () => {},
    pushAndMaybeClassify: (
      samples: Float32Array,
      _sampleRate: number,
      timestampMs: number,
    ): YamnetFrame | null => {
      if (!ready) return null;
      let peak = 0;
      for (let i = 0; i < samples.length; i += 1) {
        const a = Math.abs(samples[i]);
        if (a > peak) peak = a;
      }
      if (peak > 0.2) {
        return {
          timestampMs,
          latencyMs: 4.2,
          topCategories: [{ categoryName: 'Doorbell', score: 0.84 }],
          scoresByLabel: { Doorbell: 0.84 },
        };
      }
      return {
        timestampMs,
        latencyMs: 4.2,
        topCategories: [{ categoryName: 'Silence', score: 0.8 }],
        scoresByLabel: { Silence: 0.8 },
      };
    },
    classifyChunks: () => [],
    dispose: () => {
      ready = false;
    },
  };
}

function createSilentSoundMonitor(): { monitor: SoundMonitor; getMic: () => FakeMic | null } {
  let micRef: FakeMic | null = null;
  const monitor = new SoundMonitor({
    workerFactory: () => {
      throw new Error('Use main thread in unit test');
    },
    micFactory: (cb) => {
      micRef = new FakeMic(cb);
      return micRef;
    },
    yamnetFactory: () => createFakeYamnet(),
    telemetryThrottleMs: 0,
  });
  return { monitor, getMic: () => micRef };
}

function feedLoudSound(mic: FakeMic, startMs: number): number {
  const pcm = generateDoorKnock(1.5, 0.85, 48000);
  let ts = startMs;
  for (let off = 0; off + DSP_FFT_SIZE <= pcm.length; off += DSP_FFT_SIZE) {
    const chunk = new Float32Array(pcm.subarray(off, off + DSP_FFT_SIZE));
    ts += (DSP_FFT_SIZE / 48000) * 1000;
    mic.emitPcm(chunk, 48000, ts);
  }
  return ts;
}

function createMockGateway(): HootSupabaseGateway {
  return {
    getSession: vi.fn(async () => ({ id: 'u-1', email: 'matt@hoot.app' })),
    onAuthStateChange: vi.fn(() => () => {}),
    signInWithPassword: vi.fn(async (email: string) => ({
      user: { id: 'u-1', email },
      error: null,
    })),
    signUp: vi.fn(async (email: string) => ({
      user: { id: 'u-1', email },
      needsConfirmation: false,
      error: null,
    })),
    signOut: vi.fn(async () => ({ error: null })),
    fetchPreferences: vi.fn(async () => null),
    upsertPreferences: vi.fn(async () => undefined),
    fetchAlertLogs: vi.fn(async () => []),
    upsertAlertLog: vi.fn(async () => undefined),
    updateAlertFalseAlarm: vi.fn(async () => undefined),
    deleteAllAlertLogs: vi.fn(async () => undefined),
    fetchCustomVector: vi.fn(async () => null),
    upsertCustomVector: vi.fn(async () => undefined),
    deleteCustomVectors: vi.fn(async () => undefined),
    deleteMyAccount: vi.fn(async () => undefined),
  };
}

describe('LiveHootAdapter', () => {
  it('hydrates from HootDb without clobbering earlier user edits', async () => {
    const db = new HootDb({ indexedDB: null });
    const fp: CustomFingerprint = {
      id: 'fp-saved',
      label: 'Microwave Beep',
      createdAtMs: 1_750_000_000_000,
      vector: Array.from({ length: DSP_BAND_COUNT }, (_, i) => (i === 18 ? 0.9 : 0.05)),
      peakSnrDb: 20,
      activeFrameCount: 20,
      quality: 'good',
      qualityMessage: 'Clear sound captured.',
    };
    await db.savePreferences({
      presetId: 'fan_ac',
      outputMode: 'chime',
      sensitivityOffsets: { knock: 0.08 },
    });
    await db.saveCustomFingerprint(fp);

    const { monitor } = createSilentSoundMonitor();
    const adapter = new LiveHootAdapter({
      monitor,
      db,
      dispatcher: new AlertDispatcher({ env: { document: null, NotificationCtor: null, vibrate: null } }),
      accountSync: new AccountSync({ gateway: null }),
      autoInitModel: false,
      windowTarget: null,
      navigatorTarget: null,
    });

    // User changes preset immediately before async hydration finishes
    adapter.actions.setPreset('noisy_cafe');
    await adapter.whenHydrated();

    const snap = adapter.getSnapshot();
    expect(snap.isMock).toBe(false);
    expect(snap.presetId).toBe('noisy_cafe');
    expect(snap.outputMode).toBe('chime');
    expect(snap.sensitivityOffsets.knock).toBe(0.08);
    expect(snap.customFingerprint?.label).toBe('Microwave Beep');
    adapter.dispose();
  });

  it('flows real alerts to HootDb and AlertDispatcher, handles false-alarm clamp Undo, and blocks cloud writes without consent', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const db = new HootDb({ indexedDB: null });
    await db.savePreferences({ baseline: { ...createDefaultBaseline(-65), calibratedAtMs: 1_700_000_000_000 } });
    const gateway = createMockGateway();
    const accountSync = new AccountSync({ gateway });
    const { monitor, getMic } = createSilentSoundMonitor();
    const vibrateMock = vi.fn(() => true);
    const selfMuteSpy = vi.spyOn(monitor, 'activateSelfMute');

    const dispatcher = new AlertDispatcher({
      onSelfMute: (ms) => monitor.activateSelfMute(ms),
      env: {
        document: null,
        NotificationCtor: null,
        vibrate: vibrateMock,
        createAudioContext: null,
      },
    });

    const adapter = new LiveHootAdapter({
      monitor,
      db,
      dispatcher,
      accountSync,
      autoInitModel: false,
      windowTarget: null,
      navigatorTarget: null,
    });

    await adapter.whenHydrated();
    expect(adapter.getSnapshot().account.status).toBe('authenticated');
    expect(adapter.getSnapshot().account.cloudSyncConsent).toBe(false);

    await adapter.actions.arm();
    feedLoudSound(getMic()!, 10_000);
    await new Promise((resolve) => setTimeout(resolve, 0));

    const snapAfterAlert = adapter.getSnapshot();
    expect(snapAfterAlert.activeAlert?.triggerId).toBe('doorbell');
    expect(snapAfterAlert.recentAlerts).toHaveLength(1);
    expect(vibrateMock).toHaveBeenCalledTimes(1);
    expect((await db.loadAlerts())).toHaveLength(1);
    expect(gateway.upsertAlertLog).not.toHaveBeenCalled();

    // Test exact reversal at the +0.20 clamp boundary
    adapter.actions.setSensitivityOffset('doorbell', 0.18);
    const alertId = snapAfterAlert.activeAlert!.id;
    adapter.actions.markFalseAlarm(alertId);
    expect(adapter.getSnapshot().sensitivityOffsets.doorbell).toBe(0.2);
    expect(adapter.getSnapshot().activeAlert?.markedFalseAlarm).toBe(true);

    adapter.actions.undoFalseAlarm(alertId);
    expect(adapter.getSnapshot().sensitivityOffsets.doorbell).toBe(0.18);
    expect(adapter.getSnapshot().activeAlert?.markedFalseAlarm).toBe(false);
    expect(gateway.upsertPreferences).not.toHaveBeenCalled();
    expect(gateway.updateAlertFalseAlarm).not.toHaveBeenCalled();

    // Opt in to cloud sync and verify subsequent writes succeed
    await adapter.actions.setCloudSyncConsent(true);
    expect(gateway.upsertPreferences).toHaveBeenCalled();
    expect(gateway.upsertAlertLog).toHaveBeenCalledTimes(1);

    expect(selfMuteSpy).not.toHaveBeenCalled();
    warnSpy.mockRestore();
    adapter.dispose();
  });

  it('coalesces telemetry bursts via requestAnimationFrame and cleans up on dispose', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const scheduled = new Map<number, () => void>();
    let nextId = 1;
    const cancelSpy = vi.fn((id: number) => {
      scheduled.delete(id);
    });

    const { monitor, getMic } = createSilentSoundMonitor();
    const adapter = new LiveHootAdapter({
      monitor,
      db: new HootDb({ indexedDB: null }),
      dispatcher: new AlertDispatcher({ env: { document: null, NotificationCtor: null, vibrate: null } }),
      accountSync: new AccountSync({ gateway: null }),
      autoInitModel: false,
      scheduleFrame: (cb) => {
        const id = nextId++;
        scheduled.set(id, cb);
        return id;
      },
      cancelFrame: cancelSpy,
      windowTarget: null,
      navigatorTarget: null,
    });

    await adapter.whenHydrated();
    await adapter.actions.arm();

    let notifications = 0;
    const unsub = adapter.subscribe(() => {
      notifications += 1;
    });

    const quietChunk = new Float32Array(DSP_FFT_SIZE).fill(0.001);
    const mic = getMic()!;
    mic.emitPcm(quietChunk, 16000, 1000);
    mic.emitPcm(quietChunk, 16000, 1100);
    mic.emitPcm(quietChunk, 16000, 1200);

    expect(notifications).toBe(0);
    expect(scheduled.size).toBe(1);

    const frameCb = Array.from(scheduled.values())[0];
    scheduled.clear();
    frameCb();
    expect(notifications).toBe(1);

    // Queue another frame and ensure dispose cancels it cleanly
    cancelSpy.mockClear();
    mic.emitPcm(quietChunk, 16000, 1400);
    expect(scheduled.size).toBe(1);
    unsub();
    adapter.dispose();
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(scheduled.size).toBe(0);
    warnSpy.mockRestore();
  });

  it('runs Guest Mode end-to-end with standby wake lock, simulated alerts, export, and clearLocalAlerts', async () => {
    const db = new HootDb({ indexedDB: null });
    const releaseMock = vi.fn(async () => undefined);
    const wakeLockApi = {
      request: vi.fn(async () => ({
        released: false,
        release: releaseMock,
        addEventListener: () => {},
        removeEventListener: () => {},
      })),
    };

    const adapter = new LiveHootAdapter({
      monitor: createSilentSoundMonitor().monitor,
      db,
      dispatcher: new AlertDispatcher({
        env: {
          document: null,
          NotificationCtor: null,
          vibrate: null,
          wakeLock: wakeLockApi,
        },
      }),
      accountSync: new AccountSync({ gateway: null }),
      autoInitModel: false,
      windowTarget: null,
      navigatorTarget: null,
    });

    await adapter.whenHydrated();
    expect(adapter.getSnapshot().account.configured).toBe(false);
    expect(adapter.getSnapshot().account.status).toBe('guest');

    await adapter.actions.setStandbyActive(true);
    expect(adapter.getSnapshot().standbyActive).toBe(true);
    expect(adapter.getSnapshot().wakeLockActive).toBe(true);

    adapter.actions.triggerSimulatedAlert('doorbell');
    expect(adapter.getSnapshot().activeAlert?.triggerId).toBe('doorbell');
    expect(adapter.getSnapshot().activeAlert?.simulated).toBe(true);

    const exported = JSON.parse(await adapter.actions.exportUserData()) as {
      note: string;
      local: { recentAlerts: unknown[] };
    };
    expect(exported.note).toMatch(/no raw audio/i);
    expect(exported.local.recentAlerts).toHaveLength(1);

    await adapter.actions.clearLocalAlerts();
    expect(adapter.getSnapshot().recentAlerts).toHaveLength(0);
    expect(adapter.getSnapshot().activeAlert).toBeNull();

    adapter.actions.disarm();
    expect(adapter.getSnapshot().standbyActive).toBe(false);
    expect(adapter.getSnapshot().wakeLockActive).toBe(false);
    adapter.dispose();
  });

  it('propagates mic permission errors from calibrateRoom and startTeachSound while resolving cleanly on disarm and too_quiet teach', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const failingMonitor = new SoundMonitor({
      workerFactory: () => {
        throw new Error('Use main thread in unit test');
      },
      micFactory: (cb) => ({
        isArmed: () => false,
        arm: async () => {
          cb.onError?.({
            code: 'permission_denied',
            message: 'Microphone permission was denied.',
          });
          throw new Error('Microphone permission was denied.');
        },
        disarm: async () => {},
      }),
      yamnetFactory: () => createFakeYamnet(),
      telemetryThrottleMs: 0,
    });

    const failingAdapter = new LiveHootAdapter({
      monitor: failingMonitor,
      db: new HootDb({ indexedDB: null }),
      dispatcher: new AlertDispatcher({ env: { document: null, NotificationCtor: null, vibrate: null } }),
      accountSync: new AccountSync({ gateway: null }),
      autoInitModel: false,
      windowTarget: null,
      navigatorTarget: null,
    });

    await failingAdapter.whenHydrated();
    await expect(failingAdapter.actions.calibrateRoom()).rejects.toThrow(
      'Microphone permission was denied.',
    );
    await expect(failingAdapter.actions.startTeachSound('Kettle')).rejects.toThrow(
      'Microphone permission was denied.',
    );
    failingAdapter.dispose();

    const db = new HootDb({ indexedDB: null });
    const { monitor, getMic } = createSilentSoundMonitor();
    const adapter = new LiveHootAdapter({
      monitor,
      db,
      dispatcher: new AlertDispatcher({ env: { document: null, NotificationCtor: null, vibrate: null } }),
      accountSync: new AccountSync({ gateway: null }),
      autoInitModel: false,
      windowTarget: null,
      navigatorTarget: null,
    });

    await adapter.whenHydrated();

    const calPromise = adapter.actions.calibrateRoom();
    await new Promise((resolve) => setTimeout(resolve, 0));
    adapter.actions.disarm();
    await expect(calPromise).resolves.toBeUndefined();

    const teachCancelPromise = adapter.actions.startTeachSound('Kettle');
    await new Promise((resolve) => setTimeout(resolve, 0));
    adapter.actions.disarm();
    await expect(teachCancelPromise).resolves.toBeUndefined();

    const teachQuietPromise = adapter.actions.startTeachSound('Whisper');
    await new Promise((resolve) => setTimeout(resolve, 0));
    const mic = getMic()!;
    const silentChunk = new Float32Array(DSP_FFT_SIZE);
    for (let ts = 1000; ts <= 3500; ts += 100) {
      mic.emitPcm(silentChunk, 16000, ts);
    }
    await expect(teachQuietPromise).resolves.toBeUndefined();
    expect(adapter.getSnapshot().teach.lastResult?.quality).toBe('too_quiet');
    expect(await db.loadCustomFingerprint()).toBeNull();

    adapter.dispose();
    warnSpy.mockRestore();
  });

  it('updates offlineReady reactively on serviceWorker.ready and controllerchange and cleans up listener on dispose', async () => {
    let resolveReady!: (reg: ServiceWorkerRegistration) => void;
    const readyPromise = new Promise<ServiceWorkerRegistration>((resolve) => {
      resolveReady = resolve;
    });

    const addReadyListener = vi.fn();
    const removeReadyListener = vi.fn();
    const swReadyNav = {
      onLine: true,
      serviceWorker: {
        controller: null,
        getRegistration: vi.fn(async () => undefined),
        ready: readyPromise,
        addEventListener: addReadyListener,
        removeEventListener: removeReadyListener,
      },
    } as unknown as Navigator;

    const readyAdapter = new LiveHootAdapter({
      monitor: createSilentSoundMonitor().monitor,
      db: new HootDb({ indexedDB: null }),
      dispatcher: new AlertDispatcher({ env: { document: null, NotificationCtor: null, vibrate: null } }),
      accountSync: new AccountSync({ gateway: null }),
      autoInitModel: false,
      windowTarget: null,
      navigatorTarget: swReadyNav,
    });

    await readyAdapter.whenHydrated();
    expect(readyAdapter.getSnapshot().offlineReady).toBe(false);

    resolveReady({ active: {} as ServiceWorker } as ServiceWorkerRegistration);
    await Promise.resolve();
    await Promise.resolve();
    expect(readyAdapter.getSnapshot().offlineReady).toBe(true);

    readyAdapter.dispose();
    expect(removeReadyListener).toHaveBeenCalledWith('controllerchange', expect.any(Function));

    let controllerChangeHandler: (() => void) | null = null;
    const addCtrlListener = vi.fn((event: string, listener: () => void) => {
      if (event === 'controllerchange') {
        controllerChangeHandler = listener;
      }
    });
    const removeCtrlListener = vi.fn();
    const swCtrlNav = {
      onLine: true,
      serviceWorker: {
        controller: null,
        getRegistration: vi.fn(async () => undefined),
        ready: new Promise<ServiceWorkerRegistration>(() => {}),
        addEventListener: addCtrlListener,
        removeEventListener: removeCtrlListener,
      },
    } as unknown as Navigator;

    const ctrlAdapter = new LiveHootAdapter({
      monitor: createSilentSoundMonitor().monitor,
      db: new HootDb({ indexedDB: null }),
      dispatcher: new AlertDispatcher({ env: { document: null, NotificationCtor: null, vibrate: null } }),
      accountSync: new AccountSync({ gateway: null }),
      autoInitModel: false,
      windowTarget: null,
      navigatorTarget: swCtrlNav,
    });

    await ctrlAdapter.whenHydrated();
    expect(ctrlAdapter.getSnapshot().offlineReady).toBe(false);
    expect(controllerChangeHandler).not.toBeNull();

    controllerChangeHandler!();
    expect(ctrlAdapter.getSnapshot().offlineReady).toBe(true);

    ctrlAdapter.dispose();
    expect(removeCtrlListener).toHaveBeenCalledWith('controllerchange', controllerChangeHandler);
  });

  it('preserves local alerts and cloudSyncConsent when deleteAccount fails or is offline, and clears them on success', async () => {
    const db = new HootDb({ indexedDB: null });
    const gateway = createMockGateway();
    let online = false;
    const accountSync = new AccountSync({ gateway, isOnline: () => online });

    const adapter = new LiveHootAdapter({
      monitor: createSilentSoundMonitor().monitor,
      db,
      dispatcher: new AlertDispatcher({ env: { document: null, NotificationCtor: null, vibrate: null } }),
      accountSync,
      autoInitModel: false,
      windowTarget: null,
      navigatorTarget: null,
    });

    await adapter.whenHydrated();
    online = true;
    await adapter.actions.setCloudSyncConsent(true);
    adapter.actions.triggerSimulatedAlert('knock');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(adapter.getSnapshot().recentAlerts).toHaveLength(1);
    expect((await db.loadPreferences()).cloudSyncConsent).toBe(true);

    // Offline attempt must keep local alerts and cloudSyncConsent intact
    online = false;
    await adapter.actions.deleteAccount();
    expect(gateway.deleteMyAccount).not.toHaveBeenCalled();
    expect(adapter.getSnapshot().account.syncStatus).toBe('offline');
    expect(adapter.getSnapshot().recentAlerts).toHaveLength(1);
    expect(await db.loadAlerts()).toHaveLength(1);
    expect((await db.loadPreferences()).cloudSyncConsent).toBe(true);

    // Failing RPC attempt must also keep local alerts and cloudSyncConsent intact
    online = true;
    vi.mocked(gateway.deleteMyAccount).mockRejectedValueOnce(new Error('RPC unavailable'));
    await adapter.actions.deleteAccount();
    expect(adapter.getSnapshot().account.syncStatus).toBe('error');
    expect(adapter.getSnapshot().account.errorMessage).toContain('RPC unavailable');
    expect(adapter.getSnapshot().recentAlerts).toHaveLength(1);
    expect(await db.loadAlerts()).toHaveLength(1);
    expect((await db.loadPreferences()).cloudSyncConsent).toBe(true);

    // Successful deletion clears local alerts and resets cloudSyncConsent to false
    await adapter.actions.deleteAccount();
    expect(adapter.getSnapshot().account.status).toBe('guest');
    expect(adapter.getSnapshot().recentAlerts).toHaveLength(0);
    expect(await db.loadAlerts()).toHaveLength(0);
    expect((await db.loadPreferences()).cloudSyncConsent).toBe(false);

    adapter.dispose();
  });

  it('requests notification permission non-blockingly on arm only when permission is default', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cases: Array<{
      permission: NotificationPermission | null;
      expectedCalls: number;
    }> = [
      { permission: 'default', expectedCalls: 1 },
      { permission: 'granted', expectedCalls: 0 },
      { permission: 'denied', expectedCalls: 0 },
      { permission: null, expectedCalls: 0 },
    ];

    for (const testCase of cases) {
      const requestPermission = vi.fn(() => new Promise<NotificationPermission>(() => {}));
      const FakeNotification = testCase.permission
        ? (Object.assign(vi.fn(), {
            permission: testCase.permission,
            requestPermission,
          }) as unknown as typeof Notification)
        : null;

      const adapter = new LiveHootAdapter({
        monitor: createSilentSoundMonitor().monitor,
        db: new HootDb({ indexedDB: null }),
        dispatcher: new AlertDispatcher({
          env: {
            document: null,
            NotificationCtor: FakeNotification,
            vibrate: null,
          },
        }),
        accountSync: new AccountSync({ gateway: null }),
        autoInitModel: false,
        windowTarget: null,
        navigatorTarget: null,
      });

      await adapter.whenHydrated();
      await adapter.actions.arm();
      expect(requestPermission).toHaveBeenCalledTimes(testCase.expectedCalls);
      adapter.dispose();
    }
    warnSpy.mockRestore();
  });

  it('queues up to 5 continuous activeAlerts with per-alert auto-dismiss and respects Snooze + Emergency breakthrough', async () => {
    vi.useFakeTimers();
    const adapter = new LiveHootAdapter({
      monitor: createSilentSoundMonitor().monitor,
      db: new HootDb({ indexedDB: null }),
      dispatcher: new AlertDispatcher({
        env: { document: null, NotificationCtor: null, vibrate: null },
      }),
      accountSync: new AccountSync({ gateway: null }),
      autoInitModel: false,
      windowTarget: null,
      navigatorTarget: null,
    });

    await adapter.whenHydrated();
    adapter.actions.updateDelivery({ autoDismissSec: 5 });

    // Fire 6 continuous alerts -> capped at 5 activeAlerts
    for (let i = 0; i < 6; i += 1) {
      adapter.actions.triggerSimulatedAlert(i % 2 === 0 ? 'knock' : 'doorbell');
    }
    expect(adapter.getSnapshot().activeAlerts).toHaveLength(5);
    expect(adapter.getSnapshot().activeAlert?.id).toBe(adapter.getSnapshot().activeAlerts[0].id);

    // Dismiss head alert manually
    const firstId = adapter.getSnapshot().activeAlerts[0].id;
    adapter.actions.dismissAlert(firstId);
    expect(adapter.getSnapshot().activeAlerts).toHaveLength(4);

    // Remaining alerts auto-dismiss after 5 seconds
    vi.advanceTimersByTime(5_100);
    expect(adapter.getSnapshot().activeAlerts).toHaveLength(0);
    expect(adapter.getSnapshot().activeAlert).toBeNull();

    // Snooze suppresses non-emergency triggers while allowing emergency breakthrough
    adapter.actions.snoozeFor(15, true);
    const snoozeState = adapter.getSnapshot().snooze;
    expect(shouldSuppressAlertForSnooze(snoozeState, 'knock')).toBe(true);
    expect(shouldSuppressAlertForSnooze(snoozeState, 'emergency_siren')).toBe(false);

    adapter.actions.cancelSnooze();
    expect(shouldSuppressAlertForSnooze(adapter.getSnapshot().snooze, 'knock')).toBe(false);

    adapter.dispose();
    vi.useRealTimers();
  });

  it('relays alerts via DeviceRelay and honors muteLocalWhileRelaying for Listener role', async () => {
    const vibrateMock = vi.fn(() => true);
    let broadcastHandler: ((pkt: unknown) => void) | null = null;
    const sentPackets: unknown[] = [];

    const relay = new DeviceRelay({
      deviceId: 'dev-1',
      initialRole: 'listener',
      initialDeviceName: 'Hallway Phone',
      initialMuteLocalWhileRelaying: true,
      transportFactory: () => ({
        kind: 'custom',
        async connect(_ch, _self, handlers) {
          broadcastHandler = handlers.onBroadcast as (pkt: unknown) => void;
          handlers.onStatusChange('connected', null);
          return 'connected';
        },
        async send(pkt) {
          sentPackets.push(pkt);
        },
        async updatePresence() {},
        async disconnect() {},
      }),
    });

    const adapter = new LiveHootAdapter({
      monitor: createSilentSoundMonitor().monitor,
      db: new HootDb({ indexedDB: null }),
      dispatcher: new AlertDispatcher({
        env: { document: null, NotificationCtor: null, vibrate: vibrateMock },
      }),
      accountSync: new AccountSync({ gateway: null }),
      relay,
      autoInitModel: false,
      windowTarget: null,
      navigatorTarget: null,
    });

    await adapter.whenHydrated();
    await adapter.actions.createRelayRoom();
    expect(adapter.getSnapshot().relay.status).toBe('connected');

    // Listener with muteLocalWhileRelaying=true publishes encrypted packet but skips local vibration
    adapter.actions.triggerSimulatedAlert('knock');
    await vi.waitFor(() => expect(sentPackets).toHaveLength(1), { timeout: 2000 });
    expect(vibrateMock).not.toHaveBeenCalled();
    expect(broadcastHandler).not.toBeNull();

    // Listen & Alert (both) also honors muteLocalWhileRelaying when relay is connected
    adapter.actions.setRelayRole('both');
    adapter.actions.triggerSimulatedAlert('doorbell');
    await vi.waitFor(() => expect(sentPackets).toHaveLength(2), { timeout: 2000 });
    expect(vibrateMock).not.toHaveBeenCalled();

    adapter.dispose();
  });

  it('guards mic access in Receiver Only mode, auto-disarms on role switch, and cleans ?pair= URL param', async () => {
    const { monitor } = createSilentSoundMonitor();
    const armSpy = vi.spyOn(monitor, 'arm');
    const disarmSpy = vi.spyOn(monitor, 'disarm');
    const replaceState = vi.fn();
    const fakeWin = {
      location: {
        href: 'https://hulihoot.vercel.app/?pair=K7M4QP&bench=1',
        search: '?pair=K7M4QP&bench=1',
      },
      history: { replaceState },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as Window;

    const adapter = new LiveHootAdapter({
      monitor,
      db: new HootDb({ indexedDB: null }),
      dispatcher: new AlertDispatcher({ env: { document: null, NotificationCtor: null, vibrate: null } }),
      accountSync: new AccountSync({ gateway: null }),
      autoInitModel: false,
      windowTarget: fakeWin,
      navigatorTarget: null,
    });

    await adapter.whenHydrated();
    expect(adapter.getSnapshot().relay.roomCode).toBe('K7M4QP');
    expect(replaceState).toHaveBeenCalledWith(null, '', 'https://hulihoot.vercel.app/?bench=1');

    // Switch to Receiver Only: blocks arm(), calibrateRoom(), startTeachSound()
    adapter.actions.setRelayRole('receiver');
    await adapter.actions.arm();
    expect(armSpy).not.toHaveBeenCalled();
    await expect(adapter.actions.calibrateRoom()).rejects.toThrow(/Receiver Only/i);
    await expect(adapter.actions.startTeachSound('Kettle')).rejects.toThrow(/Receiver Only/i);

    // Switch back to Listen & Alert, arm, then switch to Receiver Only -> auto-disarms
    adapter.actions.setRelayRole('both');
    await adapter.actions.arm();
    expect(armSpy).toHaveBeenCalledTimes(1);
    adapter.actions.setRelayRole('receiver');
    expect(disarmSpy).toHaveBeenCalled();

    adapter.dispose();
  });

  it('auto-enables cloud sync on signUpWithEmail and signInWithEmail({ autoEnableSync: true })', async () => {
    const gateway = createMockGateway();
    gateway.getSession = vi.fn(async () => null);
    gateway.signInWithPassword = vi.fn(async (email: string) => ({
      user: { id: 'demo-uid', email },
      error: null,
    }));
    gateway.signUp = vi.fn(async (email: string) => ({
      user: { id: 'new-uid', email },
      needsConfirmation: false,
      error: null,
    }));

    const adapter = new LiveHootAdapter({
      monitor: createSilentSoundMonitor().monitor,
      db: new HootDb({ indexedDB: null }),
      dispatcher: new AlertDispatcher({ env: { document: null, NotificationCtor: null, vibrate: null } }),
      accountSync: new AccountSync({ gateway, isOnline: () => true }),
      autoInitModel: false,
      windowTarget: null,
      navigatorTarget: null,
    });

    await adapter.whenHydrated();
    await adapter.actions.signInWithEmail('demo@hulihoot.app', 'secret123', { autoEnableSync: true });
    expect(adapter.getSnapshot().account.status).toBe('authenticated');
    expect(adapter.getSnapshot().account.cloudSyncConsent).toBe(true);
    expect(adapter.getSnapshot().relay.autoPairEnabled).toBe(true);
    expect(adapter.getSnapshot().relay.mode).toBe('account');

    await adapter.actions.signOut();
    expect(adapter.getSnapshot().account.status).toBe('guest');
    expect(adapter.getSnapshot().relay.mode).toBe('off');

    await adapter.actions.signUpWithEmail('fresh@hulihoot.app', 'secret123');
    expect(adapter.getSnapshot().account.status).toBe('authenticated');
    expect(adapter.getSnapshot().account.cloudSyncConsent).toBe(true);
    expect(adapter.getSnapshot().relay.autoPairEnabled).toBe(true);
    expect(adapter.getSnapshot().relay.mode).toBe('account');

    adapter.dispose();
  });

  it('syncs Got it and Clear all silently between paired devices while keeping auto-dismiss local-only', async () => {
    const realSetTimeout = globalThis.setTimeout;
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    });
    const waitForCondition = async (check: () => boolean) => {
      for (let i = 0; i < 200; i += 1) {
        if (check()) return;
        await new Promise<void>((resolve) => realSetTimeout(resolve, 10));
      }
    };
    const channels = new Map<
      string,
      Map<
        string,
        {
          peer: {
            id: string;
            name: string;
            role: 'both' | 'listener' | 'receiver';
            listening: boolean;
            lastSeenMs: number;
          };
          handlers: {
            onBroadcast: (p: unknown) => void;
            onPeersChange: (p: unknown[]) => void;
            onStatusChange: (s: 'connected') => void;
          };
        }
      >
    >();
    const makeTransportFactory = () => () => {
      let chName = '';
      let selfId = '';
      return {
        kind: 'custom' as const,
        async connect(
          channelName: string,
          selfPeer: {
            id: string;
            name: string;
            role: 'both' | 'listener' | 'receiver';
            listening: boolean;
            lastSeenMs: number;
          },
          handlers: {
            onBroadcast: (p: unknown) => void;
            onPeersChange: (p: unknown[]) => void;
            onStatusChange: (s: 'connected') => void;
          },
        ) {
          chName = channelName;
          selfId = selfPeer.id;
          let room = channels.get(channelName);
          if (!room) {
            room = new Map();
            channels.set(channelName, room);
          }
          room.set(selfId, { peer: selfPeer, handlers });
          handlers.onStatusChange('connected');
          return 'connected' as const;
        },
        async send(packet: unknown) {
          const room = channels.get(chName);
          if (!room) return;
          for (const [id, entry] of room.entries()) {
            if (id !== selfId) entry.handlers.onBroadcast(packet);
          }
        },
        async updatePresence() {},
        async disconnect() {
          channels.get(chName)?.delete(selfId);
        },
      };
    };

    const phoneClosedTags: string[] = [];
    const pcClosedTags: string[] = [];
    class GrantedNotif {
      static permission: NotificationPermission = 'granted';
      static requestPermission = vi.fn(async () => 'granted' as NotificationPermission);
      onclick: (() => void) | null = null;
      close = vi.fn();
    }

    const phoneAdapter = new LiveHootAdapter({
      monitor: createSilentSoundMonitor().monitor,
      db: new HootDb({ indexedDB: null }),
      dispatcher: new AlertDispatcher({
        env: {
          document: null,
          NotificationCtor: GrantedNotif as unknown as typeof Notification,
          showServiceWorkerNotification: async () => {},
          closeServiceWorkerNotifications: async (tag) => {
            phoneClosedTags.push(tag);
          },
          vibrate: null,
        },
      }),
      accountSync: new AccountSync({ gateway: null }),
      relay: new DeviceRelay({
        deviceId: 'phone-sync',
        initialRole: 'both',
        initialDeviceName: 'Hallway Phone',
        transportFactory: makeTransportFactory() as never,
      }),
      autoInitModel: false,
      windowTarget: null,
      navigatorTarget: null,
    });

    const pcAdapter = new LiveHootAdapter({
      monitor: createSilentSoundMonitor().monitor,
      db: new HootDb({ indexedDB: null }),
      dispatcher: new AlertDispatcher({
        env: {
          document: null,
          NotificationCtor: GrantedNotif as unknown as typeof Notification,
          showServiceWorkerNotification: async () => {},
          closeServiceWorkerNotifications: async (tag) => {
            pcClosedTags.push(tag);
          },
          vibrate: null,
        },
      }),
      accountSync: new AccountSync({ gateway: null }),
      relay: new DeviceRelay({
        deviceId: 'pc-sync',
        initialRole: 'receiver',
        initialDeviceName: 'Desk PC',
        transportFactory: makeTransportFactory() as never,
      }),
      autoInitModel: false,
      windowTarget: null,
      navigatorTarget: null,
    });

    await Promise.all([phoneAdapter.whenHydrated(), pcAdapter.whenHydrated()]);
    phoneAdapter.actions.updateDelivery({ autoDismissSec: 5, osNotificationStack: true });
    pcAdapter.actions.updateDelivery({ autoDismissSec: 0, osNotificationStack: true });

    const code = await phoneAdapter.actions.createRelayRoom();
    await pcAdapter.actions.joinRelayRoom(code);

    // 1) Alert fires on phone -> arrives on PC
    phoneAdapter.actions.triggerSimulatedAlert('knock');
    await waitForCondition(() => pcAdapter.getSnapshot().activeAlerts.length === 1);
    expect(phoneAdapter.getSnapshot().activeAlerts).toHaveLength(1);
    expect(pcAdapter.getSnapshot().activeAlerts).toHaveLength(1);
    const alert1Id = phoneAdapter.getSnapshot().activeAlerts[0].id;

    // 2) Phone auto-dismiss expires after 5s -> local-only! PC still has the alert!
    await vi.advanceTimersByTimeAsync(5_100);
    expect(phoneAdapter.getSnapshot().activeAlerts).toHaveLength(0);
    expect(pcAdapter.getSnapshot().activeAlerts).toHaveLength(1);
    expect(pcAdapter.getSnapshot().activeAlerts[0].id).toBe(alert1Id);

    // 3) Second alert fires on phone -> PC taps "Got it" -> clears BOTH PC and phone + phone OS notif
    phoneAdapter.actions.triggerSimulatedAlert('doorbell');
    await waitForCondition(() => pcAdapter.getSnapshot().activeAlerts.length === 2);
    const alert2Id = phoneAdapter.getSnapshot().activeAlerts[0].id;
    expect(pcAdapter.getSnapshot().activeAlerts).toHaveLength(2);

    pcAdapter.actions.dismissAlert(alert2Id);
    await waitForCondition(() => phoneAdapter.getSnapshot().activeAlerts.length === 0);
    expect(phoneAdapter.getSnapshot().activeAlerts).toHaveLength(0);
    expect(phoneClosedTags).toContain(`hoot-${alert2Id}`);
    expect(pcClosedTags).toContain(`hoot-${alert2Id}`);
    expect(pcAdapter.getSnapshot().activeAlerts).toHaveLength(1);

    // 4) Phone taps "Clear all" -> clears remaining alert on PC too
    phoneAdapter.actions.dismissAllAlerts();
    await waitForCondition(() => pcAdapter.getSnapshot().activeAlerts.length === 0);
    expect(pcAdapter.getSnapshot().activeAlerts).toHaveLength(0);
    expect(pcClosedTags).toContain('');

    phoneAdapter.dispose();
    pcAdapter.dispose();
    vi.useRealTimers();
  });

  it('holds Wake Lock by default for preventSleep while listening, paired, or in standby, preserves custom OS notif settings on profile switch, and handles SW actions', async () => {
    const wakeLock = {
      request: vi.fn(async () => ({
        released: false,
        release: vi.fn(async () => {}),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    };
    const swNotify = vi.fn(async () => {});
    class GrantedNotif {
      static permission: NotificationPermission = 'granted';
      static requestPermission = vi.fn(async () => 'granted' as NotificationPermission);
      onclick: (() => void) | null = null;
      close = vi.fn();
    }
    let swMessageHandler: ((ev: MessageEvent) => void) | null = null;
    const fakeNav = {
      onLine: true,
      serviceWorker: {
        controller: {},
        addEventListener: vi.fn((type: string, fn: (ev: MessageEvent) => void) => {
          if (type === 'message') swMessageHandler = fn;
        }),
        removeEventListener: vi.fn(),
      },
    } as unknown as Navigator;

    const adapter = new LiveHootAdapter({
      monitor: createSilentSoundMonitor().monitor,
      db: new HootDb({ indexedDB: null }),
      dispatcher: new AlertDispatcher({
        env: {
          document: null,
          NotificationCtor: GrantedNotif as unknown as typeof Notification,
          showServiceWorkerNotification: swNotify,
          wakeLock,
          vibrate: null,
        },
      }),
      accountSync: new AccountSync({ gateway: null }),
      autoInitModel: false,
      windowTarget: null,
      navigatorTarget: fakeNav,
    });

    await adapter.whenHydrated();
    expect(adapter.getSnapshot().preventSleep).toBe(true);
    expect(adapter.getSnapshot().notificationPermission).toBe('granted');

    // Arming holds wake lock AND does NOT show sticky "HuliHoot is listening" notification
    await adapter.actions.arm();
    await vi.waitFor(() => expect(adapter.getSnapshot().wakeLockActive).toBe(true));
    expect(swNotify).not.toHaveBeenCalled();

    // Turning Prevent Sleep OFF releases wake lock immediately
    adapter.actions.setPreventSleep(false);
    expect(adapter.getSnapshot().preventSleep).toBe(false);
    expect(adapter.getSnapshot().wakeLockActive).toBe(false);

    // Turning Prevent Sleep back ON re-acquires while listening
    adapter.actions.setPreventSleep(true);
    await vi.waitFor(() => expect(adapter.getSnapshot().wakeLockActive).toBe(true));

    // Custom OS notification settings AND per-sound notification overrides are preserved when switching built-in profiles
    adapter.actions.updateDelivery({
      osNotification: true,
      osNotificationSound: false,
      osNotificationStack: true,
    });
    adapter.actions.setTriggerDeliveryOverride('doorbell', {
      osNotification: true,
      osNotificationSound: true,
      vibratePattern: 'long',
    });
    adapter.actions.selectProfile('gaming');
    expect(adapter.getSnapshot().delivery.osNotification).toBe(true);
    expect(adapter.getSnapshot().delivery.osNotificationSound).toBe(false);
    expect(adapter.getSnapshot().delivery.osNotificationStack).toBe(true);
    expect(adapter.getSnapshot().delivery.chimeEnabled).toBe(true);
    expect(adapter.getSnapshot().deliveryOverrides.triggers.doorbell).toEqual({
      osNotification: true,
      osNotificationSound: true,
      vibratePattern: 'long',
    });

    // Toggling auto-pair OFF while in a Quick Room preserves the active Quick Room
    await adapter.actions.joinRelayRoom('K7M4QP');
    expect(adapter.getSnapshot().relay.mode).toBe('room');
    expect(adapter.getSnapshot().relay.roomCode).toBe('K7M4QP');
    adapter.actions.setAutoPairEnabled(false);
    await Promise.resolve();
    expect(adapter.getSnapshot().relay.autoPairEnabled).toBe(false);
    expect(adapter.getSnapshot().relay.mode).toBe('room');
    expect(adapter.getSnapshot().relay.roomCode).toBe('K7M4QP');

    // SW notification actions: Got it & Snooze 15m
    adapter.actions.triggerSimulatedAlert('knock');
    expect(adapter.getSnapshot().activeAlerts).toHaveLength(1);
    const id1 = adapter.getSnapshot().activeAlerts[0].id;
    swMessageHandler!({ data: { type: 'HOOT_DISMISS_ALERT', alertId: id1 } } as MessageEvent);
    expect(adapter.getSnapshot().activeAlerts).toHaveLength(0);

    adapter.actions.triggerSimulatedAlert('doorbell');
    const id2 = adapter.getSnapshot().activeAlerts[0].id;
    swMessageHandler!({ data: { type: 'HOOT_SNOOZE', minutes: 15, alertId: id2 } } as MessageEvent);
    expect(adapter.getSnapshot().activeAlerts).toHaveLength(0);
    expect(adapter.getSnapshot().snooze.untilMs).not.toBeNull();

    // Test system notification fires SW notification directly
    swNotify.mockClear();
    expect(await adapter.actions.sendTestSystemNotification()).toBe(true);
    expect(swNotify).toHaveBeenCalledTimes(1);

    adapter.dispose();
  });

  it('restores default preferences via resetPreferences and persists them to HootDb', async () => {
    const db = new HootDb({ indexedDB: null });
    const adapter = new LiveHootAdapter({
      monitor: createSilentSoundMonitor().monitor,
      db,
      dispatcher: new AlertDispatcher({
        env: { document: null, NotificationCtor: null, vibrate: null },
      }),
      accountSync: new AccountSync({ gateway: null }),
      autoInitModel: false,
      windowTarget: null,
      navigatorTarget: null,
    });
    await adapter.whenHydrated();

    adapter.actions.setPreset('noisy_cafe');
    adapter.actions.setAccentColor('indigo');
    adapter.actions.setHistoryLimit(50);
    adapter.actions.setPreventSleep(false);
    adapter.actions.setSensitivityOffset('knock', 0.15);
    adapter.actions.addIgnoredYamnetClass('Music');

    await adapter.actions.resetPreferences();
    const snap = adapter.getSnapshot();
    expect(snap.presetId).toBe('quiet');
    expect(snap.accentColor).toBe('amber');
    expect(snap.historyLimit).toBe(200);
    expect(snap.preventSleep).toBe(true);
    expect(snap.sensitivityOffsets.knock).toBe(0);
    expect(snap.ignoredYamnetClasses).toEqual([]);
    expect(snap.activeProfileId).toBe('everyday');

    adapter.dispose();
  });
});
