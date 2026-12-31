/**
 * The views' Bryntum presets (M5 spec §10). The year's is our own: Community's `monthAndYear` has month ticks
 * (docs/bryntum.md, "The day and year views").
 */
import type { View } from './options';

/** The narrowest a year's day may be, in pixels: where twelve months need more than the axis, a part of them shows. */
export const MIN_YEAR_TICK = 3;

/** How wide the days of a year of `days` are on an axis of `axis` pixels: they fill it, or it shows a part of them. */
export function yearDay(axis: number, days: number): number {
  return Math.max(MIN_YEAR_TICK, axis / days);
}

/** How wide a day of a week and of a month is, in pixels: a week's is Bryntum's own. */
const WEEK_DAY = 100;
const MONTH_DAY = 40;

/**
 * How much narrower than asked for a week's days may get to be on screen all seven, as a share of their width. At three
 * quarters of 288 px an hour is 9 px: its bar still reaches 24 px for the pointer, and can still be taken by its ends.
 * Below that, two bookings an hour apart leave no ground between them to press.
 */
const LEAST_DAY = 0.75;

/**
 * What a day's name over it takes ("We 23"), and the ground beside it, for each pixel of the text's size. Letters are
 * wider on some systems than on others: Verdana's and DejaVu's, about the widest, take 3.2 of it, a Mac's own 2.7.
 */
const DAY_NAME = 3.6;

/**
 * How wide a week's days are on an axis of `axis` pixels: `width`, or a seventh of it where the seven nearly fit. Never
 * narrower than their names in a text of `text` pixels.
 */
export function weekDay(axis: number, width: number, text: number): number {
  const seventh = axis / 7;
  const name = DAY_NAME * text;
  const own = Math.max(width, name);
  return seventh < own && seventh >= Math.max(width * LEAST_DAY, name) ? seventh : own;
}

/**
 * The preset for `view`; a week's and a month's days are at least `dayWidth` pixels wide. `nameWeek` names the week that
 * starts on a day, in place of Bryntum's own name (docs/bryntum.md, "The day and year views").
 */
export function viewPreset(view: View, dayWidth = 0, nameWeek?: (start: Date) => string): Record<string, unknown> {
  switch (view) {
    case 'day':
      return { base: 'hourAndDay' };
    case 'week':
      return {
        base: 'dayAndWeek',
        tickWidth: Math.max(WEEK_DAY, dayWidth),
        ...(nameWeek && {
          headers: [
            { unit: 'week', renderer: (start: Date) => nameWeek(start) },
            { unit: 'day', dateFormat: 'dd DD' }, // as Bryntum's
          ],
        }),
      };
    case 'month':
      return { base: 'dayAndMonth', tickWidth: Math.max(MONTH_DAY, dayWidth) };
    case 'year':
      return {
        id: 'os-year',
        tickWidth: MIN_YEAR_TICK,
        // The lowest row sets the tick, the main row the span's rounding: an empty day row under months and weeks.
        mainHeaderLevel: 0,
        shiftUnit: 'year',
        shiftIncrement: 1,
        timeResolution: { unit: 'day', increment: 1 },
        headers: [
          { unit: 'month', dateFormat: 'MMM YYYY' },
          { unit: 'week', dateFormat: 'WW' },
          { unit: 'day', dateFormat: ' ' },
        ],
      };
  }
}
