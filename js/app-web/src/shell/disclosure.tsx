/** A button that shows and hides a panel (a header menu): Escape, a click elsewhere and a navigation close it. */
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { useLocation } from 'react-router';

/**
 * Runs `handler` after each navigation (a new location), never when first drawn: a menu opened before the page's
 * effects ran would close again.
 */
export function useOnNavigation(handler: () => void): void {
  const location = useLocation();
  const seen = useRef(location.key);
  const run = useRef(handler);
  run.current = handler;
  useEffect(() => {
    if (seen.current === location.key) return;
    seen.current = location.key;
    run.current();
  }, [location.key]);
}

export function Disclosure(props: {
  label: ReactNode;
  ariaLabel?: string;
  className?: string;
  /** Whether it's open when first drawn (an admin tree's entry reopening its actions after a move). */
  initialOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(props.initialOpen ?? false);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useOnNavigation(() => setOpen(false));

  useEffect(() => {
    if (!open) return;
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus();
    };
    // Read in the capture phase, before the click changes anything: a button the click replaces (a question asked in
    // place) has left the page by the time the click bubbles to the document, but was in the panel (review I1). A
    // click in an open modal dialog (one opened from the panel) isn't elsewhere either: the panel stays, so the
    // dialog gives the focus back into it.
    const click = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target && (root.current?.contains(target) || target.closest('dialog[open]'))) return;
      setOpen(false);
    };
    document.addEventListener('keydown', key);
    document.addEventListener('click', click, true);
    return () => {
      document.removeEventListener('keydown', key);
      document.removeEventListener('click', click, true);
    };
  }, [open]);

  return (
    <div ref={root} className={props.className ? `disclosure ${props.className}` : 'disclosure'}>
      <button
        ref={button}
        type="button"
        className="disclosure-button"
        aria-expanded={open}
        aria-controls={id}
        aria-label={props.ariaLabel}
        onClick={() => setOpen((value) => !value)}
      >
        {props.label}
      </button>
      <div id={id} className="disclosure-panel" hidden={!open}>
        {props.children}
      </div>
    </div>
  );
}
