import { useId, useState } from 'react';
import type { AlertDeliveryConfig, VisualFlashMode } from '../../contracts';
import { AUTO_DISMISS_OPTIONS, CHIME_STYLES, VIBRATE_PATTERNS } from '../copy';
import { HootIcon } from '../icons/HootIcon';

interface AlertDeliveryControlsProps {
  value: AlertDeliveryConfig;
  onChange: (patch: Partial<AlertDeliveryConfig>) => void;
  onTest?: () => void;
  hasOverride?: boolean;
  onResetOverride?: () => void;
  notificationPermission?: NotificationPermission | 'unsupported';
  onRequestNotificationPermission?: () => Promise<NotificationPermission | 'unsupported'>;
  onTestSystemNotification?: () => Promise<boolean>;
}

const FLASH_MODES: readonly { value: VisualFlashMode; label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'edge_glow', label: 'Edge glow' },
  { value: 'full_flash', label: 'Full flash' },
];

export function AlertDeliveryControls({
  value,
  onChange,
  onTest,
  hasOverride,
  onResetOverride,
  notificationPermission,
  onRequestNotificationPermission,
  onTestSystemNotification,
}: AlertDeliveryControlsProps) {
  const baseId = useId();
  const [notifTestState, setNotifTestState] = useState<'idle' | 'sent' | 'blocked'>('idle');
  const screenId = `${baseId}-screen`;
  const chimeId = `${baseId}-chime`;
  const volumeId = `${baseId}-volume`;
  const vibrateId = `${baseId}-vibrate`;
  const osNotifId = `${baseId}-os`;
  const osSoundId = `${baseId}-os-sound`;
  const osStackId = `${baseId}-os-stack`;
  const tabFlashId = `${baseId}-tab`;
  const cooldownId = `${baseId}-cooldown`;

  return (
    <div className="flex flex-col gap-4">
      {hasOverride && onResetOverride ? (
        <div className="hoot-callout flex flex-wrap items-center justify-between gap-2">
          <span className="hoot-small font-semibold">Custom alert style active</span>
          <button type="button" className="hoot-btn hoot-btn-compact" onClick={onResetOverride}>
            Use default style
          </button>
        </div>
      ) : null}

      {/* On-screen card + auto-dismiss */}
      <div className="flex flex-col gap-2">
        <div className="hoot-row px-0" style={{ minHeight: 48 }}>
          <HootIcon name="layers" size={19} style={{ color: 'var(--hoot-accent)' }} />
          <div className="hoot-row-text">
            <label htmlFor={screenId} className="hoot-row-title block cursor-pointer">
              On-screen alert stack
            </label>
            <div className="hoot-row-detail">Show alert cards at the top of the screen</div>
          </div>
          <label className="hoot-switch-hit" htmlFor={screenId}>
            <input
              id={screenId}
              type="checkbox"
              role="switch"
              className="hoot-switch"
              checked={value.screenCard}
              onChange={(event) => onChange({ screenCard: event.target.checked })}
            />
          </label>
        </div>

        {value.screenCard ? (
          <div className="flex flex-col gap-1">
            <span className="hoot-small font-semibold">Auto-dismiss</span>
            <div className="hoot-segmented" role="group" aria-label="Auto-dismiss timing">
              {AUTO_DISMISS_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className="hoot-segmented-btn"
                  aria-pressed={value.autoDismissSec === opt.value}
                  onClick={() => onChange({ autoDismissSec: opt.value })}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        ) : null}
      </div>

      {/* Visual flash */}
      <div className="flex flex-col gap-1">
        <span className="hoot-small flex items-center gap-2 font-semibold">
          <HootIcon name="flash" size={17} style={{ color: 'var(--hoot-accent)' }} />
          Visual screen flash
        </span>
        <div className="hoot-segmented" role="group" aria-label="Visual flash style">
          {FLASH_MODES.map((opt) => (
            <button
              key={opt.value}
              type="button"
              className="hoot-segmented-btn"
              aria-pressed={value.visualFlash === opt.value}
              onClick={() => onChange({ visualFlash: opt.value })}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Chime */}
      <div className="flex flex-col gap-2">
        <div className="hoot-row px-0" style={{ minHeight: 48 }}>
          <HootIcon name="volume" size={19} style={{ color: 'var(--hoot-accent)' }} />
          <div className="hoot-row-text">
            <label htmlFor={chimeId} className="hoot-row-title block cursor-pointer">
              Play a chime in your headphones
            </label>
            <div className="hoot-row-detail">Soft alert tone through your speaker or headset</div>
          </div>
          <label className="hoot-switch-hit" htmlFor={chimeId}>
            <input
              id={chimeId}
              type="checkbox"
              role="switch"
              className="hoot-switch"
              checked={value.chimeEnabled}
              onChange={(event) => onChange({ chimeEnabled: event.target.checked })}
            />
          </label>
        </div>

        {value.chimeEnabled ? (
          <div className="flex flex-col gap-2 ps-2">
            <div className="hoot-segmented" role="group" aria-label="Chime style">
              {CHIME_STYLES.map((style) => (
                <button
                  key={style.id}
                  type="button"
                  className="hoot-segmented-btn"
                  aria-pressed={value.chimeStyle === style.id}
                  onClick={() => onChange({ chimeStyle: style.id })}
                >
                  {style.label}
                </button>
              ))}
            </div>
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between hoot-small">
                <label htmlFor={volumeId} className="font-semibold">
                  Chime volume
                </label>
                <span className="hoot-muted tabular-nums">{Math.round(value.chimeVolume * 100)}%</span>
              </div>
              <input
                id={volumeId}
                type="range"
                className="hoot-range"
                min={0.1}
                max={1}
                step={0.05}
                value={value.chimeVolume}
                onChange={(event) => onChange({ chimeVolume: Number(event.target.value) })}
              />
            </div>
          </div>
        ) : null}
      </div>

      {/* Vibration */}
      <div className="flex flex-col gap-2">
        <div className="hoot-row px-0" style={{ minHeight: 48 }}>
          <HootIcon name="vibrate" size={19} style={{ color: 'var(--hoot-accent)' }} />
          <div className="hoot-row-text">
            <label htmlFor={vibrateId} className="hoot-row-title block cursor-pointer">
              Vibration
            </label>
            <div className="hoot-row-detail">Haptic pattern on supported phones</div>
          </div>
          <label className="hoot-switch-hit" htmlFor={vibrateId}>
            <input
              id={vibrateId}
              type="checkbox"
              role="switch"
              className="hoot-switch"
              checked={value.vibrateEnabled}
              onChange={(event) => onChange({ vibrateEnabled: event.target.checked })}
            />
          </label>
        </div>

        {value.vibrateEnabled ? (
          <div className="hoot-segmented" role="group" aria-label="Vibration pattern">
            {VIBRATE_PATTERNS.map((pat) => (
              <button
                key={pat.id}
                type="button"
                className="hoot-segmented-btn"
                aria-pressed={value.vibratePattern === pat.id}
                onClick={() => onChange({ vibratePattern: pat.id })}
              >
                {pat.label}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      {/* OS Notifications */}
      <div className="flex flex-col gap-2">
        <div className="hoot-row px-0" style={{ minHeight: 48 }}>
          <HootIcon name="bell" size={19} style={{ color: 'var(--hoot-accent)' }} />
          <div className="hoot-row-text">
            <label htmlFor={osNotifId} className="hoot-row-title block cursor-pointer">
              System notifications
            </label>
            <div className="hoot-row-detail">
              Pop-up banners on mobile and desktop, even while HuliHoot is open
            </div>
          </div>
          <label className="hoot-switch-hit" htmlFor={osNotifId}>
            <input
              id={osNotifId}
              type="checkbox"
              role="switch"
              className="hoot-switch"
              checked={value.osNotification}
              onChange={(event) => onChange({ osNotification: event.target.checked })}
            />
          </label>
        </div>

        {value.osNotification ? (
          <div className="flex flex-col gap-2 ps-2">
            <label htmlFor={osStackId} className="flex cursor-pointer items-center justify-between gap-2 hoot-small">
              <span>Stack multiple notifications (instead of replacing)</span>
              <input
                id={osStackId}
                type="checkbox"
                checked={value.osNotificationStack}
                onChange={(event) => onChange({ osNotificationStack: event.target.checked })}
                style={{ accentColor: 'var(--hoot-accent)', width: 18, height: 18 }}
              />
            </label>
            <label htmlFor={osSoundId} className="flex cursor-pointer items-center justify-between gap-2 hoot-small">
              <span>Play system notification sound</span>
              <input
                id={osSoundId}
                type="checkbox"
                checked={value.osNotificationSound}
                onChange={(event) => onChange({ osNotificationSound: event.target.checked })}
                style={{ accentColor: 'var(--hoot-accent)', width: 18, height: 18 }}
              />
            </label>

            {notificationPermission === 'default' && onRequestNotificationPermission ? (
              <div className="hoot-callout hoot-callout-notice flex flex-wrap items-center justify-between gap-2">
                <span className="hoot-small">
                  Allow notification permission so pop-up banners can appear.
                </span>
                <button
                  type="button"
                  className="hoot-btn hoot-btn-primary hoot-btn-compact"
                  onClick={() => {
                    setNotifTestState('idle');
                    void onRequestNotificationPermission();
                  }}
                >
                  Allow notifications
                </button>
              </div>
            ) : null}

            {notificationPermission === 'denied' ? (
              <div className="hoot-callout hoot-callout-danger" role="status">
                <p className="hoot-small m-0">
                  Notifications are blocked in your browser settings. Allow notifications for this site to see pop-up banners.
                </p>
              </div>
            ) : null}

            {notificationPermission === 'unsupported' ? (
              <p className="hoot-muted hoot-xs m-0">
                This browser does not support system pop-up notifications.
              </p>
            ) : null}

            {notificationPermission === 'granted' && onTestSystemNotification ? (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <span className="hoot-muted hoot-xs" aria-live="polite">
                  {notifTestState === 'sent'
                    ? 'Test pop-up sent to your device.'
                    : notifTestState === 'blocked'
                      ? 'Could not show a system pop-up. Check OS focus or Do Not Disturb settings.'
                      : 'Pop-ups stay visible until you tap Got it or Snooze.'}
                </span>
                <button
                  type="button"
                  className="hoot-btn hoot-btn-compact"
                  onClick={() => {
                    void onTestSystemNotification().then((ok) => {
                      setNotifTestState(ok ? 'sent' : 'blocked');
                    });
                  }}
                >
                  <HootIcon name="bell" size={15} style={{ color: 'var(--hoot-accent)' }} />
                  Test system notification
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Tab title flash */}
      <div className="hoot-row px-0" style={{ minHeight: 48 }}>
        <HootIcon name="spark" size={19} style={{ color: 'var(--hoot-accent)' }} />
        <div className="hoot-row-text">
          <label htmlFor={tabFlashId} className="hoot-row-title block cursor-pointer">
            Browser tab flash
          </label>
          <div className="hoot-row-detail">Blink the tab title when a sound happens</div>
        </div>
        <label className="hoot-switch-hit" htmlFor={tabFlashId}>
          <input
            id={tabFlashId}
            type="checkbox"
            role="switch"
            className="hoot-switch"
            checked={value.tabFlash}
            onChange={(event) => onChange({ tabFlash: event.target.checked })}
          />
        </label>
      </div>

      {/* Cooldown */}
      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between hoot-small">
          <label htmlFor={cooldownId} className="font-semibold">
            Repeat cooldown
          </label>
          <span className="hoot-muted tabular-nums">{value.cooldownSec}s</span>
        </div>
        <input
          id={cooldownId}
          type="range"
          className="hoot-range"
          min={1}
          max={30}
          step={1}
          value={value.cooldownSec}
          onChange={(event) => onChange({ cooldownSec: Number(event.target.value) })}
        />
        <div className="hoot-range-ends" aria-hidden="true">
          <span>1s (rapid)</span>
          <span>30s (calm)</span>
        </div>
      </div>

      {onTest ? (
        <button type="button" className="hoot-btn hoot-btn-block" onClick={onTest}>
          <HootIcon name="play" size={18} style={{ color: 'var(--hoot-accent)' }} />
          Preview this alert style
        </button>
      ) : null}
    </div>
  );
}
