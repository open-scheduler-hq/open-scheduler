/**
 * The views' Bryntum presets (M5 spec §10). The year's is our own: Community's `monthAndYear` has month ticks
 * (docs/bryntum.md, "The day and year views").
 */
import type { View } from './options';

/** The narrowest a year's day tick may be; narrower, the view would scroll instead. */
export const MIN_YEAR_TICK = 3;

/** A day tick's width for `days` days to fit `timeAxisWidth`, at least `MIN_YEAR_TICK`. */
export function yearTickWidth(timeAxisWidth: number, days: number): number {
  return Math.max(MIN_YEAR_TICK, Math.floor(timeAxisWidth / days));
}

/** The preset for `view`; the year's ticks fit `timeAxisWidth`. */
export function viewPreset(view: View, timeAxisWidth: number): Record<string, unknown> {
  switch (view) {
    case 'day':
      return { base: 'hourAndDay' };
    case 'week':
      return { base: 'dayAndWeek' };
    case 'month':
      return { base: 'dayAndMonth', tickWidth: 40 };
    case 'year':
      return {
        id: 'os-year',
        tickWidth: yearTickWidth(timeAxisWidth, 366),
        // The lowest row sets the tick, the main row the span's rounding: an empty day row under months and weeks.
        mainHeaderLevel: 0,
        shiftUnit: 'year',
        shiftIncrement: 1,
        timeResolution: { unit: 'day', increment: 1 },
        headers: [
          { unit: 'month', dateFormat: 'MMMM YYYY' },
          { unit: 'week', dateFormat: 'WW' },
          { unit: 'day', dateFormat: ' ' },
        ],
      };
  }
}
