import { SELF_MUTE_DURATION_MS } from '../audio/fusionEngine';
import { getTriggerMeta, isEmergencyTrigger, type AlertEvent, type TriggerId } from '../audio/types';
import {
  DEFAULT_ALERT_DELIVERY,
  type AlertDeliveryConfig,
  type ChimeStyle,
  type OutputMode,
  type VibratePattern,
} from '../contracts/hootContract';

export const VIBRATE_PATTERNS: Record<VibratePattern, readonly number[]> = {
  short: [160],
  double: [220, 90, 240],
  urgent: [300, 100, 300, 100, 360],
  long: [550],
};

/** Backward-compatible per-trigger fallback vibration patterns. */
export const ALERT_VIBRATION_PATTERNS: Record<TriggerId, readonly number[]> = {
  knock: VIBRATE_PATTERNS.double,
  doorbell: [180, 90, 260],
  alarm: VIBRATE_PATTERNS.urgent,
  emergency_siren: VIBRATE_PATTERNS.urgent,
  attention: [90, 60, 90, 60, 140],
  custom: [140, 70, 200],
};

interface ChimeNote {
  freqHz: number;
  offsetSec: number;
  durationSec: number;
  wave?: OscillatorType;
  gainScale?: number;
}

export const CHIME_STYLE_SEQUENCES: Record<ChimeStyle, readonly ChimeNote[]> = {
  gentle: [
    { freqHz: 440, offsetSec: 0, durationSec: 0.16, wave: 'sine', gainScale: 0.9 },
    { freqHz: 554.37, offsetSec: 0.17, durationSec: 0.22, wave: 'sine', gainScale: 1.0 },
  ],
  crisp: [
    { freqHz: 880, offsetSec: 0, durationSec: 0.08, wave: 'triangle', gainScale: 0.95 },
    { freqHz: 1174.66, offsetSec: 0.095, durationSec: 0.11, wave: 'triangle', gainScale: 1.0 },
  ],
  bell: [
    { freqHz: 659.25, offsetSec: 0, durationSec: 0.34, wave: 'sine', gainScale: 1.0 },
    { freqHz: 1318.51, offsetSec: 0, durationSec: 0.2, wave: 'sine', gainScale: 0.45 },
    { freqHz: 523.25, offsetSec: 0.22, durationSec: 0.38, wave: 'sine', gainScale: 0.95 },
  ],
  urgent: [
    { freqHz: 880, offsetSec: 0, durationSec: 0.09, wave: 'triangle', gainScale: 1.0 },
    { freqHz: 1108.73, offsetSec: 0.11, durationSec: 0.09, wave: 'triangle', gainScale: 1.0 },
    { freqHz: 880, offsetSec: 0.22, durationSec: 0.09, wave: 'triangle', gainScale: 1.0 },
    { freqHz: 1108.73, offsetSec: 0.33, durationSec: 0.14, wave: 'triangle', gainScale: 1.0 },
  ],
  pulse: [
    { freqHz: 523.25, offsetSec: 0, durationSec: 0.11, wave: 'sine', gainScale: 0.85 },
    { freqHz: 523.25, offsetSec: 0.14, durationSec: 0.11, wave: 'sine', gainScale: 0.95 },
    { freqHz: 659.25, offsetSec: 0.28, durationSec: 0.18, wave: 'sine', gainScale: 1.0 },
  ],
};

export interface WakeLockSentinelLike {
  readonly released: boolean;
  release(): Promise<void>;
  addEventListener(type: 'release', listener: () => void): void;
  removeEventListener(type: 'release', listener: () => void): void;
}

export interface WakeLockApiLike {
  request(type: 'screen'): Promise<WakeLockSentinelLike>;
}

export interface WakeLockManagerOptions {
  document?: Document | null;
  wakeLock?: WakeLockApiLike | null;
  onChange?: (active: boolean) => void;
}

export class WakeLockManager {
  private readonly doc: Document | null;
  private readonly wakeLockApi: WakeLockApiLike | null;
  private readonly onChange?: (active: boolean) => void;

  private sentinel: WakeLockSentinelLike | null = null;
  private desired = false;
  private disposed = false;
  private generation = 0;
  private inFlight: Promise<boolean> | null = null;
  private visibilityBound = false;

