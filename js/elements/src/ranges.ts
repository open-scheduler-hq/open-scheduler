/**
 * What `<os-timeline>` draws behind each row's bookings (M2 spec §10.3): non-working time, blocked periods and the
 * current time, as HTML for a layer in the row's time-axis cell (docs/bryntum.md); and the time resolution a booking
 * type's grid snaps to (§10.4).
 */
import type { Grid, RangeRow } from '@open-scheduler/core';

export interface Axis {
  start: Date;
  end: Date;
}

/** Bryntum's `timeResolution`. */
export interface Resolution {
  unit: 'minute' | 'hour' | 'day';
  increment: number;
}

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ESCAPES[char] ?? char);
}

function px(value: number): string {
  return `${Math.round(value * 100) / 100}px`;
}

function title(text: string | undefined): string {
  return text ? ` title="${escapeHtml(text)}"` : '';
}

/**
 * One element per range, clipped to the time axis, then a line for `now` if it's on the axis. `x` gives a time's
 * position in the row (Bryntum's `getCoordinateFromDate(date, true)`). Names, and the line's label, go into `title`;
 * they and the kind are escaped. The hover text comes from the schedule tooltip: the layer takes no pointer events.
 */
export function rangesHtml(
  ranges: readonly RangeRow[],
  axis: Axis,
  x: (date: Date) => number,
  now: Date | undefined,
  nowLabel?: string,
): string {
  const parts: string[] = [];
  for (const range of ranges) {
    const start = Math.max(range.start.getTime(), axis.start.getTime());
    const end = Math.min(range.end.getTime(), axis.end.getTime());
    if (start >= end) continue;
    const [from, to] = [x(new Date(start)), x(new Date(end))];
    const place = `left:${px(Math.min(from, to))};width:${px(Math.abs(to - from))}`;
    parts.push(`<div class="os-range os-range-${escapeHtml(range.kind)}" style="${place}"${title(range.name)}></div>`);
  }
  if (now !== undefined && now >= axis.start && now < axis.end) {
    parts.push(`<div class="os-now" style="left:${px(x(now))}"${title(nowLabel)}></div>`);
  }
  return parts.join('');
}

/** An overdue loan's stretch on a row: from its end to now, in the display zone. */
export interface TailSpan {
  start: Date;
  end: Date;
  /** "Overdue since …", escaped here. */
  title: string;
}

/**
 * The overdue tails of a row, clipped to the time axis: red stripes drawn like the ranges, so they're no events (no
 * filtering, stacking or selection) and they move on with the clock.
 */
export function tailsHtml(spans: readonly TailSpan[], axis: Axis, x: (date: Date) => number): string {
  const parts: string[] = [];
  for (const span of spans) {
    const start = Math.max(span.start.getTime(), axis.start.getTime());
    const end = Math.min(span.end.getTime(), axis.end.getTime());
    if (start >= end) continue;
    const [from, to] = [x(new Date(start)), x(new Date(end))];
    const place = `left:${px(Math.min(from, to))};width:${px(Math.abs(to - from))}`;
    parts.push(`<div class="os-overdue-tail" style="${place}"${title(span.title)}></div>`);
  }
  return parts.join('');
}

/** The range at `date` that has a name to show: a blocked period before a holiday or exception. */
export function rangeAt(ranges: readonly RangeRow[], date: Date): RangeRow | undefined {
  const named = ranges.filter((range) => range.name !== '' && range.start <= date && date < range.end);
  return named.find((range) => range.kind === 'blocked') ?? named[0];
}

/** The time resolution of a grid: undefined for `any`, which keeps the view's own. */
export function resolutionFor(grid: Grid): Resolution | undefined {
  switch (grid.granularity) {
    case 'minute':
      return grid.minuteStep === 1440 ? { unit: 'day', increment: 1 } : { unit: 'minute', increment: grid.minuteStep };
    case 'half_day':
      return { unit: 'hour', increment: 12 };
    case 'day':
      return { unit: 'day', increment: 1 };
    default:
      return undefined;
  }
}
