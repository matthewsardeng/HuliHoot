import { Mic, MicOff, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import type { HootActions, HootSnapshot } from '../../contracts';
import { STATUS_COPY, TRIGGER_COPY, formatTime, triggerLabel } from '../copy';

interface ListenInstrumentProps {
  snapshot: HootSnapshot;
  actions: HootActions;
}

export function ListenInstrument({ snapshot, actions }: ListenInstrumentProps) {
  const [pending, setPending] = useState(false);
  const { status, micError, activeAlert, telemetry } = snapshot;
  const isOn = status !== 'idle' && status !== 'error';
  const busy = pending || status === 'starting';
  const copy = STATUS_COPY[status];
  const level = isOn ? Math.min(1, Math.max(0, telemetry.levelNormalized)) : 0;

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
    <section className="hoot-panel" aria-labelledby="hoot-listen-title">
      <div className="hoot-panel-body flex flex-col gap-4">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 id="hoot-listen-title" className="m-0 text-[length:var(--text-2xl)] font-semibold leading-tight">
              <span aria-live="polite">{copy.title}</span>
            </h2>
            <p className="hoot-muted m-0 mt-1">{copy.detail}</p>
          </div>
        </div>

        <div aria-hidden="true" className="hoot-meter">
          <div className="hoot-meter-fill" style={{ transform: `scaleX(${level})` }} />
        </div>

        <button
          type="button"
          className={`hoot-btn hoot-btn-block ${isOn ? '' : 'hoot-btn-primary'}`}
          style={{ minHeight: 56, fontSize: 'var(--text-base)' }}
          onClick={toggle}
          disabled={busy}
          aria-pressed={isOn}
        >
          {isOn ? <MicOff size={20} aria-hidden="true" /> : <Mic size={20} aria-hidden="true" />}
          {busy ? 'Starting' : isOn ? 'Stop listening' : 'Start listening'}
        </button>
      </div>

      {micError ? (
        <div role="alert" className="hoot-fade-in mt-3 rounded-[var(--radius-inner)] border border-[var(--accent-alarm)] p-3">
          <p className="m-0 flex items-center gap-2 font-semibold">
            <TriangleAlert size={18} aria-hidden="true" style={{ color: 'var(--accent-alarm)' }} />
            {micError.message}
          </p>
          <p className="hoot-muted hoot-small m-0 mt-1">{micError.recoveryHint}</p>
          <button type="button" className="hoot-btn mt-3" onClick={toggle} disabled={busy}>
            Try again
          </button>
        </div>
      ) : null}

      {activeAlert ? <ActiveAlertCard snapshot={snapshot} actions={actions} /> : null}
    </section>
  );
}

function ActiveAlertCard({ snapshot, actions }: ListenInstrumentProps) {
  const alert = snapshot.activeAlert;
  if (!alert) return null;
  const meta = TRIGGER_COPY[alert.triggerId];
  const Icon = meta.icon;
  const label = triggerLabel(alert.triggerId, alert.triggerId === 'custom' ? alert.label : null);

  return (
    <div role="alert" className="hoot-alert-card hoot-fade-in mt-3" style={{ borderColor: meta.accentVar }}>
      <div className="flex items-start gap-3 p-1">
        <span className="hoot-glyph" style={{ color: meta.accentVar }}>
          <Icon size={22} aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="m-0 text-[length:var(--text-xl)] font-semibold leading-tight">{label}</p>
          <p className="hoot-muted m-0 mt-1">
            Heard at <time dateTime={new Date(alert.timestampMs).toISOString()}>{formatTime(alert.timestampMs)}</time>
            {alert.simulated ? ' (test)' : ''}
          </p>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className="hoot-btn hoot-btn-primary flex-1" onClick={actions.dismissActiveAlert}>
          Got it
        </button>
        {alert.markedFalseAlarm ? (
          <button type="button" className="hoot-btn flex-1" onClick={() => actions.undoFalseAlarm(alert.id)}>
            Undo false alarm
          </button>
        ) : (
          <button type="button" className="hoot-btn flex-1" onClick={() => actions.markFalseAlarm(alert.id)}>
            False alarm
          </button>
        )}
      </div>
    </div>
  );
}
