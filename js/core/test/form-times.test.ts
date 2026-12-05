/**
 * The booking form's times (M5 spec §4.3): days and half days in the workspace's zone, times of day in the display
 * zone, and an end that shows what it includes. All instants are UTC, so the file holds in every process zone.
 */
import { describe, expect, it } from 'vitest';
import { fromPicker, pickerZone, placed, toPicker } from '../src/form/times';
import type { Grid } from '../src/time/grid';

const BERLIN = 'Europe/Berlin';
const LA = 'America/Los_Angeles';
const at = (iso: string) => new Date(iso);
const iso = (date: Date) => date.toISOString();
const DAY: Grid = { granularity: 'day', minuteStep: 1 };
const HALF: Grid = { granularity: 'half_day', minuteStep: 1 };
const HALF_HOUR: Grid = { granularity: 'minute', minuteStep: 30 };

describe('pickerZone', () => {
  it('picks days in the workspace’s zone and times of day in the display zone', () => {
    expect(pickerZone('day', LA, BERLIN)).toBe(BERLIN);
    expect(pickerZone('half_day', LA, BERLIN)).toBe(BERLIN);
    expect(pickerZone('minute', LA, BERLIN)).toBe(LA);
    expect(pickerZone('any', LA, BERLIN)).toBe(LA);
  });
});

describe('days', () => {
  it('shows the first day and the last day included', () => {
    expect(toPicker(at('2027-01-17T23:00:00Z'), 'start', 'day', BERLIN)).toEqual({ date: '2027-01-18' });
    expect(toPicker(at('2027-01-19T23:00:00Z'), 'end', 'day', BERLIN)).toEqual({ date: '2027-01-19' });
  });

  it('gives back the workspace’s midnights, the end after the last day', () => {
    expect(iso(fromPicker({ date: '2027-01-18' }, 'start', 'day', BERLIN))).toBe('2027-01-17T23:00:00.000Z');
    expect(iso(fromPicker({ date: '2027-01-19' }, 'end', 'day', BERLIN))).toBe('2027-01-19T23:00:00.000Z');
  });

  it('counts a day with a clock change by its midnights', () => {
    // Berlin, 2027-03-28 has 23 hours.
    const start = fromPicker({ date: '2027-03-28' }, 'start', 'day', BERLIN);
    const end = fromPicker({ date: '2027-03-28' }, 'end', 'day', BERLIN);
    expect([iso(start), iso(end)]).toEqual(['2027-03-27T23:00:00.000Z', '2027-03-28T22:00:00.000Z']);
  });

  it('shows an end that isn’t at midnight on the day it falls in', () => {
    expect(toPicker(at('2027-01-19T14:00:00Z'), 'end', 'day', BERLIN)).toEqual({ date: '2027-01-19' });
  });
});

describe('half days', () => {
  it('shows a start by the half it begins and an end by the half it includes', () => {
    expect(toPicker(at('2027-01-18T11:00:00Z'), 'start', 'half_day', BERLIN)).toEqual({
      date: '2027-01-18',
      half: 'pm',
    });
    expect(toPicker(at('2027-01-18T11:00:00Z'), 'end', 'half_day', BERLIN)).toEqual({ date: '2027-01-18', half: 'am' });
    expect(toPicker(at('2027-01-18T23:00:00Z'), 'end', 'half_day', BERLIN)).toEqual({ date: '2027-01-18', half: 'pm' });
  });

  it.each([
    [{ date: '2027-01-18', half: 'am' as const }, 'start' as const, '2027-01-17T23:00:00.000Z'],
    [{ date: '2027-01-18', half: 'pm' as const }, 'start' as const, '2027-01-18T11:00:00.000Z'],
    [{ date: '2027-01-18', half: 'am' as const }, 'end' as const, '2027-01-18T11:00:00.000Z'],
    [{ date: '2027-01-18', half: 'pm' as const }, 'end' as const, '2027-01-18T23:00:00.000Z'],
  ])('%o as the %s is %s', (value, edge, expected) => {
    expect(iso(fromPicker(value, edge, 'half_day', BERLIN))).toBe(expected);
  });

  it('round-trips', () => {
    for (const time of ['2027-01-17T23:00:00Z', '2027-01-18T11:00:00Z']) {
      for (const edge of ['start', 'end'] as const) {
        expect(iso(fromPicker(toPicker(at(time), edge, 'half_day', BERLIN), edge, 'half_day', BERLIN))).toBe(
          iso(at(time)),
        );
      }
    }
  });
});

describe('times of day', () => {
  it('shows and reads the wall clock of the zone', () => {
    expect(toPicker(at('2027-01-18T08:30:00Z'), 'start', 'minute', LA)).toEqual({ date: '2027-01-18', time: '00:30' });
    expect(iso(fromPicker({ date: '2027-01-18', time: '00:30' }, 'start', 'minute', LA))).toBe(
      '2027-01-18T08:30:00.000Z',
    );
  });

  it('moves a time the clocks skip forward', () => {
    expect(iso(fromPicker({ date: '2027-03-28', time: '02:30' }, 'start', 'minute', BERLIN))).toBe(
      '2027-03-28T01:30:00.000Z',
    );
  });
});

describe('placed', () => {
  it('snaps what moved to the grid in the workspace’s zone and leaves the rest', () => {
    const start = at('2027-01-18T08:10:00Z'); // 09:10 in Berlin
    const end = at('2027-01-18T09:47:00Z'); // off the grid, untouched
    const result = placed(start, end, { start: true, end: false }, HALF_HOUR, BERLIN);
    expect([iso(result.start), iso(result.end)]).toEqual(['2027-01-18T08:00:00.000Z', '2027-01-18T09:47:00.000Z']);
  });

  it('moves the end one step past a start that passed it', () => {
    const result = placed(
      at('2027-01-18T12:00:00Z'),
      at('2027-01-18T10:00:00Z'),
      { start: true, end: false },
      HALF_HOUR,
      BERLIN,
    );
    expect([iso(result.start), iso(result.end)]).toEqual(['2027-01-18T12:00:00.000Z', '2027-01-18T12:30:00.000Z']);
    const days = placed(
      at('2027-01-19T23:00:00Z'),
      at('2027-01-18T23:00:00Z'),
      { start: true, end: false },
      DAY,
      BERLIN,
    );
    expect(iso(days.end)).toBe('2027-01-20T23:00:00.000Z');
  });

  it('snaps half days to midnight and noon', () => {
    const result = placed(
      at('2027-01-18T09:00:00Z'),
      at('2027-01-18T15:00:00Z'),
      { start: true, end: true },
      HALF,
      BERLIN,
    );
    expect([iso(result.start), iso(result.end)]).toEqual(['2027-01-18T11:00:00.000Z', '2027-01-18T23:00:00.000Z']);
  });
});
