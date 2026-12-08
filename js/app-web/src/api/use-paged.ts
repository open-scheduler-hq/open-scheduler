/**
 * A paged read (the library's `{items, next_cursor}`): the first page, then "Show more" appends the next one. A
 * change of `deps` or `reload` starts again from the first page.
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
}

export function usePaged<T>(
  read: (cursor: string | null, signal: AbortSignal) => Promise<Paged<T>>,
  deps: readonly unknown[],
): PagedState<T> {
  const [items, setItems] = useState<T[] | undefined>(undefined);
  const [cursor, setCursor] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [loading, setLoading] = useState(true);
  const [round, setRound] = useState(0);
  const latest = useRef(read);
  latest.current = read;
  const controller = useRef<AbortController | null>(null);

  const load = useCallback((from: string | null, append: boolean) => {
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    setLoading(true);
    setProblem(null);
    latest.current(from, current.signal).then(
      (page) => {
        if (current.signal.aborted) return;
        setItems((before) => (append && before ? [...before, ...page.items] : page.items));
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
    load(null, false);
    return () => controller.current?.abort();
  }, [...deps, round, load]);

  return {
    items,
    problem,
    loading,
    more: cursor !== null,
    showMore: () => {
      if (cursor !== null && !loading) load(cursor, true);
    },
    reload: () => setRound((value) => value + 1),
  };
}
