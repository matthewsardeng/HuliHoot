import { useMemo, useState } from 'react';
import {
  EXTRA_YAMNET_LIBRARY,
  SENSITIVITY_MAX,
  SENSITIVITY_MIN,
  SENSITIVITY_STEP,
  BUILT_IN_TRIGGER_IDS,
  SOUND_DEFINITIONS,
  getTriggersForCategory,
  resolveDeliveryForAlert,
  type ExtraLibraryTriggerId,
  type HootActions,
  type HootSnapshot,
  type SoundCategoryId,
  type SoundDefinition,
  type TriggerId,
} from '../../contracts';
import { getIconForTrigger } from '../copy';
import { HootIcon } from '../icons/HootIcon';
import { AlertDeliveryControls } from './AlertDeliveryControls';
import { Sheet } from './Sheet';

const CORE_SOUNDS = BUILT_IN_TRIGGER_IDS.map((id) => SOUND_DEFINITIONS[id]);
const CORE_ON = CORE_SOUNDS.filter((def) => def.defaultEnabled);
const CORE_OFF = CORE_SOUNDS.filter((def) => !def.defaultEnabled);

function snapSensitivity(value: number): number {
  const snapped = Math.round(value / SENSITIVITY_STEP) * SENSITIVITY_STEP;
  const clamped = Math.min(SENSITIVITY_MAX, Math.max(SENSITIVITY_MIN, snapped));
  const rounded = Math.round(clamped * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

function formatSensitivityShort(offset: number): string {
  const pct = Math.round(Math.abs(offset) * 100);
  if (pct === 0) return 'Default';
  return offset < 0 ? `+${pct}%` : `−${pct}%`;
}

export interface CategorySoundListProps {
  snapshot: HootSnapshot;
  actions: HootActions;
  onTeachSound: () => void;
}

type OverrideTarget =
  | { kind: 'category'; id: SoundCategoryId; label: string }
  | { kind: 'trigger'; id: TriggerId; label: string }
  | null;

export function CategorySoundList({ snapshot, actions, onTeachSound }: CategorySoundListProps) {
  const [overrideTarget, setOverrideTarget] = useState<OverrideTarget>(null);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [libraryQuery, setLibraryQuery] = useState('');

  const addedLibraryDefs = useMemo(
    () => EXTRA_YAMNET_LIBRARY.filter((item) => snapshot.addedLibrarySounds.includes(item.id)),
    [snapshot.addedLibrarySounds],
  );

  const filteredLibrary = useMemo(() => {
    const q = libraryQuery.trim().toLowerCase();
    if (!q) return EXTRA_YAMNET_LIBRARY;
    return EXTRA_YAMNET_LIBRARY.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q),
    );
  }, [libraryQuery]);

  const customList = snapshot.customFingerprints;

  const renderTrigger = (trigger: SoundDefinition) => {
    const enabled = Boolean(snapshot.enabledTriggers[trigger.id]);
    const offset = snapshot.sensitivityOffsets[trigger.id] ?? 0;
    const hasOverride = Boolean(snapshot.deliveryOverrides.triggers[trigger.id]);
    const inputId = `hoot-trigger-${trigger.id}`;

    return (
      <li key={trigger.id} className="hoot-sub-row">
        <div className="hoot-sub-row-top">
          <span className={`hoot-glyph ${trigger.isEmergency ? 'hoot-glyph-emergency' : ''}`}>
            <HootIcon name={getIconForTrigger(trigger.id)} size={20} jiggle />
          </span>
          <div className="hoot-row-text">
            <label htmlFor={inputId} className="hoot-row-title block cursor-pointer">
              {trigger.label}
            </label>
            <div className="hoot-xs hoot-muted">{trigger.description}</div>
          </div>
          <label className="hoot-switch-hit" htmlFor={inputId}>
            <input
              id={inputId}
              type="checkbox"
              role="switch"
              className="hoot-switch"
              checked={enabled}
              onChange={(event) => actions.setTriggerEnabled(trigger.id, event.target.checked)}
            />
          </label>
        </div>

        {enabled ? (
          <div className="hoot-sub-row-controls">
            <div className="flex items-center">
              <span className="hoot-xs hoot-muted mr-1">Sensitivity</span>
              <button
                type="button"
                className="hoot-stepper-btn"
                aria-label={`Less sensitive for ${trigger.label}`}
                disabled={offset >= SENSITIVITY_MAX}
                onClick={() =>
                  actions.setSensitivityOffset(trigger.id, snapSensitivity(offset + SENSITIVITY_STEP))
                }
              >
                <span className="hoot-stepper-circle" aria-hidden="true">
                  −
                </span>
              </button>
              <span className="hoot-xs font-semibold tabular-nums min-w-[44px] text-center">
                {formatSensitivityShort(offset)}
              </span>
              <button
                type="button"
                className="hoot-stepper-btn"
                aria-label={`More sensitive for ${trigger.label}`}
                disabled={offset <= SENSITIVITY_MIN}
                onClick={() =>
                  actions.setSensitivityOffset(trigger.id, snapSensitivity(offset - SENSITIVITY_STEP))
                }
              >
                <span className="hoot-stepper-circle" aria-hidden="true">
                  +
                </span>
              </button>
            </div>
            <button
              type="button"
              className="hoot-btn hoot-btn-compact hoot-btn-quiet"
              style={{ whiteSpace: 'nowrap' }}
              onClick={() => setOverrideTarget({ kind: 'trigger', id: trigger.id, label: trigger.label })}
            >
              <HootIcon name="flash" size={14} style={{ color: 'var(--hoot-accent)' }} />
              {hasOverride ? 'Alert style (custom)' : 'Alert style'}
            </button>
          </div>
        ) : null}
      </li>
    );
  };

  return (
    <section className="hoot-panel" aria-labelledby="hoot-triggers-title">
      <div className="hoot-panel-body pb-2 flex items-center justify-between gap-2">
        <h2 id="hoot-triggers-title" className="hoot-section-title">
          Sounds to listen for
        </h2>
        <button
          type="button"
          className="hoot-btn hoot-btn-compact hoot-btn-quiet"
          onClick={() => setLibraryOpen(true)}
        >
          <HootIcon name="plus" size={16} style={{ color: 'var(--hoot-accent)' }} />
          Add sounds
        </button>
      </div>

      <div>
        <ul className="hoot-core-list" aria-label="Core sounds">
          {CORE_ON.map(renderTrigger)}
        </ul>
        <div className="hoot-list-divider" role="separator">
          Optional sounds (off by default)
        </div>
        <ul className="hoot-core-list" aria-label="Optional sounds">
          {CORE_OFF.map(renderTrigger)}
        </ul>

        {/* Added extended library sounds */}
        {addedLibraryDefs.length > 0 ? (
          <div className="hoot-category-card">
            <div className="hoot-category-head">
              <div className="flex min-w-0 flex-1 items-center gap-3 p-1">
                <span className="hoot-glyph">
                  <HootIcon name="layers" size={20} jiggle />
                </span>
                <div className="hoot-row-text">
                  <div className="hoot-row-title">Added sounds</div>
                  <div className="hoot-row-detail tabular-nums">
                    {addedLibraryDefs.length} from sound library
                  </div>
                </div>
              </div>
              <button
                type="button"
                className="hoot-btn hoot-btn-compact hoot-btn-quiet"
                onClick={() => setLibraryOpen(true)}
              >
                Browse
              </button>
            </div>
            <div className="hoot-category-body">
              {addedLibraryDefs.map((sound) => {
                const enabled = Boolean(snapshot.enabledTriggers[sound.id]);
                const inputId = `hoot-lib-${sound.id}`;
                return (
                  <div key={sound.id} className="hoot-sub-row">
                    <div className="hoot-sub-row-top">
                      <HootIcon
                        name={getIconForTrigger(sound.id)}
                        size={18}
                        style={{ color: 'var(--hoot-accent)' }}
                      />
                      <div className="hoot-row-text">
                        <label htmlFor={inputId} className="hoot-row-title block cursor-pointer hoot-small">
                          {sound.label}
                        </label>
                      </div>
                      <button
                        type="button"
                        className="hoot-icon-btn"
                        aria-label={`Remove ${sound.label}`}
                        onClick={() => actions.removeLibrarySound(sound.id as ExtraLibraryTriggerId)}
                      >
                        <HootIcon name="trash" size={16} />
                      </button>
                      <label className="hoot-switch-hit" htmlFor={inputId}>
                        <input
                          id={inputId}
                          type="checkbox"
                          role="switch"
                          className="hoot-switch"
                          checked={enabled}
                          onChange={(event) =>
                            actions.setTriggerEnabled(sound.id, event.target.checked)
                          }
                        />
                      </label>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}

        {/* Custom taught sounds (up to 8) */}
        <div className="hoot-category-card">
          <div className="hoot-category-head">
            <div className="flex min-w-0 flex-1 items-center gap-3 p-1">
              <span className="hoot-glyph">
                <HootIcon name="spark" size={20} jiggle />
              </span>
              <div className="hoot-row-text">
                <div className="hoot-row-title">Your custom sounds</div>
                <div className="hoot-row-detail tabular-nums">
                  {customList.length === 0
                    ? 'Teach up to 8 sounds from your home'
                    : `${customList.length}/8 taught`}
                </div>
              </div>
            </div>
            <button type="button" className="hoot-btn hoot-btn-compact" onClick={onTeachSound}>
              <HootIcon name="plus" size={16} style={{ color: 'var(--hoot-accent)' }} />
              {customList.length === 0 ? 'Teach' : 'Manage'}
            </button>
          </div>

          {customList.length > 0 ? (
            <div className="hoot-category-body">
              {customList.map((fp) => {
                const trigId = `custom:${fp.id}`;
                const enabled = fp.enabled ?? snapshot.enabledTriggers[trigId] ?? true;
                const inputId = `hoot-custom-${fp.id}`;
                return (
                  <div key={fp.id} className="hoot-sub-row">
                    <div className="hoot-sub-row-top">
                      <HootIcon
                        name={getIconForTrigger(trigId, customList)}
                        size={18}
                        style={{ color: 'var(--hoot-accent)' }}
                      />
                      <div className="hoot-row-text">
                        <label htmlFor={inputId} className="hoot-row-title block cursor-pointer hoot-small">
                          {fp.label}
                        </label>
                      </div>
                      <label className="hoot-switch-hit" htmlFor={inputId}>
                        <input
                          id={inputId}
                          type="checkbox"
                          role="switch"
                          className="hoot-switch"
                          checked={enabled}
                          onChange={(event) =>
                            actions.setCustomSoundEnabled(fp.id, event.target.checked)
                          }
                        />
                      </label>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>
      </div>

      {/* Per-category / Per-sound Alert Style Override Sheet */}
      <Sheet
        open={overrideTarget !== null}
        onClose={() => setOverrideTarget(null)}
        title={overrideTarget ? `${overrideTarget.label} alert style` : 'Alert style'}
        description="Override how this alert reaches you without changing your other sounds."
      >
        {overrideTarget ? (
          <AlertDeliveryControls
            value={
              overrideTarget.kind === 'category'
                ? {
                    ...snapshot.delivery,
                    ...(snapshot.deliveryOverrides.categories[overrideTarget.id] ?? {}),
                  }
                : resolveDeliveryForAlert(
                    snapshot.delivery,
                    snapshot.deliveryOverrides,
                    overrideTarget.id,
                  )
            }
            hasOverride={
              overrideTarget.kind === 'category'
                ? Boolean(snapshot.deliveryOverrides.categories[overrideTarget.id])
                : Boolean(snapshot.deliveryOverrides.triggers[overrideTarget.id])
            }
            onChange={(patch) => {
              if (overrideTarget.kind === 'category') {
                actions.setCategoryDeliveryOverride(overrideTarget.id, {
                  ...(snapshot.deliveryOverrides.categories[overrideTarget.id] ?? {}),
                  ...patch,
                });
              } else {
                actions.setTriggerDeliveryOverride(overrideTarget.id, {
                  ...(snapshot.deliveryOverrides.triggers[overrideTarget.id] ?? {}),
                  ...patch,
                });
              }
            }}
            onResetOverride={() => {
              if (overrideTarget.kind === 'category') {
                actions.setCategoryDeliveryOverride(overrideTarget.id, null);
              } else {
                actions.setTriggerDeliveryOverride(overrideTarget.id, null);
              }
            }}
            onTest={() => {
              if (overrideTarget.kind === 'trigger') {
                actions.testAlertDelivery(overrideTarget.id);
              } else {
                const first = getTriggersForCategory(overrideTarget.id)[0];
                actions.testAlertDelivery(first?.id);
              }
            }}
            notificationPermission={snapshot.notificationPermission}
            onRequestNotificationPermission={actions.requestNotificationPermission}
            onTestSystemNotification={actions.sendTestSystemNotification}
          />
        ) : null}
      </Sheet>

      {/* Extended Sound Library Modal */}
      <Sheet
        open={libraryOpen}
        onClose={() => setLibraryOpen(false)}
        title="Add more sounds"
        description="Pick extra sounds from HuliHoot's offline library."
      >
        <div className="hoot-field">
          <label htmlFor="hoot-library-search">Search sounds</label>
          <input
            id="hoot-library-search"
            type="search"
            className="hoot-input"
            placeholder="Kettle, thunder, keys, bird..."
            value={libraryQuery}
            onChange={(event) => setLibraryQuery(event.target.value)}
          />
        </div>
        <ul className="m-0 list-none p-0">
          {filteredLibrary.map((sound) => {
            const added = snapshot.addedLibrarySounds.includes(sound.id);
            return (
              <li key={sound.id} className="hoot-row">
                <span className="hoot-glyph">
                  <HootIcon name={getIconForTrigger(sound.id)} size={18} />
                </span>
                <div className="hoot-row-text">
                  <div className="hoot-row-title">{sound.label}</div>
                  <div className="hoot-row-detail">{sound.description}</div>
                </div>
                <button
                  type="button"
                  className={`hoot-btn hoot-btn-compact ${added ? '' : 'hoot-btn-primary'}`}
                  style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
                  onClick={() => {
                    if (added) actions.removeLibrarySound(sound.id as ExtraLibraryTriggerId);
                    else actions.addLibrarySound(sound.id as ExtraLibraryTriggerId);
                  }}
                >
                  {added ? 'Added' : 'Add'}
                </button>
              </li>
            );
          })}
          {filteredLibrary.length === 0 ? (
            <li className="hoot-muted hoot-small py-4 text-center">No matching sounds found.</li>
          ) : null}
        </ul>
      </Sheet>
    </section>
  );
}
