/**
 * The times a visitor picks (M10 spec §6.5), in the item's own zone: a start and an end, each a day and a time, or for
 * what is booked by the day its first and its last day.
 */
import { nextDay } from '../admin/zoned';
import type { components } from '../api/products-schema';
import { spanOf, startMoved, type Times } from '../products/equipment/book';
import { openingTimes } from '../products/equipment/find';
import { localOf, movedAlong } from '../products/times';
import { minutesOf } from './lengths';

export type LinkShown = components['schemas']['LinkShown'];
export type FreeSpan = components['schemas']['FreeSpan'];

const MINUTE = 60_000;
const WEEK = 7 * 24 * 60 * MINUTE;

const iso = (at: number) => new Date(at).toISOString();

/** From `start` on, `minutes` long. */
function lasting(start: number, minutes: number, zone: string): Times {
  const from = localOf(iso(start), zone);
  const to = localOf(iso(start + minutes * MINUTE), zone);
  return { startDay: from.day, startTime: from.time, endDay: to.day, endTime: to.time };
}

/** How long a booking starts out: an hour, or the nearest the rules allow. */
function usualMinutes(link: LinkShown): number {
  const atLeast = Math.max(60, minutesOf(link.shortest) ?? 0);
  return Math.min(atLeast, minutesOf(link.longest) ?? atLeast);
}

/** The times the page opens with: from the first step the notice allows; by the day, that one day. */
export function firstTimes(link: LinkShown, now: number): Times {
  const zone = link.time_zone;
  const soonest = now + (minutesOf(link.soonest) ?? 0) * MINUTE;
  if (link.whole_days) {
    // A day that has begun is over for a rule that wants notice.
    const { day } = localOf(iso(soonest), zone);
    const first = soonest > now ? nextDay(day) : day;
    return { startDay: first, startTime: '00:00', endDay: first, endTime: '00:00' };
  }
  const { start } = spanOf(openingTimes(zone, link.minute_step, null, soonest), zone, 0);
  return lasting(Date.parse(start ?? iso(soonest)), usualMinutes(link), zone);
}

/** The instants of `times`, and what is wrong with them (texts' codes). By the day, `endDay` is the last one. */
export function pickedSpan(link: LinkShown, times: Times, now: number) {
  const zone = link.time_zone;
  if (!link.whole_days) return spanOf(times, zone, now);
  const midnight = spanOf({ ...times, startTime: '00:00', endTime: '00:00' }, zone, 0);
  if (midnight.start === null || midnight.end === null) return midnight;
  if (Date.parse(midnight.end) < Date.parse(midnight.start)) {
    return { ...midnight, errors: { end: 'app.visitor.time.lastBeforeFirst' } };
  }
  const over = times.startDay < localOf(iso(now), zone).day;
  const { end } = spanOf({ ...times, startTime: '00:00', endDay: nextDay(times.endDay), endTime: '00:00' }, zone, 0);
  return { start: midnight.start, end, errors: over ? { start: 'app.equipment.find.over' } : {} };
}

/** `times` with another start: the end follows it, as far as it was. */
export function startPicked(link: LinkShown, times: Times, next: { day: string; time: string }): Times {
  if (!link.whole_days) return startMoved(times, next, link.time_zone);
  const midnight = (day: string) => ({ day, time: '00:00' });
  if (!next.day || !times.startDay || !times.endDay) return { ...times, startDay: next.day };
  const end = movedAlong(midnight(times.endDay), midnight(times.startDay), midnight(next.day));
  return { ...times, startDay: next.day, endDay: end.day };
}

/** A free stretch picked: from its start, as long as `times` was where that fits, else as long as it goes. */
export function inStretch(link: LinkShown, span: FreeSpan, times: Times): Times {
  const zone = link.time_zone;
  const { start, end } = spanOf(times, zone, 0);
  const was = start !== null && end !== null ? (Date.parse(end) - Date.parse(start)) / MINUTE : 0;
  const wanted = Math.max(was > 0 ? was : usualMinutes(link), minutesOf(link.shortest) ?? 0);
  const from = Date.parse(span.start);
  return lasting(from, Math.min(wanted, (Date.parse(span.end) - from) / MINUTE), zone);
}

/** The day after `day`, while the page still looks for its first free time: a week, and no longer than the link goes. */
export function nextToLookAt(link: LinkShown, first: Times, day: string): string | null {
  const next = nextDay(day);
  const beyond = Date.parse(next) - Date.parse(first.startDay) > WEEK;
  return beyond || (link.last_day && next > link.last_day) ? null : next;
}

/** Whether `times` lie in one of the free stretches. */
export function fits(link: LinkShown, spans: readonly FreeSpan[], times: Times): boolean {
  const { start, end } = spanOf(times, link.time_zone, 0);
  if (start === null || end === null) return false;
  return spans.some((span) => Date.parse(span.start) <= Date.parse(start) && Date.parse(end) <= Date.parse(span.end));
}
