import { useEffect, useId, useState } from 'react';
import type { HootActions, SnoozeState } from '../../contracts';
import { HootIcon } from '../icons/HootIcon';

interface SnoozeControlProps {
  snooze: SnoozeState;
  actions: HootActions;
}

function formatRemaining(untilMs: number, nowMs: number): string {
  const diffSec = Math.max(0, Math.ceil((untilMs - nowMs) / 1000));
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    const remMins = mins % 60;
    return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`;
  }
  if (mins > 0) return `${mins}m ${secs.toString().padStart(2, '0')}s`;
  return `${secs}s`;
}

export function SnoozeControl({ snooze, actions }: SnoozeControlProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const emergencyId = useId();
  const active = snooze.untilMs !== null && snooze.untilMs > nowMs;

  useEffect(() => {
    if (!snooze.untilMs) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [snooze.untilMs]);

  if (active && snooze.untilMs) {
    return (
      <div className="hoot-callout hoot-fade-in flex flex-col gap-2" role="status">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <HootIcon name="bellOff" size={18} style={{ color: 'var(--hoot-accent)' }} />
            <span className="font-semibold tabular-nums">
              Snoozed for {formatRemaining(snooze.untilMs, nowMs)}
            </span>
          </div>
          <button
            type="button"
            className="hoot-btn hoot-btn-compact hoot-btn-primary"
            onClick={actions.cancelSnooze}
          >
            <HootIcon name="play" size={15} />
            Resume
          </button>
        </div>
        <label htmlFor={emergencyId} className="flex cursor-pointer items-center gap-2 hoot-small">
          <input
            id={emergencyId}
            type="checkbox"
            checked={snooze.allowEmergencies}
            onChange={(event) => {
              const remainingMin = Math.max(1, Math.ceil((snooze.untilMs! - Date.now()) / 60_000));
              actions.snoozeFor(remainingMin, event.target.checked);
            }}
            style={{ accentColor: 'var(--hoot-accent)', width: 18, height: 18 }}
          />
          <span>Emergencies still alert</span>
        </label>
      </div>
    );
  }

  return (
    <div className="hoot-snooze-bar" role="group" aria-label="Quick snooze">
      <span className="hoot-muted hoot-small inline-flex items-center gap-1">
        <HootIcon name="pause" size={16} style={{ color: 'var(--hoot-accent)' }} />
        Snooze:
      </span>
      <button
        type="button"
        className="hoot-btn hoot-btn-compact"
        onClick={() => actions.snoozeFor(15, snooze.allowEmergencies)}
      >
        15m
      </button>
      <button
        type="button"
        className="hoot-btn hoot-btn-compact"
        onClick={() => actions.snoozeFor(30, snooze.allowEmergencies)}
      >
        30m
      </button>
      <button
        type="button"
        className="hoot-btn hoot-btn-compact"
        onClick={() => actions.snoozeFor(60, snooze.allowEmergencies)}
      >
        1h
      </button>
    </div>
  );
}
