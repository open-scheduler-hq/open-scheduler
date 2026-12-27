/**
 * Days and times in a workspace's zone: never the browser's zone or a `Date`'s
 * local fields. Core's `naiveMs` gives an instant's wall clock in a zone as naive milliseconds (read with the UTC
 * getters), `instantOf` the instant of such a wall clock (a skipped one moves forward by the gap).
 */
import { instantOf, naiveMs } from '@open-scheduler/core';

const DAY_MS = 86_400_000;
const LOCAL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Today in `zone`, as `YYYY-MM-DD`. */
export function todayIn(zone: string, now: number = Date.now()): string {
  return new Date(naiveMs(now, zone)).toISOString().slice(0, 10);
}

/** Whether somebody whose last day is `lastDay` (null: none known) is still there today in `zone`, that day included. */
export function stillThere(lastDay: string | null | undefined, zone: string): boolean {
  return !lastDay || lastDay >= todayIn(zone);
}

/** `instant`'s wall clock in `zone`, as a `datetime-local` input shows it (`YYYY-MM-DDTHH:mm`). */
export function toLocalInput(instant: string, zone: string): string {
  return new Date(naiveMs(Date.parse(instant), zone)).toISOString().slice(0, 16);
}

/** The instant (ISO) whose wall clock in `zone` a `datetime-local` input's value says. */
export function fromLocalInput(value: string, zone: string): string {
  const found = LOCAL.exec(value);
  if (!found) throw new Error(`not a local date and time: ${value}`);
  const [, year, month, day, hour, minute, second] = found.map(Number) as number[];
  const naive = Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1, hour ?? 0, minute ?? 0, second || 0);
  return new Date(instantOf(naive, zone)).toISOString();
}

/** The first instant of `day` (`YYYY-MM-DD`) in `zone`: its midnight, or when the clock starts again after a gap. */
export function dayStart(day: string, zone: string): string {
  if (!DAY.test(day)) throw new Error(`not a day: ${day}`);
  return fromLocalInput(`${day}T00:00`, zone);
}

/** The day after `day` (`YYYY-MM-DD`). */
export function nextDay(day: string): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);
}

/** The day before `day` (`YYYY-MM-DD`). */
export function previousDay(day: string): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) - DAY_MS).toISOString().slice(0, 10);
}

/** `instant`'s day in `zone`. */
export function dayIn(instant: string, zone: string): string {
  return new Date(naiveMs(Date.parse(instant), zone)).toISOString().slice(0, 10);
}

/** The first and last day of a period of whole days in `zone` (start and end both a day's start), else null. */
export function allDayOf(start: string, end: string, zone: string): { first: string; last: string } | null {
  const from = Date.parse(start);
  const to = Date.parse(end);
  if (!(to > from)) return null;
  const first = dayIn(start, zone);
  const after = dayIn(end, zone);
  if (Date.parse(dayStart(first, zone)) !== from || Date.parse(dayStart(after, zone)) !== to) return null;
  return { first, last: previousDay(after) };
}
