/** Which dates a view shows, and which window of the timeline to load for it (spec §6.3). */
import type { View } from './options';

export interface Range {
  start: Date;
  end: Date;
}

/** The server refuses longer timeline windows (`time.window_too_large`). */
export const MAX_WINDOW_DAYS = 400;

const DAY_MS = 86_400_000;
const MARGIN_DAYS: Record<View, number> = { week: 7, month: 31 };

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/** Calendar days, so a day across a daylight-saving change still starts at midnight. */
function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

/** The month around `date`, or the week around it starting on `weekStartDay` (0 = Sunday). */
export function visibleRange(view: View, date: Date, weekStartDay: number): Range {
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
