/**
 * The grid of a booking type: where its bookings may start and end, in the workspace's zone (M2 spec §4.1), and how
 * the timeline snaps an edit to it before sending it (§10.4). The same rules as the server's `on_grid`: a time is on
 * the grid when its wall clock is a grid time (either occurrence of a repeated one), or when it's where a DST gap
 * moved a grid time it skipped.
 */
import type { BookingType, Granularity } from '../api/types';
import { instantOf, naiveMs } from './zone';

export interface Grid {
  granularity: Granularity;
  /** With `minute`: a divisor of 1440; ignored otherwise. */
  minuteStep: number;
}

const MINUTE_MS = 60_000;
const DAY_MS = 1440 * MINUTE_MS;
const GAP_SEARCH_MS = 3 * 60 * MINUTE_MS; // longer than any DST jump
const ANY: Grid = { granularity: 'any', minuteStep: 1 };

function mod(a: number, b: number): number {
  return ((a % b) + b) % b;
}

/** The grid's step in milliseconds of wall clock, or null for `any`. */
function stepMs(grid: Grid): number | null {
  switch (grid.granularity) {
    case 'minute':
      return Math.max(1, Math.trunc(grid.minuteStep)) * MINUTE_MS;
    case 'half_day':
      return DAY_MS / 2;
    case 'day':
      return DAY_MS;
    default:
      return null;
  }
}

function onStep(utc: number, step: number, zone: string): boolean {
  const naive = naiveMs(utc, zone);
  if (mod(mod(naive, DAY_MS), step) === 0) return true;
  if (mod(naive, MINUTE_MS) !== 0) return false;
  const earlier = utc - GAP_SEARCH_MS;
  const before = naiveMs(earlier, zone) - earlier;
  const after = naive - utc;
  if (after <= before) return false;
  const skipped = naive - (after - before); // the wall clock this time had before a gap moved it here
  return mod(mod(skipped, DAY_MS), step) === 0 && instantOf(skipped, zone) === utc;
}

/** The grid times around `utc`, as instants: the steps next to its wall clock, under each offset in force nearby. */
function neighbours(utc: number, step: number, zone: string): number[] {
  const span = step + GAP_SEARCH_MS;
  const offsets = new Set([utc - span, utc, utc + span].map((t) => naiveMs(t, zone) - t));
  const found = new Set<number>();
  for (const offset of offsets) {
    const wall = utc + offset;
    const floor = wall - mod(mod(wall, DAY_MS), step);
    for (const grid of [floor - step, floor, floor + step, floor + 2 * step]) {
      const candidate = grid - offset;
      if (onStep(candidate, step, zone)) found.add(candidate);
    }
  }
  return [...found].sort((a, b) => a - b);
}

/** The grid of a booking type. */
export function gridOf(type: Pick<BookingType, 'granularity' | 'minute_step'>): Grid {
  return { granularity: type.granularity, minuteStep: type.minute_step };
}

/** Whether `utc` is on the grid in `zone`. */
export function onGrid(utc: Date, grid: Grid, zone: string): boolean {
  const step = stepMs(grid);
  return step === null || onStep(utc.getTime(), step, zone);
}

/** The grid time nearest to `utc` in `zone`; a tie goes to the later one. */
export function roundToGrid(utc: Date, grid: Grid, zone: string): Date {
  const step = stepMs(grid);
  const time = utc.getTime();
  if (step === null) return new Date(time);
  let best = time;
  let distance = Number.POSITIVE_INFINITY;
  for (const candidate of neighbours(time, step, zone)) {
    const away = Math.abs(candidate - time);
    if (away < distance || (away === distance && candidate > best)) {
      best = candidate;
      distance = away;
    }
  }
  return new Date(best);
}

/**
 * An edit's times on the grid (spec §10.4): each endpoint that `moved` goes to its nearest grid time; one that didn't
 * stays as it is. If the end is then not after the start, it goes one step past the start, or, when only the start
 * moved, the start goes one step before the end.
 */
export function alignEdit(
  start: Date,
  end: Date,
  moved: { start: boolean; end: boolean },
  grid: Grid,
  zone: string,
): { start: Date; end: Date } {
  const step = stepMs(grid);
  if (step === null) return { start: new Date(start.getTime()), end: new Date(end.getTime()) };
  let from = moved.start ? roundToGrid(start, grid, zone).getTime() : start.getTime();
  let to = moved.end ? roundToGrid(end, grid, zone).getTime() : end.getTime();
  if (to <= from) {
    if (moved.start && !moved.end) {
      const earlier = neighbours(to, step, zone).filter((time) => time < to);
      from = earlier[earlier.length - 1] ?? to - step;
    } else {
      to = neighbours(from, step, zone).find((time) => time > from) ?? from + step;
    }
  }
  return { start: new Date(from), end: new Date(to) };
}

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}

/** The coarsest grid that every type's times lie on, for drawing new bookings: any type without a grid gives `any`. */
export function finestGrid(types: readonly Pick<BookingType, 'granularity' | 'minute_step'>[]): Grid {
  let minutes = 0;
  for (const type of types) {
    const step = stepMs(gridOf(type));
    if (step === null) return ANY;
    minutes = gcd(minutes, step / MINUTE_MS);
  }
  if (minutes === 0) return ANY;
  if (minutes === 1440) return { granularity: 'day', minuteStep: 1 };
  if (minutes === 720) return { granularity: 'half_day', minuteStep: 1 };
  return { granularity: 'minute', minuteStep: minutes };
}
