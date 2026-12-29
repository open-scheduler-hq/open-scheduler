import { describe, expect, it } from 'vitest';
import { isGuest } from '../src/index';

describe('isGuest', () => {
  it('tells somebody a plugin booked for from a user of the host', () => {
    expect(isGuest('open-scheduler:guest:0b6f1b0e-2f0c-4a4e-9a51-0a4f7d1c2b3d')).toBe(true);
    for (const user of ['u-alice', 'open-scheduler:products', 'guest:1', '', null, undefined]) {
      expect(isGuest(user), String(user)).toBe(false);
    }
  });
});
