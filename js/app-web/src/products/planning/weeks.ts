/**
 * A plan's days and weeks (M10 spec §7.2): `YYYY-MM-DD` days, the plan's own (its zone's, never the browser's),
 * counted in whole days; a week starts on the plan's first day of the week.
 */

const DAY_MS = 86_400_000;

const msOf = (day: string): number => Date.parse(`${day}T00:00:00Z`);

/** The day `days` after `day` (before it when negative). */
export function addDays(day: string, days: number): string {
  return new Date(msOf(day) + days * DAY_MS).toISOString().slice(0, 10);
}

/** The days from `from` up to `to` (not counting `to`). */
export function daysBetween(from: string, to: string): number {
  return Math.round((msOf(to) - msOf(from)) / DAY_MS);
}

/** The first day of `day`'s week, the weeks starting on `weekStart` (1 Monday … 7 Sunday). */
export function weekStartOf(day: string, weekStart: number): string {
  const weekday = new Date(msOf(day)).getUTCDay() || 7;
  return addDays(day, -((weekday - weekStart + 7) % 7));
}

/** The earlier of two days, and the later. */
export const earlier = (a: string, b: string): string => (a < b ? a : b);
export const later = (a: string, b: string): string => (a > b ? a : b);
