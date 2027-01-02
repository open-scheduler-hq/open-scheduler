/** The time axis of each zoom (M12 spec §5.1). */
import { describe, expect, it } from 'vitest';
import type { Clock } from '../src/gantt/model';
import { type GanttPeriod, type GanttZoom, ZOOMS } from '../src/gantt/types';
import { axisFor, including, parseZoom, presetFor, stepOf, stepped, tickAt } from '../src/gantt/zoom';

const DAYS: Clock = { unit: 'day', zone: 'UTC' };
const TIMES: Clock = { unit: 'time', zone: 'Europe/Berlin' };
const day = (date: Date) => [date.getFullYear(), date.getMonth() + 1, date.getDate()].join('-');
const headers = (...args: Parameters<typeof presetFor>) =>
  presetFor(...args).headers.map(({ renderer }) => renderer(new Date(2027, 2, 1, 9)));

describe('a zoom', () => {
  it('snaps to the plan’s step, or to the next that is a pixel wide', () => {
    for (const zoom of ZOOMS) {
      expect(presetFor(zoom, DAYS, 'en').timeResolution).toEqual({ unit: 'day', increment: zoom === 'year' ? 7 : 1 });
    }
    const steps = ZOOMS.map((zoom) => Object.values(presetFor(zoom, TIMES, 'en').timeResolution).join(' '));
    expect(steps).toEqual(['minute 5', 'hour 1', 'hour 2', 'day 1', 'day 1', 'day 7']);
  });

  it('steps by the clock on the wall, so that an evening stays one when the clocks change', () => {
    const evening = '2027-03-27T18:30:00Z'; // 19:30 in Berlin, the night before its clocks go forward
    const by = (count: number, zoom: GanttZoom) => stepped(evening, count, stepOf(zoom, 'time'), TIMES);
    expect(by(2, 'month')).toBe('2027-03-29T17:30:00Z');
    expect(by(1, 'year')).toBe('2027-04-03T17:30:00Z');
    expect(by(-3, 'day')).toBe('2027-03-27T15:30:00Z');
    expect(by(12, 'week')).toBe('2027-03-28T17:30:00Z');
    expect(by(-1, 'hour')).toBe('2027-03-27T18:25:00Z');
    expect(by(0, 'day')).toBe(evening);
    expect(stepped('2027-03-27', 2, stepOf('year', 'day'), DAYS)).toBe('2027-04-10');
  });

  it('says its dates in the reader’s language', () => {
    expect(headers('day', DAYS, 'de')).toEqual(['März 2027', '1']);
    expect(headers('week', DAYS, 'en-GB')).toEqual(['March 2027', '1 Mar']);
    expect(headers('month', DAYS, 'en-GB')).toEqual(['2027', 'Mar']);
    expect(headers('quarter', DAYS, 'de')).toEqual(['2027', 'Q1']);
    expect(headers('hour', TIMES, 'de')).toEqual(['Mo., 1. März 2027', '9:00']);
    // "9:00 AM" is wider than an hour.
    expect(headers('hour', TIMES, 'en-US')[1]?.replace(/\s/g, ' ')).toBe('9 AM');
  });

  it('is weeks without a good one, hours in a time plan, and never hours in a day plan', () => {
    expect(parseZoom(null, 'day')).toBe('week');
    expect(parseZoom('sideways', 'time')).toBe('hour');
    expect(parseZoom('hour', 'day')).toBe('day');
    expect(parseZoom(' Month ', 'day')).toBe('month');
  });
});

