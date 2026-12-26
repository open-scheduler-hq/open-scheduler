/**
 * The look's properties (M11 spec §4) in the stylesheets: defaults that repeat Bryntum's still are Bryntum's, a form in
 * a view's sheet takes every colour of the view's, a stronger tint leaves a bar's name readable, and the guide names
 * each property a page can set. What they do in a browser: js/e2e/tests/look.spec.ts.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { LIST_ROW, TIMELINE_ROW } from '../src/row-height';

const resolve = createRequire(import.meta.url).resolve;
const read = (path: string | URL) => readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const own = (path: string) => read(new URL(`../src/${path}`, import.meta.url));
const VIEWS = own('styles.css');
const CALENDAR = own('calendar/calendar.css');
const SHEETS = [VIEWS, CALENDAR, own('form/styles.css'), own('balances/styles.css')].join('\n');
const SCHEDULER = read(resolve('@bryntum/scheduler-community/scheduler.css'));
const THIN = read(resolve('@bryntum/calendar-community/calendar.thin.css'));
const THEMES = ['svalbard', 'svalbard-light', 'svalbard-dark'].map((name) =>
  read(resolve(`@bryntum/scheduler-community/${name}.css`)),
);

/** The first declaration of `property` in `sheet`, as written. */
function declared(property: string, sheet: string): string {
  const found = new RegExp(`[\\s{;]${property}\\s*:\\s*([^;}]+)[;}]`).exec(sheet);
  if (!found?.[1]) throw new Error(`no ${property}`);
  return found[1].trim();
}

/** The body of the rule whose selector is `selector`. */
function rule(selector: string, sheet = VIEWS): string {
  const at = sheet.indexOf(`\n${selector} {`);
  if (at < 0) throw new Error(`no rule ${selector}`);
  return sheet.slice(sheet.indexOf('{', at) + 1, sheet.indexOf('}', at));
}

/** What the look can be set through, in the guide's order. */
const LOOK = [
  '--os-radius',
  '--os-control-height',
  '--os-control-border',
  '--os-button-border',
  '--os-field',
  '--os-ground',
  '--os-accent',
  '--os-accent-text',
  '--os-label-size',
  '--os-label-weight',
  '--os-row-height',
  '--os-bar-radius',
  '--os-bar-tint',
  '--os-bar-tint-hover',
  '--os-bar-edge',
  '--os-bar-reach',
  '--os-bar-name-position',
  '--os-day-step',
  '--os-day-width',
  '--os-form-head',
];
/** The days and their shading are drawn in pixels, so the timeline reads these itself. */
const READ = ['--os-day-step', '--os-day-width'];

describe('the look’s properties', () => {
  it('are never set by an element, so each part keeps its own default until the page says otherwise', () => {
    for (const name of LOOK) {
      if (READ.includes(name)) expect(own('os-timeline.ts'), name).toContain(`'${name}'`);
      else expect(SHEETS, name).toContain(`var(${name}`);
      expect(SHEETS, name).not.toMatch(new RegExp(`[\\s{;]${name}\\s*:`));
    }
  });

  it('give buttons the line of the other controls until the page sets theirs', () => {
    const lines = SHEETS.match(/var\(--os-button-border[^;]*;/g) ?? [];
    expect(lines.length).toBeGreaterThan(1);
    expect([...new Set(lines)]).toEqual(['var(--os-button-border, var(--os-control-border, var(--os-line)));']);
  });

  it('repeat Bryntum’s defaults only where they still are Bryntum’s', () => {
    // 0.6em in our file is Svalbard's .6em.
    const same = (ours: string, theirs: string) => expect(ours.replace(/^0\./, '.')).toBe(theirs.replace(/^0\./, '.'));
    const fallback = (value: string) => /^var\(--[\w-]+, (.+)\)$/.exec(value)?.[1] ?? value;
    for (const theme of THEMES) {
      for (const name of ['--b-primary', '--b-widget-border-radius', '--b-widget-border-radius-large'])
        same(fallback(declared(name, VIEWS)), declared(name, theme));
      // The fields' text stands as far from their sides as before, and in the middle of the height.
      same(declared('--flat', VIEWS).split(' ').at(-1) ?? '', declared('--b-text-field-outlined-input-padding', theme));
    }
    const shades = ['--b-calendar-solid-bar-background', '--b-day-view-body-background'];
    for (const name of [...shades, '--b-day-view-event-hover-body-background'])
      expect(fallback(declared(name, CALENDAR)), name).toBe(declared(name, THIN));
  });

  it('give the rows back Bryntum’s heights', () => {
    const base = readFileSync(resolve('@bryntum/scheduler-community/lib/Scheduler/view/SchedulerBase.js'), 'utf8');
    expect(Number(/\browHeight: (\d+),/.exec(base)?.[1])).toBe(TIMELINE_ROW);
    expect(declared('--b-grid-row-height', SCHEDULER)).toBe(`${LIST_ROW}px`);
  });

  it('come with the view’s colours, all of them, to the form in its sheet', () => {
    const colours = [...VIEWS.matchAll(/\n {2}(--os-[\w-]+): light-dark\(/g)].map((match) => match[1]);
    expect(colours.length).toBeGreaterThanOrEqual(10);
    const taken = rule('.os-sheet os-booking-form')
      .split(';')
      .map((line) => line.trim())
      .filter(Boolean);
    expect(taken).toEqual(['color-scheme: inherit', ...colours.map((name) => `${name}: inherit`)]);
  });

  it('are each in the guide’s table, which names no other', () => {
    const guide = readFileSync(new URL('../../../docs/getting-started.md', import.meta.url), 'utf8');
    const themes = guide.slice(guide.indexOf('\n### Themes\n'), guide.indexOf('\n### Phones and touch\n'));
    expect([...themes.matchAll(/^\| `(--os-[\w-]+)` +\|/gm)].map((match) => match[1])).toEqual(LOOK);
  });
});
