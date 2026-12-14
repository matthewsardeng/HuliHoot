import { X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import '../../styles/sheet.css';

export interface SheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: ReactNode;
}

function drawerDurationMs(element: Element): number {
  const raw = getComputedStyle(element).getPropertyValue('--duration-drawer').trim();
  const value = Number.parseFloat(raw);
  if (!Number.isFinite(value)) return 0;
  return raw.endsWith('ms') ? value : value * 1000;
}

export function Sheet({ open, onClose, title, description, children }: SheetProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const pressStartedOnScrim = useRef(false);
  const onCloseRef = useRef(onClose);
  const [rendered, setRendered] = useState(open);
  const titleId = useId();
  const descriptionId = useId();

  if (open && !rendered) setRendered(true);
  const closing = rendered && !open;

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const restoreFocus = () => {
      const opener = openerRef.current;
      openerRef.current = null;
      if (opener && opener.isConnected) opener.focus();
    };

    if (open) {
      if (!dialog.open) {
        const active = document.activeElement;
        openerRef.current = active instanceof HTMLElement ? active : null;
        if (typeof dialog.showModal === 'function') dialog.showModal();
        else dialog.setAttribute('open', '');
      }
      return;
    }

    if (!dialog.open) {
      setRendered(false);
      restoreFocus();
      return;
    }

    const timer = window.setTimeout(() => {
      dialog.close();
      setRendered(false);
      restoreFocus();
    }, drawerDurationMs(dialog));

    return () => window.clearTimeout(timer);
  }, [open, rendered]);

  useEffect(
    () => () => {
      const opener = openerRef.current;
      if (opener && opener.isConnected) opener.focus();
    },
    [],
  );

  if (!rendered) return null;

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
      onPointerDown={(event) => {
        pressStartedOnScrim.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        if (pressStartedOnScrim.current && event.target === event.currentTarget) onCloseRef.current();
        pressStartedOnScrim.current = false;
      }}
    >
      <div className="hoot-sheet-panel">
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
          <button type="button" className="hoot-icon-btn" aria-label="Close" onClick={() => onCloseRef.current()}>
            <X size={20} aria-hidden="true" />
          </button>
        </header>
        <div className="hoot-sheet-body">{children}</div>
      </div>
    </dialog>
  );
}
