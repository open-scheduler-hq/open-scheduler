// @vitest-environment happy-dom
import { createTranslator, type UtilizationCell, type UtilizationValue, utilizationLeft } from '@open-scheduler/core';
import { describe, expect, it } from 'vitest';
import { utilizationHtml, utilizationPeriod } from '../src/utilization';

const HOUR = 3_600_000;
const AXIS = { start: new Date(2027, 0, 11), end: new Date(2027, 0, 18) };
/** Two pixels an hour from the axis start: a day is 48 px. */
const x = (date: Date) => ((date.getTime() - AXIS.start.getTime()) / HOUR) * 2;
const day = (offset: number) => new Date(2027, 0, 11 + offset);

function working(ratio: number): UtilizationValue {
  return { state: 'working', present: 8, available: 8, booked: 8 * ratio, ratio };
}
const AWAY: UtilizationValue = { state: 'away', present: 0, available: 0, booked: 0, ratio: null };
const OFF: UtilizationValue = { state: 'off', present: 0, available: 0, booked: 0, ratio: null };

function cell(offset: number, value: UtilizationValue, days = 1): UtilizationCell {
  return { start: day(offset), end: day(offset + days), day: `2027-01-${11 + offset}`, value };
}

function drawn(cells: readonly UtilizationCell[], group = false, place = x) {
  const layer = document.createElement('div');
  layer.innerHTML = utilizationHtml(cells, AXIS, place, {
    group,
    minText: 36,
    alt: () => 'Alice, Wed: 60% booked',
    text: (value) => `${Math.round((value.ratio ?? 0) * 100)}%`,
  });
  const strip = layer.firstElementChild;
  return {
    strip: strip?.className,
    cells: [...(strip?.children ?? [])].map((child) => ({
      className: child.className,
      style: child.getAttribute('style'),
      state: child.getAttribute('data-state'),
      ratio: child.getAttribute('data-ratio'),
      start: child.getAttribute('data-start'),
      text: child.textContent,
    })),
  };
}

describe('utilizationHtml (M5 spec §14: the strip)', () => {
  it('draws a cell per bucket at its place, with its level, ratio and percentage', () => {
    expect(drawn([cell(0, working(0.6)), cell(2, working(1.2)), cell(3, working(0.9)), cell(4, AWAY)])).toEqual({
      strip: 'os-utilization',
      cells: [
        {
          className: 'os-u os-u-calm',
          style: 'left:0px;width:48px',
          state: 'working',
          ratio: '0.6',
          start: '2027-01-11',
          text: '60%',
        },
        {
          className: 'os-u os-u-over',
          style: 'left:96px;width:48px',
          state: 'working',
          ratio: '1.2',
          start: '2027-01-13',
          text: '120%',
        },
        {
          className: 'os-u os-u-full',
          style: 'left:144px;width:48px',
          state: 'working',
          ratio: '0.9',
          start: '2027-01-14',
          text: '90%',
        },
        {
          className: 'os-u os-u-away',
          style: 'left:192px;width:48px',
          state: 'away',
          ratio: null,
          start: '2027-01-15',
          text: '',
        },
      ],
    });
  });

  it('marks a cell with its own day, not the display zone’s', () => {
    // Berlin's Monday, shown from 6 PM on Sunday in New York.
    const monday = { start: new Date(2027, 0, 10, 18), end: new Date(2027, 0, 11, 18), day: '2027-01-11', value: AWAY };
    expect(drawn([monday]).cells.map((one) => one.start)).toEqual(['2027-01-11']);
  });

  it('draws nothing for off cells, and clips cells to the axis', () => {
    const { cells } = drawn([cell(-1, working(0.5), 2), cell(5, OFF), cell(6, working(0.5), 3)]);
    expect(cells.map((one) => one.style)).toEqual(['left:0px;width:48px', 'left:288px;width:48px']);
  });

  it('shows the percentage only when the cell is wide enough', () => {
    const narrow = (date: Date) => x(date) / 2; // a day is 24 px
    expect(drawn([cell(0, working(0.5))], false, narrow).cells[0]?.text).toBe('');
  });

  it('marks a group’s strip, which covers the row', () => {
    expect(drawn([cell(0, working(0.85))], true).strip).toBe('os-utilization os-utilization-group');
  });

  it('shows markup in a translation override as text, never as elements', () => {
    const overridden = createTranslator('en', {
      messages: [{ 'ui.utilization.left': '<img src=x onerror=alert(1)><b>{left}</b> of {capacity}' }],
    });
    const markup = utilizationLeft(overridden, 3, 5);
    expect(markup).toBe('<img src=x onerror=alert(1)><b>3</b> of 5');
    const layer = document.createElement('div');
    layer.innerHTML = utilizationHtml([cell(0, working(0.6))], AXIS, x, {
      group: false,
      minText: 36,
      text: () => markup,
      alt: () => '',
    });
    expect([layer.querySelector('img'), layer.querySelector('b')]).toEqual([null, null]);
    expect(layer.querySelector('.os-u')?.textContent).toBe(markup);
  });

  it('keeps a day from the server in its attribute, escaped', () => {
    const day = '2027-01-11"><img src=x onerror=alert(1)>';
    const layer = document.createElement('div');
    layer.innerHTML = utilizationHtml([{ ...cell(0, working(0.6)), day }], AXIS, x, {
      group: false,
      minText: 36,
      text: () => '60%',
      alt: () => '',
    });
    expect(layer.querySelector('img')).toBeNull();
    expect(layer.querySelector('.os-u')?.getAttribute('data-start')).toBe(day);
  });

  it('draws nothing at all without cells', () => {
    const layer = document.createElement('div');
    layer.innerHTML = utilizationHtml([], AXIS, x, { group: false, minText: 36, text: () => '', alt: () => '' });
    expect(layer.children).toHaveLength(0);
  });
});

