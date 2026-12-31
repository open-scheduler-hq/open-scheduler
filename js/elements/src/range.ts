/**
 * Which dates a view shows, which window of the timeline to load for it (spec §6.3), and how the navigation moves
 * between periods and names them (M5 spec §10).
 */
import { dateFormat, type Translator } from '@open-scheduler/core';
import type { CalendarView } from './calendar-options';

/** The timeline's views and the calendar's; the agenda is a month (Decision 3). */
type View = CalendarView;

export interface Range {
  start: Date;
  end: Date;
}

/** The server refuses longer timeline windows (`time.window_too_large`). */
export const MAX_WINDOW_DAYS = 400;

const DAY_MS = 86_400_000;
/** Around the visible range; a year's stays small, as Back and Forward move it and the read is limited to 400 days. */
const MARGIN_DAYS: Record<View, number> = { day: 2, week: 7, month: 31, year: 7, agenda: 31 };

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/** Calendar days, so a day across a daylight-saving change still starts at midnight. */
function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

/** The days of `shown`, whole ones: a day of a year is a few pixels wide, and a scroll lands beside its midnight. */
export function wholeDays(shown: Range): Range {
  return { start: midnightNear(shown.start, DAY_MS), end: midnightNear(shown.end, DAY_MS) };
}

/** How many days the year of `date` has. */
export function daysOfYear(date: Date): number {
  return new Date(date.getFullYear(), 1, 29).getMonth() === 1 ? 366 : 365;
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
  if (view === 'month' || view === 'agenda') {
    return {
      start: new Date(date.getFullYear(), date.getMonth(), 1),
      end: new Date(date.getFullYear(), date.getMonth() + 1, 1),
    };
  }
  const start = addDays(date, -((date.getDay() - weekStartDay + 7) % 7));
  return { start, end: addDays(start, 7) };
}

/** `period` with what is on screen beyond it: an action about "December" gets all of it, however little of it shows. */
export function withPeriod(visible: Range, period: Range): Range {
  return {
    start: period.start < visible.start ? period.start : visible.start,
    end: period.end > visible.end ? period.end : visible.end,
  };
}

/** The most days after the one that matters that a week or a month shows with it: what is coming matters more. */
const DAYS_ON = 7;

/**
 * The first day to show of `period` where only `fits` whole days are on screen: its start where the whole period fits,
 * or as far on as it takes for the last of `days` and the week after it to be on screen, also past the period's end;
 * where less fits, the days after it get two thirds of the others. The days before it stay on screen where they fit
 * beside it. Days outside the period don't count.
 */
export function opensAt(period: Range, days: readonly Date[], fits: number): Date {
  const { start, end } = period;
  if (fits < 1 || addDays(start, fits) >= end) return start; // not laid out, or all of it on screen
  const inside = days.map(startOfDay).filter((day) => day >= start && day < end);
  const last = inside.at(-1);
  if (!last) return start;
  const together = inside.filter((day) => day < addDays(last, fits) && last < addDays(day, fits));
  const times = together.map((day) => day.getTime());
  const after = Math.min(DAYS_ON, Math.ceil(((fits - 1) * 2) / 3));
  const wanted = addDays(new Date(Math.max(...times)), after + 1 - fits);
  return new Date(Math.max(start.getTime(), Math.min(wanted.getTime(), ...times)));
}

/**
 * The first day to show of `year` where `fits` days are on screen, the last one perhaps in part, for `day` to be among
 * them: as `opensAt` has it, and no further on than the axis scrolls, which ends with the year.
 */
export function yearShows(year: Range, day: Date, fits: number): Date {
  const furthest = addDays(year.end, -Math.ceil(fits));
  const first = opensAt(year, [day], Math.floor(fits));
  return new Date(Math.max(year.start.getTime(), Math.min(first.getTime(), furthest.getTime())));
}

/** The hours after the one that matters that a day shows with it, where they fit: about a working day. */
const HOURS_ON = 8;

/**
 * The first hour to show of `day` where only `fits` whole hours are on screen: midnight, or as far on as it takes for
 * `matters` and the working day after it to be on screen; where fewer fit, `matters` comes first. Never past midnight.
 */
