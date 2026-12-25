/**
 * Planning's heatmap on a narrow screen (M10 spec §7.2): it scrolls sideways, and says so with a fading end edge
 * while there is more to see (a class, set again on each scroll and resize); the names column, and its heading,
 * stay where they are. Its cells have the strip's colours, on each of which the text is measured, in light and dark.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HEAT, Heatmap, moreToScroll } from '../src/products/planning/heatmap';
import { appTheme } from '../src/theme/theme';
import { apiFor, renderTree, sessionOut } from './render';

const ELEMENTS = readFileSync(join(import.meta.dirname, '../../elements/src/styles.css'), 'utf8');

/** WCAG 2's contrast of two colours written as `#rrggbb`. */
function contrast(text: string, ground: string): number {
  const luminance = (color: string) => {
    const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => {
      const value = Number.parseInt(color.slice(at, at + 2), 16) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [light = 0, dark = 0] = [luminance(text), luminance(ground)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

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

describe('the heatmap’s look', () => {
  const STATES = [
    ['calm', { state: 'working', present: 40, available: 40, booked: 20, ratio: 0.5 }],
    ['full', { state: 'working', present: 40, available: 40, booked: 38, ratio: 0.95 }],
    ['over', { state: 'working', present: 40, available: 40, booked: 44, ratio: 1.1 }],
    ['away', { state: 'away', present: 40, available: 0, booked: 0, ratio: null }],
    ['off', { state: 'off', present: 0, available: 0, booked: 0, ratio: null }],
  ] as const;

  async function draw(width: number) {
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(() => 800);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width);
    renderTree(
      '/',
      apiFor(sessionOut()),
      <Heatmap
        caption="Utilization by week"
        corner="Person"
        columns={STATES.map(([level]) => ({ key: level, label: level }))}
        rows={[{ key: 'p-alice', name: 'Alice', values: STATES.map(([, value]) => value) }]}
      />,
    );
    return screen.findByRole('table', { name: 'Utilization by week' });
  }
  afterEach(() => vi.restoreAllMocks());

  it('fades the end edge with a mask, so it shows in light and dark alike', async () => {
    const mask = async (width: number) =>
      getComputedStyle((await draw(width)).parentElement as HTMLElement).getPropertyValue('mask-image');
    const faded = await mask(300);
    expect(faded).toContain('linear-gradient(to right');
    expect(faded).toContain('transparent');
    cleanup();
    expect(await mask(800)).not.toContain('linear-gradient');
  });

  it('keeps the names column and its heading in place', async () => {
    await draw(300);
    for (const name of [
      screen.getByRole('rowheader', { name: 'Alice' }),
      screen.getByRole('columnheader', { name: 'Person' }),
    ]) {
      expect(getComputedStyle(name).position, name.textContent ?? '').toBe('sticky');
    }
    expect(getComputedStyle(screen.getByRole('columnheader', { name: 'calm' })).position).not.toBe('sticky');
  });

  /** The strip's own rule for a level, from the elements' styles. */
  const strip = (level: string) =>
    new RegExp(`\\.os-u-${level} \\{[^}]*--os-utilization-${level}, light-dark\\((#\\w{6}), (#\\w{6})\\)`).exec(
      ELEMENTS,
    );

  it('has the strip’s colours, and draws each cell in its level’s', async () => {
    await draw(300);
    // The rules as they're put into the page: happy-dom reads no `light-dark()`.
    const rules = [...document.head.querySelectorAll('style')].map((style) => style.textContent).join('\n');
    for (const level of ['calm', 'full', 'over', 'away'] as const) {
      expect(strip(level)?.slice(1), level).toEqual([...HEAT[level]]);
      const [drawn] = new RegExp(`\\[data-level="${level}"\\]\\s*\\{[^}]*background[^}]*\\}`).exec(rules) ?? [];
      expect(drawn, level).toContain(`var(--os-utilization-${level}, light-dark(${HEAT[level].join(', ')}))`);
    }
    // “Away” has the page's colour under it, not the stripes.
    expect(rules).toMatch(
      /\[data-level="away"\]\s*>\s*span\s*\{[^}]*background:\s*var\(--mui-palette-background-default/,
    );
    // The inks measured below: “off” has the muted one, “away” no other than the table's own.
    expect(rules).toMatch(/\[data-level="off"\]\s*\{[^}]*color:\s*var\(--mui-palette-text-secondary/);
    expect(rules).not.toMatch(/\[data-level="away"\][^{]*\{[^}]*[;{\s]color:/);
  });

  it.each(['light', 'dark'] as const)('is readable at 4.5:1 or more on each colour, %s', (scheme) => {
    const palette = appTheme('en').colorSchemes[scheme]?.palette;
    if (!palette) throw new Error(`no ${scheme} palette`);
    const { text, background } = palette;
    const at = scheme === 'light' ? 0 : 1;
    // “Away” stands on the page's colour, over the stripes.
    const measured = {
      calm: contrast(text.primary, HEAT.calm[at]),
      full: contrast(text.primary, HEAT.full[at]),
      over: contrast('#ffffff', HEAT.over[at]),
      away: contrast(text.primary, background.default),
      off: contrast(text.secondary, background.default),
    };
    for (const [level, ratio] of Object.entries(measured)) expect(ratio, level).toBeGreaterThanOrEqual(4.5);
  });
});
