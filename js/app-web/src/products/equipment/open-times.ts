/**
 * The times Equipment's dialog starts with where a page names a day but no hour (M10 spec §6.3): "Book" on Rooms, and
 * what is drawn in the month on All bookings, where an hour is a pixel or two. The person can change them there.
 */
import type { ApiClient } from '@open-scheduler/core';
import { nextDay } from '../../admin/zoned';
import { instantOf, localOf } from '../times';
import { firstFree, freeHoursOf, type OpenHours, openHoursOf, openingTimes, type Span } from './find';
import { roundedIn } from './plan-times';

/** An item, as its first free hour is looked for. */
export interface Bookable {
  workspace: string;
  id: string;
  /** Its category's; undefined where it can't be booked, so nothing is asked. */
  bookingType: string | undefined;
  /** Its category's, in minutes. */
  step: number;
  /** The calendar of its opening hours, its own or its category's; null: open at any time. */
  calendar: string | null;
}

/** The first hour `item` is free from `opens` on, that day or (`thatDay` off) later; `opens` where there is none. */
async function freeFrom(
  library: ApiClient,
  item: Bookable,
  zone: string,
  opens: ReturnType<typeof openingTimes>,
  thatDay: boolean,
): Promise<Span> {
  const { bookingType } = item;
  const free = bookingType ? await freeHoursOf(library, { ...item, bookingType }, opens, zone, thatDay) : [];
  const first = firstFree(free, zone, Date.now()) ?? opens;
  return {
    start: instantOf(first.startDay, first.startTime, zone),
    // The dialog picks one day: an hour past midnight ends at it.
    end:
      first.endDay === first.startDay
        ? instantOf(first.endDay, first.endTime, zone)
        : instantOf(nextDay(first.startDay), '00:00', zone),
  };
}

/**
 * The first hour `item` is free, on `day` or, without one, from now on; else the next time it is open, on a later day
 * where it is closed all of `day`.
 */
export async function nextHour(library: ApiClient, item: Bookable, zone: string, day: string | null): Promise<Span> {
  const open = await openHoursOf(library, item.calendar, zone, day);
  const opens = openingTimes(zone, item.step, day, Date.now(), open, true);
  return freeFrom(library, item, zone, opens, day !== null);
}

/** The first hour `item` is free on `day`, and none of another: else as it opens then, or at nine; today, from now. */
export async function hourOf(library: ApiClient, item: Bookable, zone: string, day: string): Promise<Span> {
  const open = await openHoursOf(library, item.calendar, zone, day);
  const opens = openingTimes(zone, item.step, day, Date.now(), open);
  // Closed for the rest of today, it opens on another day.
  const then = opens.startDay === day ? opens : openingTimes(zone, item.step, day, Date.now());
  return freeFrom(library, item, zone, then, true);
}

/** When `day` opens and closes, on steps of `step` minutes; from midnight to midnight when it's closed, or always open. */
function hoursOn(open: OpenHours, day: string, step: number, zone: string): Span {
  const whole = { start: instantOf(day, '00:00', zone), end: instantOf(nextDay(day), '00:00', zone) };
  const [from, to] = [Date.parse(whole.start), Date.parse(whole.end)];
  const spans = (open?.[0] ?? [])
    .map((span) => [Math.max(from, Date.parse(span.start)), Math.min(to, Date.parse(span.end))] as const)
    .filter(([start, end]) => start < end);
  if (spans.length === 0) return whole;
  const iso = (at: number) => new Date(at).toISOString();
  return {
    start: roundedIn(iso(Math.min(...spans.map(([start]) => start))), zone, step, 'up'),
    end: roundedIn(iso(Math.max(...spans.map(([, end]) => end))), zone, step, 'down'),
  };
}

/** From `first`'s opening (today, from now) to `last`'s closing, for a booking over several days. */
export async function daysOf(
  library: ApiClient,
  item: Bookable,
  zone: string,
  first: string,
  last: string,
): Promise<Span> {
  const { step, calendar } = item;
  const [opening, closing] = await Promise.all([first, last].map((day) => openHoursOf(library, calendar, zone, day)));
  const today = localOf(new Date().toISOString(), zone).day;
  const { end } = hoursOn(closing ?? null, last, step, zone);
  if (first !== today) return { start: hoursOn(opening ?? null, first, step, zone).start, end };
  const now = openingTimes(zone, step, first, Date.now(), opening);
  const from = now.startDay === today ? now : openingTimes(zone, step, first, Date.now());
  return { start: instantOf(from.startDay, from.startTime, zone), end };
}
