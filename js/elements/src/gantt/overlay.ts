/**
 * The today line (M12 spec §5.1): a layer of our own in the time axis, as Bryntum's free tier has none. It lies over
 * the rows and under the links and bars, scrolls with them, and lets every click through.
 */

/** How high its name is, in pixels. */
const LABEL = 18;

export class TodayLine {
  /** Under the bars: the line. Over them: its name, which would otherwise be half covered now and then. */
  readonly elements: readonly [HTMLElement, HTMLElement];
  readonly #line: HTMLElement;
  /** At the bottom of the view: at the top it would cover a plan's first bars. */
  readonly #label: HTMLElement;

  /** Where the line is, and how far the chart is scrolled sideways. */
  #at = 0;
  #scrolled = 0;

  constructor(document: Document) {
    const layer = (className: string, child: HTMLElement) => {
      const made = document.createElement('div');
      made.className = className;
      made.setAttribute('aria-hidden', 'true');
      made.append(child);
      return made;
    };
    this.#line = document.createElement('div');
    this.#line.className = 'osg-today';
    this.#label = document.createElement('span');
    this.#label.className = 'osg-today-label';
    this.elements = [layer('osg-overlay', this.#line), layer('osg-overlay osg-overlay-top', this.#label)];
  }

  /** Puts its name at the bottom of what is in view: `bottom` pixels down the rows. */
  foot(bottom: number): void {
    this.#label.style.top = `${Math.max(0, bottom - LABEL)}px`;
  }

  /** The chart is scrolled `left` pixels sideways: a name that would be cut off at its edge isn't shown. */
  view(left: number): void {
    this.#scrolled = left;
    this.#label.style.visibility = this.#at < left ? 'hidden' : '';
  }

  /** Draws it from `left`, `width` wide (a day, or nothing for a moment); `undefined`: today isn't on the axis. */
  draw(left: number | undefined, width: number, label: string): void {
    for (const part of [this.#line, this.#label]) {
      part.hidden = left === undefined;
      part.style.insetInlineStart = `${left ?? 0}px`;
    }
    this.#line.style.width = `${width}px`;
    this.#label.textContent = label;
    this.#at = left ?? 0;
    this.view(this.#scrolled);
  }
}
