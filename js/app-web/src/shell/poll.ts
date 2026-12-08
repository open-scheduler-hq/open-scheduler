/**
 * Polling (part F plan, decision 10): at once, then every `every` ms while the tab is visible, and again when it gets
 * the focus or shows; one read at a time. A read that resolves to `false` (the session ended) stops it.
 */
import { useEffect, useRef } from 'react';

export interface Poll {
  stop(): void;
}

export function startPoll(read: () => Promise<unknown>, options: { every: number }): Poll {
  let stopped = false;
  let running = false;
  const tick = () => {
    if (stopped || running || document.visibilityState !== 'visible') return;
    running = true;
    read().then(
      (result) => {
        running = false;
        if (result === false) stop();
      },
      () => {
        running = false;
      },
    );
  };
  const shown = () => {
    if (document.visibilityState === 'visible') tick();
  };
  const timer = setInterval(tick, options.every);
  window.addEventListener('focus', tick);
  document.addEventListener('visibilitychange', shown);
  function stop() {
    stopped = true;
    clearInterval(timer);
    window.removeEventListener('focus', tick);
    document.removeEventListener('visibilitychange', shown);
  }
  tick();
  return { stop };
}

/** `startPoll` for a component: runs while `enabled`, restarted when `key` changes; `read` may change freely. */
export function usePoll(read: () => Promise<unknown>, options: { every: number; enabled: boolean; key: unknown }) {
  const latest = useRef(read);
  latest.current = read;
  const { every, enabled, key } = options;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` restarts the poll (another organization, …).
  useEffect(() => {
    if (!enabled) return;
    const poll = startPoll(() => latest.current(), { every });
    return () => poll.stop();
  }, [every, enabled, key]);
}
