/**
 * A booking's time in the person's zone and locale: a range of dates for whole days (midnight to midnight in the
 * zone), with their halves in words where its type books half days, a range of dates and times otherwise.
 */
import { fromWallClock, type Translator, wallClock } from '@open-scheduler/core';
import { useI18n } from '../i18n/provider';

const DAY_MS = 86_400_000;

/** The hour a half of a day begins at in `zone`, 0 or 12, when `date` is one; else null. */
function halfAt(date: Date, zone: string): number | null {
  const wall = wallClock(date, zone);
  const past = wall.getMinutes() + wall.getSeconds() + wall.getMilliseconds();
  return past === 0 && wall.getHours() % 12 === 0 ? wall.getHours() : null;
}

const midnight = (date: Date, zone: string) => halfAt(date, zone) === 0;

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

/** Whose days a booking has, when its type books days: the zone they are in, and whether it books halves of them. */
export interface DaysOf {
  zone: string;
  halves: boolean;
}

/** `first` to `last` (`YYYY-MM-DD`) in the reader's language. */
export function dayRange(first: string, last: string, tag: string): string {
  const format = new Intl.DateTimeFormat(tag, { timeZone: 'UTC', dateStyle: 'medium' });
  const at = (day: string) => new Date(`${day}T00:00:00Z`);
  return first === last ? format.format(at(first)) : format.formatRange(at(first), at(last));
}

/** Days with their halves in words: "Jan 18 – 20, 2027, to midday". `late`: from midday, `early`: to midday. */
export function halvesInWords(
  days: { first: string; last: string; late: boolean; early: boolean },
  { t, tag }: { t: Translator['t']; tag: string },
): string {
  const { first, last, late, early } = days;
  const range = dayRange(first, last, tag);
  if (!late && !early) return range;
  if (first === last) return t(late ? 'app.booking.when.pm' : 'app.booking.when.am', { days: range });
  if (late && early) return t('app.booking.when.middayToMidday', { days: range });
  return t(late ? 'app.booking.when.fromMidday' : 'app.booking.when.toMidday', { days: range });
}

/** `formatWhen` for a booking whose type may book days: `days` says whose, null for any other type. */
export function whenOf(
  start: string,
  end: string,
  reader: { t: Translator['t']; tag: string; zone: string },
  days: DaysOf | null,
): string {
  const [from, to] = [new Date(start), new Date(end)];
  if (days?.halves && to > from) {
    const [begins, ends] = [halfAt(from, days.zone), halfAt(to, days.zone)];
    if (begins !== null && ends !== null) {
      const last = new Date(to.getTime() - 1).toISOString();
      return halvesInWords(
        { first: dayIn(start, days.zone), last: dayIn(last, days.zone), late: begins === 12, early: ends === 12 },
        reader,
      );
    }
  }
  return formatWhen(start, end, reader.tag, reader.zone, days?.zone);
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

export function When(props: { start: string; end: string; days?: DaysOf | null }) {
  const { t, tag, zone } = useI18n();
  return <time dateTime={props.start}>{whenOf(props.start, props.end, { t, tag, zone }, props.days ?? null)}</time>;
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
