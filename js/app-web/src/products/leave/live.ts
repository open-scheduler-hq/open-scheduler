/**
 * Following the changes made elsewhere (an approval, HR's record) while a page is open, as the elements do: over the
 * workspace's stream, while the tab shows, since a browser allows few connections per server; a tab that shows again
 * reads once for what it missed. A burst of changes is one call. A page that shows an element of the workspace hears of
 * them from it (`os-live-change`, with `useSettled`) and holds no stream of its own.
 */
import { type ApiClient, subscribe } from '@open-scheduler/core';
import { useCallback, useEffect, useRef } from 'react';
import { useClients } from '../../session/session';

/** Milliseconds a burst waits before the page reads again. */
const SETTLE_MS = 500;

/** Follows the stream from now until the returned function is called. */
function follow(library: ApiClient, workspace: string, changed: () => void): () => void {
  let current = new AbortController();
  const start = () => {
    const controller = new AbortController();
    current = controller;
    void subscribe(
      library,
      workspace,
      {
        ops: changed,
        // It lost its place: the page reads again, and a new stream goes on from now; this one ends.
        resync: async () => {
          if (!controller.signal.aborted) {
            controller.abort();
            start();
            changed();
          }
          throw new Error('restarted');
        },
      },
      { signal: controller.signal },
    );
  };
  start();
  return () => current.abort();
}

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

/** Calls `changed` after bookings of `workspace` changed; `on`: whether to follow it at all. */
export function useChanges(workspace: string, on: boolean, changed: () => void): void {
  const { library } = useClients();
  const soon = useSettled(changed);
  useEffect(() => {
    if (!on) return;
    let stop: (() => void) | null = null;
    const start = () => {
      stop ??= follow(library, workspace, soon);
    };
    const end = () => {
      stop?.();
      stop = null;
    };
    const visibility = () => {
      if (document.visibilityState === 'hidden') {
        end();
      } else if (!stop) {
        start();
        soon();
      }
    };
    if (document.visibilityState !== 'hidden') start();
    document.addEventListener('visibilitychange', visibility);
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      end();
    };
  }, [library, workspace, on, soon]);
}
