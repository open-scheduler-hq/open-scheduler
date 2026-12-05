import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultRegistry as fromIndex } from '../src';
import {
  type BarTextContribution,
  createRegistry,
  defaultRegistry,
  editorFor,
  type FieldEditorContribution,
  type MessagesContribution,
  type UiPlugin,
} from '../src/registry';

function text(id: string, value: string, requires?: string): BarTextContribution {
  return { id, plugin: 'test', ...(requires === undefined ? {} : { requires }), render: () => value };
}

function ids(contributions: readonly { id: string }[]): string[] {
  return contributions.map((c) => c.id);
}

describe('the registry', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('lists a point’s contributions in the order they were added', () => {
    const registry = createRegistry();
    registry.add('barText', text('a', 'A'));
    registry.add('barText', text('b', 'B'));
    expect(ids(registry.list('barText'))).toEqual(['a', 'b']);
    expect(registry.list('tooltipLines')).toEqual([]);
  });

  it('replaces a contribution with the same id in its place, per point', () => {
    const registry = createRegistry();
    registry.add('barText', text('a', 'A'));
    registry.add('barText', text('b', 'B'));
    const again = text('a', 'A2');
    registry.add('barText', again);
    expect(registry.list('barText')).toEqual([again, expect.objectContaining({ id: 'b' })]);
    const messages: MessagesContribution = { id: 'a', plugin: 'test', locale: 'en', entries: {} };
    registry.add('messages', messages);
    expect(registry.list('messages')).toEqual([messages]);
    expect(ids(registry.list('barText'))).toEqual(['a', 'b']);
  });

  it('answers a remover that takes the contribution out once, and not its replacement', () => {
    const registry = createRegistry();
    const remove = registry.add('barText', text('a', 'A'));
    remove();
    remove();
    expect(registry.list('barText')).toEqual([]);
    const removeOld = registry.add('barText', text('b', 'B'));
    const newer = text('b', 'B2');
    registry.add('barText', newer);
    removeOld();
    expect(registry.list('barText')).toEqual([newer]);
  });

  it('shows a contribution that requires a server plugin only when the server has it', () => {
    const registry = createRegistry();
    registry.add('barText', text('plain', 'P'));
    registry.add('barText', text('demo', 'D', 'demo'));
    expect(ids(registry.list('barText'))).toEqual(['plain']); // plugins not loaded yet
    expect(ids(registry.list('barText', new Set(['other'])))).toEqual(['plain']);
    expect(ids(registry.list('barText', new Set(['demo'])))).toEqual(['plain', 'demo']);
  });

  it('tells subscribers about every change until they unsubscribe', () => {
    const registry = createRegistry();
    const calls: string[] = [];
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    registry.subscribe(() => {
      throw new Error('a broken subscriber');
    });
    const unsubscribe = registry.subscribe(() => calls.push('changed'));
    const remove = registry.add('barText', text('a', 'A'));
    registry.add('barText', text('a', 'A2'));
    remove(); // A2 replaced it: nothing to remove, no change
    registry.add('barText', text('b', 'B'))();
    expect(calls).toEqual(['changed', 'changed', 'changed', 'changed']);
    unsubscribe();
    registry.add('barText', text('c', 'C'));
    expect(calls).toHaveLength(4);
    expect(console.error).toHaveBeenCalled(); // the broken subscriber, which didn't stop the others
  });

  it('lets a UI plugin register its contributions', () => {
    const registry = createRegistry();
    const plugin: UiPlugin = { name: 'test', register: vi.fn((r) => r.add('barText', text('a', 'A'))) };
    registry.use(plugin);
    expect(plugin.register).toHaveBeenCalledTimes(1);
    expect(plugin.register).toHaveBeenCalledWith(registry);
    expect(ids(registry.list('barText'))).toEqual(['a']);
  });

  it('runs a contribution’s code, and logs a contribution that throws once', () => {
    const registry = createRegistry();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const good = text('good', 'G');
    const bad = text('bad', 'B');
    const other = text('other', 'O');
    expect(registry.attempt(good, () => 42)).toBe(42);
    const fail = (): never => {
      throw new Error('broken');
    };
    expect(registry.attempt(bad, fail)).toBeUndefined();
    expect(registry.attempt(bad, fail)).toBeUndefined();
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0]?.[0])).toContain('test');
    expect(String(error.mock.calls[0]?.[0])).toContain('bad');
    registry.attempt(other, fail);
    expect(error).toHaveBeenCalledTimes(2);
  });

  it('has one default registry, which the package exports', () => {
    expect(fromIndex).toBe(defaultRegistry);
  });
});

describe('field editors', () => {
  function editor(id: string, type: string, requires?: string): FieldEditorContribution {
    return {
      id,
      plugin: 'test',
      type,
      ...(requires === undefined ? {} : { requires }),
      create: () => {
        throw new Error('not built here');
      },
    };
  }

  it('uses the last editor added for a type, and the one before once it goes', () => {
    const registry = createRegistry();
    registry.add('fieldEditors', editor('a', 'demo.ticket'));
    const remove = registry.add('fieldEditors', editor('b', 'demo.ticket'));
    registry.add('fieldEditors', editor('c', 'demo.other'));
    expect(editorFor(registry, 'demo.ticket')?.id).toBe('b');
    remove();
    expect(editorFor(registry, 'demo.ticket')?.id).toBe('a');
    expect(editorFor(registry, 'text')).toBeUndefined();
  });

  it('leaves out an editor whose server plugin is off', () => {
    const registry = createRegistry();
    registry.add('fieldEditors', editor('a', 'text'));
    registry.add('fieldEditors', editor('b', 'text', 'demo'));
    expect(editorFor(registry, 'text', new Set())?.id).toBe('a');
    expect(editorFor(registry, 'text', new Set(['demo']))?.id).toBe('b');
  });
});
