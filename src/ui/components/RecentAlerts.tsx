import { ChevronDown } from 'lucide-react';
import { useState } from 'react';
import type { HootActions, HootSnapshot } from '../../contracts';
import { TRIGGER_COPY, formatTime, triggerLabel } from '../copy';

const VISIBLE_COUNT = 3;

interface RecentAlertsProps {
  snapshot: HootSnapshot;
  actions: HootActions;
}

export function RecentAlerts({ snapshot, actions }: RecentAlertsProps) {
  const [expanded, setExpanded] = useState(false);
  const alerts = snapshot.recentAlerts;
  const shown = expanded ? alerts : alerts.slice(0, VISIBLE_COUNT);
  const hiddenCount = alerts.length - VISIBLE_COUNT;

  return (
    <section className="hoot-panel" aria-labelledby="hoot-recent-title">
      <div className="hoot-panel-body pb-2">
        <h2 id="hoot-recent-title" className="hoot-section-title">
          Recent alerts
        </h2>
        {alerts.length === 0 ? (
          <p className="hoot-muted hoot-small m-0 mt-1">Nothing yet. Alerts will show up here.</p>
        ) : null}
      </div>

      {alerts.length > 0 ? (
        <ul id="hoot-recent-list" className="m-0 list-none p-0">
          {shown.map((alert) => {
            const meta = TRIGGER_COPY[alert.triggerId];
            const Icon = meta.icon;
            const label = triggerLabel(alert.triggerId, alert.triggerId === 'custom' ? alert.label : null);
            return (
              <li key={alert.id} className="hoot-row">
                <span className="hoot-glyph" style={{ color: meta.accentVar }}>
                  <Icon size={18} aria-hidden="true" />
                </span>
                <div className="hoot-row-text">
                  <div className="hoot-row-title">
                    {label}
                    {alert.markedFalseAlarm ? <span className="hoot-muted font-normal"> · false alarm</span> : null}
                  </div>
                  <div className="hoot-row-detail">
                    <time dateTime={new Date(alert.timestampMs).toISOString()}>{formatTime(alert.timestampMs)}</time>
                    {alert.simulated ? ' · test' : ''}
                  </div>
                </div>
                {alert.markedFalseAlarm ? (
                  <button
                    type="button"
                    className="hoot-btn hoot-btn-quiet"
                    onClick={() => actions.undoFalseAlarm(alert.id)}
                    aria-label={`Undo false alarm for ${label} at ${formatTime(alert.timestampMs)}`}
                  >
                    Undo
                  </button>
                ) : (
                  <button
                    type="button"
                    className="hoot-btn hoot-btn-quiet"
                    onClick={() => actions.markFalseAlarm(alert.id)}
                    aria-label={`Mark ${label} at ${formatTime(alert.timestampMs)} as a false alarm`}
                  >
                    False alarm
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}

      {hiddenCount > 0 ? (
        <button
          type="button"
          className="hoot-btn hoot-btn-quiet hoot-btn-block mt-1"
          aria-expanded={expanded}
          aria-controls="hoot-recent-list"
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? 'Show fewer' : `Show ${hiddenCount} more`}
          <ChevronDown
            size={18}
            aria-hidden="true"
            style={{
              transform: expanded ? 'rotate(180deg)' : 'none',
              transition: 'transform var(--duration-fade) var(--ease-out)',
            }}
          />
        </button>
      ) : null}
    </section>
  );
}
