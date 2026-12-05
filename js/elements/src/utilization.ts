/**
 * The utilization strip (M5 spec §14): one cell per bucket at the bottom of a resource's row, or across a group row,
 * as HTML for the row's layer (docs/bryntum.md, "The utilization strip"). The layer takes no pointer events: the hover
 * text comes from the schedule tooltip.
 */
import { type UtilizationCell, type UtilizationValue, utilizationLevel } from '@open-scheduler/core';
import type { Axis } from './ranges';

export interface StripOptions {
  /** A group row's strip covers the row. */
  readonly group: boolean;
  /** The narrowest cell, in px, that shows its percentage. */
  readonly minText: number;
  /** The cell's text: its percentage in the element's language. */
  readonly text: (value: UtilizationValue) => string;
}

/** The narrowest cell that shows its percentage. */
export const MIN_TEXT_WIDTH = 36;

/** A cell's first day as the display zone writes it, `YYYY-MM-DD`: its local fields are that zone's wall clock. */
function day(date: Date): string {
  const two = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

function px(value: number): string {
  return `${Math.round(value * 100) / 100}px`;
}

/**
 * The strip's HTML: a cell per bucket that isn't off, clipped to the time axis, with its level as a class
 * (`os-u-calm`, `-full`, `-over`, `-away`), its first day (`data-start`, before clipping), state and ratio as data, and
 * its percentage when it's wide enough. Nothing without cells.
 */
export function utilizationHtml(
  cells: readonly UtilizationCell[],
  axis: Axis,
  x: (date: Date) => number,
  options: StripOptions,
): string {
  const parts: string[] = [];
  for (const cell of cells) {
    const level = utilizationLevel(cell.value);
    if (level === 'off') continue;
    const start = Math.max(cell.start.getTime(), axis.start.getTime());
    const end = Math.min(cell.end.getTime(), axis.end.getTime());
    if (start >= end) continue;
    const [from, to] = [x(new Date(start)), x(new Date(end))];
    const width = Math.abs(to - from);
    const ratio = cell.value.ratio === null ? '' : ` data-ratio="${Math.round(cell.value.ratio * 10_000) / 10_000}"`;
    const text = level !== 'away' && width >= options.minText ? options.text(cell.value) : '';
    parts.push(
      `<div class="os-u os-u-${level}" style="left:${px(Math.min(from, to))};width:${px(width)}" data-start="${day(cell.start)}" data-state="${cell.value.state}"${ratio}>${text}</div>`,
    );
  }
  if (parts.length === 0) return '';
  return `<div class="os-utilization${options.group ? ' os-utilization-group' : ''}">${parts.join('')}</div>`;
}
