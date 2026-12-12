// @vitest-environment happy-dom
/**
 * The editors of M8's value shapes (M8 spec §2.1, §2.2): a `principals` field's chips, named through a principal
 * source and searched from two characters on, and a multiple select's checkboxes (up to 10 options) or chips.
 */
import {
  createRegistry,
  createTranslator,
  type FieldDef,
  localProblem,
  type NamedPrincipal,
  NO_SERVER_PLUGINS,
  type PrincipalSource,
  ProblemError,
} from '@open-scheduler/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildField, type FieldOptions } from '../src/form/fields';

const translator = createTranslator('en');
const NAMES: Record<string, string> = { 'user:u1': 'Ulla', 'group:g1': 'Imaging', 'user:u2': 'Uwe' };

function named(key: string): NamedPrincipal {
  const [kind, id] = key.split(':') as ['user' | 'group', string];
  return { kind, id, name: NAMES[key] ?? id, known: key in NAMES };
}

function source(overrides: Partial<PrincipalSource> = {}): PrincipalSource & { searches: string[] } {
  const searches: string[] = [];
  return {
    searches,
    search: async (query) => {
      searches.push(query);
      return Object.keys(NAMES)
        .filter((key) => NAMES[key]?.toLowerCase().includes(query.toLowerCase()))
        .map(named);
    },
    name: async (keys) => keys.map(named),
    ...overrides,
  };
}

function options(extra: Partial<FieldOptions> = {}, readOnly = false): FieldOptions {
  return {
    registry: createRegistry(),
    serverPlugins: NO_SERVER_PLUGINS,
    initial: undefined,
    context: { locale: 'en', translator, t: (code, params) => translator.t(code, params), readOnly },
    document,
    ...extra,
  };
}

const PRINCIPALS: FieldDef = { key: 'who', label: 'Who', type: 'principals' };
const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};
const chips = (element: HTMLElement) =>
  [...element.querySelectorAll<HTMLElement>('.osf-chip')].map(
    (chip) => chip.querySelector('.osf-chip-name')?.textContent,
  );

