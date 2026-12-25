// @vitest-environment happy-dom
import type { Grid, RangeRow } from '@open-scheduler/core';
import { describe, expect, it } from 'vitest';
import { inWholeDays, opensOn, rangeAt, rangesHtml, resolutionFor, tailsHtml } from '../src/ranges';

const HOUR = 3_600_000;
const AXIS = { start: new Date(2026, 11, 14), end: new Date(2026, 11, 15) };
/** Ten pixels an hour from the axis start. */
const x = (date: Date) => ((date.getTime() - AXIS.start.getTime()) / HOUR) * 10;
const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute);

function drawn(ranges: readonly RangeRow[], now?: Date, place = x, nowLabel?: string) {
  const layer = document.createElement('div');
  layer.innerHTML = rangesHtml(ranges, AXIS, place, now, nowLabel);
  return [...layer.children].map((child) => ({
    className: child.className,
    style: child.getAttribute('style'),
    title: child.getAttribute('title'),
  }));
}

describe('inWholeDays', () => {
  const range = (start: Date, end: Date, kind: RangeRow['kind'] = 'off', name = ''): RangeRow => ({
    start,
    end,
    kind,
    name,
  });

  it('keeps the days a row is closed all of: a weekend, not the nights before and after it', () => {
    // Monday to Friday, eight to five; the 12th is a Saturday.
    const week = [
      range(at(10, 17), at(11, 8)),
      range(at(11, 17), at(14, 8)),
      range(at(14, 17), at(15, 8)),
      range(at(15, 0), at(15, 8)),
    ];
    expect(inWholeDays(week)).toEqual([range(at(12, 0), at(14, 0))]);
  });

  it('adds up what closes a day, each part keeping its kind and name', () => {
    const parts = [
      range(at(14, 12), at(15, 0), 'exception', 'Stocktaking'),
      range(at(13, 17), at(14, 12)),
      range(at(16, 0), at(17, 0), 'holiday', 'Founding day'),
    ];
    expect(inWholeDays(parts)).toEqual([
      range(at(14, 12), at(15, 0), 'exception', 'Stocktaking'),
      range(at(14, 0), at(14, 12)),
      range(at(16, 0), at(17, 0), 'holiday', 'Founding day'),
    ]);
  });

  it('leaves a blocked period its times, and an open afternoon unshaded', () => {
    const blocked = range(at(14, 9), at(14, 13), 'blocked', 'Inventory');
    expect(inWholeDays([blocked, range(at(13, 17), at(14, 12)), range(at(14, 20), at(15, 12))])).toEqual([blocked]);
  });
});

describe('opensOn', () => {
  const off = (from: Date, to: Date, kind: RangeRow['kind'] = 'off'): RangeRow => ({
    start: from,
    end: to,
    kind,
    name: '',
  });

  it('is when the first row opens that day', () => {
    const rows = [[off(at(13, 17), at(14, 9)), off(at(14, 17), at(15, 9))], [off(at(13, 20), at(14, 7, 30))]];
    expect(opensOn(rows, AXIS)).toEqual(at(14, 7, 30));
  });

  it('is after a blocked morning or a holiday that ends that day, whatever order they come in', () => {
    const rows = [[off(at(14, 7), at(14, 10), 'blocked'), off(at(13, 17), at(14, 8)), off(at(14, 12), at(14, 13))]];
    expect(opensOn(rows, AXIS)).toEqual(at(14, 10));
  });

  it('leaves out rows that are open at midnight, that are closed all day, and that say nothing', () => {
    expect(opensOn([[off(at(14, 17), at(15, 9))], [off(at(12, 0), at(16, 0), 'holiday')], []], AXIS)).toBeUndefined();
  });
});

