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

interface Hold extends Held {
  /** The address it stands at, when it has one of its own: it is drawn wherever that is part of the address. */
  address: string | null;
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

/** Whether what stands at `address` is still drawn at `next`: the same page, with nothing of its query gone. */
function within(address: string, next: URL): boolean {
  const own = new URL(address);
  if (own.origin !== next.origin || own.pathname !== next.pathname) return false;
  return [...own.searchParams].every(([name, value]) => next.searchParams.get(name) === value);
}

/** The dialogs in which something was entered that is lost at `next`. */
function lostAt(next: string): Hold[] {
  const to = new URL(next, window.location.href);
  return all.filter((hold) => hold.holds() && !(hold.address !== null && within(hold.address, to)));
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

function popped(event: PopStateEvent): void {
  const hold = all.at(-1);
  const to = entry();
  if (!hold || hold.at === null || to === null) return;
  // A form over another dialog, on the same entry: Back would close both.
  const over = hold.address === null && all.at(-2)?.at === hold.at;
  const steps = to - hold.at;
  if (steps === 0) {
    // Back again, which the router needn't hear of.
    if (over || all.some((each) => each.holds())) event.stopImmediatePropagation();
    return;
  }
  const lost = lostAt(window.location.href);
  if (!over && lost.length === 0) {
    // What is still drawn there goes on from there.
    const here = new URL(window.location.href);
    for (const each of all) {
      each.at = to;
      if (each.address !== null && !within(each.address, here)) each.address = here.href;
    }
    return;
  }
  event.stopImmediatePropagation();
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
 * While what calls it is drawn, Back asks as long as `holds()`. `addressed`: it always has an address of its own
 * (`useQueryDialog`), so that Back closes it and nothing under it.
 */
export function useHoldBack(held: Held, addressed = false): void {
  const now = useRef(held);
  now.current = held;
  const first = useRef(addressed);
  useEffect(() => {
    const hold: Hold = {
      holds: () => now.current.holds(),
      drop: () => now.current.drop(),
      ask: (go) => now.current.ask(go),
      close: () => now.current.close(),
      address: first.current ? window.location.href : null,
      at: entry(),
    };
    all.push(hold);
    return () => {
      all.splice(all.indexOf(hold), 1);
    };
  }, []);
}
