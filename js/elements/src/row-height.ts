/**
 * The height of a row, from the page's `--os-row-height` (M11 spec §4). Bryntum lays its rows and bars out in pixels, so
 * CSS alone can't set it: a hidden element as high as the property says is measured, which takes any length (`48px`,
 * `3em`, a `calc()`) and notices when a rule of the page changes it, e.g. for a touch screen.
 */

/** Bryntum's own rows, for a page that takes its height back: the timeline's and the list's. */
export const TIMELINE_ROW = 60;
export const LIST_ROW = 45;

export class RowHeight {
  readonly #measured: HTMLElement;
  readonly #observer: ResizeObserver;
  #pixels: number | undefined;

  /** Watches the property in `frame`; `changed` runs with the new height, or `undefined` once the page sets none. */
  constructor(frame: HTMLElement, changed: (pixels: number | undefined) => void) {
    this.#measured = frame.ownerDocument.createElement('div');
    this.#measured.className = 'os-row-height';
    this.#measured.setAttribute('aria-hidden', 'true');
    frame.append(this.#measured);
    this.#observer = new ResizeObserver((entries) => {
      const box = entries[entries.length - 1]?.contentRect;
      if (!box || box.width === 0) return; // not laid out: hidden, or not in the page yet
      const pixels = whole(box.height);
      if (pixels === this.#pixels) return;
      this.#pixels = pixels;
      changed(pixels);
    });
    this.#observer.observe(this.#measured);
  }

  /** The page's height now, also for an element that is hidden still; `undefined` where it sets none. */
  read(): number | undefined {
    this.#pixels = whole(Number.parseFloat(getComputedStyle(this.#measured).height));
    return this.#pixels;
  }

  disconnect(): void {
    this.#observer.disconnect();
    this.#measured.remove();
  }
}

/** Whole pixels, as Bryntum measures its own rows. */
function whole(height: number): number | undefined {
  return height >= 1 ? Math.floor(height) : undefined;
}
