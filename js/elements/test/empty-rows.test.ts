// @vitest-environment happy-dom
/** What a timeline without a row says over its days (`empty-rows.ts`), in the element's words. */
import { createTranslator } from '@open-scheduler/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EmptyRows } from '../src/empty-rows';

describe('EmptyRows', () => {
  let parent: HTMLElement;
  let clear: ReturnType<typeof vi.fn<() => void>>;
  let rows: EmptyRows;
  let translator = createTranslator('en');

  beforeEach(() => {
    parent = document.createElement('div');
    document.body.append(parent);
    clear = vi.fn();
    translator = createTranslator('en');
    rows = new EmptyRows(parent, clear, (code, params) => translator.t(code, params));
  });

  afterEach(() => {
    document.body.replaceChildren();
  });

  const said = () => parent.querySelector('[role="status"]')?.textContent;
  const button = () => {
    const found = parent.querySelector<HTMLButtonElement>('button[name="clear-filter"]');
    if (!found) throw new Error('no button');
    return found;
  };

  it('says nothing until there is something to say, in a line a screen reader already knows', () => {
    expect(said()).toBe('');
    expect(button().hidden).toBe(true);
  });

  it('says that there are no resources, with nothing to clear', () => {
    rows.show('empty');
    expect(said()).toBe('There are no resources here yet.');
    expect(button().hidden).toBe(true);
    rows.show(null);
    expect(said()).toBe('');
  });

  it('says that the filter leaves none, and clears it', () => {
    rows.show('filtered');
    expect(said()).toBe('No resource matches the filter.');
    expect(button().hidden).toBe(false);
    expect(button().textContent).toBe('Clear the filter');
    button().click();
    expect(clear).toHaveBeenCalledTimes(1);
  });

  it('has no button where the filter is the page’s to clear', () => {
    rows.show('filtered', false);
    expect(said()).toBe('No resource matches the filter.');
    expect(button().hidden).toBe(true);
    rows.show('filtered', true);
    expect(button().hidden).toBe(false);
  });

  it('says it again in another language, and writes the line only when it changes', async () => {
    rows.show('filtered');
    const writes: MutationRecord[] = [];
    const watch = new MutationObserver((records) => writes.push(...records));
    watch.observe(parent, { childList: true, characterData: true, subtree: true });
    rows.show('filtered');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(writes).toEqual([]);
    translator = createTranslator('de');
    rows.show('filtered');
    expect([said(), button().textContent]).toEqual(['Keine Ressource passt zum Filter.', 'Filter zurücksetzen']);
    rows.show('empty');
    expect(said()).toBe('Hier gibt es noch keine Ressourcen.');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(writes.length).toBeGreaterThan(0);
    watch.disconnect();
  });
});