describe('rangesHtml', () => {
  it('draws each range clipped to the time axis, and nothing for ranges outside it', () => {
    const ranges: RangeRow[] = [
      { start: at(13, 17), end: at(14, 7), kind: 'off', name: '' },
      { start: at(14, 12), end: at(14, 13), kind: 'exception', name: 'Staff meeting' },
      { start: at(14, 17), end: at(15, 7), kind: 'holiday', name: 'Christmas Eve' },
      { start: at(15, 0), end: at(15, 17), kind: 'blocked', name: 'Inventory' },
      { start: at(13, 0), end: at(13, 7), kind: 'off', name: '' },
    ];
    expect(drawn(ranges)).toEqual([
      { className: 'os-range os-range-off', style: 'left:0px;width:70px', title: null },
      { className: 'os-range os-range-exception', style: 'left:120px;width:10px', title: 'Staff meeting' },
      { className: 'os-range os-range-holiday', style: 'left:170px;width:70px', title: 'Christmas Eve' },
    ]);
  });

  it('escapes names', () => {
    const name = '<img src=x onerror=alert(1)> & "Co" \'s';
    const ranges: RangeRow[] = [{ start: at(14, 8), end: at(14, 9), kind: 'blocked', name }];
    expect(rangesHtml(ranges, AXIS, x, undefined)).not.toContain('<img');
    expect(drawn(ranges)[0]?.title).toBe(name);
  });

  it('escapes the kind, which comes from the server', () => {
    const kind = 'off"><img src=x onerror=alert(1)>' as RangeRow['kind'];
    const layer = document.createElement('div');
    layer.innerHTML = rangesHtml([{ start: at(14, 8), end: at(14, 9), kind, name: '' }], AXIS, x, undefined);
    expect(layer.querySelector('img')).toBeNull();
    expect(layer.children).toHaveLength(1);
    expect(layer.firstElementChild?.className).toBe(`os-range os-range-${kind}`);
  });

  it('draws a line at the current time when it is on the axis', () => {
    expect(drawn([], at(14, 8, 30))).toEqual([{ className: 'os-now', style: 'left:85px', title: null }]);
    expect(drawn([], at(15, 0))).toEqual([]);
    expect(drawn([], at(13, 23))).toEqual([]);
    expect(drawn([], undefined)).toEqual([]);
  });

  it('labels the line, escaped', () => {
    expect(drawn([], at(14, 8, 30), x, 'Jetzt <"&">')).toEqual([
      { className: 'os-now', style: 'left:85px', title: 'Jetzt <"&">' },
    ]);
  });

  it('places ranges to a hundredth of a pixel, also when later times lie further left', () => {
    const third = (date: Date) => x(date) / 3;
    const ranges: RangeRow[] = [{ start: at(14, 1), end: at(14, 2), kind: 'off', name: '' }];
    expect(drawn(ranges, undefined, third)[0]?.style).toBe('left:3.33px;width:3.33px');
    const rightToLeft = (date: Date) => 240 - x(date);
    expect(drawn(ranges, undefined, rightToLeft)[0]?.style).toBe('left:220px;width:10px');
  });
});

describe('rangeAt', () => {
  const ranges: RangeRow[] = [
    { start: at(14, 0), end: at(14, 8), kind: 'off', name: '' },
    { start: at(14, 0), end: at(15, 0), kind: 'holiday', name: 'Christmas Eve' },
    { start: at(14, 12), end: at(14, 14), kind: 'blocked', name: 'Inventory' },
  ];

  it('finds the range with a name at a time, a blocked period first', () => {
    expect(rangeAt(ranges, at(14, 7))?.name).toBe('Christmas Eve');
    expect(rangeAt(ranges, at(14, 12))?.name).toBe('Inventory');
    expect(rangeAt(ranges, at(14, 14))?.name).toBe('Christmas Eve');
  });

  it('finds nothing outside the ranges, or in plain time off', () => {
    expect(rangeAt(ranges, at(15, 0))).toBeUndefined();
    expect(rangeAt(ranges.slice(0, 1), at(14, 7))).toBeUndefined();
  });
});

describe('resolutionFor', () => {
  it.each([
    [
      { granularity: 'minute', minuteStep: 30 },
      { unit: 'minute', increment: 30 },
    ],
    [
      { granularity: 'minute', minuteStep: 1440 },
      { unit: 'day', increment: 1 },
    ],
    [
      { granularity: 'half_day', minuteStep: 1 },
      { unit: 'hour', increment: 12 },
    ],
    [
      { granularity: 'day', minuteStep: 1 },
      { unit: 'day', increment: 1 },
    ],
    [{ granularity: 'any', minuteStep: 1 }, undefined],
  ])('%j → %j', (grid, resolution) => {
    expect(resolutionFor(grid as Grid)).toEqual(resolution);
  });
});

describe('tailsHtml', () => {
  function tails(spans: { start: Date; end: Date; title: string }[]) {
    const layer = document.createElement('div');
    layer.innerHTML = tailsHtml(spans, AXIS, x);
    return [...layer.children].map((child) => [
      child.className,
      child.getAttribute('style'),
      child.getAttribute('title'),
    ]);
  }

  it('draws an overdue stretch from the end to now, clipped to the axis, its title escaped', () => {
    expect(
      tails([
        { start: at(14, 10), end: at(14, 15), title: 'Overdue since <10:00>' },
        { start: at(10, 9), end: at(14, 6), title: 'Long ago' },
        { start: at(16, 9), end: at(16, 10), title: 'Not on the axis' },
      ]),
    ).toEqual([
      ['os-overdue-tail', 'left:100px;width:50px', 'Overdue since <10:00>'],
      ['os-overdue-tail', 'left:0px;width:60px', 'Long ago'],
    ]);
    expect(tailsHtml([], AXIS, x)).toBe('');
  });
});
