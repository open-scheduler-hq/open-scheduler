/**
 * The booking form's times (M5 spec §4.3): what its pickers show for an instant, and the instant a picked value means,
 * by the type's granularity. Day and half-day types are picked in the workspace's zone, where their grid is (M2 spec
 * §10.4); a Berlin day can't be named by dates in Los Angeles. Times of day are picked in the display zone.
 */
import type { Granularity } from '../api/types';
import type { DaysOf } from '../i18n';
import { alignEdit, type Grid } from '../time/grid';
import { instantOf, naiveMs } from '../time/zone';

/** A picker's value: a date (`YYYY-MM-DD`), with the half of the day for `half_day` and the time (`HH:MM`) else. */
export interface PickerValue {
  readonly date: string;
  readonly half?: 'am' | 'pm';
  readonly time?: string;
}

export type Edge = 'start' | 'end';

const DAY_MS = 86_400_000;

function pad(value: number, width = 2): string {
  return String(value).padStart(width, '0');
}

/** `YYYY-MM-DD` of a naive time (a number whose UTC fields are a wall clock). */
function dateOf(naive: number): string {
  const day = new Date(naive);
  const year = day.getUTCFullYear();
  return `${year < 0 ? '-' : ''}${pad(Math.abs(year), 4)}-${pad(day.getUTCMonth() + 1)}-${pad(day.getUTCDate())}`;
}

/** The naive midnight of a `YYYY-MM-DD` date. */
function midnight(date: string): number {
  const match = /^(-?\d{4,})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) throw new RangeError(`not a date: ${date}`);
  const day = new Date(0);
  day.setUTCFullYear(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return day.getTime();
}

/** Whether a granularity is picked as days, in the workspace's zone. */
export function picksDays(granularity: Granularity): boolean {
  return granularity === 'day' || granularity === 'half_day';
}

/** Whose days a type books: its workspace's (`zone`), or null for a type of times. */
export function daysOfType(granularity: string | undefined, zone: string | undefined): DaysOf | null {
  const halves = granularity === 'half_day';
  return (granularity === 'day' || halves) && zone ? { zone, halves } : null;
}

/** The zone the pickers work in: the workspace's for day and half-day types, else the display zone. */
export function pickerZone(granularity: Granularity, displayZone: string, workspaceZone: string): string {
  return picksDays(granularity) ? workspaceZone : displayZone;
}

/**
 * What the picker shows for `instant` in `zone`. An end shows what it includes: the day, or the half of the day,
 * just before it, so a booking that ends at midnight ends on the day before and one that ends at noon in the morning.
 */
export function toPicker(instant: Date, edge: Edge, granularity: Granularity, zone: string): PickerValue {
  const naive = naiveMs(instant.getTime(), zone);
  if (!picksDays(granularity)) {
    const time = new Date(naive);
    return { date: dateOf(naive), time: `${pad(time.getUTCHours())}:${pad(time.getUTCMinutes())}` };
  }
  const shown = edge === 'end' ? naive - 1 : naive;
  if (granularity === 'day') return { date: dateOf(shown) };
  const hours = new Date(shown).getUTCHours();
  return { date: dateOf(shown), half: hours < 12 ? 'am' : 'pm' };
}

/**
 * The instant a picked value means in `zone`: a start at the beginning of its day or half day, an end at the end of
 * it; a time of day as it reads. A wall clock the clocks skip moves forward, as the server's times do (spec §2.3).
 */
export function fromPicker(value: PickerValue, edge: Edge, granularity: Granularity, zone: string): Date {
  let naive = midnight(value.date);
  if (granularity === 'day') {
    if (edge === 'end') naive += DAY_MS;
  } else if (granularity === 'half_day') {
    const afternoon = value.half === 'pm';
    if (edge === 'start') naive += afternoon ? DAY_MS / 2 : 0;
    else naive += afternoon ? DAY_MS : DAY_MS / 2;
  } else {
    const match = /^(\d{1,2}):(\d{2})$/.exec(value.time ?? '00:00');
    if (!match) throw new RangeError(`not a time: ${value.time}`);
    naive += (Number(match[1]) * 60 + Number(match[2])) * 60_000;
  }
  return new Date(instantOf(naive, zone));
}

/**
 * The draft's times after an edit (spec §4.3): each endpoint that `moved` goes to the type's grid in the workspace's
 * zone, and one that didn't stays as it is, even off the grid. On a grid, an end that isn't after the start goes one
 * step past it; a type without a grid (`any`) has no step, and its times stay as given.
 */
export function placed(
  start: Date,
  end: Date,
  moved: { readonly start: boolean; readonly end: boolean },
  grid: Grid,
  gridZone: string,
): { start: Date; end: Date } {
  const both = moved.start && !moved.end && end.getTime() <= start.getTime();
  return alignEdit(start, end, both ? { start: true, end: true } : moved, grid, gridZone);
}
