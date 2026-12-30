/**
 * The height of a row, from the page's `--os-row-height` (M11 spec §4), and the width of a timeline's name column.
 * Bryntum lays its rows and bars out in pixels, so CSS alone can't set them: a hidden element as high as the property
 * says is measured, which takes any length (`48px`, `3em`, a `calc()`) and notices when a rule of the page changes it,
 * e.g. for a touch screen, or a reader who set a larger text.
 */

/** Bryntum's own rows, for a page that takes its height back: the timeline's and the list's. */
export const TIMELINE_ROW = 60;
export const LIST_ROW = 45;

/** A length of the stylesheet's, on a hidden element of its own: how many pixels it is now, and once it changes. */
class Measured {
  readonly #measured: HTMLElement;
  readonly #side: 'height' | 'width';
  readonly #observer: ResizeObserver;
  #pixels: number | undefined;

  constructor(frame: HTMLElement, name: string, side: 'height' | 'width', changed: (pixels?: number) => void) {
    this.#side = side;
    this.#measured = frame.ownerDocument.createElement('div');
    this.#measured.className = name;
    this.#measured.setAttribute('aria-hidden', 'true');
    frame.append(this.#measured);
    this.#observer = new ResizeObserver((entries) => {
      const box = entries[entries.length - 1]?.contentRect;
      if (!box || box.width === 0) return; // not laid out: hidden, or not in the page yet
      const pixels = whole(box[side]);
      if (pixels === this.#pixels) return;
      this.#pixels = pixels;
      changed(pixels);
    });
    this.#observer.observe(this.#measured);
  }

  /**
   * The length now, for whoever applies it: `changed` doesn't tell it again. Also for an element that is hidden still;
   * `undefined` where it is none.
   */
  read(): number | undefined {
    this.#pixels = this.peek();
    return this.#pixels;
  }

  /** The length now, for whoever only looks: `changed` tells it still. */
  peek(): number | undefined {
    return whole(Number.parseFloat(getComputedStyle(this.#measured)[this.#side]));
  }

  disconnect(): void {
    this.#observer.disconnect();
    this.#measured.remove();
  }
}

/** The page's `--os-row-height`, or in a timeline without one what its text needs; in a list without one, none. */
export class RowHeight extends Measured {
  /** `changed` runs with the new height, or `undefined` once there is none. */
  constructor(frame: HTMLElement, changed: (pixels?: number) => void) {
    super(frame, 'os-row-height', 'height', changed);
  }
}

/** The width of a timeline's name column: what its text needs, as far as the element has room for it. */
export class NameWidth extends Measured {
  constructor(frame: HTMLElement, changed: (pixels?: number) => void) {
    super(frame, 'os-name-width', 'width', changed);
  }
}

/** The timeline's own text: how high it is. */
export class TextSize extends Measured {
  constructor(frame: HTMLElement, changed: (pixels?: number) => void) {
    super(frame, 'os-text-size', 'width', changed);
  }
}

/** Whole pixels, as Bryntum measures its own rows. */
function whole(length: number): number | undefined {
  return length >= 1 ? Math.floor(length) : undefined;
}
