import { describe, expect, it } from 'vitest';
import { covers, loadWindow, MAX_WINDOW_DAYS, visibleRange } from '../src/range';

const DAY = 86_400_000;
const day = (year: number, month: number, date: number, hours = 0) => new Date(year, month - 1, date, hours);

describe('visibleRange', () => {
  it('shows the whole month around the date', () => {
    expect(visibleRange('month', day(2026, 12, 14), 1)).toEqual({ start: day(2026, 12, 1), end: day(2027, 1, 1) });
    expect(visibleRange('month', day(2027, 2, 28), 1)).toEqual({ start: day(2027, 2, 1), end: day(2027, 3, 1) });
  });

  it('shows the week around the date, starting on the given weekday', () => {
    // 2026-12-16 is a Wednesday.
    expect(visibleRange('week', day(2026, 12, 16), 1)).toEqual({ start: day(2026, 12, 14), end: day(2026, 12, 21) });
    expect(visibleRange('week', day(2026, 12, 16), 0)).toEqual({ start: day(2026, 12, 13), end: day(2026, 12, 20) });
    expect(visibleRange('week', day(2026, 12, 14), 1).start).toEqual(day(2026, 12, 14));
  });
});

describe('loadWindow', () => {
  it('adds a month on each side in month view and a week in week view', () => {
    const december = { start: day(2026, 12, 1), end: day(2027, 1, 1) };
    expect(loadWindow('month', december)).toEqual({ start: day(2026, 10, 31), end: day(2027, 2, 1) });
    const week = { start: day(2026, 12, 14), end: day(2026, 12, 21) };
    expect(loadWindow('week', week)).toEqual({ start: day(2026, 12, 7), end: day(2026, 12, 28) });
  });

  it('widens a visible range with times to whole days', () => {
    const range = { start: day(2026, 12, 14, 6), end: day(2026, 12, 14, 18) };
    expect(loadWindow('week', range)).toEqual({ start: day(2026, 12, 7), end: day(2026, 12, 22) });
  });

  it('never asks for more than the server allows', () => {
    const wide = { start: day(2026, 1, 1), end: day(2027, 6, 1) };
    const window = loadWindow('month', wide);
    expect(window.start).toEqual(day(2025, 12, 1));
    expect(window.end.getTime() - window.start.getTime()).toBe(MAX_WINDOW_DAYS * DAY);
  });
});

describe('covers', () => {
  const window = { start: day(2026, 12, 1), end: day(2027, 1, 1) };

  it('is true only when the range lies inside the window', () => {
    expect(covers(window, window)).toBe(true);
    expect(covers(window, { start: day(2026, 12, 5), end: day(2026, 12, 6) })).toBe(true);
    expect(covers(window, { start: day(2026, 11, 30), end: day(2026, 12, 6) })).toBe(false);
    expect(covers(window, { start: day(2026, 12, 30), end: day(2027, 1, 2) })).toBe(false);
  });

  it('is false when nothing has been loaded yet', () => {
    expect(covers(undefined, window)).toBe(false);
  });
});
