import { useMemo, useState } from 'react';
import {
  SOUND_CATEGORIES,
  getCategoryForTrigger,
  isEmergencyTrigger,
  type HootActions,
  type HootSnapshot,
  type SoundCategoryId,
} from '../../contracts';
import { formatTime, getIconForTrigger, triggerLabel } from '../copy';
import { HootIcon } from '../icons/HootIcon';

const VISIBLE_COUNT = 5;

const FILTER_CATEGORIES: readonly { id: 'all' | SoundCategoryId; label: string }[] = [
  { id: 'all', label: 'All' },
  ...SOUND_CATEGORIES.filter((c) => c.id !== 'library').map((c) => ({
    id: c.id,
    label: c.shortLabel,
  })),
];

interface RecentAlertsProps {
  snapshot: HootSnapshot;
  actions: HootActions;
}

export function RecentAlerts({ snapshot, actions }: RecentAlertsProps) {
  const [expanded, setExpanded] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState<'all' | SoundCategoryId>('all');
  const [query, setQuery] = useState('');
  const alerts = snapshot.recentAlerts;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return alerts.filter((alert) => {
      if (categoryFilter !== 'all') {
        const cat = alert.categoryId ?? getCategoryForTrigger(alert.triggerId);
        if (cat !== categoryFilter) return false;
      }
      if (q) {
        const label = triggerLabel(
          alert.triggerId,
          alert.triggerId.startsWith('custom') ? alert.label : null,
          snapshot.customFingerprints,
        ).toLowerCase();
        if (!label.includes(q) && !(alert.sourceDeviceName ?? '').toLowerCase().includes(q)) {
          return false;
        }
      }
      return true;
    });
  }, [alerts, categoryFilter, query, snapshot.customFingerprints]);

  const shown = expanded ? filtered : filtered.slice(0, VISIBLE_COUNT);
  const hiddenCount = filtered.length - VISIBLE_COUNT;

  return (
    <section className="hoot-panel" aria-labelledby="hoot-recent-title">
      <div className="hoot-panel-body pb-2 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <h2 id="hoot-recent-title" className="hoot-section-title">
            Recent alerts
          </h2>
          {alerts.length > 0 ? (
            <button
              type="button"
              className="hoot-btn hoot-btn-compact hoot-btn-quiet"
              style={{ whiteSpace: 'nowrap' }}
              onClick={() => void actions.clearLocalAlerts()}
            >
              Clear all
            </button>
          ) : null}
        </div>

        {alerts.length === 0 ? (
          <p className="hoot-muted hoot-small m-0">Nothing yet. Alerts will show up here.</p>
        ) : (
          <>
            <div className="hoot-profile-rail" role="group" aria-label="Filter recent alerts by category">
              {FILTER_CATEGORIES.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  className="hoot-chip"
                  style={{ minHeight: 44, paddingInline: 12, fontSize: 'var(--text-xs)' }}
                  aria-pressed={categoryFilter === cat.id}
                  onClick={() => setCategoryFilter(cat.id)}
                >
                  {cat.label}
                </button>
              ))}
            </div>
            {alerts.length >= 4 ? (
              <div className="relative">
                <input
                  type="search"
                  className="hoot-input"
                  style={{ minHeight: 40, fontSize: 'var(--text-sm)' }}
                  aria-label="Search recent alerts"
                  placeholder="Search alerts..."
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </div>
            ) : null}
          </>
        )}
      </div>

      {filtered.length > 0 ? (
        <ul id="hoot-recent-list" className="m-0 list-none p-0">
          {shown.map((alert) => {
            const emergency = isEmergencyTrigger(alert.triggerId);
            const iconName = getIconForTrigger(alert.triggerId, snapshot.customFingerprints);
            const label = triggerLabel(
              alert.triggerId,
              alert.triggerId.startsWith('custom') ? alert.label : null,
              snapshot.customFingerprints,
            );
            return (
              <li key={alert.id} className="hoot-row">
                <span className={`hoot-glyph ${emergency ? 'hoot-glyph-emergency' : ''}`}>
                  <HootIcon name={iconName} size={18} />
                </span>
                <div className="hoot-row-text">
                  <div className="hoot-row-title flex flex-wrap items-center gap-1">
                    <span>{label}</span>
                    {alert.remote ? (
                      <span className="hoot-badge">From {alert.sourceDeviceName || 'Paired'}</span>
                    ) : null}
                    {alert.markedFalseAlarm ? (
                      <span className="hoot-muted font-normal"> · false alarm</span>
                    ) : null}
                  </div>
                  <div className="hoot-row-detail">
                    <time dateTime={new Date(alert.timestampMs).toISOString()}>
                      {formatTime(alert.timestampMs)}
                    </time>
                    {alert.simulated ? ' · test' : ''}
                  </div>
                </div>
                <div className="hoot-row-actions">
                  {alert.markedFalseAlarm ? (
                    <button
                      type="button"
                      className="hoot-btn hoot-btn-compact hoot-btn-quiet"
                      onClick={() => actions.undoFalseAlarm(alert.id)}
                      aria-label={`Undo false alarm for ${label} at ${formatTime(alert.timestampMs)}`}
                    >
                      Undo
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="hoot-btn hoot-btn-compact hoot-btn-quiet"
                      onClick={() => actions.markFalseAlarm(alert.id)}
                      aria-label={`Mark ${label} at ${formatTime(alert.timestampMs)} as a false alarm`}
                    >
                      False alarm
                    </button>
                  )}
                  <button
                    type="button"
                    className="hoot-icon-btn"
                    aria-label={`Delete ${label} alert`}
                    onClick={() => void actions.deleteLocalAlert(alert.id)}
                  >
                    <HootIcon name="trash" size={16} />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      ) : alerts.length > 0 ? (
        <p className="hoot-muted hoot-small m-0 px-2 pb-2">No alerts match that filter.</p>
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
          <HootIcon
            name="chevronDown"
            size={18}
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
