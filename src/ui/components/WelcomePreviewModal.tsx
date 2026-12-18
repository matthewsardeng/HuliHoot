import { HootIcon } from '../icons/HootIcon';
import { HootLogo } from './HootLogo';
import { Sheet } from './Sheet';

export const PREVIEW_NOTICE_STORAGE_KEY = 'hoot.previewNoticeSeen.v1';

export function hasSeenPreviewNotice(): boolean {
  try {
    return window.localStorage.getItem(PREVIEW_NOTICE_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function markPreviewNoticeSeen(): void {
  try {
    window.localStorage.setItem(PREVIEW_NOTICE_STORAGE_KEY, 'true');
  } catch {
    // Ignore storage write errors in restricted browsing modes
  }
}

export interface WelcomePreviewModalProps {
  open: boolean;
  onContinue: () => void;
  onOpenGuide: () => void;
}

export function WelcomePreviewModal({ open, onContinue, onOpenGuide }: WelcomePreviewModalProps) {
  return (
    <Sheet
      open={open}
      onClose={onContinue}
      title="Welcome to HuliHoot"
      description="Concept preview of private, on-device visual sound awareness."
      variant="modal"
    >
      <div className="flex items-center gap-3">
        <span className="hoot-glyph" aria-hidden="true">
          <HootLogo size={24} />
        </span>
        <div className="min-w-0 flex-1">
          <span className="hoot-badge">Concept preview</span>
          <p className="hoot-small m-0 mt-1.5">
            HuliHoot is an early prototype built to explore private, browser-based visual sound awareness and lay the
            groundwork for a fuller future project.
          </p>
        </div>
      </div>

      <ul className="hoot-preview-list">
        <li>
          <HootIcon name="spark" size={18} style={{ color: 'var(--hoot-accent)', flex: 'none', marginTop: 2 }} />
          <div>
            <p className="hoot-small font-semibold m-0">Active development and demonstration</p>
            <p className="hoot-muted hoot-small m-0 mt-0.5">
              Features, alert tuning, and workflows are evolving as we test real-world room scenarios.
            </p>
          </div>
        </li>
        <li>
          <HootIcon name="waveform" size={18} style={{ color: 'var(--hoot-accent)', flex: 'none', marginTop: 2 }} />
          <div>
            <p className="hoot-small font-semibold m-0">On-device AI has real-world limits</p>
            <p className="hoot-muted hoot-small m-0 mt-0.5">
              Audio runs locally via MediaPipe YAMNet and DSP without leaving your device. Accuracy varies with your
              microphone, distance, and room noise, so some sounds may be missed or misclassified.
            </p>
          </div>
        </li>
        <li>
          <HootIcon name="shield" size={18} style={{ color: 'var(--accent-alarm)', flex: 'none', marginTop: 2 }} />
          <div>
            <p className="hoot-small font-semibold m-0">Assistive aid only</p>
            <p className="hoot-muted hoot-small m-0 mt-0.5">
              HuliHoot helps you notice everyday sounds. It does not replace a certified smoke, fire, or carbon
              monoxide alarm.
            </p>
          </div>
        </li>
      </ul>

      <div className="flex flex-col gap-2 pt-1">
        <button
          type="button"
          className="hoot-btn hoot-btn-primary hoot-btn-block"
          data-testid="preview-continue-btn"
          onClick={onContinue}
        >
          Continue to HuliHoot
        </button>
        <button
          type="button"
          className="hoot-btn hoot-btn-quiet hoot-btn-block"
          data-testid="preview-open-guide-btn"
          onClick={onOpenGuide}
        >
          <HootIcon name="book" size={17} style={{ color: 'var(--hoot-accent)' }} />
          Open User Guide
        </button>
      </div>
    </Sheet>
  );
}
