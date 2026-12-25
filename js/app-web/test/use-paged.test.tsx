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
