/**
 * A paged read (the library's `{items, next_cursor}`): the first page, then "Show more" appends the next one. A
 * change of `deps` or `reload` starts again from the first page; `again` reads the pages shown once more, and `add`,
 * `replace` and `remove` change one row, by `rowKey`: these keep what is shown. What was read for other `deps` is never
 * handed out, not even for one render.
 */
import type { Problem } from '@open-scheduler/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { problemOf } from './problems';

export interface Paged<T> {
  items: T[];
  next_cursor?: string | null;
}

export interface PagedState<T> {
  items: T[] | undefined;
  problem: Problem | null;
  loading: boolean;
  /** Whether there is a next page. */
  more: boolean;
  showMore(): void;
  reload(): void;
  /** Read the pages shown once more, which stay until the answer is there: a list with a dialog over it. */
  again(): void;
  /** Put a new `row` on top, where it's seen, whichever page it will be on (needs `rowKey`). */
  add(row: T): void;
  /** Put `row` in place of the row with its key (needs `rowKey`). */
  replace(row: T): void;
  /** Take out the row with this key (needs `rowKey`). */
  remove(key: string): void;
}

export function usePaged<T>(
  read: (cursor: string | null, signal: AbortSignal) => Promise<Paged<T>>,
  deps: readonly unknown[],
  rowKey?: (row: T) => string,
): PagedState<T> {
  const [items, setItems] = useState<T[] | undefined>(undefined);
  const [cursor, setCursor] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [loading, setLoading] = useState(true);
  const [round, setRound] = useState(0);
  const [asked, setAsked] = useState(deps);
  // Forgotten while rendering, not in the effect: that comes after a render with the old rows under the new search.
  const other = deps.length !== asked.length || deps.some((dep, index) => !Object.is(dep, asked[index]));
  if (other) {
    setAsked(deps);
    setItems(undefined);
    setCursor(null);
    setProblem(null);
    setLoading(true);
  }
  const latest = useRef(read);
  latest.current = read;
  const keyOf = useRef(rowKey);
  keyOf.current = rowKey;
  const controller = useRef<AbortController | null>(null);

  const load = useCallback((from: string | null, append: boolean, atLeast = 0) => {
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    setLoading(true);
    setProblem(null);
    const pages = async (): Promise<Paged<T>> => {
      let page = await latest.current(from, current.signal);
      const rows = [...page.items];
      while (page.next_cursor && rows.length < atLeast) {
        page = await latest.current(page.next_cursor, current.signal);
        rows.push(...page.items);
      }
      return { ...page, items: rows };
    };
    pages().then(
      (page) => {
        if (current.signal.aborted) return;
        setItems((before) => {
          if (!append || !before) return page.items;
          // One that was added on top comes again with its own page.
          const key = keyOf.current;
          const there = key && new Set(before.map(key));
          return [...before, ...(there ? page.items.filter((row) => !there.has(key(row))) : page.items)];
        });
        setCursor(page.next_cursor ?? null);
        setLoading(false);
      },
      (error: unknown) => {
        if (current.signal.aborted) return;
        const found = problemOf(error);
        if (found.handled) return; // the connection is moving the page: stay loading
        setProblem(found.problem);
        setLoading(false);
      },
    );
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `deps` say when the read changes.
  useEffect(() => {
    setItems(undefined);
    setCursor(null); // no page follows a first one that isn't here, nor when it is refused
    load(null, false);
    return () => controller.current?.abort();
  }, [...deps, round, load]);

  const reload = () => setRound((value) => value + 1);
  return {
    items: other ? undefined : items,
    problem: other ? null : problem,
    loading: other || loading,
    more: !other && cursor !== null,
    showMore: () => {
      if (cursor !== null && !loading) load(cursor, true);
    },
    reload,
    again: () => {
      if (items === undefined || other) return reload();
      load(null, false, items.length);
    },
    add: (row: T) => {
      if (!rowKey) throw new Error('usePaged needs rowKey to add a row');
      // The first page is still on its way, asked for before there was this row.
      if (items === undefined) return reload();
      const key = rowKey(row);
      setItems((before) => [row, ...(before ?? []).filter((item) => rowKey(item) !== key)]);
    },
    replace: (row: T) => {
      if (!rowKey) throw new Error('usePaged needs rowKey to replace a row');
      const key = rowKey(row);
      setItems((before) => before?.map((item) => (rowKey(item) === key ? row : item)));
    },
    remove: (key: string) => {
      if (!rowKey) throw new Error('usePaged needs rowKey to remove a row');
      setItems((before) => before?.filter((item) => rowKey(item) !== key));
    },
  };
}
