/** For what a page reads again after changes made elsewhere, which may follow each other quickly. */
import { useCallback, useEffect, useRef } from 'react';

/** Milliseconds a burst of them waits. */
const SETTLE_MS = 500;

/** A function to call for each change: once a burst of them is over, `changed` is called. */
export function useSettled(changed: () => void): () => void {
  const latest = useRef(changed);
  latest.current = changed;
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return useCallback(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => latest.current(), SETTLE_MS);
  }, []);
}
