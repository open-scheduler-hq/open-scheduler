/**
 * Leave's days (M10 spec §5.3): the form picks a first and a last day, each whole or half, in the company's zone; the
 * server gets instants. And the leave year a day is in (an allowance's `year_start_month`).
 */
import { fromPicker, type Granularity, toPicker } from '@open-scheduler/core';

/** A whole day, its morning or its afternoon. */
export type Part = 'day' | 'am' | 'pm';

/** On one day `firstPart` and `lastPart` are the same; else the first is `day` or `pm`, the last `day` or `am`. */
export interface Days {
  first: string;
  last: string;
  firstPart: Part;
  lastPart: Part;
}

const DAY = /^[1-9]\d{3}-\d{2}-\d{2}$/;

/** The instants of `days` in `zone`; null while they're incomplete. Only a type of half days takes halves. */
export function spanOf(days: Days, granularity: Granularity, zone: string): { start: string; end: string } | null {
  const { first, last } = days;
  if (!DAY.test(first) || !DAY.test(last) || last < first) return null;
  const halves = granularity === 'half_day';
  const start = fromPicker(
    { date: first, half: halves && days.firstPart === 'pm' ? 'pm' : 'am' },
    'start',
    'half_day',
    zone,
  );
  const end = fromPicker({ date: last, half: halves && days.lastPart === 'am' ? 'am' : 'pm' }, 'end', 'half_day', zone);
  return end > start ? { start: start.toISOString(), end: end.toISOString() } : null;
}

/** The days and halves `start` to `end` touches in `zone`. */
export function daysOf(start: string, end: string, zone: string): Days {
  const from = toPicker(new Date(start), 'start', 'half_day', zone);
  const to = toPicker(new Date(end), 'end', 'half_day', zone);
  const late = from.half === 'pm';
  const early = to.half === 'am';
  if (from.date !== to.date) {
    return { first: from.date, last: to.date, firstPart: late ? 'pm' : 'day', lastPart: early ? 'am' : 'day' };
  }
  const part: Part = late ? 'pm' : early ? 'am' : 'day';
  return { first: from.date, last: to.date, firstPart: part, lastPart: part };
}

/** The first and last day of the leave year `day` is in, or of the one `offset` years from it. */
export function leaveYear(day: string, startMonth: number, offset = 0): { first: string; last: string } {
  const [year = 0, month = 1] = day.split('-').map(Number);
  const begins = year + offset - (month < startMonth ? 1 : 0);
  const iso = (time: number) => new Date(time).toISOString().slice(0, 10);
  return {
    first: iso(Date.UTC(begins, startMonth - 1, 1)),
    last: iso(Date.UTC(begins + 1, startMonth - 1, 0)),
  };
}
