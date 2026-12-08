/** A page's read (part F plan, decision 2): no router loaders, so every answer goes through the one connection. */
import type { Problem } from '@open-scheduler/core';
import { useCallback, useEffect, useState } from 'react';
import { problemOf } from './problems';

export interface ApiState<T> {
  data: T | undefined;
  /** What went wrong; null while loading, after success, and for an answer the connection acted on. */
  problem: Problem | null;
  loading: boolean;
  reload(): void;
}

/** Run `read` now and whenever `deps` change or `reload` is called; a read still running is aborted. */
export function useApi<T>(read: (signal: AbortSignal) => Promise<T>, deps: readonly unknown[]): ApiState<T> {
  const [data, setData] = useState<T | undefined>(undefined);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [loading, setLoading] = useState(true);
  const [round, setRound] = useState(0);
  const reload = useCallback(() => setRound((value) => value + 1), []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `read` is the caller's; `deps` say when it changes.
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setProblem(null);
    read(controller.signal).then(
      (value) => {
        if (controller.signal.aborted) return;
        setData(value);
        setLoading(false);
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        const found = problemOf(error);
        if (found.handled) return; // the connection is moving the page: stay loading
        setProblem(found.problem);
        setLoading(false);
      },
    );
    return () => controller.abort();
  }, [...deps, round]);

  return { data, problem, loading, reload };
}
