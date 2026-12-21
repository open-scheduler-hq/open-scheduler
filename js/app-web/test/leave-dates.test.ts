/** Leave's days (M10 spec §5.3): picked as days and halves in the company's zone, sent as instants, and the leave year. */
import { describe, expect, it } from 'vitest';
import { type Days, daysOf, leaveYear, spanOf } from '../src/products/leave/dates';

const BERLIN = 'Europe/Berlin';
const days = (first: string, last = first, firstPart: Days['firstPart'] = 'day', lastPart = firstPart): Days => ({
  first,
  last,
  firstPart,
  lastPart,
});

describe('spanOf', () => {
  it('takes whole days from midnight to midnight, and halves to or from midday', () => {
    expect(spanOf(days('2027-01-11', '2027-01-13', 'day', 'am'), 'half_day', BERLIN)).toEqual({
      start: '2027-01-10T23:00:00.000Z',
      end: '2027-01-13T11:00:00.000Z',
    });
    expect(spanOf(days('2027-01-11', '2027-01-11', 'pm'), 'half_day', BERLIN)).toEqual({
      start: '2027-01-11T11:00:00.000Z',
      end: '2027-01-11T23:00:00.000Z',
    });
    expect(spanOf(days('2027-01-11', '2027-01-11', 'am'), 'half_day', BERLIN)).toEqual({
      start: '2027-01-10T23:00:00.000Z',
      end: '2027-01-11T11:00:00.000Z',
    });
  });

  it('ignores halves on a type of whole days', () => {
    expect(spanOf(days('2027-01-11', '2027-01-11', 'pm'), 'day', BERLIN)).toEqual({
      start: '2027-01-10T23:00:00.000Z',
      end: '2027-01-11T23:00:00.000Z',
    });
  });

  it('is nothing without both days, or with the last before the first', () => {
    expect(spanOf(days(''), 'half_day', BERLIN)).toBeNull();
    expect(spanOf(days('2027-01-11', ''), 'half_day', BERLIN)).toBeNull();
    expect(spanOf(days('2027-01-12', '2027-01-11'), 'half_day', BERLIN)).toBeNull();
    expect(spanOf(days('0202-01-1'), 'half_day', BERLIN)).toBeNull();
  });
});

describe('daysOf', () => {
  it.each([
    ['whole days', days('2027-01-11', '2027-01-13')],
    ['one day', days('2027-01-11')],
    ['a morning', days('2027-01-11', '2027-01-11', 'am')],
    ['an afternoon', days('2027-01-11', '2027-01-11', 'pm')],
    ['from midday to midday', days('2027-01-11', '2027-01-13', 'pm', 'am')],
    ['a week in which the clocks change', days('2027-03-26', '2027-03-29')],
    ['the day the clocks change', days('2027-03-28', '2027-03-28', 'pm')],
  ])('gives back %s', (_, picked) => {
    const span = spanOf(picked, 'half_day', BERLIN);
    expect(span).not.toBeNull();
    expect(daysOf(span?.start ?? '', span?.end ?? '', BERLIN)).toEqual(picked);
  });
});

describe('leaveYear', () => {
  it('is the calendar year, or twelve months from another month', () => {
    expect(leaveYear('2027-02-10', 1)).toEqual({ first: '2027-01-01', last: '2027-12-31' });
    expect(leaveYear('2027-02-10', 3)).toEqual({ first: '2026-03-01', last: '2027-02-28' });
    expect(leaveYear('2027-02-10', 3, 1)).toEqual({ first: '2027-03-01', last: '2028-02-29' });
    expect(leaveYear('2027-03-01', 3, -1)).toEqual({ first: '2026-03-01', last: '2027-02-28' });
  });
});
