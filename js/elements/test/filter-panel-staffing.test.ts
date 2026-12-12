// @vitest-environment happy-dom
/**
 * The filter panel with staffing's types (M8 spec §7.2, §7.3; part F plan decision 12): category headings, archived
 * types left out unless asked for, types not offered counting as ticked, and "Hide tentative".
 */
import { type BookingType, createTranslator, type Filter } from '@open-scheduler/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FilterPanel } from '../src/filter-panel';

const type = (id: string, name: string, extra: Partial<BookingType> = {}) =>
  ({ id, name, color: '#7c3aed', ...extra }) as BookingType;

describe('FilterPanel and staffing', () => {
  let host: HTMLElement;
  let anchor: HTMLButtonElement;
  let panel: FilterPanel;
  let changes: Filter[];

  beforeEach(() => {
    host = document.createElement('div');
    document.body.append(host);
    anchor = document.createElement('button');
    host.append(anchor);
    changes = [];
    const translator = createTranslator('en');
    panel = new FilterPanel(
      (filter) => changes.push(filter),
      (code, params) => translator.t(code, params),
    );
  });

  afterEach(() => {
    document.body.replaceChildren();
  });

  const open = (types: BookingType[], filter: Filter = {}) => panel.open(anchor, filter, { fields: [], types });
  const boxes = (name: string) => [...host.querySelectorAll<HTMLInputElement>(`[name="${name}"]`)];
  const tick = (input: HTMLInputElement | undefined, on: boolean) => {
    if (!input) throw new Error('no box');
    input.checked = on;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const headings = () => [...host.querySelectorAll('.os-filter-category > legend')].map((legend) => legend.textContent);

  it('lists the types flat, as before, when none has a category', () => {
    open([type('a', 'Apollo'), type('b', 'Zephyr')]);
    expect(headings()).toEqual([]);
    expect(boxes('filter-type').map((input) => input.value)).toEqual(['a', 'b']);
    expect(boxes('filter-archived')).toEqual([]);
  });

  it('puts one type with a category under it, and the rest under "Other"', () => {
    open([type('a', 'Apollo', { category: 'Client work' }), type('b', 'Beacon')]);
    expect(headings()).toEqual(['Client work', 'Other']);
  });

  it('groups types under their categories as typed, sorted, "Other" last', () => {
    open([
      type('a', 'Apollo', { category: 'Acme' }),
      type('z', 'Zephyr'),
      type('b', 'Beacon', { category: 'acme' }),
      type('c', 'Comet', { category: 'Beta Corp' }),
      type('l', 'Long', { category: 'L'.repeat(100) }),
    ]);
    expect(headings()).toEqual(['acme', 'Acme', 'Beta Corp', 'L'.repeat(100), 'Other']);
    const under = (heading: string) =>
      [...host.querySelectorAll('.os-filter-category')]
        .filter((set) => set.querySelector('legend')?.textContent === heading)
        .flatMap((set) => [...set.querySelectorAll<HTMLInputElement>('[name="filter-type"]')].map((i) => i.value));
    expect([under('Acme'), under('acme'), under('Other')]).toEqual([['a'], ['b'], ['z']]);
  });

  it('leaves archived types out unless asked, and they count as ticked', () => {
    const types = [type('a', 'Apollo'), type('b', 'Beacon'), type('old', 'Old project', { archived: true })];
    open(types);
    expect(boxes('filter-type').map((input) => input.value)).toEqual(['a', 'b']);
    tick(boxes('filter-type')[0], false);
    expect(changes.at(-1)).toEqual({ bookingTypes: ['b', 'old'] });
    tick(boxes('filter-archived')[0], true);
    expect(boxes('filter-type').map((input) => [input.value, input.checked])).toEqual([
      ['a', false],
      ['b', true],
      ['old', true],
    ]);
  });

  it('keeps the focus on "Show archived types" as it adds and takes away the archived types', () => {
    open([type('a', 'Apollo'), type('old', 'Old project', { archived: true })]);
    boxes('filter-archived')[0]?.focus();
    tick(boxes('filter-archived')[0], true);
    expect(document.activeElement).toBe(boxes('filter-archived')[0]);
    tick(boxes('filter-archived')[0], false);
    expect(document.activeElement).toBe(boxes('filter-archived')[0]);
  });

  it('offers an archived type the filter leaves out, unticked, so it can be ticked again', () => {
    open([type('a', 'Apollo'), type('old', 'Old project', { archived: true })], { bookingTypes: ['a'] });
    expect(boxes('filter-type').map((input) => [input.value, input.checked])).toEqual([
      ['a', true],
      ['old', false],
    ]);
  });

  const STAFF = [
    type('a', 'Apollo'),
    type('b', 'Beacon'),
    type('old1', 'Old 1', { archived: true }),
    type('old2', 'Old 2', { archived: true }),
  ];

  it('keeps archived types hidden when the panel opens again on its own filter (review I1, P1)', () => {
    open(STAFF);
    tick(boxes('filter-type')[0], false);
    const filter = changes.at(-1) ?? {};
    expect(filter).toEqual({ bookingTypes: ['b', 'old1', 'old2'] });
    panel.close();
    open(STAFF, filter);
    expect(boxes('filter-type').map((input) => [input.value, input.checked])).toEqual([
      ['a', false],
      ['b', true],
    ]);
  });

  it('never brings back archived types a filter leaves out on an unrelated tick (review I1, P2)', () => {
    open(STAFF, { bookingTypes: ['a'] });
    tick(boxes('filter-mine')[0], true);
    expect(changes.at(-1)).toEqual({ bookingTypes: ['a'], mine: true });
  });

  it('keeps an archived type unticked after "Show archived types" goes off again (review I1, P3)', () => {
    open(STAFF);
    tick(boxes('filter-archived')[0], true);
    tick(
      boxes('filter-type').find((input) => input.value === 'old1'),
      false,
    );
    expect(changes.at(-1)).toEqual({ bookingTypes: ['a', 'b', 'old2'] });
    tick(boxes('filter-archived')[0], false);
    tick(boxes('filter-mine')[0], true);
    expect(changes.at(-1)).toEqual({ bookingTypes: ['a', 'b', 'old2'], mine: true });
  });

  it('follows a filter the page sets while it is open', () => {
    open(STAFF);
    panel.sync({ bookingTypes: ['a', 'b'] });
    expect(boxes('filter-type').map((input) => [input.value, input.checked])).toEqual([
      ['a', true],
      ['b', true],
      ['old1', false],
      ['old2', false],
    ]);
  });

  it('offers "Hide tentative" when a type takes tentative bookings, alone or with "Only mine"', () => {
    open([type('a', 'Apollo', { tentative: true })]);
    tick(boxes('filter-tentative')[0], true);
    expect(changes.at(-1)).toEqual({ hideTentative: true });
    tick(boxes('filter-mine')[0], true);
    expect(changes.at(-1)).toEqual({ mine: true, hideTentative: true });
    panel.sync({});
    expect(boxes('filter-tentative')[0]?.checked).toBe(false);
    panel.close();
    open([type('a', 'Apollo')]);
    expect(boxes('filter-tentative')).toEqual([]);
    panel.close();
    open([type('a', 'Apollo')], { hideTentative: true });
    expect(boxes('filter-tentative')[0]?.checked).toBe(true);
  });
});
