// @vitest-environment happy-dom
import { type BookingType, createTranslator, type Filter, type FilterField } from '@open-scheduler/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FilterPanel } from '../src/filter-panel';

const FIELDS: FilterField[] = [
  {
    key: 'department',
    label: 'Department',
    options: [
      { value: 'engineering', label: 'Engineering' },
      { value: 'design', label: 'Design' },
    ],
  },
];
const TYPES = [
  { id: 't-alloc', name: 'Allocation', color: '#7c3aed' },
  { id: 't-leave', name: 'Leave', color: '#16a34a' },
] as BookingType[];

describe('FilterPanel (M5 spec §8.2)', () => {
  let host: HTMLElement;
  let anchor: HTMLButtonElement;
  let panel: FilterPanel;
  let changes: Filter[];
  let translator: ReturnType<typeof createTranslator>;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.append(host);
    anchor = document.createElement('button');
    host.append(anchor);
    changes = [];
    translator = createTranslator('en');
    panel = new FilterPanel(
      (filter) => changes.push(filter),
      (code, params) => translator.t(code, params),
    );
  });

  afterEach(() => {
    document.body.replaceChildren();
  });

  const open = (filter: Filter = {}) => panel.open(anchor, filter, { fields: FIELDS, types: TYPES });
  const named = <T extends HTMLElement>(name: string, value?: string) => {
    const selector = value === undefined ? `[name="${name}"]` : `[name="${name}"][value="${value}"]`;
    const found = host.querySelector<T>(selector);
    if (!found) throw new Error(`no ${selector}`);
    return found;
  };
  const tick = (input: HTMLInputElement, on: boolean) => {
    input.checked = on;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };

  it('holds a search box, each field with "None", the types with their colors, "Only mine" and "Clear"', () => {
    open();
    expect(panel.isOpen).toBe(true);
    expect(anchor.getAttribute('aria-expanded')).toBe('true');
    const dialog = host.querySelector('.os-filter-panel');
    expect(dialog?.getAttribute('role')).toBe('dialog');
    expect(dialog?.getAttribute('aria-label')).toBe('Filter');
    expect(named<HTMLInputElement>('filter-text').getAttribute('aria-label')).toBe('Search');
    const values = [...host.querySelectorAll<HTMLInputElement>('[name="filter-field-department"]')];
    expect(values.map((input) => [input.value, input.labels?.[0]?.textContent])).toEqual([
      ['engineering', 'Engineering'],
      ['design', 'Design'],
      ['', 'None'],
    ]);
    const types = [...host.querySelectorAll<HTMLInputElement>('[name="filter-type"]')];
    expect(types.map((input) => [input.value, input.checked])).toEqual([
      ['t-alloc', true],
      ['t-leave', true],
    ]);
    expect(host.querySelector<HTMLElement>('.os-filter-swatch')?.style.background).toContain('#7c3aed');
    expect(named<HTMLInputElement>('filter-mine').checked).toBe(false);
    expect(named('filter-clear').textContent).toBe('Clear');
  });

  it('keeps a part of the page’s filter it can’t show, such as a text field’s values, when a box is ticked', () => {
    open({ fields: { notes: ['urgent'], department: ['design'] } });
    tick(named<HTMLInputElement>('filter-type', 't-leave'), false);
    expect(changes.at(-1)).toEqual({
      fields: { department: ['design'], notes: ['urgent'] },
      bookingTypes: ['t-alloc'],
    });
    named<HTMLButtonElement>('filter-clear').click(); // Clear clears it too
    expect(changes.at(-1)).toEqual({});
    tick(named<HTMLInputElement>('filter-mine'), true);
    expect(changes.at(-1)).toEqual({ mine: true });
  });

  it('reports the whole filter on each change', () => {
    open();
    const text = named<HTMLInputElement>('filter-text');
    text.value = 'Ali';
    text.dispatchEvent(new Event('input', { bubbles: true }));
    tick(named('filter-field-department', 'engineering'), true);
    tick(named('filter-field-department', ''), true);
    tick(named('filter-type', 't-leave'), false);
    tick(named('filter-mine'), true);
    expect(changes.at(-1)).toEqual({
      text: 'Ali',
      fields: { department: ['engineering', ''] },
      bookingTypes: ['t-alloc'],
      mine: true,
    });
    tick(named('filter-type', 't-leave'), true); // every type again: no type part
    tick(named('filter-field-department', 'engineering'), false);
    tick(named('filter-field-department', ''), false);
    expect(changes.at(-1)).toEqual({ text: 'Ali', mine: true });
    named<HTMLButtonElement>('filter-clear').click();
    expect(changes.at(-1)).toEqual({});
    expect([text.value, named<HTMLInputElement>('filter-mine').checked]).toEqual(['', false]);
  });

  it('reports a click on a box once, and a search box’s text once', () => {
    open();
    const mine = named<HTMLInputElement>('filter-mine');
    mine.checked = true;
    mine.dispatchEvent(new Event('input', { bubbles: true })); // a click sends both
    mine.dispatchEvent(new Event('change', { bubbles: true }));
    expect(changes).toEqual([{ mine: true }]);
    const text = named<HTMLInputElement>('filter-text');
    text.value = 'Ali';
    text.dispatchEvent(new Event('input', { bubbles: true }));
    text.dispatchEvent(new Event('change', { bubbles: true })); // and leaving it, a change
    expect(changes).toEqual([{ mine: true }, { text: 'Ali', mine: true }]);
  });

  it('shows the filter it opens with, and one set while open', () => {
    open({ fields: { department: ['design'] }, bookingTypes: ['t-leave'], text: 'x' });
    expect(named<HTMLInputElement>('filter-field-department', 'design').checked).toBe(true);
    expect(named<HTMLInputElement>('filter-type', 't-alloc').checked).toBe(false);
    expect(named<HTMLInputElement>('filter-text').value).toBe('x');
    panel.sync({ mine: true });
    expect([named<HTMLInputElement>('filter-mine').checked, named<HTMLInputElement>('filter-text').value]).toEqual([
      true,
      '',
    ]);
  });

  it('closes on Escape, giving focus back to the button, and on a click outside', () => {
    open();
    const pressed = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    named('filter-text').dispatchEvent(pressed);
    expect(panel.isOpen).toBe(false);
    expect(pressed.defaultPrevented).toBe(true);
    expect(document.activeElement === anchor || host.contains(document.activeElement)).toBe(true);
    expect(anchor.getAttribute('aria-expanded')).toBe('false');
    open();
    named('filter-text').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true }));
    expect(panel.isOpen).toBe(true); // inside
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true }));
    expect(panel.isOpen).toBe(false);
    expect(host.querySelector('.os-filter-panel')).toBeNull();
  });

  it('stays open as the workspace is read: its lists come, and what is typed keeps its place and the focus', () => {
    panel.open(anchor, {}, { fields: [], types: [] });
    const dialog = host.querySelector('[role="dialog"]');
    expect(host.querySelectorAll('[name="filter-type"]')).toHaveLength(0);
    const text = named<HTMLInputElement>('filter-text');
    text.value = 'micro';
    text.dispatchEvent(new Event('input', { bubbles: true }));
    text.setSelectionRange(2, 2);
    panel.offer({ text: 'micro' }, { fields: FIELDS, types: TYPES });
    expect(host.querySelector('[role="dialog"]')).toBe(dialog);
    expect(named<HTMLInputElement>('filter-type', 't-leave').checked).toBe(true);
    expect(named('filter-field-department', 'design')).toBeTruthy();
    const again = named<HTMLInputElement>('filter-text');
    expect([again.value, again.selectionStart, document.activeElement]).toEqual(['micro', 2, again]);
    // The same once more: nothing under the user's hand is made anew.
    panel.offer({ text: 'micro' }, { fields: structuredClone(FIELDS), types: structuredClone(TYPES) });
    expect(named('filter-text')).toBe(again);
    expect(changes).toEqual([{ text: 'micro' }]); // the user's, and none of the panel's own
  });

  it('stays open in another language, with its words, ticks and focus', () => {
    open({ bookingTypes: ['t-alloc'] });
    named('filter-type', 't-leave').focus();
    translator = createTranslator('de');
    panel.offer({ bookingTypes: ['t-alloc'] }, { fields: FIELDS, types: TYPES }, true);
    expect(host.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('Filter');
    expect(named('filter-clear').textContent).toBe('Zurücksetzen');
    expect(named<HTMLInputElement>('filter-type', 't-leave').checked).toBe(false);
    expect(document.activeElement).toBe(named('filter-type', 't-leave'));
  });

  it('does nothing while it is closed', () => {
    panel.offer({}, { fields: FIELDS, types: TYPES }, true);
    expect(host.querySelector('[role="dialog"]')).toBeNull();
  });

  it('keeps the page’s types and "Hide tentative" when something is typed before the types are known', () => {
    panel.open(anchor, { bookingTypes: ['t-alloc'], hideTentative: true }, { fields: [], types: [] });
    const text = named<HTMLInputElement>('filter-text');
    text.value = 'a';
    text.dispatchEvent(new Event('input', { bubbles: true }));
    expect(changes).toEqual([{ text: 'a', bookingTypes: ['t-alloc'], hideTentative: true }]);
  });

  it('opens again as a toggle on the same button', () => {
    const spy = vi.fn();
    panel = new FilterPanel(spy, (code) => code);
    panel.toggle(anchor, {}, { fields: [], types: [] });
    expect(panel.isOpen).toBe(true);
    panel.toggle(anchor, {}, { fields: [], types: [] });
    expect(panel.isOpen).toBe(false);
  });

  it('lists a principals field’s options by name, keyed kind:id (M8 spec §2.1)', () => {
    const who: FilterField = {
      key: 'who',
      label: 'Who',
      multiple: true,
      options: [
        { value: 'group:g1', label: 'Imaging' },
        { value: 'user:u1', label: 'Ulla' },
      ],
    };
    panel.open(anchor, {}, { fields: [who], types: [] });
    const box = named<HTMLInputElement>('filter-field-who', 'user:u1');
    expect(box.parentElement?.textContent).toBe('Ulla');
    box.checked = true;
    box.dispatchEvent(new Event('change', { bubbles: true }));
    expect(changes.at(-1)?.fields).toEqual({ who: ['user:u1'] });
  });

  // The browser puts the text in, then tells the page. Safari can draw an answer that waited between the two, as soon as
  // the page's own first listener has run.
  it.each([
    ['other choices', () => panel.offer({ text: 'old' }, { fields: [], types: TYPES })],
    ['its texts', () => panel.offer({ text: 'old' }, { fields: FIELDS, types: TYPES }, true)],
    ['a filter without a field', () => panel.sync({ text: 'old' })],
  ])('keeps and reports what is typed when it is drawn anew before it hears of it: %s', (_, draw) => {
    open({ text: 'old' });
    const typed = named<HTMLInputElement>('filter-text');
    typed.value = 'new';
    document.addEventListener('input', draw, { capture: true, once: true });
    typed.dispatchEvent(new Event('input', { bubbles: true }));
    expect(named<HTMLInputElement>('filter-text').value).toBe('new');
    expect(changes.map((filter) => filter.text)).toEqual(['new']);
    // Told of, it's like any other text: the page may set another.
    panel.sync({ text: 'set by the page' });
    expect(named<HTMLInputElement>('filter-text').value).toBe('set by the page');
  });
});
