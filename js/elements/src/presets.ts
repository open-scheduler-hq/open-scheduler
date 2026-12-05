/**
 * The views' Bryntum presets (M5 spec §10). The year's is our own: Community's `monthAndYear` has month ticks
 * (docs/bryntum.md, "The day and year views").
 */
import type { View } from './options';

/**
 * The narrowest a year's day tick may be. Bryntum widens narrower ticks to fill the time axis, and fits them again
 * as the element's width changes; when they'd be narrower, the view scrolls.
 */
export const MIN_YEAR_TICK = 3;

/** The preset for `view`. */
export function viewPreset(view: View): Record<string, unknown> {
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
