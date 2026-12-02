/**
 * The booking types' grids in the workspace's zone (M2 spec §4.1, §10.4), mirroring the engine's examples. All times
 * are UTC instants, so the file holds in every process zone (`pnpm test:zones`).
 */
import { describe, expect, it } from 'vitest';
import type { BookingType } from '../src/api/types';
import { alignEdit, finestGrid, type Grid, onGrid, roundToGrid } from '../src/time/grid';

const BERLIN = 'Europe/Berlin';
const step = (minuteStep: number): Grid => ({ granularity: 'minute', minuteStep });
const HALF_DAY: Grid = { granularity: 'half_day', minuteStep: 1 };
const DAY: Grid = { granularity: 'day', minuteStep: 1 };
const ANY: Grid = { granularity: 'any', minuteStep: 1 };
const at = (iso: string) => new Date(iso);
const iso = (date: Date) => date.toISOString();

describe('onGrid', () => {
  it.each([
    ['2027-01-04T08:30:00Z', true], // 09:30 in Berlin
    ['2027-01-04T08:31:00Z', false],
    ['2027-01-04T08:30:30Z', false],
    ['2027-01-03T23:00:00Z', true], // 00:00
    ['2027-01-04T22:30:00Z', true], // 23:30
  ])('30-minute steps: %s → %s', (time, expected) => {
    expect(onGrid(at(time), step(30), BERLIN)).toBe(expected);
  });

  it('moves a grid time that a gap skips with it', () => {
    // Berlin, 2027-03-28: clocks jump from 02:00 to 03:00. With 45-minute steps 02:15 is a grid time; it moves to 03:15.
    expect(onGrid(at('2027-03-28T01:00:00Z'), step(45), BERLIN)).toBe(true); // 03:00
    expect(onGrid(at('2027-03-28T01:15:00Z'), step(45), BERLIN)).toBe(true); // 03:15
    expect(onGrid(at('2027-03-28T01:30:00Z'), step(45), BERLIN)).toBe(false); // 03:30
  });

  it('puts both occurrences of a repeated grid time on the grid', () => {
    expect(onGrid(at('2027-10-31T00:30:00Z'), step(30), BERLIN)).toBe(true); // 02:30, the first
    expect(onGrid(at('2027-10-31T01:30:00Z'), step(30), BERLIN)).toBe(true); // 02:30, the second
  });

  it('starts days at local midnight, or where a gap moves it', () => {
    expect(onGrid(at('2026-09-06T04:00:00Z'), DAY, 'America/Santiago')).toBe(true); // 01:00: midnight is skipped
    expect(onGrid(at('2027-03-27T23:00:00Z'), DAY, BERLIN)).toBe(true);
    expect(onGrid(at('2027-10-30T22:00:00Z'), DAY, BERLIN)).toBe(true);
    expect(onGrid(at('2027-01-04T00:00:00Z'), DAY, BERLIN)).toBe(false); // 01:00 in Berlin
    expect(onGrid(at('2027-01-04T11:00:00Z'), DAY, BERLIN)).toBe(false); // noon
  });

  it('knows half days and the any grid', () => {
    expect(onGrid(at('2027-01-04T11:00:00Z'), HALF_DAY, BERLIN)).toBe(true);
    expect(onGrid(at('2027-01-03T23:00:00Z'), HALF_DAY, BERLIN)).toBe(true);
    expect(onGrid(at('2027-01-04T11:30:00Z'), HALF_DAY, BERLIN)).toBe(false);
    expect(onGrid(at('2027-01-04T08:30:30.5Z'), ANY, BERLIN)).toBe(true);
  });
});

