import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type RefObject } from 'react';
import type { HootActions, HootSnapshot } from '../../contracts';
import '../../styles/standby.css';
import { STATUS_COPY, formatTime, getIconForTrigger, triggerLabel } from '../copy';
import { applyStandby } from '../devPreview';
import { HootIcon } from '../icons/HootIcon';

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
  const { status, activeAlerts, activeAlert, wakeLockActive, relay } = snapshot;
  const isReceiverOnly = relay.role === 'receiver';
  const listeningPeers = relay.peers.filter((p) => p.listening);
  const topAlert = activeAlerts?.[0] ?? activeAlert;
  const alertId = topAlert?.id ?? null;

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
    if (topAlert) return;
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

  const canStart = !isReceiverOnly && (status === 'idle' || status === 'error');
  const busy = pending || status === 'starting';
  const standbyTitle = isReceiverOnly
    ? listeningPeers.length > 0
      ? `${listeningPeers[0].name}${listeningPeers.length > 1 ? ` and ${listeningPeers.length - 1} others` : ''} ${listeningPeers.length === 1 ? 'is' : 'are'} listening`
      : relay.peers.length > 0
        ? 'Ready for alerts'
        : 'Receiver mode'
    : STATUS_COPY[status].title;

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
        {topAlert ? (
          <StandbyAlert snapshot={snapshot} actions={actions} gotItRef={gotItRef} />
        ) : (
          <div className="hoot-standby-idle" style={{ transform: `translate(${DRIFT_OFFSETS[drift]})` }}>
            <p className="hoot-standby-status" aria-live="polite">
              {standbyTitle}
            </p>
            <p className="hoot-standby-line">
              {!snapshot.preventSleep
                ? 'Prevent sleep is off. Screen may turn off.'
                : wakeLockActive
                  ? 'Screen will stay on'
                  : 'Screen may turn off. Keep the phone plugged in.'}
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
  const alert = snapshot.activeAlerts?.[0] ?? snapshot.activeAlert;
  if (!alert) return null;
  const iconName = getIconForTrigger(alert.triggerId, snapshot.customFingerprints);
  const label = triggerLabel(
    alert.triggerId,
    alert.triggerId.startsWith('custom') ? alert.label : null,
    snapshot.customFingerprints,
  );
  const descriptionId = `hoot-standby-alert-${alert.id}`;
  const style = {
    '--standby-accent-base': 'var(--hoot-accent)',
  } as CSSProperties;

  return (
    <div className="hoot-standby-alert" style={style}>
      <span className="hoot-standby-alert-icon">
        <HootIcon name={iconName} size={96} jiggle />
      </span>
      <div id={descriptionId}>
        <p className="hoot-standby-alert-label">{label}</p>
        {alert.remote ? (
          <p className="hoot-standby-line mt-1">From {alert.sourceDeviceName || 'Paired device'}</p>
        ) : null}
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
        onClick={() => actions.dismissAlert(alert.id)}
      >
        Got it
      </button>
    </div>
  );
}
