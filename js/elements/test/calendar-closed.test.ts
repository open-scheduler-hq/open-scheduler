// @vitest-environment happy-dom
import type { RangeRow } from '@open-scheduler/core';
import { describe, expect, it } from 'vitest';
import { dayRangesHtml, wholeDay } from '../src/calendar/closed';

/** 2026-12-14 is a Monday. */
const at = (day: number, hour = 0, minute = 0) => new Date(2026, 11, day, hour, minute);
const range = (start: Date, end: Date, kind: RangeRow['kind'] = 'off', name = ''): RangeRow => ({
  start,
  end,
  kind,
  name,
});

function drawn(ranges: readonly RangeRow[], day: Date) {
  const layer = document.createElement('div');
  layer.innerHTML = dayRangesHtml(ranges, day);
  return [...layer.children].map((child) => ({ kind: child.className, style: child.getAttribute('style') }));
}

describe('dayRangesHtml', () => {
  it('draws a day’s closed hours as shares of its height, cut at midnight', () => {
    const nights = [range(at(11, 18), at(14, 8)), range(at(14, 18), at(15, 6)), range(at(16, 18), at(17, 8))];
    expect(drawn(nights, at(14))).toEqual([
      { kind: 'os-range os-range-off', style: 'top:0%;height:33.3333%' },
      { kind: 'os-range os-range-off', style: 'top:75%;height:25%' },
    ]);
    expect(drawn(nights, at(12))).toEqual([{ kind: 'os-range os-range-off', style: 'top:0%;height:100%' }]);
  });

  it('draws nothing on a day the resource is open all of, up to the midnight a range starts or ends at', () => {
    expect(drawn([range(at(13), at(14)), range(at(15), at(16))], at(14))).toEqual([]);
  });

  /** The names over the ranges: where each stands, in which line, and what it says. */
  function names(ranges: readonly RangeRow[], day: Date) {
    const layer = document.createElement('div');
    layer.innerHTML = dayRangesHtml(ranges, day);
    return [...layer.querySelectorAll('.os-range-name')].map((name) => ({
      at: name.parentElement?.getAttribute('style'),
      line: name.getAttribute('style'),
      text: name.textContent,
      over: name.parentElement?.previousElementSibling !== null,
    }));
  }

  it('says a holiday’s and a blocked period’s name, as text, over what is drawn', () => {
    const named = [
      range(at(14), at(15), 'holiday', 'Founding day'),
      range(at(15, 9), at(15, 12), 'blocked', '<b>R&D</b>'),
      range(at(15, 18), at(16)),
    ];
    expect(names(named, at(14))).toEqual([
      { at: 'top:0%;height:100%', line: '--os-line:0', text: 'Founding day', over: true },
    ]);
    expect(names(named, at(15))).toEqual([
      { at: 'top:37.5%;height:12.5%', line: '--os-line:0', text: '<b>R&D</b>', over: true },
    ]);
  });

  it('gives names at the same time a line each, and starts at the first line again after them', () => {
    const over = [
      range(at(14), at(15), 'holiday', 'Founding day'),
      range(at(12), at(16), 'blocked', 'Year-end closing'),
      range(at(14, 9), at(14, 12), 'blocked', 'Repair'),
    ];
    expect(names(over, at(14)).map(({ line, text }) => [line, text])).toEqual([
      ['--os-line:0', 'Founding day'],
      ['--os-line:1', 'Year-end closing'],
      ['--os-line:2', 'Repair'],
    ]);
    const apart = [range(at(14, 8), at(14, 9), 'blocked', 'A'), range(at(14, 9), at(14, 10), 'blocked', 'B')];
    expect(names(apart, at(14)).map(({ line }) => line)).toEqual(['--os-line:0', '--os-line:0']);
  });
});

describe('wholeDay', () => {
  it('names a day’s holiday and blocked period once each', () => {
    const twice = [range(at(14), at(15), 'holiday', 'Founding day'), range(at(12), at(16), 'blocked', 'Founding day')];
    expect(wholeDay([...twice, range(at(14), at(15), 'blocked', 'Repair')], at(14)).names).toEqual([
      'Founding day',
      'Repair',
    ]);
  });

  // Monday to Friday, eight to six; the 12th is a Saturday.
  const week = [range(at(11, 18), at(14, 8)), range(at(14, 18), at(15, 8)), range(at(15, 18), at(16, 8))];

  it('is closed on a day without an open hour, whatever closes it, and says its names', () => {
    expect(wholeDay(week, at(12))).toEqual({ closed: true, blocked: false, names: [] });
    expect(wholeDay(week, at(14))).toEqual({ closed: false, blocked: false, names: [] });
    const holiday = [...week, range(at(15), at(16), 'holiday', 'Founding day')];
    expect(wholeDay(holiday, at(15))).toEqual({ closed: true, blocked: false, names: ['Founding day'] });
    const half = [...week, range(at(15, 8), at(15, 18), 'exception', 'Stocktaking')];
    expect(wholeDay(half, at(15))).toEqual({ closed: true, blocked: false, names: ['Stocktaking'] });
  });

  it('is blocked by a period over all of the day; one over some hours is only named', () => {
    const blocked = (start: Date, end: Date) => [...week, range(start, end, 'blocked', 'Repair')];
    expect(wholeDay(blocked(at(14, 12), at(16)), at(15))).toEqual({ closed: false, blocked: true, names: ['Repair'] });
    expect(wholeDay(blocked(at(14, 12), at(16)), at(14))).toEqual({ closed: false, blocked: false, names: ['Repair'] });
    expect(wholeDay(blocked(at(14, 12), at(16)), at(16))).toEqual({ closed: false, blocked: false, names: [] });
  });
});
