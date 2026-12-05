import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NARROW_PX, Narrow } from '../src/narrow';

/** A ResizeObserver the test drives: `resize(width)` reports a new width. */
class FakeObserver {
  static last: FakeObserver | undefined;
  readonly observed: Element[] = [];
  disconnected = false;
  constructor(readonly callback: (entries: { contentRect: { width: number } }[]) => void) {
    FakeObserver.last = this;
  }
  observe(target: Element): void {
    this.observed.push(target);
  }
  disconnect(): void {
    this.disconnected = true;
  }
  resize(width: number): void {
    this.callback([{ contentRect: { width } }]);
  }
}

describe('Narrow (M5 spec §16.1)', () => {
  const target = {} as Element;
  let observer: () => FakeObserver;

  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', FakeObserver);
    observer = () => {
      if (!FakeObserver.last) throw new Error('no observer');
      return FakeObserver.last;
    };
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    FakeObserver.last = undefined;
  });

  it('is narrow under 600 px', () => {
    expect(NARROW_PX).toBe(600);
  });

  it('calls changed once per crossing, not on every resize', () => {
    const changed = vi.fn();
    const narrow = new Narrow(target, changed);
    expect(observer().observed).toEqual([target]);
    observer().resize(599);
    observer().resize(590);
    expect(changed.mock.calls).toEqual([[true]]);
    expect(narrow.narrow).toBe(true);
    observer().resize(600);
    observer().resize(800);
    expect(changed.mock.calls).toEqual([[true], [false]]);
    expect(narrow.narrow).toBe(false);
    observer().resize(599);
    expect(changed.mock.calls).toEqual([[true], [false], [true]]);
  });

  it('starts wide without a call, and a width of 0 (not laid out) changes nothing', () => {
    const changed = vi.fn();
    const narrow = new Narrow(target, changed);
    observer().resize(1200);
    observer().resize(0);
    expect(changed).not.toHaveBeenCalled();
    expect(narrow.narrow).toBe(false);
    observer().resize(400);
    observer().resize(0);
    expect(changed.mock.calls).toEqual([[true]]);
    expect(narrow.narrow).toBe(true);
  });

  it('compares its first width with what the element shows: one put back wide after it was narrow widens (review I5)', () => {
    const changed = vi.fn();
    const narrow = new Narrow(target, changed, true);
    expect(narrow.narrow).toBe(true); // not measured yet: what it shows
    observer().resize(1200);
    expect(changed.mock.calls).toEqual([[false]]);
    expect(narrow.narrow).toBe(false);
    const still = vi.fn();
    new Narrow(target, still, true);
    observer().resize(400);
    expect(still).not.toHaveBeenCalled();
  });

  it('stops watching once disconnected', () => {
    const narrow = new Narrow(target, vi.fn());
    narrow.disconnect();
    expect(observer().disconnected).toBe(true);
  });
});
