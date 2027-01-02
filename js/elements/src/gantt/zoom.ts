/**
 * The chart's zooms (M12 spec §5.1): how wide a day is, what the two header rows say, and from when to when the time
 * axis runs. A drag snaps to the plan's own step, a day or 5 minutes, or to a longer one where that is under a pixel.
 */
import { dateFormat, formatLocale, weekStartDay } from '@open-scheduler/core';
import { type Clock, hasHalves, STEP, shift, shiftClock, toDate } from './model';
import { type GanttPeriod, type GanttZoom, ZOOMS } from './types';

type Unit = 'hour' | 'day' | 'week' | 'month' | 'quarter' | 'year';

interface Header {
  unit: Unit;
  align: 'start' | 'center';
  renderer: (start: Date) => string;
}

export interface Step {
  unit: 'day' | 'hour' | 'minute';
  increment: number;
}

/** A Bryntum view preset of our own. */
export interface Preset {
  id: string;
  tickWidth: number;
  shiftUnit: Unit;
  shiftIncrement: number;
  defaultSpan: number;
  mainHeaderLevel: number;
  columnLinesFor: number;
  useForSmoothZoom: boolean;
  timeResolution: Step;
  headers: Header[];
}

interface Scale {
  tick: Unit;
  top: Unit;
  /** The width of a tick, in pixels. */
  width: number;
  /** Ticks shown before and after the plan. */
  around: number;
  /** About how long a tick is, in hours. */
  hours: number;
}

const SCALES: Readonly<Record<GanttZoom, Scale>> = {
  hour: { tick: 'hour', top: 'day', width: 60, around: 12, hours: 1 },
  day: { tick: 'day', top: 'month', width: 40, around: 7, hours: 24 },
  week: { tick: 'week', top: 'month', width: 84, around: 2, hours: 168 },
  month: { tick: 'month', top: 'year', width: 110, around: 1, hours: 730 },
  quarter: { tick: 'quarter', top: 'year', width: 130, around: 1, hours: 2190 },
  year: { tick: 'quarter', top: 'year', width: 52, around: 2, hours: 2190 },
};

/**
 * What a drag moves by. At least a pixel wide at its zoom: Bryntum widens the ticks for a narrower one, and then
 * doesn't scroll to where the zoom should be.
 */
export function stepOf(zoom: GanttZoom, unit: Clock['unit']): Step {
  // Not a week: Bryntum would go to a week's first day, wherever the task stands.
  if (zoom === 'year') return { unit: 'day', increment: 7 };
  if (unit === 'day' || zoom === 'month' || zoom === 'quarter') return { unit: 'day', increment: 1 };
  if (zoom === 'hour') return { unit: 'minute', increment: STEP.time };
  return { unit: 'hour', increment: zoom === 'day' ? 1 : 2 };
}

/** `moment` moved by `count` of these steps: days and hours by the plan's clock, as Bryntum does it. */
export function stepped(moment: string, count: number, { unit, increment }: Step, clock: Clock): string {
  const by = count * increment;
  if (by === 0) return moment;
  if (clock.unit === 'day' || unit === 'minute') return shift(moment, by, clock);
  return shiftClock(moment, unit === 'day' ? { days: by } : { hours: by }, clock);
}

/** Bryntum builds all ticks at once, so an axis has an end: 9,000 are a year of hours, or 24 years of days. */
const MOST_TICKS = 9000;
/** A short plan's axis is at least this wide, so a wide screen has no end of time in sight. */
const LEAST_WIDTH = 2600;
/** A plan's dates run from 1970 to 2199, and so does what can be looked at. */
export const [FIRST, END] = [new Date(1970, 0, 1), new Date(2200, 0, 1)];

export const presetId = (zoom: GanttZoom) => `os-${zoom}`;

export function parseZoom(value: string | null | undefined, unit: Clock['unit']): GanttZoom {
  const text = value?.trim().toLowerCase();
  const zoom = ZOOMS.find((one) => one === text) ?? (unit === 'time' ? 'hour' : 'week');
  return zoom === 'hour' && unit === 'day' ? 'day' : zoom; // a day plan has no hours
}

const quarter = (date: Date) => Math.floor(date.getMonth() / 3) + 1;

