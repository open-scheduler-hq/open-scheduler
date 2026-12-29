/**
 * The times of Equipment's pages with a plan (M10 spec §6.3), Rooms and All bookings: the period their bar names and
 * moves by, in days (`YYYY-MM-DD`) of Equipment's zone; what a drawing on the plan books; and what the address says
 * once the plan moved by itself.
 */
import { dateFormat, weekStartDay } from '@open-scheduler/core';
import { dayStart, nextDay } from '../../admin/zoned';
import { instantOf, localOf } from '../times';

export type PlanView = 'day' | 'week' | 'month';

const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
const DAY_MINUTES = 1440;

const utc = (day: string) => new Date(`${day}T00:00:00Z`);
const pad = (value: number) => String(value).padStart(2, '0');

function addDays(day: string, days: number): string {
  const date = utc(day);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** The first day of the month `months` after the one `day` is in. */
function monthOf(day: string, months = 0): string {
  const date = utc(day);
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1)).toISOString().slice(0, 10);
}

/** The first day of the period `day` is in, and the day after its last; a week starts on the locale's first day. */
function daysOf(view: PlanView, day: string, tag: string): [first: string, after: string] {
  if (view === 'day') return [day, nextDay(day)];
  if (view === 'month') return [monthOf(day), monthOf(day, 1)];
  const first = addDays(day, -((utc(day).getUTCDay() - weekStartDay(tag) + 7) % 7));
  return [first, addDays(first, 7)];
}

/** The day's full date, a week's first and last day, or the month; `short`: a day's names of three letters or so. */
export function periodTitle(view: PlanView, day: string, tag: string, short = false): string {
  const format = (options: Intl.DateTimeFormatOptions) =>
    dateFormat(tag, { timeZone: 'UTC', year: 'numeric', ...options });
  const names = short ? 'short' : 'long';
  if (view === 'day') return format({ weekday: names, month: names, day: 'numeric' }).format(utc(day));
  if (view === 'month') return format({ month: 'long' }).format(utc(day));
  const [first, after] = daysOf(view, day, tag);
  return format({ month: 'short', day: 'numeric' }).formatRange(utc(first), utc(addDays(after, -1)));
}

/** The period of `day` as instants of `zone`'s days. */
export function periodRange(view: PlanView, day: string, tag: string, zone: string): { start: Date; end: Date } {
  const [start, end] = daysOf(view, day, tag).map((at) => new Date(dayStart(at, zone))) as [Date, Date];
  return { start, end };
}

/** The day “Back” (-1) and “Forward” (1) go to: the first of the period before or after `day`'s. */
export function movedBy(view: PlanView, day: string, way: 1 | -1, tag: string): string {
  const [first, after] = daysOf(view, day, tag);
  return way === 1 ? after : daysOf(view, addDays(first, -1), tag)[0];
}

/** `instant` rounded to a multiple of `step` minutes of its day in `zone`: `down` before it, `up` after it. */
export function roundedIn(instant: string, zone: string, step: number, way: 'down' | 'up'): string {
  const local = localOf(instant, zone);
  const [hours = 0, minutes = 0] = local.time.split(':').map(Number);
  // `localOf` drops the seconds: an end within a minute rounds up past it.
  const within = way === 'up' && Date.parse(instant) % MINUTE_MS !== 0 ? 1 : 0;
  const at = hours * 60 + minutes + within;
  let rounded = (way === 'down' ? Math.floor(at / step) : Math.ceil(at / step)) * step;
  let day = local.day;
  while (rounded >= DAY_MINUTES) {
    rounded -= DAY_MINUTES;
    day = nextDay(day);
  }
  return instantOf(day, `${pad(Math.floor(rounded / 60))}:${pad(rounded % 60)}`, zone);
}

/** What a drawing from `start` to `end` books, on steps of `step` minutes; a double click names an instant: an hour. */
export function drawnTimes(start: Date, end: Date, zone: string, step: number): { start: string; end: string } {
  const from = roundedIn(start.toISOString(), zone, step, 'down');
  const until = end > start ? end.toISOString() : new Date(Date.parse(from) + HOUR_MS).toISOString();
  return { start: from, end: roundedIn(until, zone, step, 'up') };
}

/** What the calendar and the timeline say when they move (`os-view-change`), as instants of Equipment's days. */
export interface Moved {
  view: string;
  /** The calendar's day; the timeline's first day on screen, which in a week needn't be the day it was opened for. */
  date: string;
  start: Date;
  end: Date;
  visibleStart: Date;
  visibleEnd: Date;
}

/** Whether all of `day` is on screen, in the period that `moved` names. */
function stillShown(day: string, moved: Moved, zone: string): boolean {
  const [from, to] = [day, nextDay(day)].map((at) => Date.parse(dayStart(at, zone))) as [number, number];
  return (
    from >= Math.max(moved.start.getTime(), moved.visibleStart.getTime() - MINUTE_MS) &&
    to <= Math.min(moved.end.getTime(), moved.visibleEnd.getTime() + MINUTE_MS)
  );
}

/**
 * What the address of a page that shows `shown` says after `moved`; null when it stays as it is. Only another view is
 * a choice of one: a move in the view that shows doesn't keep it.
 *
 * `timelineIn`: the zone, for a timeline. There the day asked for stays the day while it is on screen: Day opens it,
 * and Forward counts from it. Once scrolled away from, the first day on screen is: the timeline stands there, so
 * naming it moves nothing.
 */
export function followed<View extends PlanView>(
  shown: { view: View; date: string },
  moved: Moved,
  views: readonly View[],
  timelineIn: string | null,
): { view?: View; date: string } | null {
  const next = views.find((view) => view === moved.view);
  if (!next || (next === shown.view && moved.date === shown.date)) return null;
  if (timelineIn !== null && next === shown.view && stillShown(shown.date, moved, timelineIn)) return null;
  return next === shown.view ? { date: moved.date } : { view: next, date: moved.date };
}
