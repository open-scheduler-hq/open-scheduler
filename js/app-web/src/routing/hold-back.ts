/**
 * Keeps the browser's Back (and Forward) from dropping what was entered. The browser has moved already when it says so:
 * this goes back to where the reader was before the router hears of it, and lets the page ask. The router's own blocker
 * (`useBlocker`) needs a router that loads the pages' data, which this app doesn't have.
 */
import { useEffect, useRef } from 'react';

interface Hold {
  /** Whether something would be lost now. */
  holds(): boolean;
  /** Asks; `go` does what was held, once nothing holds any more. Null: Back only closes this one, over another. */
  ask(go: (() => void) | null): void;
  /** Whether it has an address of its own, which the step before doesn't have: Back closes it and nothing under it. */
  addressed: boolean;
  /** The entry of the history it is on. */
  at: number | null;
}

/** The last one is the one on top. */
const all: Hold[] = [];

/** The router's number of the history's entry the window is on. */
function entry(): number | null {
  const index = (window.history.state as { idx?: unknown } | null)?.idx;
  return typeof index === 'number' ? index : null;
}

function popped(event: PopStateEvent): void {
  const hold = all.at(-1);
  // A form over another dialog, on the same entry: Back would close both.
  const over = hold !== undefined && !hold.addressed && all.at(-2)?.at === hold.at;
  const to = entry();
  if (!hold || hold.at === null || to === null) return;
  if (!over && !hold.holds()) {
    // What is still drawn there goes on from there.
    for (const each of all) each.at = to;
    return;
  }
  event.stopImmediatePropagation();
  const steps = to - hold.at;
  if (steps === 0) return; // back again
  window.history.go(-steps);
  hold.ask(over ? null : () => window.history.go(steps));
}

// Before the router's own listener. Chromium goes by the order in which the window's were added, whatever their phase,
// so main.tsx imports this first; the others go by the phase.
if (typeof window !== 'undefined') window.addEventListener('popstate', popped, true);

/** While what calls it is drawn, Back asks (`ask`) as long as `holds()`. `addressed` stays what it was at first. */
export function useHoldBack(holds: () => boolean, ask: Hold['ask'], addressed = false): void {
  const now = useRef({ holds, ask });
  now.current = { holds, ask };
  const first = useRef(addressed);
  useEffect(() => {
    const hold: Hold = {
      holds: () => now.current.holds(),
      ask: (go) => now.current.ask(go),
      addressed: first.current,
      at: entry(),
    };
    all.push(hold);
    return () => {
      all.splice(all.indexOf(hold), 1);
    };
  }, []);
}
