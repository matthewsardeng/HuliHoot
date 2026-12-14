import { Plus } from 'lucide-react';
import type { HootActions, HootSnapshot, TriggerId } from '../../contracts';
import { TRIGGER_COPY, TRIGGER_ORDER } from '../copy';

interface TriggerListProps {
  snapshot: HootSnapshot;
  actions: HootActions;
  onTeachSound: () => void;
}

export function TriggerList({ snapshot, actions, onTeachSound }: TriggerListProps) {
  const fingerprint = snapshot.customFingerprint;

  return (
    <section className="hoot-panel" aria-labelledby="hoot-triggers-title">
      <div className="hoot-panel-body pb-2">
        <h2 id="hoot-triggers-title" className="hoot-section-title">
          Sounds to listen for
        </h2>
      </div>
      <ul className="m-0 list-none p-0">
        {TRIGGER_ORDER.map((id) =>
          id === 'custom' && !fingerprint ? (
            <li key={id} className="hoot-row">
              <TriggerGlyph id={id} />
              <div className="hoot-row-text">
                <div className="hoot-row-title">Teach a sound</div>
                <div className="hoot-row-detail">Record a sound from your home, like your own doorbell</div>
              </div>
              <button type="button" className="hoot-btn" onClick={onTeachSound}>
                <Plus size={18} aria-hidden="true" />
                Teach
              </button>
            </li>
          ) : (
            <TriggerRow
              key={id}
              id={id}
              title={id === 'custom' && fingerprint ? fingerprint.label : TRIGGER_COPY[id].label}
              detail={id === 'custom' ? 'A sound you taught Hoot' : TRIGGER_COPY[id].detail}
              enabled={snapshot.enabledTriggers[id]}
              onChange={(next) => actions.setTriggerEnabled(id, next)}
              trailing={
                id === 'custom' ? (
                  <button type="button" className="hoot-btn hoot-btn-quiet" onClick={onTeachSound}>
                    Change
                  </button>
                ) : null
              }
            />
          ),
        )}
      </ul>
    </section>
  );
}

function TriggerGlyph({ id }: { id: TriggerId }) {
  const Icon = TRIGGER_COPY[id].icon;
  return (
    <span className="hoot-glyph" style={{ color: TRIGGER_COPY[id].accentVar }}>
      <Icon size={20} aria-hidden="true" />
    </span>
  );
}

interface TriggerRowProps {
  id: TriggerId;
  title: string;
  detail: string;
  enabled: boolean;
  onChange: (enabled: boolean) => void;
  trailing?: React.ReactNode;
}

function TriggerRow({ id, title, detail, enabled, onChange, trailing }: TriggerRowProps) {
  const inputId = `hoot-trigger-${id}`;
  const detailId = `${inputId}-detail`;
  return (
    <li className="hoot-row">
      <TriggerGlyph id={id} />
      <div className="hoot-row-text">
        <label htmlFor={inputId} className="hoot-row-title block cursor-pointer">
          {title}
        </label>
        <div id={detailId} className="hoot-row-detail">
          {detail}
        </div>
      </div>
      {trailing}
      <label className="hoot-switch-hit" htmlFor={inputId}>
        <input
          id={inputId}
          type="checkbox"
          role="switch"
          className="hoot-switch"
          checked={enabled}
          aria-describedby={detailId}
          onChange={(event) => onChange(event.target.checked)}
        />
      </label>
    </li>
  );
}
