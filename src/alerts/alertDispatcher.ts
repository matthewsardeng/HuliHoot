import { SELF_MUTE_DURATION_MS } from '../audio/fusionEngine';
import { TRIGGER_META, type AlertEvent, type TriggerId } from '../audio/types';
import type { OutputMode } from '../contracts/hootContract';

export const ALERT_VIBRATION_PATTERNS: Record<TriggerId, readonly number[]> = {
  knock: [120, 80, 120],
  doorbell: [180, 90, 260],
  alarm: [220, 80, 220, 80, 220],
  attention: [90, 60, 90, 60, 140],
  custom: [140, 70, 200],
};

interface ChimeNote {
  freqHz: number;
  offsetSec: number;
  durationSec: number;
}

const CHIME_SEQUENCES: Record<TriggerId, readonly ChimeNote[]> = {
  knock: [
    { freqHz: 440, offsetSec: 0, durationSec: 0.14 },
    { freqHz: 554.37, offsetSec: 0.15, durationSec: 0.18 },
  ],
  doorbell: [
    { freqHz: 659.25, offsetSec: 0, durationSec: 0.18 },
    { freqHz: 523.25, offsetSec: 0.19, durationSec: 0.24 },
  ],
  alarm: [
    { freqHz: 783.99, offsetSec: 0, durationSec: 0.12 },
    { freqHz: 987.77, offsetSec: 0.13, durationSec: 0.12 },
    { freqHz: 783.99, offsetSec: 0.26, durationSec: 0.16 },
  ],
  attention: [
    { freqHz: 587.33, offsetSec: 0, durationSec: 0.13 },
    { freqHz: 880, offsetSec: 0.14, durationSec: 0.2 },
  ],
  custom: [
    { freqHz: 493.88, offsetSec: 0, durationSec: 0.15 },
    { freqHz: 739.99, offsetSec: 0.16, durationSec: 0.22 },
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
    if (this.doc && this.doc.visibilityState === 'visible' && !this.sentinel) {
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

export interface AlertEnvironment {
  document?: Document | null;
  vibrate?: ((pattern: number | number[]) => boolean) | null;
  NotificationCtor?: typeof Notification | null;
  showServiceWorkerNotification?: ((title: string, options: NotificationOptions) => Promise<void>) | null;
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

export interface DispatchOptions {
  outputMode: OutputMode;
}

export interface DispatchResult {
  notificationSent: boolean;
  vibrated: boolean;
  chimePlayed: boolean;
  titleFlashed: boolean;
}

function buildAlertFaviconDataUrl(accentHex: string): string {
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

function resolveDefaultSwNotifier(): ((title: string, options: NotificationOptions) => Promise<void>) | null {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  return async (title: string, options: NotificationOptions) => {
    const registration = await navigator.serviceWorker.getRegistration();
    if (!registration || typeof registration.showNotification !== 'function') {
      throw new Error('No active service worker registration.');
    }
    await registration.showNotification(title, options);
  };
}

export class AlertDispatcher {
  private readonly doc: Document | null;
  private readonly vibrateFn: ((pattern: number | number[]) => boolean) | null;
  private readonly notificationCtor: typeof Notification | null;
  private readonly swNotifier: ((title: string, options: NotificationOptions) => Promise<void>) | null;
  private readonly focusWindow: (() => void) | null;
  private readonly createAudioContext: (() => AudioContext) | null;
  private readonly prefersReducedMotion: () => boolean;
  private readonly onSelfMute?: (durationMs: number) => void;
  private readonly titleFlashIntervalMs: number;
  private readonly titleFlashDurationMs: number;
  private readonly wakeLockManager: WakeLockManager;

  private audioCtx: AudioContext | null = null;
  private activeNotification: Notification | null = null;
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

  async dispatch(event: AlertEvent, options: DispatchOptions): Promise<DispatchResult> {
    if (this.disposed) {
      return {
        notificationSent: false,
        vibrated: false,
        chimePlayed: false,
        titleFlashed: false,
      };
    }

    const vibrated = this.triggerVibration(event.triggerId);
    const titleFlashed = this.startTitleAndFaviconFlash(event);

    const [notificationSent, chimePlayed] = await Promise.all([
      this.sendDesktopNotification(event),
      options.outputMode === 'chime' ? this.playGentleChime(event.triggerId) : Promise.resolve(false),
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
    if (this.activeNotification) {
      const notif = this.activeNotification;
      this.activeNotification = null;
      try {
        notif.onclick = null;
        notif.close();
      } catch {
        // Ignore notification close failures
      }
    }
    if (this.vibrationActive && this.vibrateFn) {
      this.vibrationActive = false;
      try {
        this.vibrateFn(0);
      } catch {
        // Ignore vibrate stop errors
      }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.dismiss();
    this.wakeLockManager.dispose();

    if (this.audioCtx) {
      const ctx = this.audioCtx;
      this.audioCtx = null;
      if (ctx.state !== 'closed') {
        void ctx.close().catch(() => undefined);
      }
    }
  }

  private triggerVibration(triggerId: TriggerId): boolean {
    if (!this.vibrateFn) return false;
    const pattern = ALERT_VIBRATION_PATTERNS[triggerId] ?? ALERT_VIBRATION_PATTERNS.knock;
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

  private async sendDesktopNotification(event: AlertEvent): Promise<boolean> {
    if (!this.notificationCtor || this.getNotificationPermission() !== 'granted') {
      return false;
    }

    const title = `Hoot — ${event.label}`;
    const body = event.explanation || event.matchedLabel || 'Sound detected nearby.';
    const notifOptions: NotificationOptions = {
      body,
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      tag: 'hoot-alert',
      silent: true,
    };

    try {
      if (this.activeNotification) {
        try {
          this.activeNotification.close();
        } catch {
          // Ignore close error on prior notification
        }
      }
      const notification = new this.notificationCtor(title, notifOptions);
      notification.onclick = () => {
        try {
          this.focusWindow?.();
        } catch {
          // Ignore focus failures
        }
        try {
          notification.close();
        } catch {
          // Ignore close failures
        }
      };
      this.activeNotification = notification;
      return true;
    } catch {
      if (!this.swNotifier) return false;
      try {
        await this.swNotifier(title, notifOptions);
        return true;
      } catch {
        return false;
      }
    }
  }

  private startTitleAndFaviconFlash(event: AlertEvent): boolean {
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

    const alertTitle = `[HOOT] ${event.label}`;
    const accentHex = TRIGGER_META[event.triggerId]?.accentHex ?? '#B45309';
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

  private async playGentleChime(triggerId: TriggerId): Promise<boolean> {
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

      const notes = CHIME_SEQUENCES[triggerId] ?? CHIME_SEQUENCES.knock;
      const baseTime = ctx.currentTime + 0.01;

      for (const note of notes) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(note.freqHz, baseTime + note.offsetSec);

        const startAt = baseTime + note.offsetSec;
        const peakAt = startAt + 0.018;
        const endAt = startAt + note.durationSec;

        gain.gain.setValueAtTime(0.0008, startAt);
        gain.gain.linearRampToValueAtTime(0.11, peakAt);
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
