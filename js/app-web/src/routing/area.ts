/**
 * A part of the app whose script comes when it is needed: an area of pages (on-demand.tsx), the texts of a language
 * (i18n/texts.ts). It is asked for once, however many wait for it; a failure isn't kept, so it can be asked for again.
 */

/** What Vite says on the window when a part of the app is missing (shell/new-version.tsx shows a banner for it). */
export const PRELOAD_ERROR = 'vite:preloadError';

/** How many parts are being asked for here. */
let asked = 0;

/**
 * Who asks for a part here says itself what is wrong when it can't come, so the banner stays away meanwhile. Listened
 * to from the start, so before the banner: a browser asks the window's listeners in the order they came, whatever
 * phase they are for.
 */
window.addEventListener(PRELOAD_ERROR, (event) => {
  if (asked === 0) return;
  event.preventDefault();
  event.stopImmediatePropagation();
});

export interface Area<Part> {
  /** The part, once it is here. */
  here(): Part | null;
  /** Asks once however many wait for it; after a failure, again. */
  bring(): Promise<Part>;
}

export function areaOf<Part extends object>(load: () => Promise<Part | undefined>): Area<Part> {
  let here: Part | null = null;
  let coming: Promise<Part> | null = null;
  async function ask(): Promise<Part> {
    asked += 1;
    try {
      const part = await load();
      // What Vite's import gives once somebody has said that the missing part is dealt with.
      if (!part) throw new Error("a part of the app didn't load");
      here = part;
      return part;
    } finally {
      asked -= 1;
      coming = null;
    }
  }
  return {
    here: () => here,
    bring: () => {
      coming ??= ask();
      return coming;
    },
  };
}
