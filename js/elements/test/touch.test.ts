// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { isTap } from '../src/touch';

describe('isTap (M5 spec §16.2)', () => {
  it('is a click from a finger, not from a mouse or a pen', () => {
    expect(isTap(new PointerEvent('click', { pointerType: 'touch' }))).toBe(true);
    expect(isTap(new PointerEvent('click', { pointerType: 'mouse' }))).toBe(false);
    expect(isTap(new PointerEvent('click', { pointerType: 'pen' }))).toBe(false);
  });

  it('is no tap without a pointer: a plain mouse event, a key’s click, or none', () => {
    expect(isTap(new MouseEvent('click'))).toBe(false);
    expect(isTap(new Event('click'))).toBe(false);
    expect(isTap(undefined)).toBe(false);
  });
});