describe('roundToGrid', () => {
  it.each([
    ['2027-01-04T08:14:00Z', '2027-01-04T08:00:00.000Z'],
    ['2027-01-04T08:15:00Z', '2027-01-04T08:30:00.000Z'], // a tie goes to the later time
    ['2027-01-04T08:16:59Z', '2027-01-04T08:30:00.000Z'],
    ['2027-01-04T08:30:00Z', '2027-01-04T08:30:00.000Z'],
  ])('30-minute steps: %s → %s', (time, expected) => {
    expect(iso(roundToGrid(at(time), step(30), BERLIN))).toBe(expected);
  });

  it('finds a grid time a gap moved', () => {
    // 03:10 on the spring-forward day: 03:00 is 10 minutes away, 03:15 (02:15 moved forward) only 5.
    expect(iso(roundToGrid(at('2027-03-28T01:10:00Z'), step(45), BERLIN))).toBe('2027-03-28T01:15:00.000Z');
  });

  it('rounds within a repeated hour to its own occurrence', () => {
    expect(iso(roundToGrid(at('2027-10-31T01:40:00Z'), step(30), BERLIN))).toBe('2027-10-31T01:30:00.000Z');
  });

  it('starts a Santiago day where its skipped midnight moved', () => {
    expect(iso(roundToGrid(at('2026-09-06T06:00:00Z'), DAY, 'America/Santiago'))).toBe('2026-09-06T04:00:00.000Z');
  });

  it('rounds half days, a tie going to the later one', () => {
    expect(iso(roundToGrid(at('2027-01-04T05:00:00Z'), HALF_DAY, BERLIN))).toBe('2027-01-04T11:00:00.000Z');
    expect(iso(roundToGrid(at('2027-01-04T04:59:00Z'), HALF_DAY, BERLIN))).toBe('2027-01-03T23:00:00.000Z');
  });

  it('leaves the any grid alone', () => {
    expect(iso(roundToGrid(at('2027-01-04T08:14:07Z'), ANY, BERLIN))).toBe('2027-01-04T08:14:07.000Z');
  });
});

describe('alignEdit', () => {
  it('rounds only the endpoints that moved', () => {
    const edit = alignEdit(
      at('2027-01-04T08:10:00Z'),
      at('2027-01-04T09:20:00Z'),
      { start: false, end: true },
      step(30),
      BERLIN,
    );
    expect([iso(edit.start), iso(edit.end)]).toEqual(['2027-01-04T08:10:00.000Z', '2027-01-04T09:30:00.000Z']);
  });

  it('gives a resize that would collapse one step', () => {
    const shrunk = alignEdit(
      at('2027-01-04T08:00:00Z'),
      at('2027-01-04T08:10:00Z'),
      { start: false, end: true },
      step(30),
      BERLIN,
    );
    expect([iso(shrunk.start), iso(shrunk.end)]).toEqual(['2027-01-04T08:00:00.000Z', '2027-01-04T08:30:00.000Z']);
    const fromLeft = alignEdit(
      at('2027-01-04T08:50:00Z'),
      at('2027-01-04T09:00:00Z'),
      { start: true, end: false },
      step(30),
      BERLIN,
    );
    expect([iso(fromLeft.start), iso(fromLeft.end)]).toEqual(['2027-01-04T08:30:00.000Z', '2027-01-04T09:00:00.000Z']);
  });

  it('gives a collapsed day booking its whole day: 23 hours on the spring-forward day', () => {
    const day = alignEdit(
      at('2027-03-27T23:00:00Z'),
      at('2027-03-28T03:00:00Z'),
      { start: false, end: true },
      DAY,
      BERLIN,
    );
    expect([iso(day.start), iso(day.end)]).toEqual(['2027-03-27T23:00:00.000Z', '2027-03-28T22:00:00.000Z']);
  });

  it('moves both endpoints of a drag to the grid in the workspace’s zone', () => {
    // A drag of 20 minutes as seen in Kolkata: 09:20-11:20 in Berlin → 09:30-11:30.
    const drag = alignEdit(
      at('2026-12-14T08:20:00Z'),
      at('2026-12-14T10:20:00Z'),
      { start: true, end: true },
      step(30),
      BERLIN,
    );
    expect([iso(drag.start), iso(drag.end)]).toEqual(['2026-12-14T08:30:00.000Z', '2026-12-14T10:30:00.000Z']);
  });

  it('leaves the any grid alone', () => {
    const edit = alignEdit(
      at('2027-01-04T08:10:07Z'),
      at('2027-01-04T09:20:00Z'),
      { start: true, end: true },
      ANY,
      BERLIN,
    );
    expect([iso(edit.start), iso(edit.end)]).toEqual(['2027-01-04T08:10:07.000Z', '2027-01-04T09:20:00.000Z']);
  });
});

describe('finestGrid', () => {
  const type = (granularity: Grid['granularity'], minute_step = 1) => ({ granularity, minute_step }) as BookingType;

  it('is a grid every type’s times lie on', () => {
    expect(finestGrid([])).toEqual(ANY);
    expect(finestGrid([type('minute', 30), type('minute', 45)])).toEqual(step(15));
    expect(finestGrid([type('day'), type('half_day')])).toEqual(HALF_DAY);
    expect(finestGrid([type('day')])).toEqual(DAY);
    expect(finestGrid([type('day'), type('minute', 60)])).toEqual(step(60));
    expect(finestGrid([type('minute', 30), type('any')])).toEqual(ANY);
  });
});
