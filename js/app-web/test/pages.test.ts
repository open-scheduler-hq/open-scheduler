import { describe, expect, it, vi } from 'vitest';
import { readAll } from '../src/reads/pages';

describe('readAll', () => {
  it('follows the cursors to the last page', async () => {
    const read = vi.fn(async (cursor: string | null) => {
      if (cursor === null) return { items: [1, 2], next_cursor: 'c1' };
      if (cursor === 'c1') return { items: [3], next_cursor: 'c2' };
      return { items: [4], next_cursor: null };
    });
    expect(await readAll(read)).toEqual([1, 2, 3, 4]);
    expect(read.mock.calls.map(([cursor]) => cursor)).toEqual([null, 'c1', 'c2']);
  });

  it('stops after `limit` pages', async () => {
    const read = vi.fn(async () => ({ items: [1], next_cursor: 'again' }));
    expect(await readAll(read, 3)).toEqual([1, 1, 1]);
    expect(read).toHaveBeenCalledTimes(3);
  });
});
