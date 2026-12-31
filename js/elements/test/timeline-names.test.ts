/**
 * A timeline's names (M5 spec §16.1): a long one takes two lines before its ellipsis, in any width, broken between words
 * and a word longer than the line at the element's own marks (syllables.test.ts). In the 120 px of a phone, and where the
 * column can't grow as far as a larger text, the browser hyphenates as well. Two lines fit the row; where a plugin says
 * something under a name, only a row that holds both gives it the second. The stylesheet's rules, read as text: the
 * layout is checked end to end (e2e/tests/look.spec.ts).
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

const SHORT = '.os-short-names .os-root';
const ALL = rules(CSS);
const of = (selector: string) => ALL.filter((rule) => rule.selectors.includes(selector));
/** What each rule for exactly this selector sets, together. */
const declared = (selector: string) => Object.fromEntries(of(selector).flatMap((rule) => [...rule.declarations]));
const CELL = '.b-scheduler .b-tree-cell-value';
const NOTED = `${CELL}:has(> .os-resource-note)`;
const WRAPPED = ALL.filter((rule) => rule.declarations.has('-webkit-line-clamp'));

describe("a timeline's names", () => {
  it('take two lines in a row that holds them, whatever the width, then end in an ellipsis', () => {
    const [name, ...others] = WRAPPED;
    expect(name?.selectors).toEqual([
      '.os-wrap-names .os-root .b-tree-cell-value:not(:has(> .os-noted-name))',
      '.os-noted-name.os-wraps',
    ]);
    expect(Object.fromEntries(name?.declarations ?? [])).toEqual({
      display: '-webkit-box',
      '-webkit-box-orient': 'vertical',
      '-webkit-line-clamp': '2',
      'white-space': 'normal',
      // Only a word without a place to break breaks anywhere, rather than run out of the column.
      'overflow-wrap': 'anywhere',
    });
    // With the standard property a WebKit cut names that fit (styles.css); phone.spec.ts looks at one there.
    expect(ALL.filter((rule) => rule.declarations.has('line-clamp'))).toEqual([]);
    // Nothing else is ever on several lines but what a plugin says, in a column that is short.
    expect(others.map((rule) => rule.selectors)).toEqual([[`${SHORT} .os-resource-note`]]);
  });

  it('else keep to one line, which ends in an ellipsis too', () => {
    const own = ALL.find((rule) => rule.selectors.includes(CELL) && rule.selectors.includes('.os-noted-name'));
    expect(Object.fromEntries(own?.declarations ?? [])).toEqual({
      display: 'block', // in Bryntum's flex box a name is cut without its "…"
      overflow: 'hidden',
      'text-overflow': 'ellipsis',
    });
  });

  it('are hyphenated by the browser too where the column is short, and nowhere else', () => {
    const hyphenated = ALL.filter((rule) => rule.declarations.has('hyphens'));
    expect(hyphenated.map((rule) => rule.selectors)).toEqual([[`${SHORT} .b-tree-cell-inner .b-tree-cell-value`]]);
    // "Entwick-lung" in the page's language (its `lang`), not "Entwicklun|g"; WebKit wants the prefix.
    expect(Object.fromEntries(hyphenated[0]?.declarations ?? [])).toEqual({
      '-webkit-hyphens': 'auto',
      hyphens: 'auto',
      'line-height': '1.2',
    });
    expect(CSS).not.toMatch(/word-break\s*:/);
  });

  it('may break at the element’s own marks, which add nothing to read or to hear', () => {
    const marks = ALL.filter((rule) => rule.selectors.includes('.os-break::before'));
    expect(marks).toHaveLength(1);
    // A soft hyphen, and no text for a screen reader.
    expect(marks[0]?.declarations.get('content')).toBe('"\\00ad" / ""');
  });

  it('fit the row, in a text twice as large too: two lines, or one and what a plugin says under it', () => {
    expect(CSS).not.toMatch(/--b-grid-row-height\s*:/);
    const timeline = readFileSync(new URL('../src/os-timeline.ts', import.meta.url), 'utf8');
    expect(timeline).not.toMatch(/\browHeight\s*:/);
    const [, pixels = 0, em = 0] =
      /^var\(--os-row-height, max\((\d+)px, ([\d.]+)em\)\)$/
        .exec(declared('.os-timeline .os-row-height').height ?? '')
        ?.map(Number) ?? [];
    expect([pixels, em]).toEqual([60, 3.75]);
    // As far apart as the page's own lines, but never further than the row allows: `[part of a line, px, em]`.
    const most = [CELL, NOTED, '.os-resource-note'].map((selector) => {
      const height = declared(selector)['line-height'] ?? '';
      return /^min\(([\d.]*)lh, max\((\d+)px, ([\d.]+)em\)\)$/.exec(height)?.slice(1).map(Number) ?? [];
    });
    const [name = [], noted = [], note = []] = most;
    expect(most.map(([part]) => part)).toEqual([1, 1, 0.8]);
    const small = Number.parseFloat(declared('.os-resource-note')['font-size'] ?? '');
    expect(small).toBe(0.8);
    expect(2 * (name[1] ?? 0)).toBeLessThan(pixels);
    expect(2 * (name[2] ?? 0)).toBeLessThan(em);
    expect((noted[1] ?? 0) + (note[1] ?? 0)).toBeLessThanOrEqual(pixels);
    expect((noted[2] ?? 0) + (note[2] ?? 0) * small).toBeLessThanOrEqual(em);
    // In a short column the words take two lines under the name's one.
    const said = declared(`${SHORT} .os-resource-note`);
    expect(said['-webkit-line-clamp']).toBe('2');
    const [, less = 0, base = 0, part = 0] =
      /^min\(([\d.]+)em, (\d+)px \+ ([\d.]+)em\)$/.exec(said['font-size'] ?? '')?.map(Number) ?? [];
    for (const text of [14, 16, 21, 28, 32]) {
      const line = 1.2 * Math.min(less * text, base + part * text);
      const row = Math.max(pixels, em * text);
      expect(1.2 * text + 2 * line, `${text} px`).toBeLessThanOrEqual(row);
      if (text <= 16) expect(line, `${text} px`).toBeCloseTo(1.2 * small * text, 5); // no smaller than in any column
    }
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
});
