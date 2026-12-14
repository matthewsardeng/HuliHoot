import { useState } from 'react';
import {
  isEmergencyTrigger,
  type AlertEvent,
  type HootActions,
  type HootController,
  type HootSnapshot,
} from '../../contracts';
import { STATUS_COPY, formatTime, getIconForTrigger, triggerLabel } from '../copy';
import { HootIcon } from '../icons/HootIcon';
import { useHootTelemetry } from '../useHoot';
import { LiveHearingPill } from './LiveHearingPill';
import { SnoozeControl } from './SnoozeControl';

interface ListenInstrumentProps {
  snapshot: HootSnapshot;
  actions: HootActions;
  controller?: HootController;
}

const WAVE_BAR_COUNT = 48;
const WAVE_IDLE_WEIGHTS: readonly number[] = [
  0.14, 0.22, 0.34, 0.26, 0.44, 0.62, 0.84, 0.96, 0.78, 0.94, 0.68, 0.56,
  0.64, 0.46, 0.36, 0.58, 0.82, 0.66, 0.42, 0.26, 0.52, 0.76, 0.90, 0.68,
  0.96, 0.84, 0.56, 0.22, 0.14, 0.42, 0.64, 0.48, 0.34, 0.28, 0.56, 0.78,
  0.92, 1.00, 0.74, 0.90, 0.86, 0.62, 0.46, 0.52, 0.36, 0.28, 0.20, 0.12,
];

function resolveWaveHeights(
  waveBands: readonly number[] | undefined,
  levelNormalized: number,
  isOn: boolean,
): number[] {
  if (!isOn) {
    return WAVE_IDLE_WEIGHTS.map((w) => Number((0.08 + w * 0.38).toFixed(3)));
  }
  const baseLevel = Math.min(1, Math.max(0, levelNormalized));
  if (waveBands && waveBands.length >= WAVE_BAR_COUNT) {
    return Array.from({ length: WAVE_BAR_COUNT }, (_, i) => {
      const val = Math.min(1, Math.max(0, waveBands[i] ?? baseLevel));
      return Number(Math.max(0.08, val).toFixed(3));
    });
  }
  const boosted = Math.min(1, Math.pow(baseLevel, 0.62) * 1.15);
  return WAVE_IDLE_WEIGHTS.map((w) =>
    Number(Math.max(0.08, Math.min(1, 0.08 + boosted * w * 0.92)).toFixed(3)),
  );
}

function SoundWaveBars({
  waveBands,
  levelNormalized,
  isOn,
}: {
  waveBands?: readonly number[];
  levelNormalized: number;
  isOn: boolean;
}) {
  const heights = resolveWaveHeights(waveBands, levelNormalized, isOn);
  return (
    <div
      aria-hidden="true"
      className="hoot-wave"
      data-active={isOn ? 'true' : 'false'}
    >
      {heights.map((scale, index) => (
        <span
          key={index}
          className="hoot-wave-bar"
          style={{ transform: `scaleY(${scale})` }}
        />
      ))}
    </div>
  );
}

function LiveMeter({
  controller,
  fallbackLevel,
  fallbackWaveBands,
  isOn,
}: {
  controller?: HootController;
  fallbackLevel: number;
  fallbackWaveBands?: readonly number[];
  isOn: boolean;
}) {
  if (controller) {
    return <LiveMeterConnected controller={controller} isOn={isOn} />;
  }
  return <SoundWaveBars waveBands={fallbackWaveBands} levelNormalized={fallbackLevel} isOn={isOn} />;
}

function LiveMeterConnected({ controller, isOn }: { controller: HootController; isOn: boolean }) {
  const telemetry = useHootTelemetry(controller);
  return (
    <SoundWaveBars
      waveBands={telemetry.waveBands}
      levelNormalized={telemetry.levelNormalized}
      isOn={isOn}
    />
  );
}

