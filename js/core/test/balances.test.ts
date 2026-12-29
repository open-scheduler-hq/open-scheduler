/** A balance's numbers side by side (src/balances.ts). */
import { describe, expect, it } from 'vitest';
import { usedWithoutRequested } from '../src/index';

describe('what is used without what waits', () => {
  it('leaves the requested part to its own number', () => {
    expect(usedWithoutRequested({ used: 4, requested: 4 })).toBe(0);
    expect(usedWithoutRequested({ used: 9.5, requested: 2 })).toBe(7.5);
  });

  it('has none of what binary fractions leave behind, nor a minus zero', () => {
    expect(usedWithoutRequested({ used: 0.3, requested: 0.1 })).toBe(0.2);
    expect(usedWithoutRequested({ used: 0.3, requested: 0.1 + 0.2 })).toBe(0);
  });
});
