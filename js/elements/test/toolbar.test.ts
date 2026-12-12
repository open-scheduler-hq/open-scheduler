// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Toolbar } from '../src/toolbar';

describe('Toolbar', () => {
  let root: ShadowRoot;
  let timeline: HTMLElement;
  let toolbar: Toolbar;

  beforeEach(() => {
    const host = document.createElement('div');
    document.body.append(host);
    root = host.attachShadow({ mode: 'open' });
    timeline = document.createElement('div');
    root.append(timeline);
    toolbar = new Toolbar(root, timeline);
  });

  afterEach(() => {
    document.body.replaceChildren();
  });

  function bar(): HTMLElement {
    const found = root.querySelector<HTMLElement>('.os-toolbar');
    if (!found) throw new Error('no toolbar');
    return found;
  }

  function texts(): (string | null)[] {
    return [...bar().querySelectorAll('button')].map((button) => button.textContent);
  }

  it('is a row before the timeline, hidden until it has actions', () => {
    expect(bar().nextElementSibling).toBe(timeline);
    // A labelled group, not a `toolbar`: that role promises arrow keys between its controls, and its selects use them.
    expect(bar().getAttribute('role')).toBe('group');
    expect(bar().hidden).toBe(true);
    toolbar.render([], 'Actions');
    expect(bar().hidden).toBe(true);
  });

  it('shows a button per action, as text, that runs it', () => {
    const run = vi.fn();
    toolbar.render([{ id: 'csv', text: '<b>CSV</b>', run }], 'Actions');
    expect(bar().hidden).toBe(false);
    expect(bar().getAttribute('aria-label')).toBe('Actions');
    expect(texts()).toEqual(['<b>CSV</b>']);
    expect(bar().querySelector('b')).toBeNull();
    expect(bar().querySelector('button')?.type).toBe('button');
    bar().querySelector('button')?.click();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('keeps its buttons, and so the focus, when the same actions render again, and runs the latest', () => {
    const first = vi.fn();
    const second = vi.fn();
    toolbar.render([{ id: 'csv', text: 'CSV', run: first }], 'Actions');
    const button = bar().querySelector('button');
    toolbar.render([{ id: 'csv', text: 'CSV', run: second }], 'Aktionen');
    expect(bar().querySelector('button')).toBe(button);
    expect(bar().getAttribute('aria-label')).toBe('Aktionen');
    button?.click();
    expect([first.mock.calls.length, second.mock.calls.length]).toEqual([0, 1]);
  });

  it('follows the actions when they change, and hides when they’re gone', () => {
    const run = vi.fn();
    toolbar.render([{ id: 'a', text: 'A', run }], 'Actions');
    toolbar.render(
      [
        { id: 'b', text: 'B', run },
        { id: 'a', text: 'A', run },
      ],
      'Actions',
    );
    expect(texts()).toEqual(['B', 'A']);
    toolbar.render([{ id: 'a', text: 'A2', run }], 'Actions');
    expect(texts()).toEqual(['A2']);
    toolbar.render([], 'Actions');
    expect(bar().hidden).toBe(true);
    expect(texts()).toEqual([]);
  });

  it('holds our controls before the plugins’ buttons, and shows while they show', () => {
    const slot = toolbar.controls;
    const ours = document.createElement('button');
    ours.textContent = 'Today';
    slot.append(ours);
    expect(bar().querySelector('.os-toolbar-menu')?.firstElementChild).toBe(slot); // the menu holds it all when narrow
    expect(bar().hidden).toBe(true); // the slot starts hidden
    toolbar.showControls(true);
    expect([bar().hidden, slot.hidden]).toEqual([false, false]);
    toolbar.render([{ id: 'csv', text: 'CSV', run: vi.fn() }], 'Actions');
    expect(texts()).toEqual(['Today', 'CSV']);
    toolbar.showControls(false);
    expect([bar().hidden, slot.hidden]).toEqual([false, true]); // the plugin's button still shows
    toolbar.render([], 'Actions');
    expect(bar().hidden).toBe(true);
  });
  describe('narrow (M5 spec §16.1)', () => {
    function more(): HTMLButtonElement {
      const found = bar().querySelector<HTMLButtonElement>('.os-toolbar-more');
      if (!found) throw new Error('no ⋯ button');
      return found;
    }

    function menu(): HTMLElement {
      const found = bar().querySelector<HTMLElement>('.os-toolbar-menu');
      if (!found) throw new Error('no menu');
      return found;
    }

    function narrowToolbar(run = vi.fn()) {
      const today = document.createElement('button');
      today.name = 'today';
      const filter = document.createElement('button');
      filter.name = 'filter';
      filter.setAttribute('aria-haspopup', 'dialog');
      const view = document.createElement('select');
      view.name = 'view';
      toolbar.controls.append(today, filter, view);
      toolbar.showControls(true);
      toolbar.render([{ id: 'export', text: 'Export', run }], 'Actions', 'More');
      toolbar.narrow = true;
      return { today, filter, view, run };
    }

    it('shows one ⋯ button, named, whose menu holds every control and button', () => {
      const { today, view } = narrowToolbar();
      expect(more().hidden).toBe(false);
      expect(more().textContent).toBe('⋯');
      expect(more().getAttribute('aria-label')).toBe('More');
      expect(more().getAttribute('aria-expanded')).toBe('false');
      expect(bar().classList.contains('os-toolbar-narrow')).toBe(true);
      expect(bar().classList.contains('os-toolbar-open')).toBe(false);
      more().click();
      expect(more().getAttribute('aria-expanded')).toBe('true');
      expect(bar().classList.contains('os-toolbar-open')).toBe(true);
      expect(menu().contains(today)).toBe(true);
      expect(menu().contains(view)).toBe(true);
      expect([...menu().querySelectorAll('.os-toolbar-actions button')].map((b) => b.textContent)).toEqual(['Export']);
      more().click();
      expect(bar().classList.contains('os-toolbar-open')).toBe(false);
    });

    it('closes on Escape and on a click outside, not on a click inside', () => {
      narrowToolbar();
      more().click();
      menu().dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true }));
      expect(bar().classList.contains('os-toolbar-open')).toBe(true);
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(bar().classList.contains('os-toolbar-open')).toBe(false);
      more().click();
      document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true }));
      expect(bar().classList.contains('os-toolbar-open')).toBe(false);
      expect(more().getAttribute('aria-expanded')).toBe('false');
    });

    it('closes when an action runs or a choice changes; a button that opens a panel keeps it open', () => {
      const { today, filter, view, run } = narrowToolbar();
      more().click();
      filter.click();
      expect(bar().classList.contains('os-toolbar-open')).toBe(true);
      today.click();
      expect(bar().classList.contains('os-toolbar-open')).toBe(false);
      more().click();
      view.dispatchEvent(new Event('change', { bubbles: true }));
      expect(bar().classList.contains('os-toolbar-open')).toBe(false);
      more().click();
      (menu().querySelector('.os-toolbar-actions button') as HTMLButtonElement).click();
      expect(run).toHaveBeenCalledOnce();
      expect(bar().classList.contains('os-toolbar-open')).toBe(false);
    });

    it('stays open for what the user does in a panel shown in it: Filter’s Clear, a box, a choice (review)', () => {
      const { filter } = narrowToolbar();
      more().click();
      filter.click();
      const panel = document.createElement('div');
      panel.setAttribute('role', 'dialog');
      const clear = document.createElement('button');
      clear.type = 'button';
      const box = document.createElement('input');
      box.type = 'checkbox';
      const choice = document.createElement('select');
      panel.append(clear, box, choice);
      filter.after(panel);
      clear.click();
      box.click();
      choice.dispatchEvent(new Event('change', { bubbles: true }));
      expect(bar().classList.contains('os-toolbar-open')).toBe(true);
    });

    it('widening shows the row again and closes the menu; the ⋯ button hides', () => {
      narrowToolbar();
      more().click();
      toolbar.narrow = false;
      expect(bar().classList.contains('os-toolbar-narrow')).toBe(false);
      expect(bar().classList.contains('os-toolbar-open')).toBe(false);
      expect(more().hidden).toBe(true);
      toolbar.narrow = true;
      expect(bar().classList.contains('os-toolbar-open')).toBe(false);
    });
  });
});
