/**
 * Keeps what was entered in a dialog from being dropped by a way that leads away from it: the browser's Back and Forward,
 * and a link (`heldFrom`). Also where another dialog stands over it: that one asks.
 *
 * On Back, the browser has moved already when it says so: this goes back to where the reader was before the router hears
 * of it, and lets the page ask. The router's own blocker (`useBlocker`) needs a router that loads the pages' data, which
 * this app doesn't have.
 */
import { useEffect, useRef } from 'react';

interface Held {
  /** Whether something would be lost now. */
  holds(): boolean;
  /** From here on, nothing holds: the reader said "Discard". */
  drop(): void;
  /** Asks, for this one and for those under it; `go` does what was held. */
  ask(go: () => void): void;
  /** Closes this one alone, asking first when something was entered in it. */
  close(): void;
}

/** The part of the query that opens a dialog (`useQueryDialog`), such as `booking` and its id. */
export type OwnAddress = readonly [name: string, value: string];

interface Hold extends Held {
  /** What opens it, when it has an address of its own: it is drawn wherever that is part of the address. */
  own: OwnAddress | null;
  /** The entry of the history the window is on. */
  at: number | null;
}

/** The last one is the one on top. */
const all: Hold[] = [];

/** The router's number of the history's entry the window is on. */
function entry(): number | null {
  const index = (window.history.state as { idx?: unknown } | null)?.idx;
  return typeof index === 'number' ? index : null;
}

/** Whether a dialog is still drawn at `next`, whatever else changes in the address. */
function drawnAt({ own }: Hold, next: URL): boolean {
  return own !== null && next.searchParams.get(own[0]) === own[1];
}

/** The dialogs in which something was entered that is lost at `next`. */
function lostAt(next: string): Hold[] {
  const to = new URL(next, window.location.href);
  return all.filter((hold) => hold.holds() && !drawnAt(hold, to));
}

/** What to do once the reader said "Discard" to a link to `next`; null when nothing is lost there. */
export function heldFrom(next: string): ((go: () => void) => void) | null {
  const lost = lostAt(next);
  if (lost.length === 0) return null;
  return (go) => {
    for (const hold of lost) hold.drop();
    go();
  };
}

/** Whether the browser is on its way back to where the reader was. */
let returning = false;

function popped(event: PopStateEvent): void {
  const back = returning;
  returning = false;
  const hold = all.at(-1);
  const to = entry();
  if (!hold || hold.at === null || to === null) return;
  // A form over another dialog, on the same entry: Back would close both.
  const over = hold.own === null && all.at(-2)?.at === hold.at;
  const steps = to - hold.at;
  if (steps === 0) {
    // Back again, which the router needn't hear of.
    if (back) event.stopImmediatePropagation();
    return;
  }
  const lost = lostAt(window.location.href);
  if (!over && lost.length === 0) {
    // What is still drawn there goes on from there.
    for (const each of all) each.at = to;
    return;
  }
  event.stopImmediatePropagation();
  returning = true;
  window.history.go(-steps);
  if (over) hold.close();
  else
    hold.ask(() => {
      for (const each of lost) each.drop();
      window.history.go(steps);
    });
}

// Before the router's own listener. Chromium goes by the order in which the window's were added, whatever their phase,
// so main.tsx imports this first; the others go by the phase.
if (typeof window !== 'undefined') window.addEventListener('popstate', popped, true);

/**
 * While what calls it is drawn, Back asks as long as `holds()`. `own`: what in the query opens it, so that Back closes it
 * and nothing under it. It stays the same as long as the dialog does.
 */
export function useHoldBack(held: Held, own?: OwnAddress): void {
  const now = useRef(held);
  now.current = held;
  const first = useRef(own);
  useEffect(() => {
    const hold: Hold = {
      holds: () => now.current.holds(),
      drop: () => now.current.drop(),
      ask: (go) => now.current.ask(go),
      close: () => now.current.close(),
      own: first.current ?? null,
      at: entry(),
    };
    all.push(hold);
    return () => {
      all.splice(all.indexOf(hold), 1);
    };
  }, []);
}
