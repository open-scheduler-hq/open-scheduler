/** A button that shows and hides a panel (a header menu): Escape, a click elsewhere and a navigation close it. */
import { createContext, type FocusEvent, type ReactNode, useContext, useEffect, useId, useRef, useState } from 'react';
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

/** Closes the menu around its caller (nothing outside one). */
const Close = createContext<() => void>(() => undefined);

/**
 * Closes the Disclosure the caller is in: an entry that opens a form in place, on its own, before the form takes the
 * focus. The focus leaving can't do it in Safari, where a clicked button gets no focus and the menu has none to lose.
 */
export function useCloseDisclosure(): () => void {
  return useContext(Close);
}

export function Disclosure(props: {
  label: ReactNode;
  ariaLabel?: string;
  className?: string;
  /** Whether it's open when first drawn (an admin tree's entry reopening its actions after a move). */
  initialOpen?: boolean;
  /**
   * Whether the focus leaving it for elsewhere on the page closes it (a row's menu, left by keyboard for the next row);
   * a dialog opened from it doesn't. An entry that opens a form closes it itself (`useCloseDisclosure`).
   */
  closeOnFocusOut?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(props.initialOpen ?? false);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const close = useRef(() => setOpen(false)).current;

  useOnNavigation(() => setOpen(false));

  useEffect(() => {
    if (!open) return;
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus();
    };
    // Read in the capture phase, before the click changes anything: a button the click replaces (a question asked in
    // place) has left the page by the time the click bubbles to the document, but was in the panel. A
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

  // Only to somewhere else: an entry the panel replaces (a question asked in place) leaves no element to go to.
  const left = (event: FocusEvent<HTMLDivElement>) => {
    const next = event.relatedTarget;
    if (next instanceof Element && !root.current?.contains(next) && !next.closest('dialog[open]')) setOpen(false);
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the focus leaving its entries bubbles here.
    <div
      ref={root}
      className={props.className ? `disclosure ${props.className}` : 'disclosure'}
      onBlur={props.closeOnFocusOut ? left : undefined}
    >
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
        <Close.Provider value={close}>{props.children}</Close.Provider>
      </div>
    </div>
  );
}
