/**
 * A timeline's names on a phone (M5 spec §16.1): the name column is 120 px there, where one line cut a name after a
 * few letters, so a name takes two lines before its ellipsis, broken between words and a word longer than the line
 * hyphenated, by the browser or at the element's own marks (syllables.test.ts). So it does in a wider element whose
 * column can't grow as far as a larger text. Else nothing changes on a wide one, and two lines fit the row. The
 * stylesheet's rules, read as text: the layout is checked end to end.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const CSS = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');

interface Rule {
  selectors: string[];
  declarations: Map<string, string>;
}

/** Every rule with declarations, at any depth (a rule in `@media` too), comments left out. */
function rules(css: string): Rule[] {
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, '');
  return [...plain.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
    selectors: (match[1] ?? '').split(',').map((part) => part.trim().replace(/\s+/g, ' ')),
    declarations: new Map(
      (match[2] ?? '')
        .split(';')
        .map((line) => line.trim())
        .filter((line) => line.includes(':'))
        .map((line) => {
          const colon = line.indexOf(':');
          return [line.slice(0, colon).trim(), line.slice(colon + 1).trim()] as [string, string];
        }),
    ),
  }));
}

const NARROW = '.os-short-names .os-root';
const ALL = rules(CSS);
const CELLS = ALL.filter((rule) => rule.selectors.some((selector) => /\.b-tree-cell-value\b/.test(selector)));
/** A name with a plugin's note under it (`resourceNote`): on a wide element, then narrow. */
const NOTED = CELLS.filter((rule) =>
  rule.selectors.every((selector) => selector.endsWith(':has(> .os-resource-note)')),
);
const VALUE = CELLS.filter((rule) => !NOTED.includes(rule));

