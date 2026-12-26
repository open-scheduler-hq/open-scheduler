/**
 * A booking's time in the person's zone and locale: a range of dates for whole days (midnight to midnight in the
 * zone), a range of dates and times otherwise.
 */
import { fromWallClock, wallClock } from '@open-scheduler/core';
import { useI18n } from '../i18n/provider';

const DAY_MS = 86_400_000;

function midnight(date: Date, zone: string): boolean {
  const wall = wallClock(date, zone);
  return wall.getHours() === 0 && wall.getMinutes() === 0 && wall.getSeconds() === 0 && wall.getMilliseconds() === 0;
}

/** `dayZone`: the zone whose whole days it shows as days, when that isn't the reader's (`Names.dayZone`). */
export function formatWhen(start: string, end: string, tag: string, zone: string, dayZone?: string | null): string {
  const from = new Date(start);
  const to = new Date(end);
  const whole = [dayZone ?? zone, zone].find((each) => midnight(from, each) && midnight(to, each) && to > from);
  if (whole) {
    const days = new Intl.DateTimeFormat(tag, { timeZone: whole, dateStyle: 'medium' });
    const last = new Date(to.getTime() - DAY_MS / 2); // inside the last day, whatever the clock change
    const same = days.format(from) === days.format(last);
    return same ? days.format(from) : days.formatRange(from, last);
  }
  return new Intl.DateTimeFormat(tag, { timeZone: zone, dateStyle: 'medium', timeStyle: 'short' }).formatRange(
    from,
    to,
  );
}

/** The local day of `instant` in `zone`, `YYYY-MM-DD`. */
export function dayIn(instant: string, zone: string): string {
  const wall = wallClock(new Date(instant), zone);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${wall.getFullYear()}-${pad(wall.getMonth() + 1)}-${pad(wall.getDate())}`;
}

/** The start of today in `zone`, and `days` later: a window for the library's lists. */
export function windowFromToday(zone: string, days: number, now: Date = new Date()): { from: string; to: string } {
  const wall = wallClock(now, zone);
  wall.setHours(0, 0, 0, 0);
  const from = fromWallClock(wall, zone);
  return { from: from.toISOString(), to: new Date(from.getTime() + days * DAY_MS).toISOString() };
}

export function When(props: { start: string; end: string; dayZone?: string | null }) {
  const { tag, zone } = useI18n();
  return <time dateTime={props.start}>{formatWhen(props.start, props.end, tag, zone, props.dayZone)}</time>;
}

const UNITS: readonly [Intl.RelativeTimeFormatUnit, number, number][] = [
  // unit, its length in seconds, how many of it before the next unit
  ['second', 1, 45],
  ['minute', 60, 45],
  ['hour', 3600, 22],
  ['day', 86_400, 26],
];

/** How long ago `instant` was ("5 minutes ago", "yesterday"); past four weeks, its date. */
export function timeAgo(instant: string, tag: string, zone: string, now: number = Date.now()): string {
  const seconds = Math.round((Date.parse(instant) - now) / 1000);
  const relative = new Intl.RelativeTimeFormat(tag, { numeric: 'auto' });
  for (const [unit, length, limit] of UNITS) {
    const value = Math.round(seconds / length);
    if (Math.abs(value) < limit) return relative.format(unit === 'second' ? 0 : value, unit);
  }
  return new Intl.DateTimeFormat(tag, { timeZone: zone, dateStyle: 'medium' }).format(new Date(instant));
}
