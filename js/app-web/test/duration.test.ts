/** A rule's durations as a number and a unit (part H2 plan, Task 4, decision 6). */
import { describe, expect, it } from 'vitest';
import { joinDuration, splitDuration } from '../src/admin/duration';

describe('splitDuration and joinDuration', () => {
  it.each([
    ['PT90M', 90, 'minutes'],
    ['PT2H', 2, 'hours'],
    ['P3D', 3, 'days'],
    ['P2W', 2, 'weeks'],
    ['P1M', 1, 'months'],
  ] as const)('reads %s as %s %s and writes it back', (iso, amount, unit) => {
    expect(splitDuration(iso)).toEqual({ amount, unit });
    expect(joinDuration(amount, unit)).toBe(iso);
  });

  it('reads a year as twelve months, and a zero as 0 minutes', () => {
    expect(splitDuration('P1Y')).toEqual({ amount: 12, unit: 'months' });
    expect(splitDuration('P10Y')).toEqual({ amount: 120, unit: 'months' });
    expect(splitDuration('PT0S')).toEqual({ amount: 0, unit: 'minutes' });
    expect(splitDuration('P0D')).toEqual({ amount: 0, unit: 'minutes' });
    expect(joinDuration(0, 'minutes')).toBe('PT0M');
  });

  it.each(['P1DT2H', 'PT1H30M', 'P1Y6M', 'PT30S', 'PT1.5H', 'P', 'PT', '3 days', '', 'P-1D'])(
    'has no single unit for %j',
    (iso) => {
      expect(splitDuration(iso)).toBeNull();
    },
  );
});