describe('the axis', () => {
  const reach = ['2027-03-10', '2027-06-20'] as const;

  it('runs over the whole plan, from the start of a tick', () => {
    const week = axisFor('week', DAYS, 'de', reach, undefined);
    expect(day(week.startDate)).toBe('2027-2-22'); // a Monday, two weeks before
    expect(week.endDate.getTime()).toBeGreaterThan(new Date(2027, 5, 20).getTime());
    expect(day(axisFor('week', DAYS, 'en-US', reach, undefined).startDate)).toBe('2027-2-21'); // a Sunday
    expect(day(axisFor('quarter', DAYS, 'de', reach, undefined).startDate)).toBe('2026-10-1');
  });

  it('has today on it if that’s near, and not if it’s years away', () => {
    const near = axisFor('day', DAYS, 'de', reach, '2027-02-20');
    expect(day(near.startDate)).toBe('2027-2-19');
    expect(day(axisFor('day', DAYS, 'de', reach, '2020-02-20').startDate)).toBe('2027-3-3');
  });

  it('has the marked periods near the plan on it, and doesn’t run to one that is years away', () => {
    const period = (start: string, end: string): GanttPeriod => ({ id: start, name: 'Fair', color: null, start, end });
    const axis = (...periods: GanttPeriod[]) => axisFor('day', DAYS, 'de', reach, undefined, undefined, periods);
    const alone = axis();
    const near = axis(period('2027-07-10', '2027-07-20'), period('2027-02-10', '2027-02-12'));
    expect(near.startDate <= new Date(2027, 1, 10) && near.endDate >= new Date(2027, 6, 20)).toBe(true);
    expect(axis(period('2031-07-10', '2031-07-20'), period('1990-02-10', '1990-02-12'))).toEqual(alone);
    // One that goes on for years shows as far as it's near.
    const long = axis(period('1990-02-10', '2047-01-01'));
    expect(long.startDate < alone.startDate && long.startDate > new Date(2026, 10, 1)).toBe(true);
    expect(long.endDate > alone.endDate && long.endDate < new Date(2027, 11, 1)).toBe(true);
    // The axis there is already doesn't bring others near.
    const shown = { ...alone, endDate: new Date(2030, 11, 1) };
    expect(axisFor('day', DAYS, 'de', reach, undefined, shown, [period('2031-01-10', '2031-01-20')])).toEqual(shown);
  });

  it('only grows', () => {
    const first = axisFor('week', DAYS, 'de', reach, undefined);
    const shorter = axisFor('week', DAYS, 'de', ['2027-04-10', '2027-04-20'], undefined, first);
    expect(shorter).toEqual(first);
    const longer = axisFor('week', DAYS, 'de', ['2027-01-10', '2030-04-20'], undefined, first);
    expect(longer.startDate < first.startDate && longer.endDate > first.endDate).toBe(true);
  });

  it('has an end, also for a date typed wrong', () => {
    const { startDate, endDate } = axisFor('day', DAYS, 'de', ['2027-03-10', '9027-06-20'], undefined);
    expect((endDate.getTime() - startDate.getTime()) / 86_400_000).toBeLessThan(9001);
  });

  it('stands at today without a plan', () => {
    const { startDate, endDate } = axisFor('week', DAYS, 'de', undefined, '2027-05-05');
    expect(startDate < new Date(2027, 4, 5) && endDate > new Date(2027, 4, 5)).toBe(true);
  });

  describe('where the reader goes past its end', () => {
    const shown = axisFor('week', DAYS, 'de', reach, undefined);
    const go = (from: Date, to = from, zoom: 'hour' | 'week' = 'week', on = shown) =>
      including(on, zoom, 'de', from, to);

    it('grows on that side alone, by more than was asked for', () => {
      expect(go(new Date(2027, 3, 1))).toEqual(shown);
      const later = go(new Date(2028, 0, 5));
      expect(later.startDate).toEqual(shown.startDate);
      expect(later.endDate > new Date(2028, 5, 1)).toBe(true);
      const earlier = go(new Date(2026, 0, 7), new Date(2026, 2, 1));
      expect(earlier.endDate).toEqual(shown.endDate);
      expect(earlier.startDate < new Date(2025, 8, 1)).toBe(true);
      expect(earlier.startDate.getDay()).toBe(1);
    });

    it('has room for what is years away, and comes back to the plan from there', () => {
      const hours = axisFor('hour', TIMES, 'de', ['2027-03-10T08:00:00Z', '2027-03-11T08:00:00Z'], undefined);
      const away = go(new Date(2031, 0, 5), undefined, 'hour', hours);
      expect(away.startDate > hours.endDate && away.endDate > new Date(2031, 0, 5)).toBe(true);
      // A change of the plan doesn't take the reader away from there.
      const changed = axisFor('hour', TIMES, 'de', ['2027-03-10T08:00:00Z', '2027-03-12T08:00:00Z'], undefined, away);
      expect(changed).toEqual(away);
      const back = go(hours.startDate, undefined, 'hour', away);
      expect(back.startDate < hours.startDate && back.endDate < away.startDate).toBe(true);
    });

    it('ends where a plan’s dates do', () => {
      expect(day(go(new Date(1970, 0, 2)).startDate)).toBe('1970-1-1');
      expect(day(go(new Date(2199, 11, 30)).endDate)).toBe('2200-1-1');
    });
  });

  it('finds the start of a tick, or of the next one', () => {
    const wednesday = new Date(2027, 2, 10);
    expect([day(tickAt(wednesday, 'week', 'de')), day(tickAt(wednesday, 'week', 'de', true))]).toEqual([
      '2027-3-8',
      '2027-3-15',
    ]);
    expect(day(tickAt(new Date(2027, 2, 8), 'week', 'de', true))).toBe('2027-3-8');
  });
});