/** What a header cell says. Bryntum's dates show by their local fields, so they're formatted in the reader's zone. */
function headerText(unit: Unit, date: Date, tag: string, top: boolean): string {
  const say = (options: Intl.DateTimeFormatOptions) => dateFormat(tag, options).format(date);
  switch (unit) {
    case 'hour':
      // "9 AM" says enough, and "9:00 AM" is wider than an hour. Of a 24-hour clock, "9" alone would be no time.
      return say({ hour: 'numeric', ...(!hasHalves(tag) && { minute: '2-digit' }) });
    case 'day':
      return top ? say({ weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' }) : say({ day: 'numeric' });
    case 'week':
      return say({ day: 'numeric', month: 'short' });
    case 'month':
      return top ? say({ month: 'long', year: 'numeric' }) : say({ month: 'short' });
    case 'quarter':
      return `Q${quarter(date)}`;
    case 'year':
      return say({ year: 'numeric' });
  }
}

export function presetFor(zoom: GanttZoom, clock: Clock, locale: string): Preset {
  const { tick, top, width } = SCALES[zoom];
  const tag = formatLocale(locale);
  const header = (unit: Unit, isTop: boolean): Header => ({
    unit,
    // A week says its first day, and an hour its beginning: they stand where that is.
    align: isTop || unit === 'week' || unit === 'hour' ? 'start' : 'center',
    renderer: (start) => headerText(unit, start, tag, isTop),
  });
  return {
    id: presetId(zoom),
    tickWidth: width,
    shiftUnit: top,
    shiftIncrement: 1,
    defaultSpan: 12,
    mainHeaderLevel: 1,
    columnLinesFor: 1,
    useForSmoothZoom: false, // only the page zooms
    timeResolution: stepOf(zoom, clock.unit),
    headers: [header(top, true), header(tick, false)],
  };
}

/** `date` at the start of its tick. */
function floor(date: Date, tick: Unit, firstDay: number): Date {
  const [year, month, day] = [date.getFullYear(), date.getMonth(), date.getDate()];
  switch (tick) {
    case 'hour':
      return new Date(year, month, day, date.getHours());
    case 'day':
      return new Date(year, month, day);
    case 'week':
      return new Date(year, month, day - ((date.getDay() - firstDay + 7) % 7));
    case 'month':
      return new Date(year, month, 1);
    case 'quarter':
      return new Date(year, month - (month % 3), 1);
    case 'year':
      return new Date(year, 0, 1);
  }
}

function add(date: Date, ticks: number, tick: Unit): Date {
  const [year, month, day] = [date.getFullYear(), date.getMonth(), date.getDate()];
  switch (tick) {
    case 'hour':
      return new Date(year, month, day, date.getHours() + ticks);
    case 'day':
      return new Date(year, month, day + ticks);
    case 'week':
      return new Date(year, month, day + 7 * ticks);
    case 'month':
      return new Date(year, month + ticks, day);
    case 'quarter':
      return new Date(year, month + 3 * ticks, day);
    case 'year':
      return new Date(year + ticks, month, day);
  }
}

/** The start of a tick at `date`, or the next one after it. */
export function tickAt(date: Date, zoom: GanttZoom, locale: string, next = false): Date {
  const { tick } = SCALES[zoom];
  const at = floor(date, tick, weekStartDay(locale));
  return next && at < date ? add(at, 1, tick) : at;
}

/** About `ticks` of a zoom before `date`. */
export function before(date: Date, ticks: number, zoom: GanttZoom): Date {
  return new Date(date.getTime() - ticks * SCALES[zoom].hours * 3_600_000);
}

export interface Axis {
  startDate: Date;
  endDate: Date;
}

/**
 * From when to when the axis runs: the whole plan, some room around it, and `today` and the marked `periods` as far as
 * they're near. `shown` is the axis there is already, which only grows, as one that shrinks would move the chart under
 * the reader's hand.
 */
export function axisFor(
  zoom: GanttZoom,
  clock: Clock,
  locale: string,
  reach: readonly [string, string] | undefined,
  today: string | undefined,
  shown?: Axis,
  periods: readonly GanttPeriod[] = [],
): Axis {
  const { tick, width, around } = SCALES[zoom];
  const firstDay = weekStartDay(locale);
  const now = toDate(today ?? null, clock) ?? undefined;
  const from = (reach && toDate(reach[0], clock)) ?? now ?? new Date();
  const to = (reach && toDate(reach[1], clock)) ?? from;
  let startDate = add(floor(from, tick, firstDay), -around, tick);
  let endDate = add(floor(to, tick, firstDay), around + 1, tick);
  const few = Math.ceil(LEAST_WIDTH / width);
  // Near is less than a screen or two away from the plan itself: one period must not bring the next.
  const [early, late] = [add(startDate, -few, tick), add(endDate, few, tick)];
  for (const period of periods) {
    const [start, end] = [toDate(period.start, clock), toDate(period.end, clock)];
    if (!start || !end || end <= early || start >= late) continue;
    if (start < startDate) startDate = floor(new Date(Math.max(+start, +early)), tick, firstDay);
    if (end > endDate) endDate = add(floor(new Date(Math.min(+end, +late)), tick, firstDay), 1, tick);
  }
  if (shown && shown.startDate < startDate) startDate = shown.startDate;
  if (shown && shown.endDate > endDate) endDate = shown.endDate;
  if (add(startDate, few, tick) > endDate) endDate = add(startDate, few, tick);
  // Today belongs to the plan if it's less than a screen or two away from it.
  if (now && now < startDate && add(now, few, tick) >= startDate) startDate = add(floor(now, tick, firstDay), -1, tick);
  if (now && now >= endDate && add(now, -few, tick) <= endDate) endDate = add(floor(now, tick, firstDay), 2, tick);
  const last = add(startDate, MOST_TICKS, tick);
  if (endDate > last) {
    // The reader went far away from the plan (`including`): there they stay.
    if (shown && (shown.startDate >= to || shown.endDate <= from)) return shown;
    endDate = last;
  }
  return { startDate, endDate };
}

/**
 * `shown` with `from` to `to` on it, and a screen or two beyond: where the reader goes past its end. What is so far
 * away that one axis can't hold both gets an axis of its own.
 */
export function including(shown: Axis, zoom: GanttZoom, locale: string, from: Date, to: Date): Axis {
  const { tick, width } = SCALES[zoom];
  const room = Math.ceil(LEAST_WIDTH / width);
  const within = (date: Date) => (date < FIRST ? FIRST : date > END ? END : date);
  const earlier = () => within(add(tickAt(from, zoom, locale), -room, tick));
  const later = () => within(add(tickAt(to, zoom, locale), room + 1, tick));
  const startDate = from < shown.startDate ? earlier() : shown.startDate;
  const endDate = to > shown.endDate ? later() : shown.endDate;
  if (endDate > add(startDate, MOST_TICKS, tick)) return { startDate: earlier(), endDate: later() };
  return { startDate, endDate };
}
