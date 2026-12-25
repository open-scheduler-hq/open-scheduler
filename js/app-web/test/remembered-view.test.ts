/** Remembered views (M8 spec §8.4): each person's last view per workspace. */
import { describe, expect, it } from 'vitest';
import { readRemembered, readRememberedView, remember, rememberView } from '../src/pages/remembered-view';
import { WORKSPACE_VIEWS, type WorkspaceView } from '../src/pages/workspace-url';

function memory(): Pick<Storage, 'getItem' | 'setItem'> & { items: Map<string, string> } {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
  };
}

describe('a remembered view', () => {
  it('is kept per person and workspace', () => {
    const storage = memory();
    rememberView(storage, 'u-alice', 'w-1', 'list');
    expect(storage.items).toEqual(new Map([['os.view.u-alice.w-1', 'list']]));
    expect(readRememberedView(storage, 'u-alice', 'w-1', WORKSPACE_VIEWS)).toBe('list');
    expect(readRememberedView(storage, 'u-bob', 'w-1', WORKSPACE_VIEWS)).toBeNull();
    expect(readRememberedView(storage, 'u-alice', 'w-2', WORKSPACE_VIEWS)).toBeNull();
  });

  it('is ignored when the workspace no longer offers it, or it is no view', () => {
    const storage = memory();
    rememberView(storage, 'u-alice', 'w-1', 'today');
    expect(readRememberedView(storage, 'u-alice', 'w-1', WORKSPACE_VIEWS)).toBeNull();
    expect(readRememberedView(storage, 'u-alice', 'w-1', [...WORKSPACE_VIEWS, 'today'] as WorkspaceView[])).toBe(
      'today',
    );
    storage.items.set('os.view.u-alice.w-1', 'gantt');
    expect(readRememberedView(storage, 'u-alice', 'w-1', WORKSPACE_VIEWS)).toBeNull();
  });

  it('of another page of the workspace is another choice (Rooms’ calendar or timeline)', () => {
    const storage = memory();
    const rooms = { page: 'rooms', user: 'u-alice', workspace: 'w-1' };
    rememberView(storage, 'u-alice', 'w-1', 'list');
    remember(storage, rooms, 'timeline');
    expect(storage.items.get('os.rooms.u-alice.w-1')).toBe('timeline');
    expect(readRemembered(storage, rooms, ['calendar', 'timeline'])).toBe('timeline');
    expect(readRemembered(storage, rooms, ['calendar'])).toBeNull();
    expect(readRemembered(storage, { ...rooms, user: 'u-bob' }, ['calendar', 'timeline'])).toBeNull();
    expect(readRememberedView(storage, 'u-alice', 'w-1', WORKSPACE_VIEWS)).toBe('list');
  });

  it('gives up quietly when the storage throws or there is none', () => {
    const throwing = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('full');
      },
    };
    expect(() => rememberView(throwing, 'u-alice', 'w-1', 'list')).not.toThrow();
    expect(readRememberedView(throwing, 'u-alice', 'w-1', WORKSPACE_VIEWS)).toBeNull();
    expect(readRememberedView(null, 'u-alice', 'w-1', WORKSPACE_VIEWS)).toBeNull();
    expect(() => rememberView(null, 'u-alice', 'w-1', 'list')).not.toThrow();
  });
});
