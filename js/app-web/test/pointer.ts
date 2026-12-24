/**
 * What the tests' browser is pointed at with: a finger, unless a test says `mouse()` (controls.ts). The app's lists,
 * days and times are the system's own controls with a finger, and MUI's with a mouse (`src/ui/pointer.ts`).
 */
export const pointer = { coarse: true };

/** A `MediaQueryList` that answers `matches` and never changes. */
export function answer(query: string, matches: boolean): MediaQueryList {
  return {
    matches,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  };
}

/** Whether the pointer is as `query` asks; null when it asks about something else. */
export function pointerIs(query: string): boolean | null {
  const [, asked] = /\(pointer:\s*(coarse|fine)\)/.exec(query) ?? [];
  if (!asked) return null;
  return (asked === 'coarse') === pointer.coarse;
}

/** `matchMedia` for a test that chooses the width: `width(query)` answers, but for the pointer (above). */
export function mediaOf(width: (query: string) => boolean): (query: string) => MediaQueryList {
  return (query) => answer(query, pointerIs(query) ?? width(query));
}
