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

/**
 * What the tests' system answers: whether the pointer is as `query` asks, and that less motion is asked for, so that
 * nothing fades. A dialog that fades out hides the page behind it from a test for as long, though the page already says
 * what came of it. Null when `query` asks about something else.
 */
export function systemIs(query: string): boolean | null {
  const [, pointed] = /\(pointer:\s*(coarse|fine)\)/.exec(query) ?? [];
  if (pointed) return (pointed === 'coarse') === pointer.coarse;
  const [, motion] = /\(prefers-reduced-motion:\s*(reduce|no-preference)\)/.exec(query) ?? [];
  return motion ? motion === 'reduce' : null;
}

/** `matchMedia` for a test that chooses the width: `width(query)` answers, but for the system's own (above). */
export function mediaOf(width: (query: string) => boolean): (query: string) => MediaQueryList {
  return (query) => answer(query, systemIs(query) ?? width(query));
}

/**
 * For `mediaOf`: a window `width` px wide, as every query about a width is answered. An `em` there is the size of the
 * browser's text, `text` px: 32 for someone who reads at 200%.
 */
export function windowOf(width: number, text = 16): (query: string) => boolean {
  return (query) => {
    const asked = [...query.matchAll(/\((min|max)-width:\s*([\d.]+)(px|em)\)/g)];
    const holds = ([, side, at, unit]: RegExpExecArray) => {
      const limit = Number(at) * (unit === 'em' ? text : 1);
      return side === 'min' ? width >= limit : width <= limit;
    };
    return asked.length > 0 && asked.every(holds);
  };
}
