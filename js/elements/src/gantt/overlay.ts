/**
 * The today line and the marked periods (M12 spec §5.1): layers of our own in the time axis, as Bryntum's free tier has
 * none. They lie over the rows and under the links and bars, scroll with them, and let every click through.
 */

/** How high the name of today is, in pixels, and that of a period. */
const LABEL = 18;
/** Names of periods go above one another in so many lanes at most. */
const LANES = 3;
/** The widest a period's name gets, in pixels. */
const WIDEST = 240;

/** A period on the time axis, in pixels. */
export interface Mark {
  left: number;
  right: number;
  name: string;
}

/** About how wide a name is drawn: measured, it would cost a layout for each. */
function roughly(name: string): number {
  let width = 14; // its padding and its edge
  for (const letter of name) width += letter > '\u1100' ? 13 : 7; // Chinese, Japanese and Korean are wider
  return Math.min(width, WIDEST);
}

/**
 * In which lane the name of each period stands, and how much room it has there; `marks` by their start. A name may be
 * longer than its period, and moves along in it while the chart is scrolled: no other stands where it can be. Without a
 * free lane the name that is over first is cut off.
 */
export function lanes(marks: readonly Mark[]): { lane: number; room: number }[] {
  const ends: number[] = [];
  const last: { left: number; place: { room: number } }[] = [];
  return marks.map(({ left, right, name }) => {
    const free = ends.findIndex((end) => end <= left);
    const lane = free >= 0 ? free : ends.length < LANES ? ends.length : ends.indexOf(Math.min(...ends));
    const before = last[lane];
    if (before) before.place.room = left - before.left;
    const place = { lane, room: Number.POSITIVE_INFINITY };
    last[lane] = { left, place };
    ends[lane] = Math.max(right, left + roughly(name));
    return place;
  });
}

/** A period as it's drawn. Where the axis ends before the period does, it has no edge. */
export interface Band extends Mark {
  id: string;
  color: string | undefined;
  starts: boolean;
  ends: boolean;
}

/**
 * The marked periods: a band behind the bars of each, over the whole height, and its name in the header, under the
 * dates, where it covers neither them nor a bar. Screen readers get a list of their own (`os-gantt.ts`).
 */
export class Periods {
  /** In the time axis, and in its header. */
  readonly bands: HTMLElement;
  readonly names: HTMLElement;
  readonly #chart: HTMLElement;
  #drawn = '';

  /** `chart` is told how many lanes of names there are (`--osg-lanes`): its header is higher by them. */
  constructor(chart: HTMLElement) {
    const layer = (className: string) => {
      const made = chart.ownerDocument.createElement('div');
      made.className = className;
      made.setAttribute('aria-hidden', 'true');
      return made;
    };
    this.#chart = chart;
    this.bands = layer('osg-overlay');
    this.names = layer('osg-period-names');
  }

  /** Draws the periods, by their start, on an axis `width` pixels wide. */
  draw(bands: readonly Band[], width: number): void {
    const drawn = JSON.stringify([bands, width]);
    if (drawn === this.#drawn) return;
    this.#drawn = drawn;
    const places = lanes(bands);
    const make = (className: string, { id, left, right, color, starts, ends }: Band) => {
      const made = this.#chart.ownerDocument.createElement('div');
      made.className = className;
      made.dataset.period = id;
      made.classList.toggle('osg-from-before', !starts);
      made.classList.toggle('osg-goes-on', !ends);
      made.style.insetInlineStart = `${left}px`;
      made.style.width = `${right - left}px`;
      if (color) made.style.setProperty('--osg-own', color);
      return made;
    };
    this.bands.replaceChildren(...bands.map((band) => make('osg-period', band)));
    this.names.replaceChildren(
      ...bands.map((band, n) => {
        const { lane = 0, room = WIDEST } = places[n] ?? {};
        const made = make('osg-period-name', band);
        made.style.top = `${lane * LABEL}px`;
        const name = this.#chart.ownerDocument.createElement('span');
        name.style.maxWidth = `${Math.min(room, WIDEST)}px`;
        name.textContent = band.name;
        made.append(name);
        return made;
      }),
    );
    this.names.style.width = `${width}px`;
    this.#chart.style.setProperty('--osg-lanes', String(Math.max(0, ...places.map(({ lane }) => lane + 1))));
  }
}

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