  private readonly handleVisibilityChange = (): void => {
    if (this.disposed || !this.desired) return;
    if (this.doc && this.doc.visibilityState === 'visible' && !this.isActive()) {
      void this.acquire();
    }
  };

  private readonly handleSentinelRelease = (): void => {
    if (!this.sentinel) return;
    const prev = this.sentinel;
    this.sentinel = null;
    try {
      prev.removeEventListener('release', this.handleSentinelRelease);
    } catch {
      // Ignore detach failures on released sentinels
    }
    this.emitChange(false);
  };

  constructor(options: WakeLockManagerOptions = {}) {
    this.doc =
      options.document !== undefined
        ? options.document
        : typeof document !== 'undefined'
          ? document
          : null;
    if (options.wakeLock !== undefined) {
      this.wakeLockApi = options.wakeLock;
    } else if (typeof navigator !== 'undefined' && 'wakeLock' in navigator) {
      const navWithWakeLock = navigator as Navigator & { wakeLock?: WakeLockApiLike };
      this.wakeLockApi = navWithWakeLock.wakeLock ?? null;
    } else {
      this.wakeLockApi = null;
    }
    this.onChange = options.onChange;
  }

  isSupported(): boolean {
    return this.wakeLockApi !== null && typeof this.wakeLockApi.request === 'function';
  }

  isActive(): boolean {
    return this.sentinel !== null && !this.sentinel.released;
  }

  isDesired(): boolean {
    return this.desired;
  }

  async setDesired(active: boolean): Promise<boolean> {
    if (this.disposed) return false;
    this.desired = active;

    if (!active) {
      this.generation += 1;
      this.inFlight = null;
      this.unbindVisibility();
      await this.releaseCurrent();
      return false;
    }

    this.bindVisibility();
    if (this.isActive()) {
      return true;
    }
    if (this.doc && this.doc.visibilityState === 'hidden') {
      return false;
    }
    return this.acquire();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.desired = false;
    this.generation += 1;
    this.inFlight = null;
    this.unbindVisibility();
    void this.releaseCurrent();
  }

  private async acquire(): Promise<boolean> {
    if (this.disposed || !this.desired || !this.isSupported()) {
      return false;
    }
    if (this.isActive()) {
      return true;
    }
    if (this.inFlight) {
      return this.inFlight;
    }

    const expectedGen = this.generation;
    this.inFlight = (async () => {
      try {
        const sentinel = await this.wakeLockApi!.request('screen');
        if (this.disposed || !this.desired || this.generation !== expectedGen) {
          await sentinel.release().catch(() => undefined);
          return false;
        }
        if (this.sentinel) {
          await this.releaseCurrent();
        }
        this.sentinel = sentinel;
        sentinel.addEventListener('release', this.handleSentinelRelease);
        this.emitChange(true);
        return true;
      } catch {
        return false;
      } finally {
        if (this.generation === expectedGen) {
          this.inFlight = null;
        }
      }
    })();

    return this.inFlight;
  }

  private async releaseCurrent(): Promise<void> {
    const current = this.sentinel;
    if (!current) return;
    this.sentinel = null;
    try {
      current.removeEventListener('release', this.handleSentinelRelease);
    } catch {
      // Ignore detach failures
    }
    try {
      await current.release();
    } catch {
      // Ignore release errors when browser already dropped the lock
    }
    this.emitChange(false);
  }

  private bindVisibility(): void {
    if (this.visibilityBound || !this.doc) return;
    this.doc.addEventListener('visibilitychange', this.handleVisibilityChange);
    this.visibilityBound = true;
  }

  private unbindVisibility(): void {
    if (!this.visibilityBound || !this.doc) return;
    this.doc.removeEventListener('visibilitychange', this.handleVisibilityChange);
    this.visibilityBound = false;
  }

  private emitChange(active: boolean): void {
    try {
      this.onChange?.(active);
    } catch {
      // Isolate listener errors
    }
  }
}

export const LISTENING_NOTIFICATION_TAG = 'hoot-listening';
export const ALERT_LATEST_NOTIFICATION_TAG = 'hoot-latest';

export interface NotificationActionOption {
  action: string;
  title: string;
}

export type ExtendedNotificationOptions = NotificationOptions & {
  renotify?: boolean;
  vibrate?: number[];
  timestamp?: number;
  actions?: NotificationActionOption[];
  data?: Record<string, unknown>;
};

