import type { HootActions } from '../../contracts';
import { HootIcon } from '../icons/HootIcon';
import type { LegalTab } from './LegalSheet';
import { Sheet } from './Sheet';

export interface GuideSheetProps {
  open: boolean;
  onClose: () => void;
  actions: HootActions;
  onOpenTuning: () => void;
  onOpenTeach: () => void;
  onOpenPair: () => void;
  onOpenStandby: () => void;
  onOpenPreviewNotice: () => void;
  onOpenLegal: (tab: LegalTab) => void;
}

export function GuideSheet({
  open,
  onClose,
  actions,
  onOpenTuning,
  onOpenTeach,
  onOpenPair,
  onOpenStandby,
  onOpenPreviewNotice,
  onOpenLegal,
}: GuideSheetProps) {
  const tryPracticeAlert = () => {
    actions.triggerSimulatedAlert('doorbell');
    onClose();
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="User Guide"
      description="How to set up, tune, and get reliable alerts from HuliHoot."
    >
      <details className="hoot-guide-section" open>
        <summary className="hoot-guide-summary">
          <HootIcon name="play" size={18} style={{ color: 'var(--hoot-accent)' }} />
          <span>Quick start</span>
        </summary>
        <div className="hoot-guide-content">
          <ol className="hoot-guide-steps">
            <li>Tap <strong>Start listening</strong> and allow browser microphone access.</li>
            <li>Open <strong>Options and tuning</strong> and run <strong>Calibrate room</strong> while the room is quiet for 3 seconds.</li>
            <li>Expand <strong>Customize sounds &amp; history</strong> to pick a profile or adjust per-sound sensitivity.</li>
          </ol>
          <div className="flex flex-wrap gap-2 pt-1">
            <button type="button" className="hoot-btn hoot-btn-compact" onClick={tryPracticeAlert}>
              <HootIcon name="bell" size={15} style={{ color: 'var(--hoot-accent)' }} />
              Try a practice alert
            </button>
            <button type="button" className="hoot-btn hoot-btn-compact" onClick={onOpenTuning}>
              <HootIcon name="sliders" size={15} style={{ color: 'var(--hoot-accent)' }} />
              Open tuning &amp; mic check
            </button>
          </div>
        </div>
      </details>

      <details className="hoot-guide-section">
        <summary className="hoot-guide-summary">
          <HootIcon name="layers" size={18} style={{ color: 'var(--hoot-accent)' }} />
          <span>Profiles and Focus Mode</span>
        </summary>
        <div className="hoot-guide-content">
          <p className="hoot-small m-0">
            Focus Mode keeps the main screen calm so you only see the listening control and active alerts. Expand
            <strong> Customize sounds &amp; history</strong> to switch between Everyday, Gaming, Sleep, and Deep Focus
            profiles, or save your own preset.
          </p>
          <p className="hoot-muted hoot-small m-0">
            Use the circular minus and plus buttons on any sound card to fine-tune sensitivity for your room.
          </p>
        </div>
      </details>

      <details className="hoot-guide-section">
        <summary className="hoot-guide-summary">
          <HootIcon name="flash" size={18} style={{ color: 'var(--hoot-accent)' }} />
          <span>Alert styles and Desk Standby</span>
        </summary>
        <div className="hoot-guide-content">
          <p className="hoot-small m-0">
            Combine screen edge flashes, optional chimes, mobile vibration, and OS notifications in Options. Turn on
            <strong> Desk Standby</strong> for a high-contrast black OLED screen that stays awake and wakes on alerts.
          </p>
          <div className="pt-1">
            <button type="button" className="hoot-btn hoot-btn-compact" onClick={onOpenStandby}>
              <HootIcon name="smartphone" size={15} style={{ color: 'var(--hoot-accent)' }} />
              Open Desk Standby
            </button>
          </div>
        </div>
      </details>

      <details className="hoot-guide-section">
        <summary className="hoot-guide-summary">
          <HootIcon name="spark" size={18} style={{ color: 'var(--hoot-accent)' }} />
          <span>Teaching custom sounds</span>
        </summary>
        <div className="hoot-guide-content">
          <p className="hoot-small m-0">
            Record a 2-second sample of a specific doorbell, kettle, or appliance chime. HuliHoot extracts a compact
            32-band spectral summary locally and never stores playable audio.
          </p>
          <p className="hoot-muted hoot-small m-0">
            Tip: Calibrate your room first and hold the microphone close to the sound source for a cleaner match.
          </p>
          <div className="pt-1">
            <button type="button" className="hoot-btn hoot-btn-compact" onClick={onOpenTeach}>
              <HootIcon name="plus" size={15} style={{ color: 'var(--hoot-accent)' }} />
              Teach a sound
            </button>
          </div>
        </div>
      </details>

      <details className="hoot-guide-section">
        <summary className="hoot-guide-summary">
          <HootIcon name="link" size={18} style={{ color: 'var(--hoot-accent)' }} />
          <span>Pairing a phone and PC</span>
        </summary>
        <div className="hoot-guide-content">
          <p className="hoot-small m-0">
            Place a phone near a doorway as a <strong>Listener</strong> and pair it with your computer as a
            <strong> Receiver</strong> using a QR code or 6-character room code. Alert metadata is encrypted
            end-to-end in your browser with Web Crypto AES-GCM.
          </p>
          <div className="pt-1">
            <button type="button" className="hoot-btn hoot-btn-compact" onClick={onOpenPair}>
              <HootIcon name="qr" size={15} style={{ color: 'var(--hoot-accent)' }} />
              Pair a device
            </button>
          </div>
        </div>
      </details>

      <details className="hoot-guide-section">
        <summary className="hoot-guide-summary">
          <HootIcon name="sliders" size={18} style={{ color: 'var(--hoot-accent)' }} />
          <span>Accuracy and troubleshooting</span>
        </summary>
        <div className="hoot-guide-content">
          <ul className="hoot-guide-bullets">
            <li><strong>Run Mic Check</strong> in Options to confirm your browser is receiving clear microphone input.</li>
            <li><strong>Pick the right room type</strong> (Quiet, Fan or AC, or Loud room) to suppress steady hums.</li>
            <li><strong>Keep the tab active or installed as a PWA</strong>: mobile browsers may pause audio when a tab is backgrounded.</li>
            <li><strong>Use HTTPS</strong>: browsers require HTTPS (or localhost) for microphone access and AES-GCM pairing.</li>
          </ul>
        </div>
      </details>

      <details className="hoot-guide-section">
        <summary className="hoot-guide-summary">
          <HootIcon name="keyboard" size={18} style={{ color: 'var(--hoot-accent)' }} />
          <span>Keyboard shortcuts (Desktop)</span>
        </summary>
        <div className="hoot-guide-content">
          <div className="hoot-kbd-list">
            <div className="hoot-kbd-row">
              <kbd className="hoot-kbd">L</kbd>
              <span>Start or stop listening</span>
            </div>
            <div className="hoot-kbd-row">
              <kbd className="hoot-kbd">S</kbd>
              <span>Open Desk Standby screen</span>
            </div>
            <div className="hoot-kbd-row">
              <kbd className="hoot-kbd">?</kbd>
              <span>Open or close User Guide</span>
            </div>
            <div className="hoot-kbd-row">
              <kbd className="hoot-kbd">Esc</kbd>
              <span>Dismiss active alert or close dialog</span>
            </div>
          </div>
        </div>
      </details>

      <details className="hoot-guide-section">
        <summary className="hoot-guide-summary">
          <HootIcon name="shield" size={18} style={{ color: 'var(--hoot-accent)' }} />
          <span>Privacy and prototype limits</span>
        </summary>
        <div className="hoot-guide-content">
          <p className="hoot-small m-0">
            Guest Mode runs 100% locally with zero external network requests. Microphone samples stay in short volatile
            memory buffers and are never recorded or uploaded.
          </p>
          <div className="flex flex-wrap gap-2 pt-1">
            <button type="button" className="hoot-btn hoot-btn-compact" onClick={onOpenPreviewNotice}>
              <HootIcon name="info" size={15} style={{ color: 'var(--hoot-accent)' }} />
              Preview notice
            </button>
            <button type="button" className="hoot-btn hoot-btn-compact" onClick={() => onOpenLegal('privacy')}>
              <HootIcon name="shield" size={15} style={{ color: 'var(--hoot-accent)' }} />
              Data Privacy
            </button>
          </div>
        </div>
      </details>
    </Sheet>
  );
}
