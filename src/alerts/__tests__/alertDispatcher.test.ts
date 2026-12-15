import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultBaseline } from '../../audio/dspEngine';
import { HybridFusionEngine, SELF_MUTE_DURATION_MS } from '../../audio/fusionEngine';
import type { AlertEvent, DspFrameMetrics, TriggerId, YamnetFrame } from '../../audio/types';
import {
  AlertDispatcher,
  CHIME_STYLE_SEQUENCES,
  VIBRATE_PATTERNS,
  WakeLockManager,
  type AlertEnvironment,
  type ExtendedNotificationOptions,
  type WakeLockSentinelLike,
} from '../alertDispatcher';
import { DEFAULT_ALERT_DELIVERY, type ChimeStyle, type VibratePattern } from '../../contracts/hootContract';

function makeAlert(triggerId: TriggerId = 'knock', overrides: Partial<AlertEvent> = {}): AlertEvent {
  return {
    id: `evt-${triggerId}-1`,
    triggerId,
    label: triggerId === 'knock' ? 'Door Knock' : 'Doorbell & Ring',
    timestampMs: 1_700_000_000_000,
    confidence: 0.91,
    snrDb: 18.2,
    latencyMs: 5.5,
    matchedLabel: 'Knock',
    explanation: 'Door Knock • +18 dB • 91%',
    ...overrides,
  };
}

class FakeIconLink {
  rel = 'icon';
  href: string;
  removed = false;

  constructor(href = '/icons/favicon.svg') {
    this.href = href;
  }

  remove(): void {
    this.removed = true;
  }
}

class FakeDocument {
  title = 'HuliHoot — On-Device Sound Awareness';
  visibilityState: DocumentVisibilityState = 'visible';
  readonly iconLink: FakeIconLink | null;
  readonly listeners = new Map<string, Set<() => void>>();

  constructor(withIcon = true) {
    this.iconLink = withIcon ? new FakeIconLink('/icons/favicon.svg') : null;
  }

  querySelector(selector: string): FakeIconLink | null {
    if (selector.includes('icon')) {
      return this.iconLink;
    }
    return null;
  }

  addEventListener(type: string, handler: () => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(handler);
  }

  removeEventListener(type: string, handler: () => void): void {
    this.listeners.get(type)?.delete(handler);
  }

  setVisibility(state: DocumentVisibilityState): void {
    this.visibilityState = state;
    this.listeners.get('visibilitychange')?.forEach((fn) => fn());
  }
}

class FakeWakeLockSentinel implements WakeLockSentinelLike {
  released = false;
  releaseCalls = 0;
  private listeners = new Set<() => void>();

  addEventListener(type: 'release', handler: () => void): void {
    if (type === 'release') this.listeners.add(handler);
  }

  removeEventListener(type: 'release', handler: () => void): void {
    if (type === 'release') this.listeners.delete(handler);
  }

  async release(): Promise<void> {
    this.releaseCalls += 1;
    if (this.released) return;
    this.released = true;
    this.listeners.forEach((fn) => fn());
  }

  simulateSystemRelease(): void {
    if (this.released) return;
    this.released = true;
    this.listeners.forEach((fn) => fn());
  }
}

