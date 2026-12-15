import { useId, useState } from 'react';
import {
  BUILT_IN_TRIGGER_IDS,
  SENSITIVITY_MAX,
  SENSITIVITY_MIN,
  SENSITIVITY_STEP,
  getTriggerMeta,
  type EnvironmentPresetId,
  type HootActions,
  type HootSnapshot,
  type TriggerId,
} from '../../contracts';
import {
  ACCENT_OPTIONS,
  HISTORY_LIMIT_OPTIONS,
  PRESET_COPY,
  formatTime,
  getIconForTrigger,
} from '../copy';
import { HootIcon } from '../icons/HootIcon';
import { AlertDeliveryControls } from './AlertDeliveryControls';
import { Sheet } from './Sheet';

export interface TuningSheetProps {
  open: boolean;
  onClose: () => void;
  snapshot: HootSnapshot;
  actions: HootActions;
}

const PRESET_ORDER: EnvironmentPresetId[] = ['quiet', 'fan_ac', 'noisy_cafe'];

const TEST_ALERT_IDS: readonly TriggerId[] = [
  'emergency_siren',
  'doorbell',
  'alarm_beep',
  'clap_snap',
  'phone_ring',
  'buzzer',
  'knock',
];

export function snapToStep(value: number): number {
  const snapped = Math.round(value / SENSITIVITY_STEP) * SENSITIVITY_STEP;
  const clamped = Math.min(SENSITIVITY_MAX, Math.max(SENSITIVITY_MIN, snapped));
  const rounded = Math.round(clamped * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

export function describeSensitivity(offset: number): string {
  const percent = Math.round(Math.abs(offset) * 100);
  if (percent === 0) return 'Default';
  return offset < 0 ? `More sensitive (+${percent}%)` : `Less sensitive (−${percent}%)`;
}

export function TuningSheet({ open, onClose, snapshot, actions }: TuningSheetProps) {
  const preventSleepId = useId();
  const customTestIds = snapshot.customFingerprints.slice(0, 2).map((fp) => `custom:${fp.id}`);
  const testTriggers = [
    ...TEST_ALERT_IDS.filter((id) => BUILT_IN_TRIGGER_IDS.includes(id as never)),
    ...customTestIds,
  ];

  const testAlert = (id: TriggerId) => {
    actions.triggerSimulatedAlert(id);
    onClose();
  };

  return (
    <Sheet open={open} onClose={onClose} title="Options and tuning" description="Adjust how HuliHoot listens and alerts you.">
      <RoomTuningSection snapshot={snapshot} actions={actions} />

      <section className="hoot-sheet-section">
        <fieldset className="hoot-fieldset">
          <legend className="hoot-section-title">Room type</legend>
          {PRESET_ORDER.map((presetId) => (
            <label key={presetId} className="hoot-choice">
              <input
                type="radio"
                name="hoot-room-type"
                value={presetId}
                checked={snapshot.presetId === presetId}
                onChange={() => actions.setPreset(presetId)}
              />
              <span className="min-w-0 flex-1">
                <span className="block font-semibold">{PRESET_COPY[presetId].label}</span>
                <span className="hoot-row-detail block">{PRESET_COPY[presetId].detail}</span>
              </span>
            </label>
          ))}
        </fieldset>
      </section>

      {/* Ignored room noises (only shown when user has previously ignored classes) */}
      {snapshot.ignoredYamnetClasses.length > 0 ? (
        <section className="hoot-sheet-section" aria-labelledby="hoot-ignored-title">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              <h3 id="hoot-ignored-title" className="hoot-section-title">
                Ignored room noises
              </h3>
              <p className="hoot-muted hoot-small m-0 mt-1">
                Recurring sounds you asked HuliHoot to ignore. Emergency alarms are never ignored.
              </p>
            </div>
            <button
              type="button"
              className="hoot-btn hoot-btn-compact hoot-btn-quiet"
              onClick={actions.clearIgnoredYamnetClasses}
            >
              Clear all
            </button>
          </div>
          <div className="flex flex-wrap gap-2">
            {snapshot.ignoredYamnetClasses.map((cls) => (
              <button
                key={cls}
                type="button"
                className="hoot-chip"
                onClick={() => actions.removeIgnoredYamnetClass(cls)}
                aria-label={`Stop ignoring ${cls}`}
                title={`Stop ignoring ${cls}`}
              >
                <span>{cls}</span>
                <HootIcon name="close" size={14} />
              </button>
            ))}
          </div>
        </section>
      ) : null}

      {/* How alerts reach you */}
      <section className="hoot-sheet-section" aria-labelledby="hoot-delivery-title">
        <div>
          <h3 id="hoot-delivery-title" className="hoot-section-title">
            How alerts reach you
          </h3>
          <p className="hoot-muted hoot-small m-0 mt-1">
            Combine visual flashes, chimes, vibration, and system notifications.
          </p>
        </div>
        <AlertDeliveryControls
          value={snapshot.delivery}
          onChange={actions.updateDelivery}
          notificationPermission={snapshot.notificationPermission}
          onRequestNotificationPermission={actions.requestNotificationPermission}
          onTestSystemNotification={actions.sendTestSystemNotification}
        />
      </section>

      {/* Screen & Appearance & History */}
      <section className="hoot-sheet-section" aria-labelledby="hoot-appearance-title">
        <h3 id="hoot-appearance-title" className="hoot-section-title">
          Display and history
        </h3>

        <div className="hoot-row px-0" style={{ minHeight: 48 }}>
          <HootIcon name="smartphone" size={19} style={{ color: 'var(--hoot-accent)' }} />
          <div className="hoot-row-text">
            <label htmlFor={preventSleepId} className="hoot-row-title block cursor-pointer">
              Prevent sleep
            </label>
            <div className="hoot-row-detail">
              Keep the screen awake while listening, paired, or in Desk Standby
              {snapshot.wakeLockActive ? ' · Screen awake' : ''}
            </div>
          </div>
          <label className="hoot-switch-hit" htmlFor={preventSleepId}>
            <input
              id={preventSleepId}
              type="checkbox"
              role="switch"
              className="hoot-switch"
              checked={snapshot.preventSleep}
              onChange={(event) => actions.setPreventSleep(event.target.checked)}
            />
          </label>
        </div>

        <div className="flex flex-col gap-2">
          <span className="hoot-small font-semibold">Icon accent color</span>
          <div className="hoot-swatch-grid" role="group" aria-label="Icon accent color">
            {ACCENT_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className="hoot-swatch-btn"
                aria-pressed={snapshot.accentColor === opt.id}
                onClick={() => actions.setAccentColor(opt.id)}
              >
                <span
                  className="hoot-swatch-dot"
                  aria-hidden="true"
                  style={{ backgroundColor: opt.swatchLight }}
                />
                <span>{opt.label}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-col gap-1">
          <span className="hoot-small font-semibold">Alert history limit</span>
          <div className="hoot-segmented" role="group" aria-label="Alert history limit">
            {HISTORY_LIMIT_OPTIONS.map((limit) => (
              <button
                key={limit}
                type="button"
                className="hoot-segmented-btn tabular-nums"
                aria-pressed={snapshot.historyLimit === limit}
                onClick={() => actions.setHistoryLimit(limit)}
              >
                {limit} alerts
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Test an alert — uniform 2-column grid */}
      <section className="hoot-sheet-section" aria-labelledby="hoot-test-title">
        <div>
          <h3 id="hoot-test-title" className="hoot-section-title">
            Test an alert
          </h3>
          <p className="hoot-muted hoot-small m-0 mt-1">
            Shows a practice alert so you know what to expect.
          </p>
        </div>
        <div className="hoot-button-grid">
          {testTriggers.map((id) => {
            const meta = getTriggerMeta(id, snapshot.customFingerprints);
            return (
              <button
                key={id}
                type="button"
                className="hoot-btn"
                title={meta.label}
                onClick={() => testAlert(id)}
              >
                <HootIcon
                  name={getIconForTrigger(id, snapshot.customFingerprints)}
                  size={18}
                  jiggle
                  style={{ color: 'var(--hoot-accent)' }}
                />
                <span className="hoot-truncate">{meta.shortLabel}</span>
              </button>
            );
          })}
        </div>
      </section>
    </Sheet>
  );
}

function RoomTuningSection({ snapshot, actions }: { snapshot: HootSnapshot; actions: HootActions }) {
  const [failed, setFailed] = useState(false);
  const { active, progress, calibratedAtMs } = snapshot.calibration;
  const isReceiverOnly = snapshot.relay.role === 'receiver';
  const percent = Math.round(Math.min(1, Math.max(0, progress)) * 100);

  const tune = async () => {
    if (isReceiverOnly) return;
    setFailed(false);
    try {
      await actions.calibrateRoom();
    } catch {
      setFailed(true);
    }
  };

  return (
    <section className="hoot-sheet-section" aria-labelledby="hoot-room-tuning-title">
      <div>
        <h3 id="hoot-room-tuning-title" className="hoot-section-title">
          Background sound
        </h3>
        <p className="hoot-muted hoot-small m-0 mt-1">
          HuliHoot learns the usual background sound of your room so it can ignore it.
        </p>
      </div>

      {isReceiverOnly ? (
        <div className="hoot-callout hoot-callout-notice flex flex-col gap-2">
          <p className="hoot-small m-0">
            Microphone is off in Receiver Only mode. Switch back to tune this device to your room.
          </p>
          <button
            type="button"
            className="hoot-btn hoot-btn-compact self-start"
            onClick={() => actions.setRelayRole('both')}
          >
            Switch to Listen &amp; Alert
          </button>
        </div>
      ) : (
        <>
          {active ? (
            <div className="flex flex-col gap-2">
              <div
                className="hoot-meter"
                role="progressbar"
                aria-label="Room tuning progress"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
              >
                <div className="hoot-meter-fill" style={{ transform: `scaleX(${percent / 100})` }} />
              </div>
              <p className="m-0 font-semibold" aria-live="polite">
                Stay quiet for 3 seconds
              </p>
            </div>
          ) : (
            <p className="hoot-small m-0" aria-live="polite">
              {calibratedAtMs ? (
                <>
                  Tuned at{' '}
                  <time dateTime={new Date(calibratedAtMs).toISOString()}>{formatTime(calibratedAtMs)}</time>
                </>
              ) : (
                <span className="hoot-muted">Not tuned yet</span>
              )}
            </p>
          )}

          {failed ? (
            <p role="alert" className="hoot-error-text hoot-small m-0">
              Could not tune the room. Check the microphone and try again.
            </p>
          ) : null}

          <button
            type="button"
            className="hoot-btn hoot-btn-primary hoot-btn-block"
            onClick={tune}
            disabled={active}
          >
            {active ? 'Tuning' : calibratedAtMs ? 'Tune again' : 'Tune to my room'}
          </button>
        </>
      )}
    </section>
  );
}
