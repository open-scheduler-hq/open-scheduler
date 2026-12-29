// @vitest-environment happy-dom
/**
 * `--os-row-height` (M11 spec §4) and the name column: Bryntum lays both out in pixels, so a length of CSS is measured.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NameWidth, RowHeight } from '../src/row-height';

/** A ResizeObserver the test drives: `resize(height, width)` reports the measuring element's new box. */
class FakeObserver {
  static last: FakeObserver | undefined;
  readonly observed: Element[] = [];
  disconnected = false;
  constructor(readonly callback: (entries: { contentRect: { width: number; height: number } }[]) => void) {
    FakeObserver.last = this;
  }
  observe(target: Element): void {
    this.observed.push(target);
  }
  disconnect(): void {
    this.disconnected = true;
  }
  resize(height: number, width = 1): void {
    this.callback([{ contentRect: { width, height } }]);
  }
}

let frame: HTMLElement;
let computed: string;
const observer = () => {
  if (!FakeObserver.last) throw new Error('no observer');
  return FakeObserver.last;
};

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', FakeObserver);
  computed = '0px';
  const style = () => ({ height: computed, width: computed }) as CSSStyleDeclaration;
  vi.spyOn(window, 'getComputedStyle').mockImplementation(style);
  frame = document.createElement('div');
  document.body.append(frame);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.replaceChildren();
  FakeObserver.last = undefined;
});

describe('RowHeight', () => {
  it('measures an element of its own in the frame, which assistive technology passes over', () => {
    new RowHeight(frame, () => undefined);
    const measured = frame.querySelector('.os-row-height');
    expect(measured?.getAttribute('aria-hidden')).toBe('true');
    expect(observer().observed).toEqual([measured]);
  });

  it('has none where the page sets none, or nothing that is a height', () => {
    const height = new RowHeight(frame, () => undefined);
    for (const none of ['0px', 'auto', '', '-4px']) {
      computed = none;
      expect(height.read(), none).toBeUndefined();
    }
  });

  it('is the page’s in pixels, before the element has a box too', () => {
    computed = '48px';
    expect(new RowHeight(frame, () => undefined).read()).toBe(48);
    computed = '46.4px';
    expect(new RowHeight(frame, () => undefined).read()).toBe(46); // whole pixels, as Bryntum measures its own
  });

  it('says once when it changes, and when the page takes it back', () => {
    computed = '48px';
    const changed = vi.fn();
    const height = new RowHeight(frame, changed);
    expect(height.read()).toBe(48);
    observer().resize(48); // the observer's first call says what's known
    expect(changed).not.toHaveBeenCalled();
    observer().resize(36);
    observer().resize(36);
    observer().resize(0);
    expect(changed.mock.calls).toEqual([[36], [undefined]]);
  });

  it('keeps the height while the element is hidden', () => {
    computed = '48px';
    const changed = vi.fn();
    const height = new RowHeight(frame, changed);
    expect(height.read()).toBe(48);
    observer().resize(0, 0);
    observer().resize(48);
    expect(changed).not.toHaveBeenCalled();
  });

  it('leaves nothing behind once it’s off the page', () => {
    const height = new RowHeight(frame, () => undefined);
    height.disconnect();
    expect(observer().disconnected).toBe(true);
    expect(frame.childElementCount).toBe(0);
  });
});

describe('NameWidth', () => {
  it('is what the stylesheet gives the column in pixels, and says when a text or a window changes it', () => {
    computed = '260px';
    const changed = vi.fn();
    const width = new NameWidth(frame, changed);
    expect(observer().observed).toEqual([frame.querySelector('.os-name-width')]);
    expect(width.read()).toBe(260);
    observer().resize(1, 260);
    expect(changed).not.toHaveBeenCalled();
    observer().resize(1, 455.4);
    observer().resize(1, 455.4);
    expect(changed.mock.calls).toEqual([[455]]);
    observer().resize(0, 0); // hidden
    observer().resize(1, 455.4);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('is unknown while a share of the element’s width is no length yet', () => {
    computed = 'max(260px, min(16.25em, 40%))';
    expect(new NameWidth(frame, () => undefined).read()).toBeUndefined();
  });
});
