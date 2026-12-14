import { useState, type ReactNode } from 'react';
import {
  SENSITIVITY_MAX,
  SENSITIVITY_MIN,
  SENSITIVITY_STEP,
  type EnvironmentPresetId,
  type HootActions,
  type HootSnapshot,
  type OutputMode,
  type TriggerId,
} from '../../contracts';
import { PRESET_COPY, TRIGGER_COPY, TRIGGER_ORDER, formatTime } from '../copy';
import { Sheet } from './Sheet';

export interface TuningSheetProps {
  open: boolean;
  onClose: () => void;
  snapshot: HootSnapshot;
  actions: HootActions;
  diagnosticsNode?: ReactNode;
}

const PRESET_ORDER: EnvironmentPresetId[] = ['quiet', 'fan_ac', 'noisy_cafe'];

const OUTPUT_COPY: Record<OutputMode, { label: string; detail: string }> = {
  visual: { label: 'Show on screen', detail: 'A clear card appears with the sound and the time' },
  chime: { label: 'Play a chime in your headphones', detail: 'Also shows on screen' },
};

const OUTPUT_ORDER: OutputMode[] = ['visual', 'chime'];

function snapToStep(value: number): number {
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

export function TuningSheet({ open, onClose, snapshot, actions, diagnosticsNode }: TuningSheetProps) {
  const fingerprint = snapshot.customFingerprint;
  const triggers = TRIGGER_ORDER.filter((id) => id !== 'custom' || fingerprint);
  const labelFor = (id: TriggerId) => (id === 'custom' && fingerprint ? fingerprint.label : TRIGGER_COPY[id].label);

  const testAlert = (id: TriggerId) => {
    actions.triggerSimulatedAlert(id);
    onClose();
  };

  return (
    <Sheet open={open} onClose={onClose} title="Room tuning" description="Adjust how Hoot listens in this room.">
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

      <section className="hoot-sheet-section" aria-labelledby="hoot-sensitivity-title">
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <h3 id="hoot-sensitivity-title" className="hoot-section-title">
              Sensitivity
            </h3>
            <p className="hoot-muted hoot-small m-0 mt-1">
              More sensitive catches quieter sounds but may cause more false alarms.
            </p>
          </div>
          <button type="button" className="hoot-btn hoot-btn-quiet" onClick={() => actions.resetSensitivity()}>
            Reset all
          </button>
        </div>
        <div>
          {triggers.map((id) => (
            <SensitivityRow
              key={id}
              id={id}
              label={labelFor(id)}
              offset={snapshot.sensitivityOffsets[id] ?? 0}
              onChange={(next) => actions.setSensitivityOffset(id, next)}
              onReset={() => actions.resetSensitivity(id)}
            />
          ))}
        </div>
      </section>

      <section className="hoot-sheet-section">
        <fieldset className="hoot-fieldset">
          <legend className="hoot-section-title">How alerts reach you</legend>
          {OUTPUT_ORDER.map((mode) => (
            <label key={mode} className="hoot-choice">
              <input
                type="radio"
                name="hoot-output-mode"
                value={mode}
                checked={snapshot.outputMode === mode}
                onChange={() => actions.setOutputMode(mode)}
              />
              <span className="min-w-0 flex-1">
                <span className="block font-semibold">{OUTPUT_COPY[mode].label}</span>
                <span className="hoot-row-detail block">{OUTPUT_COPY[mode].detail}</span>
              </span>
            </label>
          ))}
        </fieldset>
      </section>

      <section className="hoot-sheet-section" aria-labelledby="hoot-test-title">
        <div>
          <h3 id="hoot-test-title" className="hoot-section-title">
            Test an alert
          </h3>
          <p className="hoot-muted hoot-small m-0 mt-1">Shows a practice alert so you know what to expect.</p>
        </div>
        <div className="hoot-button-grid">
          {triggers.map((id) => {
            const Icon = TRIGGER_COPY[id].icon;
            return (
              <button key={id} type="button" className="hoot-btn" onClick={() => testAlert(id)}>
                <Icon size={18} aria-hidden="true" style={{ color: TRIGGER_COPY[id].accentVar, flex: 'none' }} />
                <span className="min-w-0">{labelFor(id)}</span>
              </button>
            );
          })}
        </div>
      </section>

      {diagnosticsNode ? (
        <section className="hoot-sheet-section">
          <details className="hoot-disclosure">
            <summary>Diagnostics</summary>
            {diagnosticsNode}
          </details>
        </section>
      ) : null}
    </Sheet>
  );
}

function RoomTuningSection({ snapshot, actions }: { snapshot: HootSnapshot; actions: HootActions }) {
  const [failed, setFailed] = useState(false);
  const { active, progress, calibratedAtMs } = snapshot.calibration;
  const percent = Math.round(Math.min(1, Math.max(0, progress)) * 100);

  const tune = async () => {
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
          Hoot learns the usual background sound of your room so it can ignore it.
        </p>
      </div>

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

      <button type="button" className="hoot-btn hoot-btn-primary hoot-btn-block" onClick={tune} disabled={active}>
        {active ? 'Tuning' : calibratedAtMs ? 'Tune again' : 'Tune to my room'}
      </button>
    </section>
  );
}

interface SensitivityRowProps {
  id: TriggerId;
  label: string;
  offset: number;
  onChange: (offset: number) => void;
  onReset: () => void;
}

function SensitivityRow({ id, label, offset, onChange, onReset }: SensitivityRowProps) {
  const inputId = `hoot-sensitivity-${id}`;
  const valueId = `${inputId}-value`;
  const words = describeSensitivity(offset);
  const isDefault = Math.round(Math.abs(offset) * 100) === 0;

  return (
    <div className="hoot-slider-row">
      <div className="hoot-slider-head">
        <div className="min-w-0 flex-1">
          <label htmlFor={inputId} className="hoot-row-title block">
            {label}
          </label>
          <output id={valueId} htmlFor={inputId} className="hoot-row-detail block tabular-nums">
            {words}
          </output>
        </div>
        <button
          type="button"
          className="hoot-btn hoot-btn-quiet"
          onClick={onReset}
          disabled={isDefault}
          aria-label={`Reset ${label} sensitivity`}
        >
          Reset
        </button>
      </div>
      <input
        id={inputId}
        type="range"
        className="hoot-range"
        min={SENSITIVITY_MIN}
        max={SENSITIVITY_MAX}
        step={SENSITIVITY_STEP}
        value={snapToStep(-offset)}
        aria-valuetext={words}
        aria-describedby={valueId}
        onChange={(event) => onChange(snapToStep(-Number(event.target.value)))}
      />
      <div className="hoot-range-ends" aria-hidden="true">
        <span>Less sensitive</span>
        <span>More sensitive</span>
      </div>
    </div>
  );
}
