/**
 * Days and times in a workspace's zone: New York's day starts across both of
 * its clock changes and the 25-hour day, a wall time Berlin skips still New York's, Santiago's skipped midnight, and
 * the round trips, all with the process in Berlin so a Date's local fields would give it away.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { allDayOf, dayStart, fromLocalInput, stillThere, todayIn, toLocalInput } from '../src/admin/zoned';

const NY = 'America/New_York';
const ZONE = process.env.TZ;

beforeAll(() => {
  process.env.TZ = 'Europe/Berlin';
});

afterAll(() => {
  process.env.TZ = ZONE;
});

describe('dayStart', () => {
  it.each([
    ['2026-03-08', '2026-03-08T05:00:00.000Z'],
    ['2026-03-09', '2026-03-09T04:00:00.000Z'],
    ['2026-03-29', '2026-03-29T04:00:00.000Z'],
    ['2026-11-01', '2026-11-01T04:00:00.000Z'],
    ['2026-11-02', '2026-11-02T05:00:00.000Z'],
  ])('starts %s in New York at %s', (day, instant) => {
    expect(dayStart(day, NY)).toBe(instant);
  });

  it('starts a day whose midnight is skipped when its clock starts again', () => {
    expect(dayStart('2026-09-06', 'America/Santiago')).toBe('2026-09-06T04:00:00.000Z');
    expect(toLocalInput('2026-09-06T04:00:00.000Z', 'America/Santiago')).toBe('2026-09-06T01:00');
  });
});

describe('stillThere', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('counts the last day itself, by the calendar of the zone asked about', () => {
    vi.useFakeTimers({ now: new Date('2027-03-02T03:00:00Z'), toFake: ['Date'] }); // still the 1st in New York
    expect(['2027-02-28', '2027-03-01', '2027-03-02'].map((day) => stillThere(day, NY))).toEqual([false, true, true]);
    expect(['2027-03-01', '2027-03-02'].map((day) => stillThere(day, 'Europe/Berlin'))).toEqual([false, true]);
    expect([stillThere(null, NY), stillThere(undefined, NY)]).toEqual([true, true]);
  });
});

describe('local inputs', () => {
  it('reads a wall time the browser’s zone skips in the workspace’s zone', () => {
    expect(fromLocalInput('2026-03-29T02:30', NY)).toBe('2026-03-29T06:30:00.000Z');
    expect(toLocalInput('2026-03-29T06:30:00.000Z', NY)).toBe('2026-03-29T02:30');
  });

  it('shows a stored time with seconds to the minute', () => {
    expect(toLocalInput('2026-08-10T17:30:15Z', NY)).toBe('2026-08-10T13:30');
  });

  it('takes a time with seconds too, and refuses what isn’t a time', () => {
    expect(fromLocalInput('2026-08-10T13:30:15', NY)).toBe('2026-08-10T17:30:15.000Z');
    expect(() => fromLocalInput('10.08.2026 13:30', NY)).toThrow();
  });

  it('gives a 25-hour day as one day', () => {
    const start = dayStart('2026-11-01', NY);
    const end = dayStart('2026-11-02', NY);
    expect(Date.parse(end) - Date.parse(start)).toBe(25 * 3_600_000);
  });
});

describe('allDayOf', () => {
  it('finds whole days across the long day', () => {
    expect(allDayOf('2026-11-01T04:00:00Z', '2026-11-03T05:00:00Z', NY)).toEqual({
      first: '2026-11-01',
      last: '2026-11-02',
    });
  });

  it('finds the day that starts at one in the morning', () => {
    expect(allDayOf('2026-09-06T04:00:00Z', '2026-09-07T03:00:00Z', 'America/Santiago')).toEqual({
      first: '2026-09-06',
      last: '2026-09-06',
    });
  });

  it('isn’t fooled by times of day or by an end before the start', () => {
    expect(allDayOf('2026-08-10T17:30:00Z', '2026-08-10T19:00:00Z', NY)).toBeNull();
    expect(allDayOf('2026-07-01T04:00:00Z', '2026-07-01T04:00:00Z', NY)).toBeNull();
    expect(allDayOf('2026-07-01T00:00:00Z', '2026-07-02T00:00:00Z', NY)).toBeNull();
  });
});

describe('todayIn', () => {
  it('is New York’s date at 23:30 in Berlin', () => {
    expect(todayIn(NY, Date.parse('2026-11-01T22:30:00Z'))).toBe('2026-11-01');
    expect(todayIn(NY, Date.parse('2026-11-01T03:30:00Z'))).toBe('2026-10-31');
  });
});