export interface AlertEnvironment {
  document?: Document | null;
  vibrate?: ((pattern: number | number[]) => boolean) | null;
  NotificationCtor?: typeof Notification | null;
  showServiceWorkerNotification?: ((
    title: string,
    options: ExtendedNotificationOptions,
  ) => Promise<void>) | null;
  closeServiceWorkerNotifications?: ((tag: string, alertId?: string) => Promise<void>) | null;
  focusWindow?: (() => void) | null;
  createAudioContext?: (() => AudioContext) | null;
  prefersReducedMotion?: (() => boolean) | null;
  wakeLock?: WakeLockApiLike | null;
}

export interface AlertDispatcherOptions {
  onSelfMute?: (durationMs: number) => void;
  onWakeLockChange?: (active: boolean) => void;
  titleFlashIntervalMs?: number;
  titleFlashDurationMs?: number;
  env?: AlertEnvironment;
}

export type DispatchOptions = Partial<AlertDeliveryConfig> & {
  /** Legacy compatibility option mapped to chimeEnabled when chimeEnabled is omitted */
  outputMode?: OutputMode;
  /** Optional explicit accent color hex for tab favicon flash */
  accentHex?: string;
};

export interface DispatchResult {
  notificationSent: boolean;
  vibrated: boolean;
  chimePlayed: boolean;
  titleFlashed: boolean;
}

function clampChimeVolume(volume: number | undefined): number {
  if (typeof volume !== 'number' || !Number.isFinite(volume)) {
    return DEFAULT_ALERT_DELIVERY.chimeVolume;
  }
  return Math.max(0.1, Math.min(1.0, volume));
}

function normalizeDispatchConfig(options?: DispatchOptions): AlertDeliveryConfig {
  const base: AlertDeliveryConfig = { ...DEFAULT_ALERT_DELIVERY };
  if (!options) return base;

  const chimeEnabled =
    typeof options.chimeEnabled === 'boolean'
      ? options.chimeEnabled
      : options.outputMode !== undefined
        ? options.outputMode === 'chime'
        : base.chimeEnabled;

  return {
    screenCard: options.screenCard ?? base.screenCard,
    visualFlash: options.visualFlash ?? base.visualFlash,
    chimeEnabled,
    chimeStyle: options.chimeStyle ?? base.chimeStyle,
    chimeVolume: clampChimeVolume(options.chimeVolume),
    vibrateEnabled: options.vibrateEnabled ?? base.vibrateEnabled,
    vibratePattern: options.vibratePattern ?? base.vibratePattern,
    osNotification: options.osNotification ?? base.osNotification,
    osNotificationSound: options.osNotificationSound ?? base.osNotificationSound,
    osNotificationStack: options.osNotificationStack ?? base.osNotificationStack,
    tabFlash: options.tabFlash ?? base.tabFlash,
    autoDismissSec: options.autoDismissSec ?? base.autoDismissSec,
    cooldownSec: options.cooldownSec ?? base.cooldownSec,
  };
}

