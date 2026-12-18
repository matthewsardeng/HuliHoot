import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import '../../styles/sheet.css';
import { HootIcon } from '../icons/HootIcon';

export interface SheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  variant?: 'sheet' | 'modal';
  children: ReactNode;
}

type SheetPhase = 'entering' | 'open' | 'closing';

const SHEET_TRANSITION_MS = 180;
const CLOSE_FALLBACK_MS = SHEET_TRANSITION_MS + 80;

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'summary',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

const useIsoLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

// Open sheets in stacking order; only the topmost one handles Escape and Tab.
const sheetStack: symbol[] = [];

function setAppInert(inert: boolean): void {
  const app = document.querySelector<HTMLElement>('.hoot-app');
  if (!app) return;
  if (inert) app.setAttribute('inert', '');
  else app.removeAttribute('inert');
}

function focusableWithin(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => el.getClientRects().length > 0 && !el.closest('[inert]'),
  );
}

export function Sheet({ open, onClose, title, description, variant = 'sheet', children }: SheetProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  const [mounted, setMounted] = useState(open);
  const [phase, setPhase] = useState<SheetPhase>('entering');
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useIsoLayoutEffect(() => {
    if (open) {
      if (!mounted) {
        setPhase('entering');
        setMounted(true);
      } else if (phase === 'closing') {
        setPhase('open');
      }
      return;
    }
    if (mounted && phase !== 'closing') setPhase('closing');
  }, [open, mounted, phase]);

  useEffect(() => {
    if (!mounted || phase !== 'entering') return;
    let second = 0;
    const first = window.requestAnimationFrame(() => {
      second = window.requestAnimationFrame(() => setPhase('open'));
    });
    return () => {
      window.cancelAnimationFrame(first);
      window.cancelAnimationFrame(second);
    };
  }, [mounted, phase]);

  useEffect(() => {
    if (phase !== 'closing') return;
    const timer = window.setTimeout(() => setMounted(false), CLOSE_FALLBACK_MS);
    return () => window.clearTimeout(timer);
  }, [phase]);

  useIsoLayoutEffect(() => {
    if (!mounted) return;
    const token = Symbol('sheet');
    const active = document.activeElement;
    const opener = active instanceof HTMLElement ? active : null;

    sheetStack.push(token);
    setAppInert(true);
    panelRef.current?.focus({ preventScroll: true });

    const onKeyDown = (event: KeyboardEvent) => {
      if (sheetStack[sheetStack.length - 1] !== token) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const panel = panelRef.current;
      if (!panel) return;
      const focusable = focusableWithin(panel);
      if (focusable.length === 0) {
        event.preventDefault();
        panel.focus({ preventScroll: true });
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const current = document.activeElement;
      const inside = current instanceof Node && panel.contains(current);
      if (event.shiftKey && (current === first || current === panel || !inside)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (current === last || !inside)) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);

    return () => {
      document.removeEventListener('keydown', onKeyDown);
      const index = sheetStack.indexOf(token);
      if (index !== -1) sheetStack.splice(index, 1);
      if (sheetStack.length === 0) setAppInert(false);
      if (opener && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [mounted]);

  if (!mounted) return null;

  const sheet = (
    <div
      className={variant === 'modal' ? 'hoot-sheet hoot-sheet-modal' : 'hoot-sheet'}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      data-phase={phase}
    >
      <div
        className="hoot-sheet-backdrop"
        aria-hidden="true"
        onClick={() => onCloseRef.current()}
      />
      <div
        ref={panelRef}
        className="hoot-sheet-panel"
        tabIndex={-1}
        onTransitionEnd={(event) => {
          if (
            phase === 'closing' &&
            event.target === event.currentTarget &&
            event.propertyName === 'opacity'
          ) {
            setMounted(false);
          }
        }}
      >
        <header className="hoot-sheet-header">
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="hoot-sheet-title">
              {title}
            </h2>
            {description ? (
              <p id={descriptionId} className="hoot-muted hoot-small m-0 mt-1">
                {description}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            className="hoot-icon-btn"
            aria-label="Close"
            onClick={() => onCloseRef.current()}
          >
            <HootIcon name="close" size={20} jiggle />
          </button>
        </header>
        <div className="hoot-sheet-body">{children}</div>
      </div>
    </div>
  );

  return typeof document === 'undefined' ? sheet : createPortal(sheet, document.body);
}
