/**
 * Which dates a view shows, which window of the timeline to load for it (spec §6.3), and how the navigation moves
 * between periods and names them (M5 spec §10).
 */
import type { Translator } from '@open-scheduler/core';
import type { View } from './options';

export interface Range {
  start: Date;
  end: Date;
}

/** The server refuses longer timeline windows (`time.window_too_large`). */
export const MAX_WINDOW_DAYS = 400;

const DAY_MS = 86_400_000;
/** Around the visible range; a year's stays small, as Back and Forward move it and the read is limited to 400 days. */
const MARGIN_DAYS: Record<View, number> = { day: 2, week: 7, month: 31, year: 7 };

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/** Calendar days, so a day across a daylight-saving change still starts at midnight. */
function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

/** The period of `view` that holds `date`: its day, its week starting on `weekStartDay` (0 = Sunday), month or year. */
export function visibleRange(view: View, date: Date, weekStartDay: number): Range {
  if (view === 'day') {
    const start = startOfDay(date);
    return { start, end: addDays(start, 1) };
  }
  if (view === 'year') {
    return { start: new Date(date.getFullYear(), 0, 1), end: new Date(date.getFullYear() + 1, 0, 1) };
  }
  if (view === 'month') {
    return {
      start: new Date(date.getFullYear(), date.getMonth(), 1),
      end: new Date(date.getFullYear(), date.getMonth() + 1, 1),
    };
  }
  const start = addDays(date, -((date.getDay() - weekStartDay + 7) % 7));
  return { start, end: addDays(start, 7) };
}

/** The visible range in whole days plus a margin on each side, at most `MAX_WINDOW_DAYS` long. */
export function loadWindow(view: View, visible: Range): Range {
  const margin = MARGIN_DAYS[view];
  const start = addDays(startOfDay(visible.start), -margin);
  const lastDay = startOfDay(visible.end);
  const end = addDays(lastDay.getTime() === visible.end.getTime() ? lastDay : addDays(lastDay, 1), margin);
  const longest = start.getTime() + MAX_WINDOW_DAYS * DAY_MS;
  return { start, end: end.getTime() > longest ? new Date(longest) : end };
}

/** Whether `range` lies within the loaded `window`. */
export function covers(window: Range | undefined, range: Range): boolean {
  return window !== undefined && window.start <= range.start && range.end <= window.end;
}

/** The period `count` periods after the one that holds `date`: Back is -1, Forward 1. */
export function step(view: View, date: Date, count: number, weekStartDay: number): Range {
  const { start } = visibleRange(view, date, weekStartDay);
  const moved =
    view === 'day'
      ? addDays(start, count)
      : view === 'week'
        ? addDays(start, 7 * count)
        : view === 'month'
          ? new Date(start.getFullYear(), start.getMonth() + count, 1)
          : new Date(start.getFullYear() + count, 0, 1);
  return visibleRange(view, moved, weekStartDay);
}

/** The ISO 8601 week of a date's calendar day, and the year it belongs to. */
export function isoWeek(date: Date): { week: number; year: number } {
  const day = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  day.setUTCDate(day.getUTCDate() + 4 - (day.getUTCDay() || 7)); // the Thursday of its week
  const yearStart = Date.UTC(day.getUTCFullYear(), 0, 1);
  return { week: Math.ceil(((day.getTime() - yearStart) / DAY_MS + 1) / 7), year: day.getUTCFullYear() };
}

/**
 * The period's title in the translator's language: the day's full date, "Week 2, 2027" (the ISO week of the week's
 * Thursday, whatever day it starts on), "January 2027" or "2027".
 */
export function periodTitle(view: View, range: Range, translator: Translator): string {
  const format = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(translator.locale, options).format(range.start);
  if (view === 'day') return format({ weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  if (view === 'month') return format({ year: 'numeric', month: 'long' });
  if (view === 'year') return format({ year: 'numeric' });
  const thursday = addDays(range.start, (4 - range.start.getDay() + 7) % 7);
  const { week, year } = isoWeek(thursday);
  return translator.t('ui.nav.week_title', { week, year: String(year) });
}

/** A date's day as `YYYY-MM-DD`, what the `date` attribute takes. */
export function isoDate(date: Date): string {
  const pad = (value: number, size: number) => String(value).padStart(size, '0');
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1, 2)}-${pad(date.getDate(), 2)}`;
}
