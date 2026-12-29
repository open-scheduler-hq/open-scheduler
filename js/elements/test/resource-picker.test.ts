// @vitest-environment happy-dom
import { createTranslator } from '@open-scheduler/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ResourcePicker } from '../src/resource-picker';
import { ANA, BEN, formRead, LASER, SCOPE } from './form-fixtures';

describe('ResourcePicker (M5 spec §11.1, Decision 4)', () => {
  let host: HTMLElement;
  let anchor: HTMLButtonElement;
  let picker: ResourcePicker;
  let changes: string[][];
  const read = formRead();

  beforeEach(() => {
    host = document.createElement('div');
    document.body.append(host);
    anchor = document.createElement('button');
    host.append(anchor);
    changes = [];
    const translator = createTranslator('en');
    picker = new ResourcePicker(
      (resources) => changes.push(resources),
      (code, params) => translator.t(code, params),
    );
  });

  afterEach(() => {
    document.body.replaceChildren();
  });

  const box = (name: string, value?: string) => {
    const selector = value === undefined ? `[name="${name}"]` : `[name="${name}"][value="${value}"]`;
    const found = host.querySelector<HTMLInputElement>(selector);
    if (!found) throw new Error(`no ${selector}`);
    return found;
  };
  const tick = (input: HTMLInputElement, on: boolean) => {
    input.checked = on;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const ticked = () =>
    [...host.querySelectorAll<HTMLInputElement>('[name="resource"]')]
      .filter((input) => input.checked)
      .map((input) => input.value);
  const shown = () =>
    [...host.querySelectorAll<HTMLElement>('.os-picker-item')]
      .filter((item) => !item.hidden)
      .map((item) => item.textContent);

  it('stays open as the workspace is read: its rows come, with the search as typed', () => {
    picker.open(anchor, [LASER], { nodes: [], resources: [] });
    expect(shown()).toEqual([]);
    const search = box('resource-search');
    search.value = 'laser';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    picker.offer([LASER], read);
    expect(ticked()).toEqual([LASER]);
    const found = shown();
    expect(found.length).toBeGreaterThan(0);
    expect(found.length).toBeLessThan(host.querySelectorAll('.os-picker-item').length);
    const again = box('resource-search');
    expect([again.value, document.activeElement]).toEqual(['laser', again]);
    picker.offer([LASER], structuredClone(read));
    expect(box('resource-search')).toBe(again);
    expect(changes).toEqual([]);
  });

  it('opens under its button: a search, "All resources", and the tree with its groups as headings', () => {
    picker.open(anchor, [], read);
    expect(picker.isOpen).toBe(true);
    expect(anchor.getAttribute('aria-expanded')).toBe('true');
    const dialog = host.querySelector('[role="dialog"]');
    expect(dialog?.getAttribute('aria-label')).toBe('Show resources');
    expect(box('resource-search').type).toBe('search');
    expect(box('resource-all').checked).toBe(true);
    expect(ticked()).toEqual([]);
    expect(shown()).toEqual(['Devices', 'Microscope', 'Laser', 'People', 'Ana', 'Ben']);
    const headings = [...host.querySelectorAll('[role="heading"]')].map((heading) => heading.textContent);
    expect(headings).toEqual(['Devices', 'People']);
    // A checkbox per resource, none per group.
    expect([...host.querySelectorAll<HTMLInputElement>('[name="resource"]')].map((input) => input.value)).toEqual([
      SCOPE,
      LASER,
      ANA,
      BEN,
    ]);
  });

  it('shows the picked resources ticked, and "All resources" not', () => {
    picker.open(anchor, [LASER, ANA], read);
    expect(ticked()).toEqual([LASER, ANA]);
    expect(box('resource-all').checked).toBe(false);
  });

  it('narrows to the ticked resources in the tree’s order, and back to all when the last goes', () => {
    picker.open(anchor, [], read);
    tick(box('resource', BEN), true);
    tick(box('resource', SCOPE), true);
    expect(changes).toEqual([[BEN], [SCOPE, BEN]]);
    expect(box('resource-all').checked).toBe(false);
    tick(box('resource', SCOPE), false);
    tick(box('resource', BEN), false);
    expect(changes.slice(2)).toEqual([[BEN], []]);
    expect(box('resource-all').checked).toBe(true);
  });

  it('"All resources" clears the ticks; unticking it alone changes nothing', () => {
    picker.open(anchor, [SCOPE, ANA], read);
    tick(box('resource-all'), true);
    expect(changes).toEqual([[]]);
    expect(ticked()).toEqual([]);
    tick(box('resource-all'), false);
    expect(changes).toEqual([[]]);
    expect(box('resource-all').checked).toBe(true);
  });

  it('searches by name, any case and accents, keeping the headings above a hit', () => {
    picker.open(anchor, [], read);
    const search = box('resource-search');
    search.value = 'LÁS';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    expect(shown()).toEqual(['Devices', 'Laser']);
    expect(host.querySelector<HTMLElement>('.os-picker-empty')?.hidden).toBe(true);
    search.value = 'zzz';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    expect(shown()).toEqual([]);
    const empty = host.querySelector<HTMLElement>('.os-picker-empty');
    expect(empty?.hidden).toBe(false);
    expect(empty?.textContent).toBe('No resource matches.');
    expect(changes).toEqual([]); // searching picks nothing
  });

  it('follows a pick the page made while it is open', () => {
    picker.open(anchor, [], read);
    picker.sync([ANA]);
    expect(ticked()).toEqual([ANA]);
    expect(box('resource-all').checked).toBe(false);
    picker.sync([]);
    expect(ticked()).toEqual([]);
    expect(box('resource-all').checked).toBe(true);
  });

  it('closes on Escape, giving the focus back to its button, and on a click outside', () => {
    picker.open(anchor, [], read);
    box('resource-search').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(picker.isOpen).toBe(false);
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(anchor.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(anchor);
    picker.toggle(anchor, [], read);
    expect(picker.isOpen).toBe(true);
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(picker.isOpen).toBe(false);
  });
});