describe('the principals editor', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows chips named through the source, and round-trips its value', async () => {
    const initial = [
      { kind: 'user', id: 'u1' },
      { kind: 'group', id: 'g1' },
    ];
    const slot = buildField(PRINCIPALS, options({ initial, principals: source() }));
    await flush();
    expect(slot.source).toBe('core');
    expect(chips(slot.editor.element)).toEqual(['Ulla', 'Imaging']);
    expect(slot.read()).toEqual(initial);
  });

  it('keeps an unknown id, shown as its id (Review Focus 4)', async () => {
    const slot = buildField(PRINCIPALS, options({ initial: [{ kind: 'user', id: 'ghost' }], principals: source() }));
    await flush();
    expect(chips(slot.editor.element)).toEqual(['ghost']);
    expect(slot.read()).toEqual([{ kind: 'user', id: 'ghost' }]);
  });

  it('searches from two characters, debounced; picking adds and removing drops', async () => {
    const principals = source();
    const slot = buildField(PRINCIPALS, options({ initial: null, principals }));
    let changes = 0;
    slot.editor.onChange(() => changes++);
    const search = slot.editor.element.querySelector<HTMLInputElement>('.osf-principals-search');
    if (!search) throw new Error('no search box');
    search.value = 'u';
    search.dispatchEvent(new Event('input'));
    await vi.advanceTimersByTimeAsync(500);
    expect(principals.searches).toEqual([]);
    search.value = 'ul';
    search.dispatchEvent(new Event('input'));
    search.value = 'ull';
    search.dispatchEvent(new Event('input'));
    await vi.advanceTimersByTimeAsync(500);
    expect(principals.searches).toEqual(['ull']);
    const results = [...slot.editor.element.querySelectorAll<HTMLButtonElement>('.osf-principals-results button')];
    expect(results.map((b) => b.textContent)).toEqual(['Ulla']);
    results[0]?.click();
    await flush();
    expect(slot.read()).toEqual([{ kind: 'user', id: 'u1' }]);
    expect(chips(slot.editor.element)).toEqual(['Ulla']);
    slot.editor.element.querySelector<HTMLButtonElement>('.osf-chip-remove')?.click();
    expect(slot.read()).toBeNull();
    expect(changes).toBe(2);
  });

  it('has no search box when read-only', async () => {
    const slot = buildField(PRINCIPALS, options({ initial: [{ kind: 'user', id: 'u1' }], principals: source() }, true));
    await flush();
    expect(slot.editor.element.querySelector('.osf-principals-search')).toBeNull();
    expect(slot.editor.element.querySelector('.osf-chip-remove')).toBeNull();
    expect(chips(slot.editor.element)).toEqual(['Ulla']);
  });

  it('is read-only with a note without a source, or when the host can’t find people', async () => {
    const note = translator.t('ui.form.principals_unavailable');
    expect(note).not.toBe('ui.form.principals_unavailable');
    const initial = [{ kind: 'user', id: 'u1' }];
    const bare = buildField(PRINCIPALS, options({ initial }));
    expect(bare.editor.element.querySelector('.osf-principals-search')).toBeNull();
    expect(bare.editor.element.textContent).toContain(note);
    expect(chips(bare.editor.element)).toEqual(['u1']);
    expect(bare.read()).toEqual(initial);
    const unsupported = new ProblemError(localProblem('principals.unsupported', 501));
    const refusing = source({ name: () => Promise.reject(unsupported), search: () => Promise.reject(unsupported) });
    const slot = buildField(PRINCIPALS, options({ initial, principals: refusing }));
    await flush();
    expect(slot.editor.element.querySelector('.osf-principals-search')).toBeNull();
    expect(slot.editor.element.textContent).toContain(note);
    expect(slot.read()).toEqual(initial);
  });

  it('names its search and results, and says when a search fails rather than finding no one (review 299)', async () => {
    const forbidden = new ProblemError(localProblem('forbidden', 403));
    const principals = source({ search: () => Promise.reject(forbidden) });
    const slot = buildField(PRINCIPALS, options({ initial: null, principals }));
    const element = slot.editor.element;
    const search = element.querySelector<HTMLInputElement>('.osf-principals-search');
    if (!search) throw new Error('no search box');
    expect(search.getAttribute('aria-label')).toBe(translator.t('ui.form.principals_search'));
    expect(element.querySelector('.osf-principals-results')?.getAttribute('aria-label')).toBe(
      translator.t('ui.form.principals_results'),
    );
    search.value = 'ul';
    search.dispatchEvent(new Event('input'));
    await vi.advanceTimersByTimeAsync(500);
    const failed = translator.t('ui.form.principals_failed');
    expect(failed).not.toBe('ui.form.principals_failed');
    expect(element.textContent).toContain(failed);
    expect(element.querySelector('.osf-principals-search')).not.toBeNull(); // still editable: it may work next time
    // The next search that answers takes the note away.
    principals.search = async () => [named('user:u1')];
    search.value = 'ull';
    search.dispatchEvent(new Event('input'));
    await vi.advanceTimersByTimeAsync(500);
    expect(element.textContent).not.toContain(failed);
  });

  it('says nothing of a search when the names can’t be looked up: the ids show', async () => {
    const forbidden = new ProblemError(localProblem('forbidden', 403));
    const principals = source({ name: () => Promise.reject(forbidden) });
    const slot = buildField(PRINCIPALS, options({ initial: [{ kind: 'user', id: 'u1' }], principals }));
    await flush();
    expect(chips(slot.editor.element)).toEqual(['u1']);
    expect(slot.editor.element.querySelector('.osf-principals-search')).not.toBeNull();
    expect(slot.editor.element.textContent).not.toContain(translator.t('ui.form.principals_failed'));
  });

  it('takes the failed search’s note away with the search, also when its answer comes after that', async () => {
    const forbidden = new ProblemError(localProblem('forbidden', 403));
    let fail: () => void = () => undefined;
    const principals = source({
      search: () => new Promise((_, reject) => (fail = () => reject(forbidden))),
    });
    const slot = buildField(PRINCIPALS, options({ initial: null, principals }));
    const element = slot.editor.element;
    const search = element.querySelector('.osf-principals-search') as HTMLInputElement;
    const type = async (text: string) => {
      search.value = text;
      search.dispatchEvent(new Event('input'));
      await vi.advanceTimersByTimeAsync(500);
    };
    const failed = translator.t('ui.form.principals_failed');
    await type('ul');
    fail();
    await flush();
    expect(element.textContent).toContain(failed);
    await type('');
    expect(element.textContent).not.toContain(failed);
    await type('ul');
    await type('');
    fail();
    await flush();
    expect(element.textContent).not.toContain(failed);
  });

  it('keeps the search box in the page, and so the focus in it, while its results and notes change', async () => {
    const principals = source();
    const slot = buildField(PRINCIPALS, options({ initial: null, principals }));
    const element = slot.editor.element;
    const search = element.querySelector('.osf-principals-search') as HTMLInputElement;
    const taken: Node[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) taken.push(...record.removedNodes);
    });
    observer.observe(element, { childList: true });
    for (const text of ['u', 'ul', '']) {
      search.value = text;
      search.dispatchEvent(new Event('input'));
      await vi.advanceTimersByTimeAsync(500);
    }
    principals.search = () => Promise.reject(new ProblemError(localProblem('forbidden', 403)));
    search.value = 'ull';
    search.dispatchEvent(new Event('input'));
    await vi.advanceTimersByTimeAsync(500);
    expect(element.textContent).toContain(translator.t('ui.form.principals_failed'));
    observer.disconnect();
    expect(taken).not.toContain(search); // taken out and put back, it would lose the focus
  });

  it('keeps a value of the wrong shape until it’s edited', async () => {
    const slot = buildField(PRINCIPALS, options({ initial: 'nope', principals: source() }));
    await flush();
    expect(slot.read()).toBe('nope');
  });
});

