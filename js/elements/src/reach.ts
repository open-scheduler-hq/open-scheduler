/**
 * The ground a narrow bar answers the pointer over (`--os-bar-reach`): an hour is 4 px of a week, too little to point
 * at. The bar stays as wide as its time; around it, some of the free ground belongs to it too, never any of the bar
 * beside it.
 */

/** A bar's time, in milliseconds. */
export interface Span {
  start: number;
  end: number;
}

/** How much of the free time beside a bar is nearer to it than to the next bar of its row. */
export interface Ground {
  before: number;
  after: number;
}

/**
 * For a bar of the row of `bars`, half of the gap on each side, `Infinity` where no bar follows. Bars that overlap it
 * lie on lines of their own, above or below. The row's times are read and sorted once: a year's row can hold a
 * thousand bars, and each asks.
 */
export function nearer(bars: Iterable<Span>): (bar: Span) => Ground {
  const timed = [...bars].filter((bar) => Number.isFinite(bar.start) && Number.isFinite(bar.end));
  const starts = timed.map((bar) => bar.start).sort((a, b) => a - b);
  const ends = timed.map((bar) => bar.end).sort((a, b) => a - b);
  return (bar) => {
    const last = ends[firstWhere(ends, (end) => end > bar.start) - 1] ?? Number.NEGATIVE_INFINITY;
    const next = starts[firstWhere(starts, (start) => start >= bar.end)] ?? Number.POSITIVE_INFINITY;
    return { before: (bar.start - last) / 2, after: (next - bar.end) / 2 };
  };
}

/** Where in the rising `times` the first one is that `holds`, which all after it do too; their number without one. */
function firstWhere(times: readonly number[], holds: (time: number) => boolean): number {
  let [from, to] = [0, times.length];
  while (from < to) {
    const middle = (from + to) >> 1;
    if (holds(times[middle] as number)) to = middle;
    else from = middle + 1;
  }
  return from;
}

/** Pixels of a page's property, which has to be a length in them (`24px`); 0 for anything else. */
export function pixels(value: string): number {
  const found = /^(\d*\.?\d+)px$/.exec(value.trim());
  return found ? Number(found[1]) : 0;
}
