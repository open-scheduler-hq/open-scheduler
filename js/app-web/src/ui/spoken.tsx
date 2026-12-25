/**
 * The text of a live region (`role="status"`), put in so that a screen reader reads it out. Two kinds of text it would
 * miss: one that comes while the page is covered (a dialog hides all behind it from a screen reader, also still at the
 * moment it closes with what it did being said), and often one that comes into the page together with its region. Such
 * a text shows at once, as any other, but is kept from the screen reader; it's put in anew, for it, once the region
 * has been in the open for a moment. A button stands beside such a text, not in it: it would be kept from the screen
 * reader as well.
 */
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';

const LOOK_MS = 50;
/** How often in a row the region must be seen in the open: a screen reader learns of it before its text comes. */
const LOOKS = 2;

/** Whether what stands around `text` is hidden from a screen reader. */
const covered = (text: Element | null) => !!text?.parentElement?.closest('[aria-hidden="true"], [inert]');

export function Spoken(props: { children?: ReactNode }) {
  const { children } = props;
  const place = useRef<HTMLSpanElement>(null);
  const before = useRef('');
  const since = useRef<number | null>(null);
  const [held, setHeld] = useState(false);

  // Before the browser draws, and before a dialog that goes in the same step uncovers the page.
  useLayoutEffect(() => {
    const now = performance.now();
    since.current ??= now;
    const text = place.current?.textContent ?? '';
    if (text === before.current) return;
    before.current = text;
    const isNew = now - since.current < LOOK_MS * LOOKS;
    if (text && (isNew || covered(place.current))) setHeld(true);
  });

  useEffect(() => {
    if (!held) return;
    let seen = 0;
    const timer = window.setInterval(() => {
      seen = covered(place.current) ? 0 : seen + 1;
      if (seen === LOOKS) setHeld(false);
    }, LOOK_MS);
    return () => window.clearInterval(timer);
  }, [held]);

  // Nothing to say leaves the region empty (`:empty` takes its room away).
  if (children === null || children === undefined || typeof children === 'boolean' || children === '') return null;
  return (
    // The key puts the text in anew: one that is only uncovered isn't always read out.
    <span key={held ? 'held' : 'given'} ref={place} aria-hidden={held || undefined} style={{ display: 'contents' }}>
      {children}
    </span>
  );
}
