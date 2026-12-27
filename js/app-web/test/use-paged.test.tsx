/** A paged list never hands out what another search found (`api/use-paged.ts`). */
import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { type Paged, usePaged } from '../src/api/use-paged';
import { useHolds } from '../src/ui/add-button';

const FOUND: Record<string, string[]> = { '': ['ana', 'bo'], zoe: [] };

/** Draws a list searched for each of `queries` in turn, and keeps what every single render saw. */
async function searched(...queries: string[]) {
  const seen: { query: string; items: string[] | undefined; loading: boolean; holds: boolean }[] = [];
  const read = (query: string) => (): Promise<Paged<string>> => Promise.resolve({ items: FOUND[query] ?? [] });
  const { rerender } = renderHook(
    ({ query }) => {
      const { items, loading } = usePaged(read(query), [query]);
      seen.push({ query, items, loading, holds: useHolds(items, query !== '') });
    },
    { initialProps: { query: queries[0] ?? '' } },
  );
  await act(async () => undefined);
  for (const query of queries.slice(1)) {
    rerender({ query });
    await act(async () => undefined);
  }
  return seen;
}

it('is being read from the first moment of another search on', async () => {
  for (const { query, items, loading } of await searched('', 'zoe', '')) {
    expect(items ?? FOUND[query]).toEqual(FOUND[query]);
    expect(loading).toBe(items === undefined);
  }
});

it('keeps "New …" beside the title when a search that found nothing is cleared', async () => {
  const seen = await searched('', 'zoe', '');
  const first = seen.findIndex((render) => render.holds);
  expect(first).toBeGreaterThan(-1);
  expect(seen.slice(first).map((render) => render.holds)).not.toContain(false);
});

/** A list of two pages, whose first page is refused while `down` is true; it draws what each render handed out. */
function twoPages() {
  const world = { down: false };
  const asked: { query: string; cursor: string | null }[] = [];
  const seen: { query: string; items: string[] | undefined; more: boolean }[] = [];
  const read =
    (query: string) =>
    async (cursor: string | null): Promise<Paged<string>> => {
      asked.push({ query, cursor });
      if (world.down) throw new Error('down');
      return cursor === null ? { items: ['ana'], next_cursor: `${query}-2` } : { items: ['bo'] };
    };
  const hook = renderHook(
    ({ query }) => {
      const paged = usePaged(read(query), [query]);
      seen.push({ query, items: paged.items, more: paged.more });
      return paged;
    },
    { initialProps: { query: 'a' } },
  );
  return { ...hook, world, asked, seen };
}

it('has no next page while another search is read, nor when that is refused', async () => {
  const { result, rerender, world, asked, seen } = twoPages();
  await act(async () => undefined);
  expect(result.current).toMatchObject({ items: ['ana'], more: true });
  world.down = true;
  rerender({ query: 'b' });
  await act(async () => undefined);
  expect(result.current.problem).not.toBeNull();
  expect(seen.filter(({ query, more }) => query === 'b' && more)).toEqual([]);
  await act(async () => result.current.showMore());
  expect(asked.filter(({ query }) => query === 'b')).toEqual([{ query: 'b', cursor: null }]);
});

it('starts from the first page again after a refused reload, never from the second alone', async () => {
  const { result, world } = twoPages();
  await act(async () => undefined);
  world.down = true;
  await act(async () => result.current.reload());
  expect(result.current.problem).not.toBeNull();
  world.down = false;
  await act(async () => result.current.showMore());
  expect(result.current).toMatchObject({ items: undefined, more: false });
  await act(async () => result.current.reload());
  expect(result.current).toMatchObject({ items: ['ana'], more: true, problem: null });
  await act(async () => result.current.showMore());
  expect(result.current).toMatchObject({ items: ['ana', 'bo'], more: false });
});

it('puts a new row on top without reading the list again, and never shows it twice', async () => {
  const asked: (string | null)[] = [];
  const read = async (cursor: string | null): Promise<Paged<string>> => {
    asked.push(cursor);
    return cursor === null ? { items: ['ana', 'bo'], next_cursor: '2' } : { items: ['cy', 'zoe'] };
  };
  const { result } = renderHook(() => usePaged(read, [], (row) => row));
  await act(async () => undefined);
  act(() => result.current.add('zoe'));
  expect(result.current).toMatchObject({ items: ['zoe', 'ana', 'bo'], more: true, loading: false });
  // Its page has it too.
  await act(async () => result.current.showMore());
  expect(result.current.items).toEqual(['zoe', 'ana', 'bo', 'cy']);
  expect(asked).toEqual([null, '2']);
});

it('reads the list again for a new row that comes before the list has', async () => {
  const answers: ((page: Paged<string>) => void)[] = [];
  const read = () => new Promise<Paged<string>>((resolve) => answers.push(resolve));
  const { result } = renderHook(() => usePaged(read, [], (row) => row));
  act(() => result.current.add('zoe'));
  await act(async () => answers[0]?.({ items: ['ana'] })); // asked before there was a zoe
  expect(result.current.items).toBeUndefined();
  await act(async () => answers[1]?.({ items: ['ana', 'zoe'] }));
  expect(result.current.items).toEqual(['ana', 'zoe']);
});

it('reads again as many pages as it shows, and keeps them until the answer is there', async () => {
  const world = { round: 1, asked: [] as (string | null)[], answer: Promise.resolve() };
  const seen: (string[] | undefined)[] = [];
  const read = async (cursor: string | null): Promise<Paged<string>> => {
    world.asked.push(cursor);
    await world.answer;
    const page = Number(cursor ?? 1);
    return { items: [`row ${page}, read ${world.round}`], next_cursor: page < 3 ? String(page + 1) : null };
  };
  const { result } = renderHook(() => {
    const paged = usePaged(read, []);
    seen.push(paged.items);
    return paged;
  });
  await act(async () => undefined);
  await act(async () => result.current.showMore());
  expect(result.current.items).toEqual(['row 1, read 1', 'row 2, read 1']);

  seen.length = 0;
  world.asked = [];
  world.round = 2;
  await act(async () => result.current.again());
  expect(world.asked).toEqual([null, '2']);
  expect(result.current.items).toEqual(['row 1, read 2', 'row 2, read 2']);
  expect(result.current.more).toBe(true);
  expect(seen).not.toContain(undefined);
  await act(async () => result.current.showMore());
  expect(result.current.items?.at(-1)).toBe('row 3, read 2');
});
