/**
 * The utilization strip (M5 spec §14): one cell per bucket at the bottom of a resource's row, or across a group row,
 * as HTML for the row's layer (docs/bryntum.md, "The utilization strip"). The layer takes no pointer events: the hover
 * text comes from the schedule tooltip.
 */
import {
  dateFormat,
  type Translator,
  type Utilization,
  type UtilizationCell,
  type UtilizationLevel,
  type UtilizationValue,
  utilizationLevel,
} from '@open-scheduler/core';
import { weekNumber } from './range';
import { type Axis, escapeHtml } from './ranges';

export interface StripOptions {
  /** A group row's strip covers the row. */
  readonly group: boolean;
  /** The narrowest cell, in px, that shows its percentage. */
  readonly minText: number;
  /** The cell's text: its percentage in the element's language, or the units left in its bucket (`index`). */
  readonly text: (value: UtilizationValue, index: number) => string;
  /** The bucket's level when the strip sets it (the peak, in "units left" mode); else its share booked's. */
  readonly level?: (value: UtilizationValue, index: number) => UtilizationLevel | undefined;
  /**
   * The cell in words (`utilizationAlt`), its name for a screen reader: every cell gets it, whatever its width, since
   * its level is a colour and its text may not fit. Runs for each cell of a row as the row is drawn, so it stays cheap.
   */
  readonly alt: (value: UtilizationValue, index: number, level: UtilizationLevel) => string;
  /** The timeline's text, in px: one larger than usual makes the cells' larger (`textSize`). */
  readonly page?: number;
  /** The widest usual text, so that all of them are as large as it can be ("100%"). */
  readonly widest?: string;
}

/** The narrowest cell that shows its percentage. */
export const MIN_TEXT_WIDTH = 36;

/** The page's usual text, a cell's in it (styles.css has it too), and what a cell keeps free beside its text. */
const PAGE_TEXT = 16;
const CELL_TEXT = 10;
const CELL_AIR = 3;

/** About how wide a text is, as a part of its size: a little more than in the fonts a page usually has. */
function breadth(text: string): number {
  let sum = 0;
  for (const letter of text) sum += /\s/.test(letter) ? 0.3 : letter === '%' ? 1.05 : 0.64;
  return sum;
}

/** The size of a cell's text, which grows with the page's as far as the cell is wide enough for it. */
function textSize(text: string, width: number, { page = PAGE_TEXT, widest = '' }: StripOptions): number {
  const room = (width - CELL_AIR) / Math.max(breadth(text), breadth(widest), 1);
  return Math.max(CELL_TEXT, Math.floor(Math.min((page * CELL_TEXT) / PAGE_TEXT, room) * 10) / 10);
}

/**
 * The hover's name for a bucket that starts on `day` (`YYYY-MM-DD`, the workspace's day, wherever it's shown): "Wed,
 * Dec 16", "week 51" (numbered from `weekStartDay`, 0 Sunday, as the time axis numbers weeks), or "December 2026".
 */
export function utilizationPeriod(
  translator: Translator,
  step: Utilization['step'],
  day: string,
  weekStartDay: number,
): string {
  const [year = 1970, month = 1, date = 1] = day.split('-').map(Number);
  if (step === 'week')
    return translator.t('ui.utilization.week', {
      week: weekNumber(new Date(year, month - 1, date), weekStartDay).week,
    });
  const options: Intl.DateTimeFormatOptions =
    step === 'day' ? { weekday: 'short', month: 'short', day: 'numeric' } : { month: 'long', year: 'numeric' };
  // The day itself, not an instant: formatted in UTC, it can't move to a neighbour in any zone.
  return dateFormat(translator.locale, { ...options, timeZone: 'UTC' }).format(
    new Date(Date.UTC(year, month - 1, date)),
  );
}

function px(value: number): string {
  return `${Math.round(value * 100) / 100}px`;
}

/**
 * The strip's HTML: a cell per bucket that isn't off, clipped to the time axis, with its level as a class
 * (`os-u-calm`, `-full`, `-over`, `-away`), its own first day (`data-start`, the workspace's), state and ratio as data, and
 * its percentage when it's wide enough. Each is an image named by `alt`. Nothing without cells. Every text, a
 * translation's or the server's, is escaped: an override's markup shows as text.
 */
export function utilizationHtml(
  cells: readonly UtilizationCell[],
  axis: Axis,
  x: (date: Date) => number,
  options: StripOptions,
): string {
  const parts: string[] = [];
  for (const [index, cell] of cells.entries()) {
    const own = utilizationLevel(cell.value);
    if (own === 'off') continue;
    const level = own === 'away' ? own : (options.level?.(cell.value, index) ?? own);
    const start = Math.max(cell.start.getTime(), axis.start.getTime());
    const end = Math.min(cell.end.getTime(), axis.end.getTime());
    if (start >= end) continue;
    const [from, to] = [x(new Date(start)), x(new Date(end))];
    const width = Math.abs(to - from);
    const ratio = cell.value.ratio === null ? '' : ` data-ratio="${Math.round(cell.value.ratio * 10_000) / 10_000}"`;
    const text = level !== 'away' && width >= options.minText ? options.text(cell.value, index) : '';
    const size = text === '' ? CELL_TEXT : textSize(text, width, options);
    const larger = size > CELL_TEXT ? `;font-size:${size}px` : '';
    // The tentative part of booked as a lighter band at the bottom (M8 spec §7.1): its share of booked.
    const share = level !== 'away' && cell.value.booked > 0 ? (cell.value.tentative ?? 0) / cell.value.booked : 0;
    const held = share > 0 ? Math.round(Math.min(share, 1) * 10_000) / 10_000 : 0;
    const band = held > 0 ? `<div class="os-u-tentative" style="height:${Math.round(held * 1000) / 10}%"></div>` : '';
    const tentative = held > 0 ? ` data-tentative="${held}"` : '';
    const alt = escapeHtml(options.alt(cell.value, index, level));
    parts.push(
      `<div class="os-u os-u-${level}" role="img" aria-label="${alt}" style="left:${px(Math.min(from, to))};width:${px(width)}${larger}" data-start="${escapeHtml(cell.day)}" data-state="${escapeHtml(cell.value.state)}"${ratio}${tentative}>${band}${escapeHtml(text)}</div>`,
    );
  }
  if (parts.length === 0) return '';
  return `<div class="os-utilization${options.group ? ' os-utilization-group' : ''}">${parts.join('')}</div>`;
}
