// @vitest-environment happy-dom
import { createTranslator } from '@open-scheduler/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Controls, type ControlsHandlers, type ControlsState } from '../src/controls';

const STATE: ControlsState = {
  view: 'week',
  title: 'Week 2, 2027',
  groupBy: 'tree',
  groupings: [
    { value: 'tree', label: 'Workspace tree' },
    { value: 'department', label: 'Department' },
    { value: 'none', label: 'None' },
  ],
  filterCount: 0,
  expandable: true,
};

describe('Controls (M5 spec §8.2, §9, §10)', () => {
  let parent: HTMLElement;
  let handlers: { [K in keyof ControlsHandlers]: ReturnType<typeof vi.fn> };
  let controls: Controls;
  let translator = createTranslator('en');

  beforeEach(() => {
    parent = document.createElement('div');
    document.body.append(parent);
    handlers = {
      today: vi.fn(),
      back: vi.fn(),
      forward: vi.fn(),
      view: vi.fn(),
      groupBy: vi.fn(),
      expandAll: vi.fn(),
      collapseAll: vi.fn(),
      toggleFilter: vi.fn(),
    };
    translator = createTranslator('en');
    controls = new Controls(parent, handlers as unknown as ControlsHandlers, (code, params) =>
      translator.t(code, params),
    );
    controls.render(STATE);
  });

  afterEach(() => {
    document.body.replaceChildren();
  });

  const named = <T extends HTMLElement>(name: string) => {
    const found = parent.querySelector<T>(`[name="${name}"]`);
    if (!found) throw new Error(`no ${name}`);
    return found;
  };

  it('moves with Today, Back and Forward, and shows the period’s title', () => {
    named<HTMLButtonElement>('today').click();
    named<HTMLButtonElement>('back').click();
    named<HTMLButtonElement>('forward').click();
    expect([
      handlers.today.mock.calls.length,
      handlers.back.mock.calls.length,
      handlers.forward.mock.calls.length,
    ]).toEqual([1, 1, 1]);
    expect(named('back').getAttribute('aria-label')).toBe('Back');
    expect(named('forward').getAttribute('aria-label')).toBe('Forward');
    expect(parent.querySelector('.os-period')?.textContent).toBe('Week 2, 2027');
  });

  it('picks a view and a grouping', () => {
    const view = named<HTMLSelectElement>('view');
    expect([...view.options].map((option) => [option.value, option.text])).toEqual([
      ['day', 'Day'],
      ['week', 'Week'],
      ['month', 'Month'],
      ['year', 'Year'],
    ]);
    expect(view.value).toBe('week');
    view.value = 'year';
    view.dispatchEvent(new Event('change'));
    expect(handlers.view).toHaveBeenCalledWith('year');
    const group = named<HTMLSelectElement>('group-by');
    expect([...group.options].map((option) => option.text)).toEqual(['Workspace tree', 'Department', 'None']);
    group.value = 'department';
    group.dispatchEvent(new Event('change'));
    expect(handlers.groupBy).toHaveBeenCalledWith('department');
    controls.render({ ...STATE, groupBy: 'none', view: 'day' });
    expect([named<HTMLSelectElement>('group-by').value, named<HTMLSelectElement>('view').value]).toEqual([
      'none',
      'day',
    ]);
  });

  it('expands and collapses all, and hides both when nothing can', () => {
    named<HTMLButtonElement>('expand-all').click();
    named<HTMLButtonElement>('collapse-all').click();
    expect([handlers.expandAll.mock.calls.length, handlers.collapseAll.mock.calls.length]).toEqual([1, 1]);
    controls.render({ ...STATE, expandable: false });
    expect([named('expand-all').hidden, named('collapse-all').hidden]).toEqual([true, true]);
  });

  it('counts the filter’s parts on its button, which opens the panel', () => {
    const button = named<HTMLButtonElement>('filter');
    expect(button.textContent).toBe('Filter');
    controls.render({ ...STATE, filterCount: 2 });
    expect(button.textContent).toBe('Filter (2)');
    button.click();
    expect(handlers.toggleFilter).toHaveBeenCalledWith(button);
    expect(controls.filterButton).toBe(button);
  });

  it('speaks German when the translator does', () => {
    translator = createTranslator('de');
    controls.render(STATE);
    expect(named('today').textContent).toBe('Heute');
    expect(named('filter').textContent).toBe('Filter');
    expect([...named<HTMLSelectElement>('view').options].map((option) => option.text)).toEqual([
      'Tag',
      'Woche',
      'Monat',
      'Jahr',
    ]);
  });
});
