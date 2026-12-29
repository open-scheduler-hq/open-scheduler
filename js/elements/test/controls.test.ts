// @vitest-environment happy-dom
import { createTranslator } from '@open-scheduler/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Controls, type ControlsHandlers, type ControlsState, timelineParts } from '../src/controls';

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
  let handlers: { [K in keyof ControlsHandlers]-?: ReturnType<typeof vi.fn> };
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
      toggleResources: vi.fn(),
      toggleUtilization: vi.fn(),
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

  it('marks Today, Back and Forward and the title as what stays in a narrow toolbar', () => {
    const marked = [...parent.querySelectorAll<HTMLElement>('[data-keep]')];
    expect(marked.map((one) => one.getAttribute('name') ?? one.className)).toEqual([
      'today',
      'back',
      'forward',
      'os-period',
    ]);
  });

  it('lets Expand all and Collapse all go into the toolbar’s menu before Utilization, and nothing else', () => {
    const folding = [...parent.querySelectorAll<HTMLElement>('[data-fold]')];
    expect(folding.map((element) => [element.getAttribute('name'), element.dataset.fold])).toEqual([
      ['expand-all', '1'],
      ['collapse-all', '1'],
      ['utilization', '2'],
    ]);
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

  it('leaves the title alone when it hasn’t changed, so a screen reader doesn’t announce it again on each scroll', async () => {
    const title = parent.querySelector('.os-period');
    if (!title) throw new Error('no title');
    const changes: MutationRecord[] = [];
    const observer = new MutationObserver((records) => changes.push(...records));
    observer.observe(title, { childList: true, characterData: true, subtree: true });
    controls.render(STATE);
    controls.render(STATE);
    await Promise.resolve();
    changes.push(...observer.takeRecords());
    expect(changes).toEqual([]);
    controls.render({ ...STATE, title: 'Week 3, 2027' });
    await Promise.resolve();
    changes.push(...observer.takeRecords());
    observer.disconnect();
    expect(changes.length).toBeGreaterThan(0);
    expect(title.textContent).toBe('Week 3, 2027');
  });

  it('drops the year from the picker while narrow, unless the year shows (M5 spec §16.1)', () => {
    const view = named<HTMLSelectElement>('view');
    controls.parts = { navigation: true, views: ['day', 'week', 'month', 'year'], grouping: true, dropYear: true };
    controls.render(STATE);
    expect([...view.options].map((option) => option.value)).toEqual(['day', 'week', 'month']);
    controls.render({ ...STATE, view: 'year' });
    expect([...view.options].map((option) => option.value)).toEqual(['day', 'week', 'month', 'year']);
    expect(view.value).toBe('year');
    controls.parts = { navigation: true, views: ['day', 'week', 'month', 'year'], grouping: true };
    controls.render(STATE);
    expect([...view.options].map((option) => option.value)).toEqual(['day', 'week', 'month', 'year']);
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

  it('toggles utilization, its button pressed while the strip shows (M5 spec §14)', () => {
    const button = named<HTMLButtonElement>('utilization');
    expect([button.hidden, button.textContent, button.getAttribute('aria-pressed')]).toEqual([
      false,
      'Utilization',
      'false',
    ]);
    controls.render({ ...STATE, utilization: true });
    expect(button.getAttribute('aria-pressed')).toBe('true');
    button.click();
    expect(handlers.toggleUtilization).toHaveBeenCalledTimes(1);
    translator = createTranslator('de');
    controls.render(STATE);
    expect(button.textContent).toBe('Auslastung');
  });

  it('leaves the Utilization toggle out of a timeline whose page says it has none (a leave calendar)', () => {
    const button = named<HTMLButtonElement>('utilization');
    controls.parts = timelineParts({ narrow: false, utilization: false });
    controls.render(STATE);
    expect(button.hidden).toBe(true);
    expect(named('filter').hidden).toBe(false);
    expect(named('today').hidden).toBe(false);
    controls.parts = timelineParts({ narrow: true, utilization: true });
    controls.render(STATE);
    expect(button.hidden).toBe(false);
    expect([...named<HTMLSelectElement>('view').options].map((option) => option.value)).toEqual([
      'day',
      'week',
      'month',
    ]); // narrow: the year left out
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

describe('Controls of the list and the inbox (M5 spec §12.2)', () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  function make(navigation: boolean) {
    const parent = document.createElement('div');
    document.body.append(parent);
    const handlers = { today: vi.fn(), back: vi.fn(), forward: vi.fn(), toggleFilter: vi.fn() };
    const translator = createTranslator('en');
    const controls = new Controls(parent, handlers, (code, params) => translator.t(code, params), {
      navigation,
      views: [],
      grouping: false,
    });
    controls.render({ view: 'list', title: 'Dec 5, 2026 – Mar 4, 2027', filterCount: 1 });
    const named = (name: string) => parent.querySelector<HTMLElement>(`[name="${name}"]`);
    return { parent, handlers, named };
  }

  it('shows the window’s navigation, its title and the Filter in the list, without views or grouping', () => {
    const { parent, handlers, named } = make(true);
    expect([named('today')?.hidden, named('back')?.hidden, named('forward')?.hidden]).toEqual([false, false, false]);
    expect(named('view')?.hidden).toBe(true);
    expect(parent.querySelector<HTMLElement>('.os-grouping')?.hidden).toBe(true);
    expect(parent.querySelector('.os-period')?.textContent).toBe('Dec 5, 2026 – Mar 4, 2027');
    expect(named('filter')?.textContent).toBe('Filter (1)');
    named('forward')?.click();
    named('filter')?.click();
    expect([handlers.forward.mock.calls.length, handlers.toggleFilter.mock.calls.length]).toEqual([1, 1]);
  });

  it('shows the title alone in the inbox, with the Filter', () => {
    const { parent, named } = make(false);
    expect([named('today')?.hidden, named('back')?.hidden, named('forward')?.hidden]).toEqual([true, true, true]);
    expect(parent.querySelector('.os-period')?.textContent).toBe('Dec 5, 2026 – Mar 4, 2027');
    expect(named('filter')?.hidden).toBe(false);
    expect(named('utilization')?.hidden).toBe(true);
  });
});

describe('Controls of the calendar (M5 spec §11, Decision 2)', () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  function make(resources: boolean) {
    const parent = document.createElement('div');
    document.body.append(parent);
    const handlers = {
      today: vi.fn(),
      back: vi.fn(),
      forward: vi.fn(),
      view: vi.fn(),
      toggleFilter: vi.fn(),
      toggleResources: vi.fn(),
    };
    const translator = createTranslator('en');
    const controls = new Controls(parent, handlers, (code, params) => translator.t(code, params), {
      navigation: true,
      views: ['day', 'week', 'month', 'year', 'agenda'],
      grouping: false,
      resources,
    });
    const named = (name: string) => parent.querySelector<HTMLElement>(`[name="${name}"]`);
    return { parent, handlers, controls, named };
  }

  it('offers the five views, the agenda among them, and no grouping', () => {
    const { parent, controls, named } = make(true);
    controls.render({ view: 'agenda', title: 'January 2027', filterCount: 0, resourceCount: 0 });
    const view = named('view') as HTMLSelectElement;
    expect([...view.options].map((option) => option.textContent)).toEqual(['Day', 'Week', 'Month', 'Year', 'Agenda']);
    expect(view.value).toBe('agenda');
    expect(parent.querySelector<HTMLElement>('.os-grouping')?.hidden).toBe(true);
  });

  it('has the resource picker’s button between the view and the Filter, counting the picked resources', () => {
    const { parent, handlers, controls, named } = make(true);
    controls.render({ view: 'week', title: 'Week 2, 2027', filterCount: 0, resourceCount: 0 });
    const button = named('resources') as HTMLButtonElement;
    expect(button.hidden).toBe(false);
    expect(button.textContent).toBe('Resources');
    expect(button.getAttribute('aria-haspopup')).toBe('dialog');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    const names = [...parent.querySelectorAll<HTMLElement>('[name]')].map((element) => element.getAttribute('name'));
    expect(names.indexOf('view')).toBeLessThan(names.indexOf('resources'));
    expect(names.indexOf('resources')).toBeLessThan(names.indexOf('filter'));
    controls.render({ view: 'week', title: 'Week 2, 2027', filterCount: 0, resourceCount: 2 });
    expect(button.textContent).toBe('Resources (2)');
    expect(controls.resourcesButton).toBe(button);
    button.click();
    expect(handlers.toggleResources).toHaveBeenCalledWith(button);
  });

  it('hides the picker’s button in a view without one', () => {
    const { controls, named } = make(false);
    controls.render({ view: 'week', title: 'Week 2, 2027', filterCount: 0 });
    expect(named('resources')?.hidden).toBe(true);
  });
});
