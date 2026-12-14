import { useEffect, useId, useState, type FormEvent } from 'react';
import type { CustomFingerprint, HootActions, HootSnapshot } from '../../contracts';
import { CUSTOM_ICON_CHOICES, getIconForTrigger } from '../copy';
import { HootIcon, type HootIconName } from '../icons/HootIcon';
import { Sheet } from './Sheet';

export interface TeachSoundDialogProps {
  open: boolean;
  onClose: () => void;
  snapshot: HootSnapshot;
  actions: HootActions;
}

const MAX_CUSTOM_SOUNDS = 8;

type RetryQuality = Exclude<CustomFingerprint['quality'], 'good'>;

const RETRY_COPY: Record<RetryQuality, { title: string; detail: string }> = {
  too_quiet: {
    title: 'That was too quiet',
    detail: 'Move your device closer to the sound, or make it a little louder.',
  },
  too_noisy: {
    title: 'There was too much other noise',
    detail: 'Wait for a quieter moment, or tune HuliHoot to your room first.',
  },
  too_short: {
    title: 'That was too short',
    detail: 'Let the sound play for a full second or longer.',
  },
};

export function TeachSoundDialog({ open, onClose, snapshot, actions }: TeachSoundDialogProps) {
  const [label, setLabel] = useState('');
  const [icon, setIcon] = useState<HootIconName>('spark');
  const [attempted, setAttempted] = useState(false);
  const [missingLabel, setMissingLabel] = useState(false);
  const [failed, setFailed] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const inputId = useId();
  const hintId = useId();
  const errorId = useId();

  const { teach, customFingerprints, relay } = snapshot;
  const isReceiverOnly = relay.role === 'receiver';
  const atLimit = customFingerprints.length >= MAX_CUSTOM_SOUNDS;
  const percent = Math.round(Math.min(1, Math.max(0, teach.progress)) * 100);
  const result = attempted && !teach.active ? teach.lastResult : null;

  useEffect(() => {
    if (!open) return;
    setAttempted(false);
    setMissingLabel(false);
    setFailed(false);
  }, [open]);

  const record = async (event?: FormEvent) => {
    event?.preventDefault();
    if (atLimit || isReceiverOnly) return;
    const clean = label.trim();
    if (!clean) {
      setMissingLabel(true);
      return;
    }
    setMissingLabel(false);
    setFailed(false);
    setAttempted(true);
    try {
      await actions.startTeachSound(clean, icon);
      setLabel('');
    } catch {
      setFailed(true);
    }
  };

  const removeSound = async (id: string) => {
    setRemovingId(id);
    try {
      await actions.deleteCustomSound(id);
      setAttempted(false);
    } finally {
      setRemovingId(null);
    }
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Teach a sound"
      description={`HuliHoot can learn up to ${MAX_CUSTOM_SOUNDS} sounds from your home, like your own doorbell or kettle.`}
    >
      <form className="hoot-sheet-section" onSubmit={record} noValidate>
        {isReceiverOnly ? (
          <div className="hoot-callout hoot-callout-notice flex flex-col gap-2">
            <p className="hoot-small m-0">
              Microphone is off in Receiver Only mode. Switch back to record a custom sound.
            </p>
            <button
              type="button"
              className="hoot-btn hoot-btn-compact self-start"
              onClick={() => actions.setRelayRole('both')}
            >
              Switch to Listen &amp; Alert
            </button>
          </div>
        ) : null}
        <div className="hoot-field">
          <label htmlFor={inputId}>What is this sound?</label>
          <input
            id={inputId}
            className="hoot-input"
            type="text"
            name="sound-name"
            autoComplete="off"
            maxLength={40}
            placeholder="My doorbell"
            value={label}
            disabled={teach.active || atLimit || isReceiverOnly}
            aria-invalid={missingLabel ? true : undefined}
            aria-describedby={missingLabel ? `${errorId} ${hintId}` : hintId}
            onChange={(event) => {
              setLabel(event.target.value);
              if (missingLabel && event.target.value.trim()) setMissingLabel(false);
            }}
          />
          {missingLabel ? (
            <p id={errorId} className="hoot-error-text hoot-small m-0">
              Give the sound a name first.
            </p>
          ) : null}
        </div>

        <div className="flex flex-col gap-2">
          <span className="hoot-small font-semibold">Pick an icon</span>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Custom sound icon">
            {CUSTOM_ICON_CHOICES.map((choice) => (
              <button
                key={choice.name}
                type="button"
                className="hoot-chip"
                style={{ minHeight: 38, paddingInline: 10 }}
                aria-pressed={icon === choice.name}
                disabled={teach.active || atLimit || isReceiverOnly}
                onClick={() => setIcon(choice.name)}
                title={choice.label}
              >
                <HootIcon
                  name={choice.name}
                  size={17}
                  style={{ color: icon === choice.name ? 'currentColor' : 'var(--hoot-accent)' }}
                />
                <span className="hoot-xs">{choice.label}</span>
              </button>
            ))}
          </div>
        </div>

        <p id={hintId} className="hoot-muted hoot-small m-0">
          {atLimit
            ? `You have reached the limit of ${MAX_CUSTOM_SOUNDS} custom sounds. Remove one below to record another.`
            : 'Make the sound once after you press Record. HuliHoot listens for 2 seconds.'}
        </p>

        {teach.active ? (
          <div className="flex flex-col gap-2">
            <div
              className="hoot-meter"
              role="progressbar"
              aria-label="Listening for your sound"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
            >
              <div className="hoot-meter-fill" style={{ transform: `scaleX(${percent / 100})` }} />
            </div>
            <p className="m-0 font-semibold" aria-live="polite">
              Listening. Make the sound now.
            </p>
          </div>
        ) : null}

        <div aria-live="polite">
          {result ? <TeachResult result={result} /> : null}
          {failed ? (
            <p role="alert" className="hoot-error-text hoot-small m-0">
              HuliHoot could not use the microphone. Check it and try again.
            </p>
          ) : null}
        </div>

        <button
          type="submit"
          className="hoot-btn hoot-btn-primary hoot-btn-block"
          disabled={teach.active || atLimit || isReceiverOnly}
        >
          <HootIcon name="mic" size={18} />
          {teach.active ? 'Listening' : !result ? 'Record' : result.quality === 'good' ? 'Record another' : 'Try again'}
        </button>
      </form>

      {customFingerprints.length > 0 ? (
        <section className="hoot-sheet-section" aria-labelledby="hoot-taught-sound-title">
          <div>
            <h3 id="hoot-taught-sound-title" className="hoot-section-title">
              Your sounds ({customFingerprints.length}/{MAX_CUSTOM_SOUNDS})
            </h3>
            <p className="hoot-muted hoot-small m-0 mt-1">
              Stored locally as compact spectral summaries — never playable audio.
            </p>
          </div>
          <ul className="m-0 list-none p-0">
            {customFingerprints.map((fp) => {
              const trigId = `custom:${fp.id}`;
              const enabled = fp.enabled ?? snapshot.enabledTriggers[trigId] ?? true;
              return (
                <li key={fp.id} className="hoot-row">
                  <span className="hoot-glyph">
                    <HootIcon name={getIconForTrigger(trigId, customFingerprints)} size={18} />
                  </span>
                  <div className="hoot-row-text">
                    <div className="hoot-row-title">{fp.label}</div>
                    <div className="hoot-row-detail">{enabled ? 'Listening' : 'Paused'}</div>
                  </div>
                  <div className="hoot-row-actions">
                    <button
                      type="button"
                      className="hoot-btn hoot-btn-compact hoot-btn-danger"
                      disabled={removingId === fp.id || teach.active}
                      onClick={() => void removeSound(fp.id)}
                      aria-label={`Remove ${fp.label}`}
                    >
                      <HootIcon name="trash" size={15} />
                      Remove
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      <button type="button" className="hoot-btn hoot-btn-block" onClick={onClose}>
        Done
      </button>
    </Sheet>
  );
}

function TeachResult({ result }: { result: CustomFingerprint }) {
  if (result.quality === 'good') {
    return (
      <div className="hoot-callout">
        <p className="m-0 font-semibold">Got it</p>
        <p className="hoot-muted hoot-small m-0 mt-1">
          HuliHoot learned "{result.label}" and will let you know when it hears it.
        </p>
      </div>
    );
  }
  const copy = RETRY_COPY[result.quality];
  return (
    <div className="hoot-callout hoot-callout-danger">
      <p className="m-0 font-semibold">{copy.title}</p>
      <p className="hoot-muted hoot-small m-0 mt-1">{copy.detail} Then press Try again.</p>
    </div>
  );
}
