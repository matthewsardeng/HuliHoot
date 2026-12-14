import { Mic } from 'lucide-react';
import { useEffect, useId, useState, type FormEvent } from 'react';
import type { CustomFingerprint, HootActions, HootSnapshot } from '../../contracts';
import { Sheet } from './Sheet';

export interface TeachSoundDialogProps {
  open: boolean;
  onClose: () => void;
  snapshot: HootSnapshot;
  actions: HootActions;
}

type RetryQuality = Exclude<CustomFingerprint['quality'], 'good'>;

const RETRY_COPY: Record<RetryQuality, { title: string; detail: string }> = {
  too_quiet: {
    title: 'That was too quiet',
    detail: 'Move your device closer to the sound, or make it a little louder.',
  },
  too_noisy: {
    title: 'There was too much other noise',
    detail: 'Wait for a quieter moment, or tune Hoot to your room first.',
  },
  too_short: {
    title: 'That was too short',
    detail: 'Let the sound play for a full second or longer.',
  },
};

export function TeachSoundDialog({ open, onClose, snapshot, actions }: TeachSoundDialogProps) {
  const [label, setLabel] = useState('');
  const [attempted, setAttempted] = useState(false);
  const [missingLabel, setMissingLabel] = useState(false);
  const [failed, setFailed] = useState(false);
  const [removing, setRemoving] = useState(false);
  const inputId = useId();
  const hintId = useId();
  const errorId = useId();

  const { teach, customFingerprint } = snapshot;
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
    const clean = label.trim();
    if (!clean) {
      setMissingLabel(true);
      return;
    }
    setMissingLabel(false);
    setFailed(false);
    setAttempted(true);
    try {
      await actions.startTeachSound(clean);
    } catch {
      setFailed(true);
    }
  };

  const remove = async () => {
    setRemoving(true);
    try {
      await actions.clearCustomSound();
      setAttempted(false);
    } finally {
      setRemoving(false);
    }
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Teach a sound"
      description="Hoot can learn one sound from your home, like your own doorbell."
    >
      <form className="hoot-sheet-section" onSubmit={record} noValidate>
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
            disabled={teach.active}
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

        <p id={hintId} className="hoot-muted hoot-small m-0">
          Make the sound once after you press Record. Hoot listens for 2 seconds.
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
              Hoot could not use the microphone. Check it and try again.
            </p>
          ) : null}
        </div>

        <button type="submit" className="hoot-btn hoot-btn-primary hoot-btn-block" disabled={teach.active}>
          <Mic size={18} aria-hidden="true" />
          {teach.active ? 'Listening' : !result ? 'Record' : result.quality === 'good' ? 'Record again' : 'Try again'}
        </button>
      </form>

      {customFingerprint ? (
        <section className="hoot-sheet-section" aria-labelledby="hoot-taught-sound-title">
          <div>
            <h3 id="hoot-taught-sound-title" className="hoot-section-title">
              Your sound
            </h3>
            <p className="hoot-muted hoot-small m-0 mt-1">Hoot is listening for "{customFingerprint.label}".</p>
          </div>
          <button
            type="button"
            className="hoot-btn hoot-btn-danger hoot-btn-block"
            onClick={remove}
            disabled={removing || teach.active}
          >
            Remove this sound
          </button>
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
          Hoot learned "{result.label}" and will let you know when it hears it.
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