describe('the multiple select editor', () => {
  const choice = (count: number): FieldDef => ({
    key: 'skills',
    label: 'Skills',
    type: 'select',
    multiple: true,
    options: Array.from({ length: count }, (_, i) => ({ value: `o${i}`, label: `Option ${i}` })),
  });

  it('has a checkbox per option up to 10, a list for its value, and [] read as null', () => {
    const slot = buildField(choice(3), options({ initial: ['o2', 'o0'] }));
    const boxes = [...slot.editor.element.querySelectorAll<HTMLInputElement>('input[type=checkbox]')];
    expect(boxes.map((b) => [b.value, b.checked])).toEqual([
      ['o0', true],
      ['o1', false],
      ['o2', true],
    ]);
    expect(slot.read()).toEqual(['o0', 'o2']);
    let changes = 0;
    slot.editor.onChange(() => changes++);
    for (const box of boxes) {
      box.checked = false;
      box.dispatchEvent(new Event('change', { bubbles: true }));
    }
    expect([slot.read(), changes]).toEqual([null, 3]);
    slot.editor.value = [];
    expect(slot.read()).toBeNull();
  });

  it('shows a value no option offers any more as a ticked box that can be unticked (final review I4)', () => {
    const slot = buildField(choice(3), options({ initial: ['o1', 'gone'] }));
    const boxes = [...slot.editor.element.querySelectorAll<HTMLInputElement>('input[type=checkbox]')];
    expect(boxes.map((b) => [b.value, b.checked, b.parentElement?.textContent?.trim()])).toEqual([
      ['o0', false, 'Option 0'],
      ['o1', true, 'Option 1'],
      ['o2', false, 'Option 2'],
      ['gone', true, 'gone'],
    ]);
    const gone = boxes[3] as HTMLInputElement;
    gone.checked = false;
    gone.dispatchEvent(new Event('change', { bubbles: true }));
    expect(slot.read()).toEqual(['o1']);
    expect(slot.editor.element.querySelectorAll('input[type=checkbox]')).toHaveLength(3);
  });

  it('has chips and a picker past 10 options', () => {
    const slot = buildField(choice(12), options({ initial: ['o11'] }));
    expect(slot.editor.element.querySelectorAll('input[type=checkbox]')).toHaveLength(0);
    expect(chips(slot.editor.element)).toEqual(['Option 11']);
    const add = slot.editor.element.querySelector<HTMLSelectElement>('.osf-multi-add');
    if (!add) throw new Error('no picker');
    add.value = 'o3';
    add.dispatchEvent(new Event('change', { bubbles: true }));
    expect(slot.read()).toEqual(['o11', 'o3']);
    expect(chips(slot.editor.element)).toEqual(['Option 11', 'Option 3']);
    slot.editor.element.querySelector<HTMLButtonElement>('.osf-chip-remove')?.click();
    expect(slot.read()).toEqual(['o3']);
  });

  it('is disabled when read-only', () => {
    const slot = buildField(choice(3), options({ initial: ['o1'] }, true));
    const boxes = [...slot.editor.element.querySelectorAll<HTMLInputElement>('input[type=checkbox]')];
    expect(boxes.every((b) => b.disabled)).toBe(true);
  });
});
