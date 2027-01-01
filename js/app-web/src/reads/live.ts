/**
 * Following the changes made elsewhere (an approval, HR's record) while a page is open, as the elements do: over the
 * workspace's stream, while the tab shows, since a browser allows few connections per server; a tab that shows again
 * reads once for what it missed. A burst of changes is one call. A page that shows an element of the workspace hears of
 * them from it (`os-live-change`, with `useSettled`) and holds no stream of its own.
 */
import { type ApiClient, type LivePluginOp, type StreamEnding, subscribe } from '@open-scheduler/core';
import { useEffect } from 'react';
import { useClients } from '../session/session';
import { useSettled } from './use-settled';

export interface Following {
  /** Bookings changed, or the stream started anew and may have missed some. Not for a plugin's own events. */
  changed(): void;
  /** A plugin's own event on the stream (M12 spec §4.7). */
  onPlugin?(op: LivePluginOp): void;
  /** `fresh`: the first connection of a new stream, which tells nothing of before it. */
  status?(online: boolean, fresh: boolean): void;
  /** The stream stopped for good. */
  end?(ending: StreamEnding): void;
}

/** Follows the stream from now until the returned function is called. */
export function follow(library: ApiClient, workspace: string, following: Following): () => void {
  let current = new AbortController();
  const start = () => {
    const controller = new AbortController();
    current = controller;
    let fresh = true;
    void subscribe(
      library,
      workspace,
      {
        ops: (_, ops) => {
          // A plugin's events say nothing of bookings.
          if (ops.length === 0 || ops.some((op) => op.op !== 'plugin')) following.changed();
        },
        onPlugin: (op) => following.onPlugin?.(op),
        status: (online) => {
          following.status?.(online, online && fresh);
          if (online) fresh = false;
        },
        end: (ending) => following.end?.(ending),
        // It lost its place: the page reads again, and a new stream goes on from now; this one ends.
        resync: async () => {
          if (!controller.signal.aborted) {
            controller.abort();
            start();
            following.changed();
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

/** Calls `changed` after bookings of `workspace` changed; `on`: whether to follow it at all. */
export function useChanges(workspace: string, on: boolean, changed: () => void): void {
  const { library } = useClients();
  const soon = useSettled(changed);
  useEffect(() => {
    if (!on) return;
    let stop: (() => void) | null = null;
    const start = () => {
      stop ??= follow(library, workspace, { changed: soon });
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
