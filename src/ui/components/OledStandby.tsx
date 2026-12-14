import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type RefObject } from 'react';
import type { HootActions, HootSnapshot } from '../../contracts';
import '../../styles/standby.css';
import { STATUS_COPY, TRIGGER_COPY, formatTime, triggerLabel } from '../copy';
import { applyStandby } from '../devPreview';

interface OledStandbyProps {
  snapshot: HootSnapshot;
  actions: HootActions;
}

const DRIFT_OFFSETS = ['0px, 0px', '10px, -8px', '-8px, 10px', '8px, 8px', '-10px, -6px'];
const DRIFT_INTERVAL_MS = 60_000;

export function OledStandby({ snapshot, actions }: OledStandbyProps) {
  if (!snapshot.standbyActive) return null;
  return <StandbyOverlay snapshot={snapshot} actions={actions} />;
}

function StandbyOverlay({ snapshot, actions }: OledStandbyProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const gotItRef = useRef<HTMLButtonElement>(null);
  const [drift, setDrift] = useState(0);
  const [pending, setPending] = useState(false);
  const { status, activeAlert, wakeLockActive } = snapshot;
  const alertId = activeAlert?.id ?? null;

  const exit = () => {
    void actions.setStandbyActive(false);
  };

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    applyStandby(true);
    return () => {
      applyStandby(false);
      if (previous && previous.isConnected) previous.focus();
    };
  }, []);

  useEffect(() => {
    if (alertId) gotItRef.current?.focus();
    else dialogRef.current?.focus();
  }, [alertId]);

  useEffect(() => {
    const id = window.setInterval(() => setDrift((value) => (value + 1) % DRIFT_OFFSETS.length), DRIFT_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      exit();
      return;
    }
    if (event.key !== 'Tab' || !dialogRef.current) return;
    const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>('button:not([disabled])'));
    if (focusable.length === 0) {
      event.preventDefault();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const current = document.activeElement;
    if (event.shiftKey && (current === first || current === dialogRef.current)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && current === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    if (activeAlert) return;
    if (event.target instanceof Element && event.target.closest('button')) return;
    exit();
  };

  const startListening = async () => {
    setPending(true);
    try {
      await actions.arm();
    } finally {
      setPending(false);
    }
  };

  const canStart = status === 'idle' || status === 'error';
  const busy = pending || status === 'starting';

  return (
    <div
      ref={dialogRef}
      className="hoot-standby"
      role="dialog"
      aria-modal="true"
      aria-label="Desk standby"
      tabIndex={-1}
      onKeyDown={onKeyDown}
      onClick={onClick}
    >
      <div className="hoot-standby-bar">
        <button type="button" className="hoot-btn hoot-btn-quiet hoot-standby-exit" onClick={exit}>
          Exit
        </button>
      </div>

      <div className="hoot-standby-stage">
        {activeAlert ? (
          <StandbyAlert snapshot={snapshot} actions={actions} gotItRef={gotItRef} />
        ) : (
          <div className="hoot-standby-idle" style={{ transform: `translate(${DRIFT_OFFSETS[drift]})` }}>
            <p className="hoot-standby-status" aria-live="polite">
              {STATUS_COPY[status].title}
            </p>
            <p className="hoot-standby-line">
              {wakeLockActive ? 'Screen will stay on' : 'Screen may turn off. Keep the phone plugged in.'}
            </p>
            {canStart ? (
              <button type="button" className="hoot-btn" onClick={startListening} disabled={busy}>
                {busy ? 'Starting' : status === 'error' ? 'Try again' : 'Start listening'}
              </button>
            ) : null}
            <p className="hoot-standby-line">Tap anywhere to exit.</p>
          </div>
        )}
      </div>
    </div>
  );
}

interface StandbyAlertProps extends OledStandbyProps {
  gotItRef: RefObject<HTMLButtonElement | null>;
}

function StandbyAlert({ snapshot, actions, gotItRef }: StandbyAlertProps) {
  const alert = snapshot.activeAlert;
  if (!alert) return null;
  const meta = TRIGGER_COPY[alert.triggerId];
  const Icon = meta.icon;
  const label = triggerLabel(alert.triggerId, alert.triggerId === 'custom' ? alert.label : null);
  const descriptionId = `hoot-standby-alert-${alert.id}`;
  const style = { '--standby-accent-base': meta.accentVar } as CSSProperties;

  return (
    <div className="hoot-standby-alert" style={style}>
      <span className="hoot-standby-alert-icon">
        <Icon aria-hidden="true" strokeWidth={1.75} />
      </span>
      <div id={descriptionId}>
        <p className="hoot-standby-alert-label">{label}</p>
        <p className="hoot-standby-alert-time">
          Heard at <time dateTime={new Date(alert.timestampMs).toISOString()}>{formatTime(alert.timestampMs)}</time>
          {alert.simulated ? ' (test)' : ''}
        </p>
      </div>
      <button
        ref={gotItRef}
        type="button"
        className="hoot-btn hoot-btn-primary"
        aria-describedby={descriptionId}
        onClick={actions.dismissActiveAlert}
      >
        Got it
      </button>
    </div>
  );
}
