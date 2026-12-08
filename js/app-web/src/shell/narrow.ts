/**
 * The narrow breakpoint (Global Constraints): the elements' `NARROW_PX`, 600 px. The app keeps its own copy, since
 * importing the elements would load Bryntum on every page; a test pins the two together, and the stylesheet's.
 */
import { useSyncExternalStore } from 'react';

export const NARROW_PX = 600;
export const NARROW_QUERY = `(max-width: ${NARROW_PX - 0.02}px)`;

function query(): MediaQueryList | null {
  return typeof window === 'undefined' || !window.matchMedia ? null : window.matchMedia(NARROW_QUERY);
}

/** Whether the window is narrower than 600 px, following it as it changes. */
export function useNarrow(): boolean {
  return useSyncExternalStore(
    (changed) => {
      const list = query();
      list?.addEventListener('change', changed);
      return () => list?.removeEventListener('change', changed);
    },
    () => query()?.matches ?? false,
    () => false,
  );
}