export function ListenInstrument({ snapshot, actions, controller }: ListenInstrumentProps) {
  const [pending, setPending] = useState(false);
  const { status, micError, activeAlerts, activeAlert, telemetry, snooze, showLiveHearingPill } = snapshot;
  const isOn = status !== 'idle' && status !== 'error';
  const busy = pending || status === 'starting';
  const copy = STATUS_COPY[status];

  const stackedAlerts: AlertEvent[] =
    activeAlerts && activeAlerts.length > 0
      ? activeAlerts.slice(0, 5)
      : activeAlert
        ? [activeAlert]
        : [];

  const toggle = async () => {
    if (isOn) {
      actions.disarm();
      return;
    }
    setPending(true);
    try {
      await actions.arm();
    } finally {
      setPending(false);
    }
  };

  return (
    <section className="hoot-panel hoot-listen-hero" aria-labelledby="hoot-listen-title">
      <div className="hoot-panel-body flex flex-col gap-4">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 id="hoot-listen-title" className="m-0 text-[length:var(--text-2xl)] font-semibold leading-tight">
              <span aria-live="polite">{copy.title}</span>
            </h2>
            <p className="hoot-muted m-0 mt-1.5">{copy.detail}</p>
          </div>
        </div>

        <LiveMeter
          controller={controller}
          fallbackLevel={telemetry.levelNormalized}
          fallbackWaveBands={telemetry.waveBands}
          isOn={isOn}
        />

        {showLiveHearingPill && isOn ? (
          <LiveHearingPill
            controller={controller}
            telemetry={telemetry}
            isListening={isOn}
            actions={actions}
          />
        ) : null}

        <button
          type="button"
          className={`hoot-btn hoot-btn-block ${isOn ? '' : 'hoot-btn-primary'}`}
          style={{ minHeight: 54, fontSize: 'var(--text-base)' }}
          onClick={toggle}
          disabled={busy}
          aria-pressed={isOn}
        >
          <HootIcon
            name={isOn ? 'micOff' : 'mic'}
            size={20}
            jiggle
            style={{ color: isOn ? 'var(--hoot-accent)' : 'currentColor' }}
          />
          {busy ? 'Starting' : isOn ? 'Stop listening' : 'Start listening'}
        </button>

        {isOn || snooze.untilMs ? <SnoozeControl snooze={snooze} actions={actions} /> : null}
      </div>

      {micError ? (
        <div role="alert" className="hoot-fade-in mt-3 rounded-[var(--radius-inner)] border border-[var(--accent-alarm)] p-3">
          <p className="m-0 flex items-center gap-2 font-semibold">
            <HootIcon name="alertTriangle" size={18} style={{ color: 'var(--accent-alarm)' }} />
            {micError.message}
          </p>
          <p className="hoot-muted hoot-small m-0 mt-1">{micError.recoveryHint}</p>
          <button type="button" className="hoot-btn mt-3" onClick={toggle} disabled={busy}>
            Try again
          </button>
        </div>
      ) : null}

      {stackedAlerts.length > 0 ? (
        <div className="hoot-alert-stack" aria-label="Active alerts">
          {stackedAlerts.length >= 2 ? (
            <div className="hoot-alert-stack-head">
              <span className="hoot-small font-semibold tabular-nums">
                {stackedAlerts.length} active alerts
              </span>
              <button
                type="button"
                className="hoot-btn hoot-btn-compact hoot-btn-quiet"
                onClick={actions.dismissAllAlerts}
              >
                Clear all
              </button>
            </div>
          ) : null}
          {stackedAlerts.map((alert) => (
            <ActiveAlertCard
              key={alert.id}
              alert={alert}
              snapshot={snapshot}
              actions={actions}
            />
          ))}
        </div>
      ) : null}
    </section>
  );
}

function ActiveAlertCard({
  alert,
  snapshot,
  actions,
}: {
  alert: AlertEvent;
  snapshot: HootSnapshot;
  actions: HootActions;
}) {
  const emergency = isEmergencyTrigger(alert.triggerId);
  const iconName = getIconForTrigger(alert.triggerId, snapshot.customFingerprints);
  const label = triggerLabel(
    alert.triggerId,
    alert.triggerId.startsWith('custom') ? alert.label : null,
    snapshot.customFingerprints,
  );

  return (
    <div
      role="alert"
      className={`hoot-alert-card hoot-fade-in ${emergency ? 'hoot-alert-card-emergency' : ''}`}
    >
      <div className="flex items-start gap-3 p-1">
        <span className={`hoot-glyph ${emergency ? 'hoot-glyph-emergency' : ''}`}>
          <HootIcon name={iconName} size={22} jiggle />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="m-0 text-[length:var(--text-xl)] font-semibold leading-tight">{label}</p>
            {alert.remote ? (
              <span className="hoot-badge">
                <HootIcon name="wifi" size={13} />
                From {alert.sourceDeviceName || 'Paired device'}
              </span>
            ) : null}
          </div>
          <p className="hoot-muted m-0 mt-1">
            Heard at{' '}
            <time dateTime={new Date(alert.timestampMs).toISOString()}>{formatTime(alert.timestampMs)}</time>
            {alert.simulated ? ' (test)' : ''}
          </p>
        </div>
      </div>
      <div className="hoot-alert-actions">
        <button
          type="button"
          className="hoot-btn hoot-btn-primary"
          onClick={() => actions.dismissAlert(alert.id)}
        >
          Got it
        </button>
        {alert.markedFalseAlarm ? (
          <button
            type="button"
            className="hoot-btn"
            onClick={() => actions.undoFalseAlarm(alert.id)}
          >
            Undo
          </button>
        ) : (
          <button
            type="button"
            className="hoot-btn"
            onClick={() => actions.markFalseAlarm(alert.id)}
          >
            False alarm
          </button>
        )}
      </div>
    </div>
  );
}
