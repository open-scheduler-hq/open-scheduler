/**
 * Whether an element is narrow (M5 spec §16.1): under 600 px wide, as a phone's screen or a page's side column. The
 * element's own width decides, not the window's, so a timeline in a narrow column of a wide page is narrow too.
 * A class, not CSS container queries: `container-type: inline-size` would make a shrink-to-fit host's width 0.
 */
export const NARROW_PX = 600;

export class Narrow {
  readonly #observer: ResizeObserver;
  #narrow: boolean;

  /**
   * Watches `target`'s width; `changed` runs when it crosses 600 px. `shown` is whether the element shows narrow now:
   * the first width is compared with it, so an element put back in a wide place after it was narrow widens (review I5),
   * and one that starts wide gets no call.
   */
  constructor(target: Element, changed: (narrow: boolean) => void, shown = false) {
    this.#narrow = shown;
    this.#observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      const width = entry?.contentRect.width ?? 0;
      if (width === 0) return; // not laid out: hidden, or not in the page yet
      const narrow = width < NARROW_PX;
      if (narrow === this.#narrow) return;
      this.#narrow = narrow;
      changed(narrow);
    });
    this.#observer.observe(target);
  }

  get narrow(): boolean {
    return this.#narrow;
  }

  disconnect(): void {
    this.#observer.disconnect();
  }
}
