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
    expect(bar().getAttribute('role')).toBe('toolbar');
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
    expect(bar().firstElementChild).toBe(slot);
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
});
