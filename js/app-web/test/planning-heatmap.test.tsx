/**
 * Planning's heatmap on a narrow screen (M10 spec §7.2): it scrolls sideways, and says so with a fading end edge
 * while there is more to see (a class, set again on each scroll and resize); the names column, and its heading,
 * stay where they are.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Heatmap, moreToScroll } from '../src/products/planning/heatmap';
import { apiFor, renderTree, sessionOut } from './render';

const CSS = readFileSync(join(import.meta.dirname, '..', 'src', 'styles', 'app.css'), 'utf8');

describe('moreToScroll', () => {
  it('is true while the end edge hides part of what is inside', () => {
    expect(moreToScroll({ scrollLeft: 0, clientWidth: 300, scrollWidth: 800 })).toBe(true);
    expect(moreToScroll({ scrollLeft: 490, clientWidth: 300, scrollWidth: 800 })).toBe(true);
    expect(moreToScroll({ scrollLeft: 500, clientWidth: 300, scrollWidth: 800 })).toBe(false);
  });

  it('is false when everything fits, and at the end give or take a pixel (a zoomed page scrolls in fractions)', () => {
    expect(moreToScroll({ scrollLeft: 0, clientWidth: 300, scrollWidth: 300 })).toBe(false);
    expect(moreToScroll({ scrollLeft: 499.4, clientWidth: 300, scrollWidth: 800 })).toBe(false);
  });

  it('reads a right-to-left box, whose scrolling runs below 0', () => {
    expect(moreToScroll({ scrollLeft: -200, clientWidth: 300, scrollWidth: 800 })).toBe(true);
    expect(moreToScroll({ scrollLeft: -500, clientWidth: 300, scrollWidth: 800 })).toBe(false);
  });
});

/** A ResizeObserver the test drives: `resize()` reports a change of size to every observer made. */
class FakeObserver {
  static made: FakeObserver[] = [];
  observed: Element[] = [];
  constructor(readonly callback: () => void) {
    FakeObserver.made.push(this);
  }
  observe(target: Element): void {
    this.observed.push(target);
  }
  unobserve(): void {}
  disconnect(): void {
    this.observed = [];
  }
  static resize(): void {
    for (const observer of FakeObserver.made) if (observer.observed.length > 0) observer.callback();
  }
}

describe('the heatmap', () => {
  let width = 300;
  beforeEach(() => {
    width = 300;
    FakeObserver.made = [];
    vi.stubGlobal('ResizeObserver', FakeObserver);
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('planning-heatmap') ? 800 : 0;
    });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('planning-heatmap') ? width : 0;
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const COLUMNS = Array.from({ length: 13 }, (_, index) => ({ key: `w${index}`, label: `W${index + 1}` }));
  const ROWS = [
    {
      key: 'p-alice',
      name: 'Alice',
      values: COLUMNS.map(() => ({ state: 'working' as const, present: 40, available: 40, booked: 20, ratio: 0.5 })),
    },
  ];

  async function draw() {
    renderTree(
      '/',
      apiFor(sessionOut()),
      <Heatmap caption="Utilization by week" corner="Person" columns={COLUMNS} rows={ROWS} />,
    );
    await screen.findByRole('table', { name: 'Utilization by week' });
    const box = document.querySelector<HTMLElement>('.planning-heatmap');
    if (!box) throw new Error('no heatmap');
    return box;
  }

  const scrollTo = (box: HTMLElement, left: number) => {
    Object.defineProperty(box, 'scrollLeft', { value: left, configurable: true });
    fireEvent.scroll(box);
  };

  it('fades its end edge while there is more to scroll, and not at the end', async () => {
    const box = await draw();
    expect(box.classList.contains('planning-heatmap-more')).toBe(true);
    scrollTo(box, 500);
    expect(box.classList.contains('planning-heatmap-more')).toBe(false);
    scrollTo(box, 120);
    expect(box.classList.contains('planning-heatmap-more')).toBe(true);
  });

  it('looks again when the window or the table changes size', async () => {
    const box = await draw();
    scrollTo(box, 500);
    width = 200; // narrower: 300 px are hidden again
    act(() => FakeObserver.resize());
    expect(box.classList.contains('planning-heatmap-more')).toBe(true);
    width = 800; // wide enough for all of it
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(box.classList.contains('planning-heatmap-more')).toBe(false);
  });

  it('has no fading edge when it fits', async () => {
    width = 800;
    const box = await draw();
    expect(box.classList.contains('planning-heatmap-more')).toBe(false);
  });
});

describe('the heatmap’s rules', () => {
  /** The values `property` gets in the top-level rules whose selector list holds `selector`. */
  function values(selector: string, property: string): string[] {
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.append(style);
    const found = [...(style.sheet?.cssRules ?? [])]
      .filter(
        (each): each is CSSStyleRule =>
          each instanceof CSSStyleRule && each.selectorText.split(',').some((part) => part.trim() === selector),
      )
      .map((each) => each.style.getPropertyValue(property))
      .filter((value) => value !== '');
    style.remove();
    return found;
  }

  it('fades the end edge with a mask, so it shows in light and dark alike', () => {
    const mask = [
      ...values('.planning-heatmap-more', 'mask-image'),
      ...values('.planning-heatmap-more', '-webkit-mask-image'),
    ].join(' ');
    expect(mask).toContain('linear-gradient(to right');
    expect(mask).toContain('transparent');
  });

  it('keeps the names column and its heading in place', () => {
    for (const selector of ['.planning-heatmap-name', '.planning-heatmap-corner']) {
      expect(values(selector, 'position'), selector).toContain('sticky');
    }
  });
});
