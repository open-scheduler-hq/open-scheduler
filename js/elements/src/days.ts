/**
 * Bookings of day-based types as days (M2 spec §10.4): a booking of December 24 runs from its midnight to the next,
 * and reads "Dec 24" in tooltips. These helpers work on the Dates the timeline shows, whose local fields are the display
 * zone's wall clock.
 */
import { dateFormat } from '@open-scheduler/core';

/** Calendar days, so a day across a daylight-saving change still starts at midnight. */
function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

function startOfDay(date: Date): Date {
  return addDays(date, 0);
}

export function atMidnight(date: Date): boolean {
  return date.getTime() === startOfDay(date).getTime();
}

/** Whether a booking runs from midnight to midnight. */
export function isWholeDays(start: Date, end: Date): boolean {
  return atMidnight(start) && atMidnight(end);
}

/** The last day a booking includes, at its midnight: the day before an end at midnight, never before the first day. */
export function lastDay(start: Date, end: Date): Date {
  const last = atMidnight(end) ? addDays(end, -1) : startOfDay(end);
  return new Date(Math.max(last.getTime(), startOfDay(start).getTime()));
}

/** A moment on a grid of days or half days: a midnight as its date alone, a half day's noon with its time. */
export function dayText(at: Date, locale: string): string {
  return dateFormat(locale, { dateStyle: 'medium', ...(atMidnight(at) ? {} : { timeStyle: 'short' }) }).format(at);
}

/**
 * A booking of a day-based type for a tooltip: whole days as the dates they include ("Dec 24 – 26, 2026"); a time
 * that isn't midnight, such as a half day's noon, with its time.
 */
export function daysText(start: Date, end: Date, locale: string): string {
  const date = dateFormat(locale, { dateStyle: 'medium' });
  const dateTime = dateFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
  if (isWholeDays(start, end)) return date.formatRange(start, lastDay(start, end));
  if (!atMidnight(end)) return dateTime.formatRange(start, end);
  return `${dateTime.format(start)} – ${date.format(lastDay(start, end))}`;
}
