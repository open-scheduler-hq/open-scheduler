import { describe, expect, it } from 'vitest';
import { isAllDay } from '../src/calendar/all-day';

/** Wall-clock times, as the calendar's stores hold them (the display zone's). */
const at = (text: string) => new Date(`${text}:00`);

describe('which entries are all-day (M5 spec §11.2, Decision 5)', () => {
  it('makes a day type’s booking all-day while the calendar shows the workspace’s zone', () => {
    expect(isAllDay('day', at('2027-04-20T00:00'), at('2027-04-22T00:00'), true)).toBe(true);
    expect(isAllDay('day', at('2027-04-19T18:00'), at('2027-04-21T18:00'), false)).toBe(false);
  });

  it('makes a half-day type’s booking all-day only when it starts and ends at midnight', () => {
    expect(isAllDay('half_day', at('2027-04-20T00:00'), at('2027-04-23T00:00'), true)).toBe(true);
    expect(isAllDay('half_day', at('2027-04-20T00:00'), at('2027-04-20T12:00'), true)).toBe(false);
    expect(isAllDay('half_day', at('2027-04-20T12:00'), at('2027-04-22T00:00'), true)).toBe(false);
    expect(isAllDay('half_day', at('2027-04-20T00:00'), at('2027-04-23T00:00'), false)).toBe(false);
  });

  it('leaves timed types timed', () => {
    expect(isAllDay('minute', at('2027-04-20T00:00'), at('2027-04-21T00:00'), true)).toBe(false);
    expect(isAllDay('hour', at('2027-04-20T00:00'), at('2027-04-21T00:00'), true)).toBe(false);
  });

  it('makes an entry of no known type (another workspace’s, a private or busy block) all-day when it spans whole days', () => {
    expect(isAllDay(undefined, at('2027-04-20T00:00'), at('2027-04-21T00:00'), true)).toBe(true);
    expect(isAllDay(undefined, at('2027-04-20T08:00'), at('2027-04-20T17:00'), true)).toBe(false);
    expect(isAllDay(undefined, at('2027-04-20T00:00'), at('2027-04-21T00:00'), false)).toBe(false);
  });
});