describe('utilizationPeriod (M5 spec §14: the hover names the bucket’s own day or week)', () => {
  const en = createTranslator('en');
  const de = createTranslator('de');

  it('writes a day as the language does', () => {
    expect(utilizationPeriod(en, 'day', '2026-12-16', 0)).toBe('Wed, Dec 16');
    expect(utilizationPeriod(de, 'day', '2026-12-16', 1)).toBe('Mi., 16. Dez.');
  });

  it('numbers a week from the day weeks start on, as the time axis does', () => {
    expect(utilizationPeriod(en, 'week', '2026-12-20', 0)).toBe('week 51');
    expect(utilizationPeriod(de, 'week', '2026-12-21', 1)).toBe('KW 52');
    expect(utilizationPeriod(de, 'week', '2027-01-04', 1)).toBe('KW 1');
  });
});

describe('utilizationHtml text by bucket', () => {
  it('takes a bucket’s level from the strip when it gives one: the peak, in left mode', () => {
    const layer = document.createElement('div');
    layer.innerHTML = utilizationHtml([cell(0, working(0.25)), cell(1, working(0.25))], AXIS, x, {
      group: false,
      minText: 36,
      alt: () => 'Alice, Wed: 60% booked',
      text: () => '',
      level: (_, index) => (index === 0 ? 'full' : undefined),
    });
    expect([...(layer.firstElementChild?.children ?? [])].map((child) => child.className)).toEqual([
      'os-u os-u-full',
      'os-u os-u-calm',
    ]);
  });

  it('hands the text the bucket’s index, so a strip can say the units left there', () => {
    const left = ['3 of 5', '5 of 5'];
    const layer = document.createElement('div');
    layer.innerHTML = utilizationHtml([cell(0, working(0.4)), cell(1, working(0))], AXIS, x, {
      group: false,
      minText: 36,
      alt: () => 'Alice, Wed: 60% booked',
      text: (_value, index) => left[index] ?? '',
    });
    expect([...layer.querySelectorAll('.os-u')].map((child) => child.textContent)).toEqual(['3 of 5', '5 of 5']);
  });
});