describe("a timeline's names", () => {
  it('take two lines on a narrow element, then end in an ellipsis', () => {
    const clamped = VALUE.filter((rule) => rule.declarations.has('-webkit-line-clamp'));
    expect(clamped.length).toBeGreaterThan(0);
    for (const rule of clamped) {
      for (const selector of rule.selectors) expect(selector.startsWith(NARROW), selector).toBe(true);
      expect(rule.declarations.get('-webkit-line-clamp')).toBe('2');
      expect(rule.declarations.get('line-clamp')).toBe('2');
      expect(rule.declarations.get('display')).toBe('-webkit-box');
      expect(rule.declarations.get('-webkit-box-orient')).toBe('vertical');
      expect(rule.declarations.get('white-space')).toBe('normal');
      expect(rule.declarations.get('overflow')).toBe('hidden');
    }
  });

  it('break between words, and hyphenate a word longer than the line before it is ever cut', () => {
    const clamped = VALUE.filter((rule) => rule.declarations.has('-webkit-line-clamp'));
    for (const rule of clamped) {
      // "Entwick-lung" in the page's language (its `lang`), not "Entwicklun|g"; WebKit wants the prefix.
      expect(rule.declarations.get('hyphens')).toBe('auto');
      expect(rule.declarations.get('-webkit-hyphens')).toBe('auto');
      // Only where neither knows a place does a word longer than the line still break, rather than run out of the
      // column: `anywhere` breaks a word only when the line has no other break, a hyphen's included.
      expect(rule.declarations.get('overflow-wrap')).toBe('anywhere');
      expect(rule.declarations.has('word-break')).toBe(false);
    }
  });

  it('may break at the element’s own marks, which add nothing to read or to hear', () => {
    const marks = ALL.filter((rule) => rule.selectors.includes('.os-break::before'));
    expect(marks).toHaveLength(1);
    // A soft hyphen, and no text for a screen reader.
    expect(marks[0]?.declarations.get('content')).toBe('"\\00ad" / ""');
  });

  it('keep the row’s height: two lines at most 1.25 high and the cell’s padding fit 60 px', () => {
    const clamped = VALUE.filter((rule) => rule.declarations.has('-webkit-line-clamp'));
    for (const rule of clamped) expect(Number(rule.declarations.get('line-height'))).toBeLessThanOrEqual(1.25);
    expect(CSS).not.toMatch(/--b-grid-row-height\s*:/);
    const timeline = readFileSync(new URL('../src/os-timeline.ts', import.meta.url), 'utf8');
    expect(timeline).not.toMatch(/\browHeight\s*:/);
  });

  it('keep their two lines where a plugin says something under them, which has the third', () => {
    expect(NOTED.map((rule) => [rule.selectors.length, Object.fromEntries(rule.declarations)])).toEqual([
      [1, { 'line-height': 'min(1lh, max(33px, 2.06em))' }],
      [1, { '-webkit-line-clamp': '3', 'line-clamp': '3' }],
    ]);
    expect(NOTED.map((rule) => rule.selectors[0]?.startsWith(NARROW))).toEqual([false, true]);
    const [note] = ALL.filter((rule) => rule.selectors.includes('.os-resource-note'));
    // Three lines fit the row: the note's is smaller than the name's.
    expect(note?.declarations.get('display')).toBe('block');
    expect(Number.parseFloat(note?.declarations.get('font-size') ?? '')).toBeLessThanOrEqual(0.8);
  });

  it('fit the row with what a plugin says under them, in a text twice as large too', () => {
    const wide = ALL.filter((rule) => rule.selectors.includes('.b-tree-cell-value:has(> .os-resource-note)'));
    const note = ALL.filter((rule) => rule.selectors.includes('.os-resource-note'));
    const most = [...wide, ...note].map((rule) => {
      const length = /^min\(([\d.]+)lh, max\((\d+)px, ([\d.]+)em\)\)$/.exec(rule.declarations.get('line-height') ?? '');
      return length?.slice(1).map(Number) ?? [];
    });
    // As they'd be else, the note's smaller by its text; together never higher than the row, in either text.
    expect(most.map(([part]) => part)).toEqual([1, 0.8]);
    const [name = [], said = []] = most;
    const row = /^var\(--os-row-height, max\((\d+)px, ([\d.]+)em\)\)$/.exec(
      ALL.find((rule) => rule.selectors.includes('.os-timeline .os-row-height'))?.declarations.get('height') ?? '',
    );
    expect((name[1] ?? 0) + (said[1] ?? 0)).toBeLessThanOrEqual(Number(row?.[1]));
    expect(
      (name[2] ?? 0) + (said[2] ?? 0) * Number.parseFloat(note[0]?.declarations.get('font-size') ?? ''),
    ).toBeLessThanOrEqual(Number(row?.[2]));
  });

  it('get rows and a column that grow with a text larger than a page’s usual 16 px, and never with one of 16', () => {
    const lengths = ['.os-timeline .os-row-height', '.os-name-width', '.os-narrow .os-name-width'].map((selector) => {
      const own = ALL.findLast((rule) => rule.selectors.includes(selector))?.declarations;
      return own?.get('height')?.startsWith('var(') ? own.get('height') : own?.get('width');
    });
    const sizes = lengths.map((length) =>
      /max\((\d+)px, (?:min\()?([\d.]+)em/
        .exec(length ?? '')
        ?.slice(1)
        .map(Number),
    );
    expect(sizes.map((size) => size?.[0])).toEqual([60, 260, 120]);
    for (const [pixels = 0, em = 0] of sizes.map((size) => size ?? [])) expect(em * 16).toBe(pixels);
    // Most of a small element is the plan's, whatever the text.
    for (const length of lengths.slice(1)) expect(length).toMatch(/, 40%\)\)$/);
  });

  it('stay on one line on a wide element, as before', () => {
    const wide = VALUE.filter((rule) => rule.selectors.some((selector) => !selector.startsWith(NARROW)));
    for (const rule of wide) {
      for (const property of ['white-space', '-webkit-line-clamp', 'line-clamp']) {
        expect(rule.declarations.has(property), `${rule.selectors.join(', ')} sets ${property}`).toBe(false);
      }
      // A block, where the name opens its resource: in Bryntum's flex box it is cut without its "…".
      expect(rule.declarations.get('display') ?? 'block', rule.selectors.join(', ')).toBe('block');
    }
  });
});