function createFakeAudioContext(callOrder: string[]) {
  const startedOscillators: Array<{ freq: number; startTime: number; stopTime: number }> = [];
  const ctx = {
    state: 'running' as AudioContextState,
    currentTime: 10,
    destination: {} as AudioDestinationNode,
    resume: vi.fn(async () => {
      callOrder.push('audio.resume');
      ctx.state = 'running';
    }),
    close: vi.fn(async () => {
      ctx.state = 'closed';
    }),
    createOscillator: vi.fn(() => {
      const osc = {
        type: 'sine' as OscillatorType,
        frequency: {
          setValueAtTime: vi.fn((freq: number) => {
            osc._freq = freq;
          }),
        },
        _freq: 0,
        connect: vi.fn(),
        start: vi.fn((when = 0) => {
          callOrder.push(`osc.start:${osc._freq}`);
          startedOscillators.push({ freq: osc._freq, startTime: when, stopTime: 0 });
        }),
        stop: vi.fn((when = 0) => {
          const last = startedOscillators[startedOscillators.length - 1];
          if (last) last.stopTime = when;
        }),
        disconnect: vi.fn(),
        onended: null as (() => void) | null,
      };
      return osc;
    }),
    createGain: vi.fn(() => ({
      gain: {
        setValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
      disconnect: vi.fn(),
    })),
  };

  return { ctx, startedOscillators };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('AlertDispatcher multi-modal alert delivery', () => {
  it('triggers distinct vibration patterns for every v2 VibratePattern and honors vibrateEnabled', async () => {
    const vibrate = vi.fn(() => true);
    const doc = new FakeDocument();
    const dispatcher = new AlertDispatcher({
      env: {
        document: doc as unknown as Document,
        vibrate,
        NotificationCtor: null,
        createAudioContext: null,
      },
    });

    const patterns: VibratePattern[] = ['short', 'double', 'urgent', 'long'];
    const seenPatterns = new Set<string>();

    for (const pattern of patterns) {
      const res = await dispatcher.dispatch(makeAlert('knock'), {
        vibrateEnabled: true,
        vibratePattern: pattern,
      });
      expect(res.vibrated).toBe(true);
      expect(vibrate).toHaveBeenLastCalledWith([...VIBRATE_PATTERNS[pattern]]);
      seenPatterns.add(JSON.stringify(VIBRATE_PATTERNS[pattern]));
    }

    expect(seenPatterns.size).toBe(patterns.length);

    vibrate.mockClear();
    const disabledRes = await dispatcher.dispatch(makeAlert('knock'), {
      vibrateEnabled: false,
      vibratePattern: 'urgent',
    });
    expect(disabledRes.vibrated).toBe(false);
    expect(vibrate).not.toHaveBeenCalled();

    dispatcher.dispose();
  });

  it('plays all 5 distinct chime styles via previewChime and prefers SW notification with /icons/badge-96.png', async () => {
    const callOrder: string[] = [];
    const { ctx, startedOscillators } = createFakeAudioContext(callOrder);
    const onSelfMute = vi.fn();
    const swNotify = vi.fn(async () => {});
    const notifSpy = vi.fn();

    class FakeNotif {
      static permission: NotificationPermission = 'granted';
      static requestPermission = vi.fn(async () => 'granted' as NotificationPermission);
      onclick: (() => void) | null = null;
      close = vi.fn();
      constructor(title: string, opts?: NotificationOptions) {
        notifSpy(title, opts);
      }
    }

    const dispatcher = new AlertDispatcher({
      onSelfMute,
      env: {
        document: new FakeDocument() as unknown as Document,
        vibrate: null,
        NotificationCtor: FakeNotif as unknown as typeof Notification,
        showServiceWorkerNotification: swNotify,
        createAudioContext: () => ctx as unknown as AudioContext,
      },
    });

    const styles: ChimeStyle[] = ['gentle', 'crisp', 'bell', 'urgent', 'pulse'];
    for (const style of styles) {
      startedOscillators.length = 0;
      const ok = await dispatcher.previewChime(style, 0.8);
      expect(ok).toBe(true);
      expect(startedOscillators.length).toBe(CHIME_STYLE_SEQUENCES[style].length);
    }
    expect(onSelfMute).toHaveBeenCalledTimes(styles.length);

    const resStack = await dispatcher.dispatch(makeAlert('emergency_siren'), {
      osNotification: true,
      osNotificationSound: true,
      osNotificationStack: true,
      tabFlash: false,
    });
    expect(resStack.notificationSent).toBe(true);
    expect(resStack.titleFlashed).toBe(false);
    expect(swNotify).toHaveBeenCalledTimes(1);
    expect(notifSpy).not.toHaveBeenCalled();
    const [, stackOpts] = swNotify.mock.calls[0] as unknown as [string, NotificationOptions & { renotify?: boolean }];
    expect(stackOpts.badge).toBe('/icons/badge-96.png');
    expect(stackOpts.icon).toBe('/icons/icon-192.png');
    expect(stackOpts.silent).toBe(false);
    expect(stackOpts.tag).toBe('hoot-evt-emergency_siren-1');

    await dispatcher.dispatch(makeAlert('knock'), {
      osNotification: true,
      osNotificationSound: false,
      osNotificationStack: false,
    });
    const [, latestOpts] = swNotify.mock.calls[1] as unknown as [string, NotificationOptions & { renotify?: boolean }];
    expect(latestOpts.tag).toBe('hoot-latest');
    expect(latestOpts.renotify).toBe(true);
    expect(latestOpts.silent).toBe(true);

    dispatcher.dispose();
  });

  it('defaults to audible OS notifications with the strengthened vibration patterns', () => {
    expect(DEFAULT_ALERT_DELIVERY.osNotificationSound).toBe(true);
    expect(VIBRATE_PATTERNS).toEqual({
      short: [160],
      double: [220, 90, 240],
      urgent: [300, 100, 300, 100, 360],
      long: [550],
    });
  });

  it('attaches notification vibrate only when vibration and OS sound are both on', async () => {
    class FakeNotif {
      static permission: NotificationPermission = 'granted';
      static requestPermission = vi.fn(async () => 'granted' as NotificationPermission);
      onclick: (() => void) | null = null;
      close = vi.fn();
    }
    const swNotify = vi.fn(async () => {});
    const dispatcher = new AlertDispatcher({
      env: {
        document: null,
        vibrate: null,
        NotificationCtor: FakeNotif as unknown as typeof Notification,
        showServiceWorkerNotification: swNotify,
        createAudioContext: null,
      },
    });

    const cases = [
      { vibrateEnabled: true, osNotificationSound: true, expectVibrate: true },
      { vibrateEnabled: true, osNotificationSound: false, expectVibrate: false },
      { vibrateEnabled: false, osNotificationSound: true, expectVibrate: false },
      { vibrateEnabled: false, osNotificationSound: false, expectVibrate: false },
    ];
    for (const [i, c] of cases.entries()) {
      await dispatcher.dispatch(makeAlert('knock'), {
        osNotification: true,
        vibrateEnabled: c.vibrateEnabled,
        osNotificationSound: c.osNotificationSound,
        vibratePattern: 'urgent',
        tabFlash: false,
      });
      const [, opts] = swNotify.mock.calls[i] as unknown as [string, ExtendedNotificationOptions];
      if (c.expectVibrate) {
        expect(opts.vibrate).toEqual([...VIBRATE_PATTERNS.urgent]);
        expect(opts.silent).toBe(false);
      } else {
        expect(opts).not.toHaveProperty('vibrate');
      }
    }

    dispatcher.dispose();
  });

  it('sets requireInteraction, sound-first titles, Got it + Snooze 15m actions, and cleans up OS notifications on dismiss', async () => {
    class FakeNotif {
      static permission: NotificationPermission = 'granted';
      static requestPermission = vi.fn(async () => 'granted' as NotificationPermission);
      onclick: (() => void) | null = null;
      close = vi.fn();
    }
    const swNotify = vi.fn(async () => {});
    const swClose = vi.fn(async () => {});
    const dispatcher = new AlertDispatcher({
      env: {
        document: null,
        vibrate: null,
        NotificationCtor: FakeNotif as unknown as typeof Notification,
        showServiceWorkerNotification: swNotify,
        closeServiceWorkerNotifications: swClose,
        createAudioContext: null,
      },
    });

    await dispatcher.dispatch(makeAlert('emergency_siren', { label: 'Emergency & Sirens' }), {
      osNotification: true,
      osNotificationStack: true,
      tabFlash: false,
    });
    await dispatcher.dispatch(
      makeAlert('knock', {
        id: 'evt-knock-remote',
        label: 'Door Knock',
        remote: true,
        sourceDeviceName: 'Hallway Phone',
      }),
      {
        osNotification: true,
        osNotificationStack: false,
        tabFlash: false,
      },
    );

    const [emergencyTitle, emergencyOpts] = swNotify.mock.calls[0] as unknown as [
      string,
      ExtendedNotificationOptions,
    ];
    const [routineTitle, routineOpts] = swNotify.mock.calls[1] as unknown as [
      string,
      ExtendedNotificationOptions,
    ];
    expect(emergencyTitle).toBe('Urgent: Emergency & Sirens');
    expect(emergencyOpts.requireInteraction).toBe(true);
    expect(emergencyOpts.timestamp).toBe(1_700_000_000_000);
    expect(emergencyOpts.actions).toEqual([
      { action: 'got-it', title: 'Got it' },
      { action: 'snooze-15', title: 'Snooze 15m' },
    ]);
    expect(emergencyOpts.data).toMatchObject({ alertId: 'evt-emergency_siren-1' });

    expect(routineTitle).toBe('Door Knock');
    expect(routineOpts.body).toContain('From Hallway Phone');
    expect(routineOpts.requireInteraction).toBe(true);
    expect(routineOpts.renotify).toBe(true);
    expect(routineOpts.data).toMatchObject({ alertId: 'evt-knock-remote' });

    // Dismissing individual alert closes its exact OS notification tag
    await dispatcher.dismissAlertNotification('evt-emergency_siren-1');
    expect(swClose).toHaveBeenCalledWith('hoot-evt-emergency_siren-1');

    // Dismissing latest shared-tag alert closes hoot-latest
    await dispatcher.dismissAlertNotification('evt-knock-remote');
    expect(swClose).toHaveBeenCalledWith('hoot-latest');

    // Dismissing all closes wildcard + tracked tags
    await dispatcher.dismissAllAlertNotifications();
    expect(swClose).toHaveBeenCalledWith('');

    dispatcher.dispose();
  });

  it('retries SW notification without actions when platform rejects notification actions', async () => {
    class FakeNotif {
      static permission: NotificationPermission = 'granted';
      static requestPermission = vi.fn(async () => 'granted' as NotificationPermission);
      onclick: (() => void) | null = null;
      close = vi.fn();
    }
    const swNotify = vi
      .fn<(_title: string, _opts: ExtendedNotificationOptions) => Promise<void>>()
      .mockRejectedValueOnce(new TypeError('Actions not supported'))
      .mockResolvedValueOnce(undefined);

    const dispatcher = new AlertDispatcher({
      env: {
        document: null,
        vibrate: null,
        NotificationCtor: FakeNotif as unknown as typeof Notification,
        showServiceWorkerNotification: swNotify,
        createAudioContext: null,
      },
    });

    const res = await dispatcher.dispatch(makeAlert('doorbell'), {
      osNotification: true,
      tabFlash: false,
    });
    expect(res.notificationSent).toBe(true);
    expect(swNotify).toHaveBeenCalledTimes(2);
    expect(swNotify.mock.calls[0][1].actions).toHaveLength(2);
    expect(swNotify.mock.calls[1][1].actions).toBeUndefined();
    dispatcher.dispose();
  });

  it('activates the 1.5s self-mute gate BEFORE starting Web Audio chime and stays silent in visual mode', async () => {
    const callOrder: string[] = [];
    const { ctx, startedOscillators } = createFakeAudioContext(callOrder);
    ctx.state = 'suspended';

    const onSelfMute = vi.fn((durationMs: number) => {
      callOrder.push(`selfMute:${durationMs}`);
    });

    const dispatcher = new AlertDispatcher({
      onSelfMute,
      env: {
        document: new FakeDocument() as unknown as Document,
        vibrate: null,
        NotificationCtor: null,
        createAudioContext: () => ctx as unknown as AudioContext,
      },
    });

    await dispatcher.dispatch(makeAlert('knock'), { outputMode: 'visual' });
    expect(onSelfMute).not.toHaveBeenCalled();
    expect(startedOscillators).toHaveLength(0);

    await dispatcher.dispatch(makeAlert('doorbell'), { outputMode: 'chime' });
    expect(onSelfMute).toHaveBeenCalledWith(SELF_MUTE_DURATION_MS);
    expect(startedOscillators.length).toBeGreaterThanOrEqual(2);

    const firstSelfMuteIndex = callOrder.findIndex((c) => c.startsWith('selfMute:'));
    const firstOscIndex = callOrder.findIndex((c) => c.startsWith('osc.start:'));
    expect(firstSelfMuteIndex).toBeGreaterThanOrEqual(0);
    expect(firstOscIndex).toBeGreaterThan(firstSelfMuteIndex);

    dispatcher.dispose();
    expect(ctx.close).toHaveBeenCalledTimes(1);
  });

  it('dispatches OS Notification when granted and falls back safely when denied, absent, or throwing', async () => {
    const createdNotifications: Array<{ title: string; options?: NotificationOptions }> = [];
    const focus = vi.fn();

    class GrantedNotification {
      static permission: NotificationPermission = 'granted';
      static requestPermission = vi.fn(async () => 'granted' as NotificationPermission);
      onclick: (() => void) | null = null;
      close = vi.fn();

      constructor(title: string, options?: NotificationOptions) {
        createdNotifications.push({ title, options });
      }
    }

    const grantedDispatcher = new AlertDispatcher({
      env: {
        document: new FakeDocument() as unknown as Document,
        NotificationCtor: GrantedNotification as unknown as typeof Notification,
        focusWindow: focus,
        vibrate: null,
        createAudioContext: null,
      },
    });

    const result1 = await grantedDispatcher.dispatch(makeAlert('alarm', { label: 'Alarm & Beep' }), {
      outputMode: 'visual',
    });
    expect(result1.notificationSent).toBe(true);
    expect(createdNotifications).toHaveLength(1);
    expect(createdNotifications[0].title).toBe('Alarm & Beep');
    expect(createdNotifications[0].options?.body).toContain('HuliHoot');
    grantedDispatcher.dispose();

    const listeningCalls: Array<{ title: string; options: Record<string, unknown> }> = [];
    const closedTags: string[] = [];
    const listeningDispatcher = new AlertDispatcher({
      env: {
        document: new FakeDocument() as unknown as Document,
        NotificationCtor: GrantedNotification as unknown as typeof Notification,
        showServiceWorkerNotification: async (title, options) => {
          listeningCalls.push({ title, options: options as Record<string, unknown> });
        },
        closeServiceWorkerNotifications: async (tag) => {
          closedTags.push(tag);
        },
        vibrate: null,
        createAudioContext: null,
      },
    });
    const shown = await listeningDispatcher.showListeningNotification();
    expect(shown).toBe(true);
    expect(listeningCalls).toHaveLength(1);
    expect(listeningCalls[0].title).toBe('HuliHoot is listening');
    expect(listeningCalls[0].options.tag).toBe('hoot-listening');
    expect(listeningCalls[0].options.silent).toBe(true);
    expect(listeningCalls[0].options.requireInteraction).toBe(true);
    expect(listeningCalls[0].options.actions).toEqual([
      { action: 'stop-listening', title: 'Stop listening' },
    ]);
    await listeningDispatcher.clearListeningNotification();
    expect(closedTags).toContain('hoot-listening');
    listeningDispatcher.dispose();

    class DeniedNotification {
      static permission: NotificationPermission = 'denied';
      static requestPermission = vi.fn(async () => 'denied' as NotificationPermission);
      constructor() {
        throw new Error('Should not construct Notification when denied');
      }
    }

    const deniedDispatcher = new AlertDispatcher({
      env: {
        document: new FakeDocument() as unknown as Document,
        NotificationCtor: DeniedNotification as unknown as typeof Notification,
        vibrate: null,
        createAudioContext: null,
      },
    });
    const result2 = await deniedDispatcher.dispatch(makeAlert('knock'), { outputMode: 'visual' });
    expect(result2.notificationSent).toBe(false);
    deniedDispatcher.dispose();

    const swShowNotification = vi.fn(async () => undefined);
    class IllegalCtorNotification {
      static permission: NotificationPermission = 'granted';
      constructor() {
        throw new TypeError('Illegal constructor');
      }
    }

    const swFallbackDispatcher = new AlertDispatcher({
      env: {
        document: new FakeDocument() as unknown as Document,
        NotificationCtor: IllegalCtorNotification as unknown as typeof Notification,
        showServiceWorkerNotification: swShowNotification,
        vibrate: null,
        createAudioContext: null,
      },
    });
    const result3 = await swFallbackDispatcher.dispatch(makeAlert('knock'), {
      outputMode: 'visual',
    });
    expect(result3.notificationSent).toBe(true);
    expect(swShowNotification).toHaveBeenCalledTimes(1);
    swFallbackDispatcher.dispose();

    const absentDispatcher = new AlertDispatcher({
      env: {
        document: null,
        NotificationCtor: null,
        vibrate: null,
        createAudioContext: null,
        wakeLock: null,
      },
    });
    const result4 = await absentDispatcher.dispatch(makeAlert('knock'), { outputMode: 'chime' });
    expect(result4.notificationSent).toBe(false);
    expect(result4.vibrated).toBe(false);
    expect(result4.chimePlayed).toBe(false);
    absentDispatcher.dispose();
  });

  it('flashes document.title and favicon calmly and restores originals on dismiss or timeout without clobbering', () => {
    vi.useFakeTimers();
    const doc = new FakeDocument(true);
    const originalTitle = doc.title;
    const originalHref = doc.iconLink!.href;

    const dispatcher = new AlertDispatcher({
      titleFlashIntervalMs: 1200,
      titleFlashDurationMs: 4800,
      env: {
        document: doc as unknown as Document,
        prefersReducedMotion: () => false,
        vibrate: null,
        NotificationCtor: null,
        createAudioContext: null,
      },
    });

    dispatcher.dispatch(makeAlert('knock'), { outputMode: 'visual' });
    expect(doc.title).toContain('Door Knock');
    expect(doc.iconLink!.href).toMatch(/^data:image\/svg\+xml/);

    vi.advanceTimersByTime(1200);
    expect(doc.title).toBe(originalTitle);
    expect(doc.iconLink!.href).toBe(originalHref);

    dispatcher.dispatch(makeAlert('doorbell'), { outputMode: 'visual' });
    expect(doc.title).toContain('Doorbell & Ring');

    dispatcher.dismiss();
    expect(doc.title).toBe(originalTitle);
    expect(doc.iconLink!.href).toBe(originalHref);

    dispatcher.dispatch(makeAlert('alarm', { label: 'Alarm & Beep' }), { outputMode: 'visual' });
    expect(doc.title).toContain('Alarm & Beep');
    vi.advanceTimersByTime(5000);
    expect(doc.title).toBe(originalTitle);
    expect(doc.iconLink!.href).toBe(originalHref);

    dispatcher.dispose();
  });

  it('respects prefers-reduced-motion by using static title/icon indicator instead of blinking', () => {
    vi.useFakeTimers();
    const doc = new FakeDocument(true);
    const originalTitle = doc.title;

    const dispatcher = new AlertDispatcher({
      titleFlashIntervalMs: 1200,
      titleFlashDurationMs: 4800,
      env: {
        document: doc as unknown as Document,
        prefersReducedMotion: () => true,
        vibrate: null,
        NotificationCtor: null,
        createAudioContext: null,
      },
    });

    dispatcher.dispatch(makeAlert('knock'), { outputMode: 'visual' });
    const alertTitle = doc.title;
    expect(alertTitle).toContain('Door Knock');

    vi.advanceTimersByTime(2400);
    expect(doc.title).toBe(alertTitle);

    vi.advanceTimersByTime(3000);
    expect(doc.title).toBe(originalTitle);
    dispatcher.dispose();
  });
});

describe('WakeLockManager lifecycle and visibility re-acquisition', () => {
  it('acquires wake lock, re-acquires on visibilitychange after release, and handles denied/absent API cleanly', async () => {
    const doc = new FakeDocument();
    const sentinels: FakeWakeLockSentinel[] = [];
    const wakeLock = {
      request: vi.fn(async () => {
        const s = new FakeWakeLockSentinel();
        sentinels.push(s);
        return s;
      }),
    };
    const changes: boolean[] = [];

    const manager = new WakeLockManager({
      document: doc as unknown as Document,
      wakeLock,
      onChange: (active) => changes.push(active),
    });

    expect(await manager.setDesired(true)).toBe(true);
    expect(manager.isActive()).toBe(true);
    expect(wakeLock.request).toHaveBeenCalledTimes(1);

    doc.setVisibility('hidden');
    sentinels[0].simulateSystemRelease();
    expect(manager.isActive()).toBe(false);

    doc.setVisibility('visible');
    await Promise.resolve();
    await Promise.resolve();
    expect(wakeLock.request).toHaveBeenCalledTimes(2);
    expect(manager.isActive()).toBe(true);

    await manager.setDesired(false);
    expect(manager.isActive()).toBe(false);
    expect(sentinels[1].released).toBe(true);

    doc.setVisibility('hidden');
    doc.setVisibility('visible');
    await Promise.resolve();
    expect(wakeLock.request).toHaveBeenCalledTimes(2);

    manager.dispose();
    expect(doc.listeners.get('visibilitychange')?.size ?? 0).toBe(0);
    expect(changes).toEqual([true, false, true, false]);
  });

  it('releases stale sentinel if deactivated mid-acquire and never throws when WakeLock is denied or absent', async () => {
    const doc = new FakeDocument();
    let resolveRequest!: (s: WakeLockSentinelLike) => void;
    const staleSentinel = new FakeWakeLockSentinel();
    const wakeLock = {
      request: vi.fn(
        () =>
          new Promise<WakeLockSentinelLike>((resolve) => {
            resolveRequest = resolve;
          }),
      ),
    };

    const manager = new WakeLockManager({
      document: doc as unknown as Document,
      wakeLock,
    });

    const acquirePromise = manager.setDesired(true);
    const releasePromise = manager.setDesired(false);
    resolveRequest(staleSentinel);
    await Promise.all([acquirePromise, releasePromise]);

    expect(staleSentinel.released).toBe(true);
    expect(manager.isActive()).toBe(false);
    manager.dispose();

    const deniedManager = new WakeLockManager({
      document: doc as unknown as Document,
      wakeLock: {
        request: vi.fn(async () => {
          throw new DOMException('Not allowed', 'NotAllowedError');
        }),
      },
    });
    expect(await deniedManager.setDesired(true)).toBe(false);
    expect(deniedManager.isActive()).toBe(false);
    deniedManager.dispose();

    const absentManager = new WakeLockManager({
      document: null,
      wakeLock: null,
    });
    expect(await absentManager.setDesired(true)).toBe(false);
    expect(absentManager.isActive()).toBe(false);
    absentManager.dispose();
  });

  it('exposes WakeLock controls directly on AlertDispatcher and cleans up on dispose', async () => {
    const doc = new FakeDocument();
    const sentinel = new FakeWakeLockSentinel();
    const env: AlertEnvironment = {
      document: doc as unknown as Document,
      wakeLock: { request: vi.fn(async () => sentinel) },
      vibrate: null,
      NotificationCtor: null,
      createAudioContext: null,
    };

    const dispatcher = new AlertDispatcher({ env });
    expect(await dispatcher.setWakeLockDesired(true)).toBe(true);
    expect(dispatcher.isWakeLockActive()).toBe(true);

    dispatcher.dispose();
    expect(sentinel.released).toBe(true);
    expect(dispatcher.isWakeLockActive()).toBe(false);
  });

  it('prevents feedback loops end-to-end when chime dispatch engages HybridFusionEngine 1.5s self-mute gate', async () => {
    const engine = new HybridFusionEngine();
    const baseline = createDefaultBaseline(-65);
    const baseMs = 10_000;
    const callOrder: string[] = [];
    const { ctx } = createFakeAudioContext(callOrder);

    const dispatcher = new AlertDispatcher({
      onSelfMute: (durationMs) => engine.activateSelfMute(baseMs, durationMs),
      env: {
        document: new FakeDocument() as unknown as Document,
        vibrate: null,
        NotificationCtor: null,
        createAudioContext: () => ctx as unknown as AudioContext,
      },
    });

    await dispatcher.dispatch(makeAlert('doorbell'), { outputMode: 'chime' });

    const chimeDsp: DspFrameMetrics = {
      timestampMs: baseMs + 400,
      rmsDb: -25,
      peak: 0.35,
      isClipping: false,
      crestFactorDb: 6,
      tonalityDb: 22,
      lowMidDominanceDb: -2,
      bandDb: new Float32Array(32).fill(-25),
      rmsSnrDb: 25,
      bandSnrDb: 26,
      effectiveSnrDb: 26,
      floorRmsDb: -65,
    };
    const chimeYamnet: YamnetFrame = {
      timestampMs: baseMs + 400,
      latencyMs: 5,
      topCategories: [{ categoryName: 'Chime', score: 0.92 }],
      scoresByLabel: { Chime: 0.92, Doorbell: 0.85 },
    };

    const duringMute = engine.evaluate({
      nowMs: baseMs + 400,
      dsp: chimeDsp,
      baseline,
      yamnet: chimeYamnet,
      customFingerprint: null,
    });
    expect(duringMute.selfMuted).toBe(true);
    expect(duringMute.alert).toBeNull();

    const afterMute = engine.evaluate({
      nowMs: baseMs + SELF_MUTE_DURATION_MS + 100,
      dsp: { ...chimeDsp, timestampMs: baseMs + SELF_MUTE_DURATION_MS + 100 },
      baseline,
      yamnet: { ...chimeYamnet, timestampMs: baseMs + SELF_MUTE_DURATION_MS + 100 },
      customFingerprint: null,
    });
    expect(afterMute.selfMuted).toBe(false);
    expect(afterMute.alert?.triggerId).toBe('doorbell');

    dispatcher.dispose();
  });

  it('recovers cleanly on rapid toggle (true -> false -> true) during pending wake lock acquire and never hangs on stalled AudioContext.resume()', async () => {
    const doc = new FakeDocument();
    const resolvers: Array<(s: WakeLockSentinelLike) => void> = [];
    const wakeLock = {
      request: vi.fn(
        () =>
          new Promise<WakeLockSentinelLike>((resolve) => {
            resolvers.push(resolve);
          }),
      ),
    };

    const manager = new WakeLockManager({
      document: doc as unknown as Document,
      wakeLock,
    });

    const p1 = manager.setDesired(true);
    const p2 = manager.setDesired(false);
    const p3 = manager.setDesired(true);

    const s1 = new FakeWakeLockSentinel();
    const s2 = new FakeWakeLockSentinel();
    resolvers[0](s1);
    resolvers[1](s2);

    await Promise.all([p1, p2, p3]);
    expect(s1.released).toBe(true);
    expect(s2.released).toBe(false);
    expect(manager.isActive()).toBe(true);
    manager.dispose();

    vi.useFakeTimers();
    const hungCtx = {
      state: 'suspended' as AudioContextState,
      currentTime: 0,
      destination: {} as AudioDestinationNode,
      resume: vi.fn(() => new Promise<void>(() => undefined)),
      close: vi.fn(async () => undefined),
      createOscillator: vi.fn(),
      createGain: vi.fn(),
    };
    const dispatcher = new AlertDispatcher({
      env: {
        document: new FakeDocument() as unknown as Document,
        vibrate: null,
        NotificationCtor: null,
        createAudioContext: () => hungCtx as unknown as AudioContext,
      },
    });

    const dispatchPromise = dispatcher.dispatch(makeAlert('knock'), { outputMode: 'chime' });
    await vi.advanceTimersByTimeAsync(450);
    const result = await dispatchPromise;
    expect(result.chimePlayed).toBe(false);
    dispatcher.dispose();
  });

  it('tracks multiple stacked window Notifications independently and closes shared SW tag by alertId across reloads', async () => {
    const created: Array<{ title: string; close: ReturnType<typeof vi.fn>; onclose: (() => void) | null }> = [];
    class StackedFakeNotif {
      static permission: NotificationPermission = 'granted';
      static requestPermission = vi.fn(async () => 'granted' as NotificationPermission);
      onclick: (() => void) | null = null;
      onclose: (() => void) | null = null;
      close = vi.fn();
      constructor(title: string) {
        created.push({ title, close: this.close, onclose: null });
      }
    }

    const dispatcher = new AlertDispatcher({
      env: {
        document: null,
        vibrate: null,
        NotificationCtor: StackedFakeNotif as unknown as typeof Notification,
        showServiceWorkerNotification: null,
        closeServiceWorkerNotifications: null,
        createAudioContext: null,
      },
    });

    await dispatcher.dispatch(makeAlert('doorbell', { id: 'win-1', label: 'Doorbell' }), {
      osNotification: true,
      osNotificationStack: true,
      tabFlash: false,
    });
    await dispatcher.dispatch(makeAlert('knock', { id: 'win-2', label: 'Door Knock' }), {
      osNotification: true,
      osNotificationStack: true,
      tabFlash: false,
    });
    expect(created).toHaveLength(2);

    // Dismissing win-1 closes ONLY win-1, leaving win-2 open
    await dispatcher.dismissAlertNotification('win-1');
    expect(created[0].close).toHaveBeenCalledTimes(1);
    expect(created[1].close).not.toHaveBeenCalled();

    // Dismissing all closes remaining win-2
    await dispatcher.dismissAllAlertNotifications();
    expect(created[1].close).toHaveBeenCalledTimes(1);
    dispatcher.dispose();

    // Reloaded/second-tab dispatcher (empty in-memory tag map) closes hoot-latest with alertId filter
    const closerCalls: Array<{ tag: string; alertId?: string }> = [];
    const reloadedDispatcher = new AlertDispatcher({
      env: {
        document: null,
        vibrate: null,
        NotificationCtor: null,
        showServiceWorkerNotification: null,
        closeServiceWorkerNotifications: async (tag: string, alertId?: string) => {
          closerCalls.push({ tag, alertId });
        },
        createAudioContext: null,
      },
    });
    await reloadedDispatcher.dismissAlertNotification('evt-remote-reloaded');
    expect(closerCalls).toContainEqual({ tag: 'hoot-latest', alertId: 'evt-remote-reloaded' });
    reloadedDispatcher.dispose();
  });

  it('re-acquires Wake Lock on visibilitychange when sentinel.released is already true', async () => {
    const doc = new FakeDocument();
    const s1 = new FakeWakeLockSentinel();
    const s2 = new FakeWakeLockSentinel();
    const wakeLock = {
      request: vi.fn().mockResolvedValueOnce(s1).mockResolvedValueOnce(s2),
    };
    const manager = new WakeLockManager({
      document: doc as unknown as Document,
      wakeLock,
    });

    expect(await manager.setDesired(true)).toBe(true);
    expect(manager.isActive()).toBe(true);

    // Simulate OS marking sentinel released without firing release event yet
    s1.released = true;
    doc.setVisibility('visible');

    await vi.waitFor(() => {
      expect(wakeLock.request).toHaveBeenCalledTimes(2);
      expect(manager.isActive()).toBe(true);
    });
    manager.dispose();
  });
});
