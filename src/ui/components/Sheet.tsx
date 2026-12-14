import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import '../../styles/sheet.css';
import { HootIcon } from '../icons/HootIcon';

export interface SheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: ReactNode;
}

const useIsoLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

function drawerDurationMs(element: Element): number {
  if (typeof window === 'undefined') return 0;
  const raw = getComputedStyle(element).getPropertyValue('--duration-drawer').trim();
  const value = Number.parseFloat(raw);
  if (!Number.isFinite(value)) return 280;
  return raw.endsWith('ms') ? value : value * 1000;
}

export function Sheet({ open, onClose, title, description, children }: SheetProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  const [mounted, setMounted] = useState(open);
  const [closing, setClosing] = useState(false);
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const finishClose = () => {
    const dialog = dialogRef.current;
    if (dialog && dialog.open && typeof dialog.close === 'function') {
      dialog.close();
    }
    setClosing(false);
    setMounted(false);
    const opener = openerRef.current;
    openerRef.current = null;
    if (opener && opener.isConnected) opener.focus();
  };

  // Sync mount/close state and call showModal() synchronously before paint
  useIsoLayoutEffect(() => {
    if (open) {
      if (!mounted) {
        setMounted(true);
        setClosing(false);
        return;
      }
      setClosing(false);
      const dialog = dialogRef.current;
      if (dialog && !dialog.open) {
        const active = document.activeElement;
        openerRef.current = active instanceof HTMLElement ? active : null;
        if (typeof dialog.showModal === 'function') {
          dialog.showModal();
        } else {
          dialog.setAttribute('open', '');
        }
      }
      return;
    }

    if (!mounted) return;

    const dialog = dialogRef.current;
    if (!dialog || !dialog.open) {
      finishClose();
      return;
    }

    setClosing(true);
    const duration = drawerDurationMs(dialog);
    if (duration <= 0) {
      finishClose();
      return;
    }

    const fallbackTimer = window.setTimeout(() => {
      finishClose();
    }, duration + 60);

    return () => window.clearTimeout(fallbackTimer);
  }, [open, mounted]);

  // Clean body scroll lock without collapsing mobile dvh on <html>
  useEffect(() => {
    if (!mounted || typeof document === 'undefined') return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [mounted]);

  useEffect(
    () => () => {
      const opener = openerRef.current;
      if (opener && opener.isConnected) opener.focus();
    },
    [],
  );

  if (!mounted) return null;

  return (
    <dialog
      ref={dialogRef}
      className="hoot-sheet"
      data-closing={closing ? 'true' : undefined}
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      onCancel={(event) => {
        event.preventDefault();
        onCloseRef.current();
      }}
      onClose={() => {
        if (open) onCloseRef.current();
      }}
    >
      <div
        className="hoot-sheet-backdrop"
        aria-hidden="true"
        onClick={() => onCloseRef.current()}
      />
      <div
        className="hoot-sheet-panel"
        onAnimationEnd={(event) => {
          if (closing && event.target === event.currentTarget) {
            finishClose();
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
    </dialog>
  );
}
