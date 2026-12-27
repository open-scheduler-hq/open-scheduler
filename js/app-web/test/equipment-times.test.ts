/** The times of a booking of Equipment & rooms: how the end follows the start (`src/products/equipment/book.tsx`). */
import { describe, expect, it } from 'vitest';
import { startMoved } from '../src/products/equipment/book';

const BERLIN = 'Europe/Berlin';
const times = (startDay: string, startTime: string, endDay: string, endTime: string) => ({
  startDay,
  startTime,
  endDay,
  endTime,
});

describe('a start that is moved', () => {
  it('takes the end along, as far as it was by the clock', () => {
    const loan = times('2027-03-22', '10:00', '2027-03-24', '16:00');
    expect(startMoved(loan, { day: '2027-03-23', time: '11:30' }, BERLIN)).toEqual(
      times('2027-03-23', '11:30', '2027-03-25', '17:30'),
    );
    // The clocks go forward on March 28, back on October 31.
    expect(startMoved(loan, { day: '2027-03-26', time: '10:00' }, BERLIN)).toEqual(
      times('2027-03-26', '10:00', '2027-03-28', '16:00'),
    );
    expect(startMoved(loan, { day: '2027-10-30', time: '10:00' }, BERLIN)).toEqual(
      times('2027-10-30', '10:00', '2027-11-01', '16:00'),
    );
  });

  it('leads back to the same end from behind a clock change', () => {
    const over = times('2027-03-27', '10:00', '2027-03-28', '11:00');
    expect(startMoved(over, { day: '2027-03-22', time: '10:00' }, BERLIN)).toEqual(
      times('2027-03-22', '10:00', '2027-03-23', '11:00'),
    );
  });

  it('keeps the length in hours for a start in the hour the clocks skip, where the end by the clock is no later', () => {
    const hour = times('2027-03-28', '10:00', '2027-03-28', '11:00');
    expect(startMoved(hour, { day: '2027-03-28', time: '02:00' }, BERLIN)).toEqual(
      times('2027-03-28', '02:00', '2027-03-28', '04:00'),
    );
    // The hour that comes twice, as the first of the two.
    expect(startMoved(hour, { day: '2027-10-31', time: '02:30' }, BERLIN)).toEqual(
      times('2027-10-31', '02:30', '2027-10-31', '03:30'),
    );
  });

  it('leaves the end while one of them is half typed, or the end isn’t after the start', () => {
    const half = times('2027-03-22', '10:00', '', '11:00');
    expect(startMoved(half, { day: '2027-03-23', time: '10:00' }, BERLIN)).toEqual({ ...half, startDay: '2027-03-23' });
    const loan = times('2027-03-22', '10:00', '2027-03-24', '16:00');
    expect(startMoved(loan, { day: '', time: '10:00' }, BERLIN)).toEqual({ ...loan, startDay: '' });
    const before = times('2027-03-24', '10:00', '2027-03-22', '16:00');
    expect(startMoved(before, { day: '2027-03-25', time: '10:00' }, BERLIN)).toEqual({
      ...before,
      startDay: '2027-03-25',
    });
  });
});