export function buildAlertFaviconDataUrl(accentHex: string): string {
  const safeHex = /^#[0-9a-fA-F]{6}$/.test(accentHex) ? accentHex : '#B45309';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="${safeHex}"/><circle cx="32" cy="32" r="14" fill="#F7F6F2"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

function resolveDefaultAudioContextFactory(): (() => AudioContext) | null {
  if (typeof globalThis === 'undefined') return null;
  const g = globalThis as typeof globalThis & { webkitAudioContext?: typeof AudioContext };
  const Ctor = g.AudioContext ?? g.webkitAudioContext;
  if (!Ctor) return null;
  return () => new Ctor();
}

async function resolveActiveSwRegistration(
  timeoutMs = 1500,
): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  try {
    const existing = await navigator.serviceWorker.getRegistration();
    if (existing?.active) return existing;
  } catch {
    // Fall through to navigator.serviceWorker.ready
  }
  if (!navigator.serviceWorker.ready) return null;
  let timerId: ReturnType<typeof setTimeout> | null = null;
  try {
    const reg = await Promise.race<ServiceWorkerRegistration | null>([
      navigator.serviceWorker.ready.catch(() => null),
      new Promise<null>((resolve) => {
        timerId = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
    return reg?.active ? reg : null;
  } finally {
    if (timerId !== null) clearTimeout(timerId);
  }
}

function resolveDefaultSwNotifier(): ((
  title: string,
  options: ExtendedNotificationOptions,
) => Promise<void>) | null {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  return async (title: string, options: ExtendedNotificationOptions) => {
    const registration = await resolveActiveSwRegistration();
    if (!registration?.active || typeof registration.showNotification !== 'function') {
      throw new Error('No active service worker registration.');
    }
    await registration.showNotification(title, options);
  };
}

function resolveDefaultSwCloser(): ((tag: string, alertId?: string) => Promise<void>) | null {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  return async (tag: string, alertId?: string) => {
    const registration =
      (await navigator.serviceWorker.getRegistration().catch(() => undefined)) ??
      (await resolveActiveSwRegistration(400));
    if (!registration || typeof registration.getNotifications !== 'function') {
      return;
    }
    const existing = tag
      ? await registration.getNotifications({ tag })
      : await registration.getNotifications();
    for (const notif of existing) {
      if (!tag && notif.tag && !notif.tag.startsWith('hoot-')) continue;
      if (alertId) {
        const data = notif.data as { alertId?: unknown } | null | undefined;
        const notifAlertId = typeof data?.alertId === 'string' ? data.alertId : null;
        if (notifAlertId && notifAlertId !== alertId) continue;
      }
      try {
        notif.close();
      } catch {
        // Ignore close errors
      }
    }
  };
}

function formatAlertClock(timestampMs: number): string {
  try {
    return new Intl.DateTimeFormat(undefined, {
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date(timestampMs));
  } catch {
    const d = new Date(timestampMs);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }
}

export class AlertDispatcher {
  private readonly doc: Document | null;
  private readonly vibrateFn: ((pattern: number | number[]) => boolean) | null;
  private readonly notificationCtor: typeof Notification | null;
  private readonly swNotifier: ((
    title: string,
    options: ExtendedNotificationOptions,
  ) => Promise<void>) | null;
  private readonly swCloser: ((tag: string, alertId?: string) => Promise<void>) | null;
  private readonly focusWindow: (() => void) | null;
  private readonly createAudioContext: (() => AudioContext) | null;
  private readonly prefersReducedMotion: () => boolean;
  private readonly onSelfMute?: (durationMs: number) => void;
  private readonly titleFlashIntervalMs: number;
  private readonly titleFlashDurationMs: number;
  private readonly wakeLockManager: WakeLockManager;

  private audioCtx: AudioContext | null = null;
  private readonly activeWindowNotifications = new Map<string, Notification>();
  private readonly alertNotificationTags = new Map<string, string>();
  private latestSharedTagAlertId: string | null = null;
  private vibrationActive = false;
  private flashIntervalId: ReturnType<typeof setInterval> | null = null;
  private flashTimeoutId: ReturnType<typeof setTimeout> | null = null;
  private savedOriginalTitle: string | null = null;
  private savedOriginalFaviconHref: string | null = null;
  private savedIconElement: HTMLLinkElement | null = null;
  private disposed = false;

  constructor(options: AlertDispatcherOptions = {}) {
    const env = options.env ?? {};
    this.doc =
      env.document !== undefined ? env.document : typeof document !== 'undefined' ? document : null;
    this.vibrateFn =
      env.vibrate !== undefined
        ? env.vibrate
        : typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function'
          ? (pattern) => {
              const nav = navigator as Navigator & {
                userActivation?: { readonly hasBeenActive: boolean };
              };
              if (nav.userActivation && !nav.userActivation.hasBeenActive) {
                return false;
              }
              return navigator.vibrate(pattern);
            }
          : null;
    this.notificationCtor =
      env.NotificationCtor !== undefined
        ? env.NotificationCtor
        : typeof Notification !== 'undefined'
          ? Notification
          : null;
    this.swNotifier =
      env.showServiceWorkerNotification !== undefined
        ? env.showServiceWorkerNotification
        : resolveDefaultSwNotifier();
    this.swCloser =
      env.closeServiceWorkerNotifications !== undefined
        ? env.closeServiceWorkerNotifications
        : resolveDefaultSwCloser();
    this.focusWindow =
      env.focusWindow !== undefined
        ? env.focusWindow
        : typeof window !== 'undefined' && typeof window.focus === 'function'
          ? () => window.focus()
          : null;
    this.createAudioContext =
      env.createAudioContext !== undefined
        ? env.createAudioContext
        : resolveDefaultAudioContextFactory();
    this.prefersReducedMotion =
      env.prefersReducedMotion ??
      (() => {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
          return false;
        }
        try {
          return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        } catch {
          return false;
        }
      });

    this.onSelfMute = options.onSelfMute;
    this.titleFlashIntervalMs = Math.max(500, options.titleFlashIntervalMs ?? 1200);
    this.titleFlashDurationMs = Math.max(1000, options.titleFlashDurationMs ?? 6000);
    this.wakeLockManager = new WakeLockManager({
      document: this.doc,
      wakeLock: env.wakeLock,
      onChange: options.onWakeLockChange,
    });
  }

  getNotificationPermission(): NotificationPermission | 'unsupported' {
    if (!this.notificationCtor) return 'unsupported';
    try {
      return this.notificationCtor.permission;
    } catch {
      return 'unsupported';
    }
  }

  async requestNotificationPermission(): Promise<NotificationPermission | 'unsupported'> {
    if (!this.notificationCtor || typeof this.notificationCtor.requestPermission !== 'function') {
      return 'unsupported';
    }
    try {
      return await this.notificationCtor.requestPermission();
    } catch {
      return this.getNotificationPermission();
    }
  }

  isWakeLockSupported(): boolean {
    return this.wakeLockManager.isSupported();
  }

  isWakeLockActive(): boolean {
    return this.wakeLockManager.isActive();
  }

  setWakeLockDesired(active: boolean): Promise<boolean> {
    return this.wakeLockManager.setDesired(active);
  }

  /** Plays a synthesized chime preview and engages self-mute so HuliHoot ignores its own audio. */
  async previewChime(style: ChimeStyle = 'gentle', volume = 0.7): Promise<boolean> {
    if (this.disposed) return false;
    return this.playChime(style, clampChimeVolume(volume));
  }

  async dispatch(event: AlertEvent, options?: DispatchOptions): Promise<DispatchResult> {
    if (this.disposed) {
      return {
        notificationSent: false,
        vibrated: false,
        chimePlayed: false,
        titleFlashed: false,
      };
    }

    const delivery = normalizeDispatchConfig(options);
    const vibrated = delivery.vibrateEnabled
      ? this.triggerVibration(delivery.vibratePattern)
      : false;
    const titleFlashed = delivery.tabFlash
      ? this.startTitleAndFaviconFlash(event, options?.accentHex)
      : false;

    const [notificationSent, chimePlayed] = await Promise.all([
      delivery.osNotification ? this.sendDesktopNotification(event, delivery) : Promise.resolve(false),
      delivery.chimeEnabled
        ? this.playChime(delivery.chimeStyle, delivery.chimeVolume)
        : Promise.resolve(false),
    ]);

    return {
      notificationSent,
      vibrated,
      chimePlayed,
      titleFlashed,
    };
  }

  dismiss(): void {
    this.stopTitleAndFaviconFlash();
    if (this.vibrationActive && this.vibrateFn) {
      this.vibrationActive = false;
      try {
        this.vibrateFn(0);
      } catch {
        // Ignore vibrate stop errors
      }
    }
  }

  /**
   * Automatically closes the OS / Service Worker notification belonging to a
   * dismissed alert (whether dismissed locally, via notification action, or from a paired device).
   */
  async dismissAlertNotification(alertId: string): Promise<void> {
    this.closeWindowNotification(alertId);

    const trackedTag = this.alertNotificationTags.get(alertId);
    this.alertNotificationTags.delete(alertId);

    const closeRequests: Array<{ tag: string; alertId?: string }> = [];
    if (trackedTag === ALERT_LATEST_NOTIFICATION_TAG) {
      if (this.latestSharedTagAlertId === alertId) {
        this.latestSharedTagAlertId = null;
        closeRequests.push({ tag: ALERT_LATEST_NOTIFICATION_TAG, alertId });
      }
    } else if (trackedTag) {
      closeRequests.push({ tag: trackedTag, alertId });
    } else {
      closeRequests.push({ tag: `hoot-${alertId}`, alertId });
      if (this.latestSharedTagAlertId === alertId) {
        this.latestSharedTagAlertId = null;
        closeRequests.push({ tag: ALERT_LATEST_NOTIFICATION_TAG, alertId });
      } else if (this.latestSharedTagAlertId === null && this.swCloser && this.swCloser.length >= 2) {
        closeRequests.push({ tag: ALERT_LATEST_NOTIFICATION_TAG, alertId });
      }
    }

    if (!this.swCloser) return;
    for (const req of closeRequests) {
      try {
        if (req.alertId && req.tag === ALERT_LATEST_NOTIFICATION_TAG && this.swCloser.length >= 2) {
          await this.swCloser(req.tag, req.alertId);
        } else {
          await this.swCloser(req.tag);
        }
      } catch {
        // Ignore close failures
      }
    }
  }

  /**
   * Closes all active HuliHoot alert OS / Service Worker notifications.
   */
  async dismissAllAlertNotifications(): Promise<void> {
    this.closeAllWindowNotifications();
    const tagsToClose = new Set<string>(this.alertNotificationTags.values());
    tagsToClose.add(ALERT_LATEST_NOTIFICATION_TAG);
    this.alertNotificationTags.clear();
    this.latestSharedTagAlertId = null;

    if (!this.swCloser) return;
    try {
      await this.swCloser('');
    } catch {
      // Ignore wildcard close failures
    }
    for (const tag of tagsToClose) {
      try {
        await this.swCloser(tag);
      } catch {
        // Ignore close failures
      }
    }
  }

  private closeWindowNotification(alertId: string): void {
    const notif = this.activeWindowNotifications.get(alertId);
    if (!notif) return;
    this.activeWindowNotifications.delete(alertId);
    try {
      notif.onclick = null;
      notif.onclose = null;
      notif.close();
    } catch {
      // Ignore notification close failures
    }
  }

  private closeAllWindowNotifications(): void {
    for (const [id] of Array.from(this.activeWindowNotifications.entries())) {
      this.closeWindowNotification(id);
    }
  }

  /**
   * Shows a silent, sticky Service Worker notification while HuliHoot is actively
   * listening so mobile users remember the mic is on and can stop it from the shade.
   */
  async showListeningNotification(): Promise<boolean> {
    if (this.disposed || this.getNotificationPermission() !== 'granted' || !this.swNotifier) {
      return false;
    }
    const baseOptions: ExtendedNotificationOptions = {
      body: 'Watching the room — tap to return',
      icon: '/icons/icon-192.png',
      badge: '/icons/badge-96.png',
      tag: LISTENING_NOTIFICATION_TAG,
      silent: true,
      requireInteraction: true,
      renotify: false,
    };
    try {
      await this.swNotifier('HuliHoot is listening', {
        ...baseOptions,
        actions: [{ action: 'stop-listening', title: 'Stop listening' }],
      });
      return true;
    } catch {
      // Retry without actions if a browser rejects notification actions
      try {
        await this.swNotifier('HuliHoot is listening', baseOptions);
        return true;
      } catch {
        return false;
      }
    }
  }

  async clearListeningNotification(): Promise<void> {
    if (!this.swCloser) return;
    try {
      await this.swCloser(LISTENING_NOTIFICATION_TAG);
    } catch {
      // Ignore close failures
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.dismiss();
    this.closeAllWindowNotifications();
    void this.clearListeningNotification();
    this.wakeLockManager.dispose();

    if (this.audioCtx) {
      const ctx = this.audioCtx;
      this.audioCtx = null;
      if (ctx.state !== 'closed') {
        void ctx.close().catch(() => undefined);
      }
    }
  }

  private triggerVibration(patternName: VibratePattern): boolean {
    if (!this.vibrateFn) return false;
    const pattern = VIBRATE_PATTERNS[patternName] ?? VIBRATE_PATTERNS.double;
    try {
      const ok = Boolean(this.vibrateFn([...pattern]));
      if (ok) {
        this.vibrationActive = true;
      }
      return ok;
    } catch {
      return false;
    }
  }

  /**
   * Sends a single system OS notification immediately (used for "Test system notification").
   */
  async sendSystemNotification(
    event: AlertEvent,
    options?: DispatchOptions,
  ): Promise<boolean> {
    if (this.disposed) return false;
    const delivery = normalizeDispatchConfig(options);
    return this.sendDesktopNotification(event, { ...delivery, osNotification: true });
  }

  private async sendDesktopNotification(
    event: AlertEvent,
    delivery: AlertDeliveryConfig,
  ): Promise<boolean> {
    if (this.getNotificationPermission() !== 'granted') {
      return false;
    }

    const isEmergency = isEmergencyTrigger(event.triggerId);
    const title = isEmergency ? `Urgent: ${event.label}` : event.label;
    const timeText = formatAlertClock(event.timestampMs);
    const testSuffix = event.simulated ? ' (test)' : '';
    const body =
      event.remote && event.sourceDeviceName
        ? `From ${event.sourceDeviceName} · Heard at ${timeText}${testSuffix}`
        : `HuliHoot · Heard at ${timeText}${testSuffix}`;
    const tag = delivery.osNotificationStack
      ? `hoot-${event.id}`
      : ALERT_LATEST_NOTIFICATION_TAG;

    const baseNotifOptions: ExtendedNotificationOptions = {
      body,
      icon: '/icons/icon-192.png',
      badge: '/icons/badge-96.png',
      tag,
      silent: !delivery.osNotificationSound,
      requireInteraction: true,
      timestamp: event.timestampMs,
      data: {
        alertId: event.id,
        triggerId: event.triggerId,
        url: '/',
      },
      ...(delivery.osNotificationStack ? {} : { renotify: true }),
    };
    // Chrome throws a TypeError when `silent: true` is combined with `vibrate`.
    if (delivery.vibrateEnabled && delivery.osNotificationSound) {
      const pattern = VIBRATE_PATTERNS[delivery.vibratePattern] ?? VIBRATE_PATTERNS.double;
      baseNotifOptions.vibrate = [...pattern];
    }

    const swNotifOptions: ExtendedNotificationOptions = {
      ...baseNotifOptions,
      actions: [
        { action: 'got-it', title: 'Got it' },
        { action: 'snooze-15', title: 'Snooze 15m' },
      ],
    };

    const trackTag = () => {
      this.alertNotificationTags.set(event.id, tag);
      if (tag === ALERT_LATEST_NOTIFICATION_TAG) {
        this.latestSharedTagAlertId = event.id;
      }
    };

    // Prefer Service Worker registration.showNotification FIRST when active
    // (required for Android WebAPK HuliHoot owl badge, heads-up popups, and action buttons).
    if (this.swNotifier) {
      try {
        await this.swNotifier(title, swNotifOptions);
        trackTag();
        return true;
      } catch {
        // Retry without actions if a browser/platform rejects notification actions
        try {
          await this.swNotifier(title, baseNotifOptions);
          trackTag();
          return true;
        } catch {
          // Fall back to window Notification constructor below
        }
      }
    }

    if (!this.notificationCtor) {
      return false;
    }

    try {
      if (!delivery.osNotificationStack) {
        this.closeAllWindowNotifications();
      } else {
        this.closeWindowNotification(event.id);
      }
      let notification: Notification;
      try {
        notification = new this.notificationCtor(title, baseNotifOptions);
      } catch {
        notification = new this.notificationCtor(title, {
          body,
          icon: '/icons/icon-192.png',
          tag,
          silent: !delivery.osNotificationSound,
          requireInteraction: true,
        });
      }
      notification.onclick = () => {
        try {
          this.focusWindow?.();
        } catch {
          // Ignore focus failures
        }
        this.closeWindowNotification(event.id);
      };
      notification.onclose = () => {
        if (this.activeWindowNotifications.get(event.id) === notification) {
          this.activeWindowNotifications.delete(event.id);
        }
      };
      this.activeWindowNotifications.set(event.id, notification);
      trackTag();
      return true;
    } catch {
      return false;
    }
  }

  private startTitleAndFaviconFlash(event: AlertEvent, explicitAccentHex?: string): boolean {
    if (!this.doc) return false;

    this.clearFlashTimers();

    if (this.savedOriginalTitle === null) {
      this.savedOriginalTitle = this.doc.title;
    }
    if (this.savedIconElement === null) {
      const iconEl = this.doc.querySelector<HTMLLinkElement>('link[rel~="icon"]');
      if (iconEl) {
        this.savedIconElement = iconEl;
        this.savedOriginalFaviconHref = iconEl.href;
      }
    }

    const alertTitle = `[HULIHOOT] ${event.label}`;
    const accentHex = explicitAccentHex ?? getTriggerMeta(event.triggerId).accentHex ?? '#B45309';
    const alertFavicon = buildAlertFaviconDataUrl(accentHex);

    const applyAlertState = () => {
      if (!this.doc) return;
      this.doc.title = alertTitle;
      if (this.savedIconElement) {
        this.savedIconElement.href = alertFavicon;
      }
    };

    const applyOriginalState = () => {
      if (!this.doc) return;
      if (this.savedOriginalTitle !== null) {
        this.doc.title = this.savedOriginalTitle;
      }
      if (this.savedIconElement && this.savedOriginalFaviconHref !== null) {
        this.savedIconElement.href = this.savedOriginalFaviconHref;
      }
    };

    applyAlertState();

    if (!this.prefersReducedMotion()) {
      let showingAlert = true;
      this.flashIntervalId = setInterval(() => {
        if (this.disposed) {
          this.stopTitleAndFaviconFlash();
          return;
        }
        showingAlert = !showingAlert;
        if (showingAlert) {
          applyAlertState();
        } else {
          applyOriginalState();
        }
      }, this.titleFlashIntervalMs);
    }

    this.flashTimeoutId = setTimeout(() => {
      this.stopTitleAndFaviconFlash();
    }, this.titleFlashDurationMs);

    return true;
  }

  private clearFlashTimers(): void {
    if (this.flashIntervalId !== null) {
      clearInterval(this.flashIntervalId);
      this.flashIntervalId = null;
    }
    if (this.flashTimeoutId !== null) {
      clearTimeout(this.flashTimeoutId);
      this.flashTimeoutId = null;
    }
  }

  private stopTitleAndFaviconFlash(): void {
    this.clearFlashTimers();
    if (this.doc && this.savedOriginalTitle !== null) {
      this.doc.title = this.savedOriginalTitle;
    }
    if (this.savedIconElement && this.savedOriginalFaviconHref !== null) {
      this.savedIconElement.href = this.savedOriginalFaviconHref;
    }
    this.savedOriginalTitle = null;
    this.savedOriginalFaviconHref = null;
    this.savedIconElement = null;
  }

  private async playChime(style: ChimeStyle, volume: number): Promise<boolean> {
    if (!this.createAudioContext || this.disposed) return false;

    try {
      this.onSelfMute?.(SELF_MUTE_DURATION_MS);
    } catch {
      // Never abort playback because of a callback exception
    }

    try {
      if (!this.audioCtx || this.audioCtx.state === 'closed') {
        this.audioCtx = this.createAudioContext();
      }
      const ctx = this.audioCtx;
      if (ctx.state === 'suspended') {
        const resumed = await this.resumeWithTimeout(ctx, 400);
        if (!resumed || this.disposed) return false;
        this.onSelfMute?.(SELF_MUTE_DURATION_MS);
      }

      const notes = CHIME_STYLE_SEQUENCES[style] ?? CHIME_STYLE_SEQUENCES.gentle;
      const baseTime = ctx.currentTime + 0.01;
      const basePeakGain = 0.16 * clampChimeVolume(volume);

      for (const note of notes) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = note.wave ?? 'sine';
        osc.frequency.setValueAtTime(note.freqHz, baseTime + note.offsetSec);

        const startAt = baseTime + note.offsetSec;
        const peakAt = startAt + Math.min(0.018, note.durationSec * 0.25);
        const endAt = startAt + note.durationSec;
        const peakGain = Math.max(0.002, basePeakGain * (note.gainScale ?? 1));

        gain.gain.setValueAtTime(0.0008, startAt);
        gain.gain.linearRampToValueAtTime(peakGain, peakAt);
        gain.gain.exponentialRampToValueAtTime(0.0008, endAt);

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.onended = () => {
          try {
            osc.disconnect();
            gain.disconnect();
          } catch {
            // Ignore audio node disconnect errors
          }
        };

        osc.start(startAt);
        osc.stop(endAt + 0.01);
      }

      return true;
    } catch {
      return false;
    }
  }

  private resumeWithTimeout(ctx: AudioContext, timeoutMs: number): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const timerId = setTimeout(() => {
        if (settled) return;
        settled = true;
        resolve(false);
      }, timeoutMs);

      ctx
        .resume()
        .then(() => {
          if (settled) return;
          settled = true;
          clearTimeout(timerId);
          resolve(ctx.state === 'running');
        })
        .catch(() => {
          if (settled) return;
          settled = true;
          clearTimeout(timerId);
          resolve(false);
        });
    });
  }
}