describe('utilizationHtml’s text alternative', () => {
  const strip = (cells: readonly UtilizationCell[]) => {
    const layer = document.createElement('div');
    layer.innerHTML = utilizationHtml(cells, AXIS, (date) => x(date) / 4, {
      group: false,
      minText: 36,
      text: () => '50%',
      alt: (value, index, level) => `<b>"A & B"</b>, ${index}: ${value.ratio ?? 'away'} ${level}`,
    });
    return [...(layer.firstElementChild?.children ?? [])];
  };

  it('names every cell drawn, also one too narrow for its text: an image to a screen reader, its name escaped', () => {
    const cells = strip([cell(0, working(0.5)), cell(1, OFF), cell(2, working(1.2)), cell(3, AWAY)]);
    expect(cells.map((one) => [one.getAttribute('role'), one.getAttribute('aria-label'), one.textContent])).toEqual([
      ['img', '<b>"A & B"</b>, 0: 0.5 calm', ''],
      ['img', '<b>"A & B"</b>, 2: 1.2 over', ''],
      ['img', '<b>"A & B"</b>, 3: away away', ''],
    ]);
  });
});

describe('utilizationHtml’s tentative band', () => {
  it('draws the tentative part of a cell as a lighter band of its share of booked, only when there is one', () => {
    const layer = document.createElement('div');
    const maybe: UtilizationValue = { ...working(0.5), tentative: 1 };
    layer.innerHTML = utilizationHtml([cell(0, maybe), cell(1, working(0.5)), cell(2, AWAY)], AXIS, x, {
      group: false,
      minText: 36,
      alt: () => 'Alice, Wed: 60% booked',
      text: () => '50%',
    });
    const [first, second, third] = [...(layer.firstElementChild?.children ?? [])];
    const band = first?.querySelector('.os-u-tentative');
    expect(band?.getAttribute('style')).toBe('height:25%');
    expect(first?.getAttribute('data-tentative')).toBe('0.25');
    expect(first?.textContent).toBe('50%');
    expect(second?.querySelector('.os-u-tentative')).toBeNull();
    expect(second?.hasAttribute('data-tentative')).toBe(false);
    expect(third?.querySelector('.os-u-tentative')).toBeNull();
  });
});

describe('utilizationHtml’s text in a larger page', () => {
  const sizes = (texts: readonly string[], page: number, wide = 48) => {
    const layer = document.createElement('div');
    const cells = texts.map((_, index) => cell(index, working(0.5)));
    layer.innerHTML = utilizationHtml(cells, AXIS, (date) => (x(date) * wide) / 48, {
      group: false,
      minText: 36,
      alt: () => '',
      text: (_, index) => texts[index] ?? '',
      page,
      widest: '100%',
    });
    return [...layer.querySelectorAll<HTMLElement>('.os-u')].map(({ style }) => style.fontSize);
  };

  it('stays as it is up to the usual 16 px', () => {
    for (const page of [12, 14, 16]) expect(sizes(['60%', '100%'], page)).toEqual(['', '']);
  });

  it('grows with the page, as far as the cell’s width allows, one size for every percentage', () => {
    expect(sizes(['60%', '100%'], 20, 200)).toEqual(['12.5px', '12.5px']);
    expect(sizes(['60%', '100%'], 28, 200)).toEqual(['17.5px', '17.5px']);
    const [some, all] = sizes(['60%', '100%'], 28);
    expect(some).toBe(all);
    // "100%" is about three times as wide as its letters are high.
    expect(Number.parseFloat(all ?? '')).toBeGreaterThan(13);
    expect(Number.parseFloat(all ?? '') * 3).toBeLessThanOrEqual(48 - 2);
  });

  it('stays smaller where the text is longer, and never gets smaller than usual', () => {
    const [long = '', short = ''] = sizes(['12 of 15', '100%'], 28, 60);
    expect(Number.parseFloat(long)).toBeLessThan(Number.parseFloat(short));
    expect(sizes(['12,345%'], 28, 37)).toEqual(['']);
  });
});
