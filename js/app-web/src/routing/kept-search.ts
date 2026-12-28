/**
 * What is searched for on a page, kept with the page's step in the browser's history: Back finds it again, a reload
 * too. Not in the address, where a page's filters are (`usePageQuery`): a name somebody looked for isn't for a log, nor
 * for whom the address is sent to.
 */
import { useEffect, useState } from 'react';
import { useLocation, useNavigationType } from 'react-router';
import type { PageQuery } from './dialog-address';

/** What a page's step holds, and what a link back to the page hands on. */
export interface KeptSearch {
  search?: string;
}

function keptIn(state: unknown): string {
  const kept = (state as Partial<Record<keyof KeptSearch, unknown>> | null)?.search;
  return typeof kept === 'string' ? kept : '';
}

/**
 * `query`: the page's own, which writes the step; `over`: whether a dialog with an address of its own stands over the
 * page. `round` counts how often another step of the page brought its own search while the page was there already (its
 * link in the navigation, Back, Forward): the search box is another one then (its `key`), with that search.
 */
export function useKeptSearch(
  query: PageQuery,
  over: boolean,
): { text: string; round: number; write(text: string): void } {
  const { state, key } = useLocation();
  const how = useNavigationType();
  const [text, setText] = useState(() => keptIn(state));
  const [round, setRound] = useState(0);
  const [at, setAt] = useState(key);
  const [wasOver, setWasOver] = useState(over);
  if (key !== at) {
    setAt(key);
    setWasOver(over);
    const kept = keptIn(state);
    // Not what the page has written itself. Under a dialog, and once it's closed, the page keeps its own.
    const closed = wasOver && how === 'POP';
    if (how !== 'REPLACE' && !over && !closed && (how === 'PUSH' || kept !== text)) {
      setText(kept);
      setRound(round + 1);
    }
  }
  const [, writeQuery] = query;
  const write = (next: string) => {
    setText(next);
    writeQuery((now) => now, { search: next } satisfies KeptSearch);
  };
  // A search that ran under the dialog stands on the dialog's step: the page's own takes it over.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once for each step of the history.
  useEffect(() => {
    if (!over && keptIn(state) !== text) write(text);
  }, [key]);
  return { text, round, write };
}
