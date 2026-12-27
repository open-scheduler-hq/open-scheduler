/**
 * When the one resource picked on `<os-calendar>` is closed (docs/bryntum.md): its non-working time and its blocked
 * periods, the ranges `<os-timeline>` draws behind its row. A day's column has them under its entries; a month's day is
 * marked when it's closed or blocked all day. Ranges are wall-clock times in the zone the calendar shows, as its stores
 * hold them, and `day` is a day's midnight in it.
 */
import type { RangeRow } from '@open-scheduler/core';
import { escapeHtml, inWholeDays } from '../ranges';

const DAY_MINUTES = 1440;

function after(day: Date): Date {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
}

/** Where `time` is in the column of `day`, in percent: by the clock, as the hours beside it, on every day of a year. */
function share(time: Date, day: Date): number {
  if (time <= day) return 0;
  if (time >= after(day)) return 100;
  const minutes = time.getHours() * 60 + time.getMinutes() + time.getSeconds() / 60;
  return Math.round((minutes / DAY_MINUTES) * 1_000_000) / 10_000;
}

/**
 * One element per range that is on `day`; then, over them, the names: a holiday's, a blocked period's. Names of the same
 * time, such as a holiday's in a closing week, have a line each (`--os-line`).
 */
export function dayRangesHtml(ranges: readonly RangeRow[], day: Date): string {
  const drawn: string[] = [];
  const named: { top: number; bottom: number; line: number; html: string }[] = [];
  for (const range of ranges) {
    const [top, bottom] = [share(range.start, day), share(range.end, day)];
    if (top >= bottom) continue;
    const place = `top:${top}%;height:${Math.round((bottom - top) * 10_000) / 10_000}%`;
    drawn.push(`<div class="os-range os-range-${escapeHtml(range.kind)}" style="${place}"></div>`);
    if (!range.name) continue;
    const taken = new Set(named.filter((other) => other.top < bottom && other.bottom > top).map(({ line }) => line));
    let line = 0;
    while (taken.has(line)) line++;
    const name = `<span class="os-range-name" style="--os-line:${line}">${escapeHtml(range.name)}</span>`;
    named.push({ top, bottom, line, html: `<div class="os-range-named" style="${place}">${name}</div>` });
  }
  return [...drawn, ...named.map(({ html }) => html)].join('');
}

export interface WholeDay {
  /** Without an open hour. */
  closed: boolean;
  /** Inside a blocked period, from midnight to midnight. */
  blocked: boolean;
  /** Of the holidays, exceptions and blocked periods on it. */
  names: string[];
}

export function wholeDay(ranges: readonly RangeRow[], day: Date): WholeDay {
  const end = after(day);
  const on = (range: RangeRow) => range.start < end && range.end > day;
  const isBlocked = (range: RangeRow) => range.kind === 'blocked';
  return {
    closed: inWholeDays(ranges).some((range) => !isBlocked(range) && on(range)),
    blocked: ranges.some((range) => isBlocked(range) && range.start <= day && range.end >= end),
    names: [...new Set(ranges.filter((range) => on(range) && range.name).map(({ name }) => name))],
  };
}