export function dayOpensAt(day: Range, matters: Date, fits: number): Date {
  const { start } = day;
  if (fits < 1) return start; // not laid out
  const hour = Math.min(matters.getHours() + Math.min(HOURS_ON, fits), 24) - fits;
  return new Date(start.getFullYear(), start.getMonth(), start.getDate(), Math.max(hour, 0));
}

/** The midnight at most `within` ms from `at`, else `at`: scrolled to a day, an axis stands a little beside it. */
export function midnightNear(at: Date, within: number): Date {
  const before = startOfDay(at);
  const after = addDays(before, 1);
  const midnight = at.getTime() - before.getTime() <= after.getTime() - at.getTime() ? before : after;
  return Math.abs(midnight.getTime() - at.getTime()) <= within ? midnight : at;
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
        : view === 'month' || view === 'agenda'
          ? new Date(start.getFullYear(), start.getMonth() + count, 1)
          : new Date(start.getFullYear() + count, 0, 1);
  return visibleRange(view, moved, weekStartDay);
}

/**
 * The day another view opens on from the year view, whose own anchor is the year's start (`year`): the day the year was
 * opened `around` when that's in the year shown (June, Year, Month is June again), else today in this year, else the
 * year's start. An `around` at the year's very start only names the year, as a page's `date` may.
 */
export function afterYear(year: Date, around: Date | undefined, now: Date): Date {
  const within = (date: Date) => date.getFullYear() === year.getFullYear();
  if (around && within(around) && around.getTime() !== year.getTime()) return around;
  return within(now) ? now : year;
}

/**
 * The number of the week that holds `date`, with weeks starting on `weekStartDay` (0 is Sunday), and the year it
 * belongs to. As Bryntum's time axis numbers them (`DateHelper.getWeekNumber`): a week belongs to the year of its
 * fourth day, and week 1 is the first with four days in the year. With Monday weeks that is ISO 8601.
 */
export function weekNumber(date: Date, weekStartDay: number): { week: number; year: number } {
  const day = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const fourth = new Date(day.getTime() + (((weekStartDay - day.getUTCDay() - 7) % 7) + 3) * DAY_MS);
  const yearStart = Date.UTC(fourth.getUTCFullYear(), 0, 1);
  return { week: Math.floor((fourth.getTime() - yearStart) / DAY_MS / 7) + 1, year: fourth.getUTCFullYear() };
}

/**
 * The period's title in the translator's language: the day's full date, "Week 2, 2027" (numbered as the time axis's
 * header numbers it, from the day the week starts on), "January 2027" (a month, or the agenda's) or "2027". A week's range starts on its first
 * day.
 */
export function periodTitle(view: View, range: Range, translator: Translator): string {
  const format = (options: Intl.DateTimeFormatOptions) => dateFormat(translator.locale, options).format(range.start);
  if (view === 'day') return format({ weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  if (view === 'month' || view === 'agenda') return format({ year: 'numeric', month: 'long' });
  if (view === 'year') return format({ year: 'numeric' });
  const { week, year } = weekNumber(range.start, range.start.getDay());
  return translator.t('ui.nav.week_title', { week, year: String(year) });
}

/**
 * The longest title a month near `date` has, where the view shows one: the toolbar keeps the room for it, so that a step
 * to another month doesn't change its height. '' for the other views.
 */
export function longestTitle(view: View, date: Date, translator: Translator): string {
  if (view !== 'month' && view !== 'agenda') return '';
  const months = Array.from({ length: 12 }, (_, month) => {
    const start = new Date(date.getFullYear(), month, 1);
    return periodTitle(view, { start, end: start }, translator);
  });
  return months.reduce((longest, title) => (title.length > longest.length ? title : longest));
}

/**
 * The name over the days of the week that holds `date`, with weeks starting on `weekStartDay`: its number, and the
 * month it begins in. The time axis's first week may begin before the axis does.
 */
export function weekHeader(date: Date, translator: Translator, weekStartDay: number): string {
  const past = (date.getDay() - weekStartDay + 7) % 7;
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate() - past);
  const month = dateFormat(translator.locale, { month: 'short', year: 'numeric' }).format(start);
  return translator.t('ui.nav.week_header', { week: weekNumber(start, weekStartDay).week, month });
}

/** A date's day as `YYYY-MM-DD`, what the `date` attribute takes. */
export function isoDate(date: Date): string {
  const pad = (value: number, size: number) => String(value).padStart(size, '0');
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1, 2)}-${pad(date.getDate(), 2)}`;
}
