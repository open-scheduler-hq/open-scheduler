// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { isTap, watchTaps } from '../src/touch';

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

describe('watchTaps (a click after a touch that says it is a mouse’s, as in Playwright’s WebKit)', () => {
  function view() {
    const root = document.createElement('div').attachShadow({ mode: 'open' });
    const bar = document.createElement('button');
    root.append(bar);
    watchTaps(root);
    const taps: boolean[] = [];
    bar.addEventListener('click', (event) => taps.push(isTap(event)));
    const press = (type: string, pointerType: string) =>
      bar.dispatchEvent(new PointerEvent(type, { pointerType, bubbles: true }));
    const click = () => press('click', 'mouse');
    return { bar, taps, press, click };
  }

  it('is a tap when a finger went down before it', () => {
    const { taps, press, click } = view();
    press('pointerdown', 'touch');
    press('pointerup', 'touch');
    click();
    expect(taps).toEqual([true]);
  });

  it('is no tap when a mouse went down before it, also after a touch', () => {
    const { taps, press, click } = view();
    press('pointerdown', 'mouse');
    click();
    press('pointerdown', 'touch');
    press('pointerdown', 'mouse');
    click();
    expect(taps).toEqual([false, false]);
  });

  it('counts one click a touch, and none when the touch became a scroll', () => {
    const { taps, press, click } = view();
    press('pointerdown', 'touch');
    click();
    click(); // a script's, or the keyboard's
    press('pointerdown', 'touch');
    press('pointercancel', 'touch');
    click();
    expect(taps).toEqual([true, false, false]);
  });
});
