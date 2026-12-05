/**
 * The form's checks as the user edits (M5 spec §4.5): one dry run `delay` ms after the last change. A newer check
 * aborts an older one, and an answer that comes after a newer check started, or after a cancel, is dropped, so the
 * form only ever shows the answer for what it shows.
 */
export interface DryRunScheduler {
  /** Starts a check `delay` ms from now, dropping the one that waits or runs. */
  schedule(): void;
  /** Drops the check that waits or runs: its request is aborted and its answer never arrives. */
  cancel(): void;
}

export function scheduleDryRun<T>(
  run: (signal: AbortSignal) => Promise<T>,
  answer: (result: T) => void,
  delay = 400,
): DryRunScheduler {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: AbortController | undefined;
  let current = 0;

  function cancel(): void {
    current += 1;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    running?.abort();
    running = undefined;
  }

  function schedule(): void {
    cancel();
    const mine = current;
    timer = setTimeout(() => {
      timer = undefined;
      const abort = new AbortController();
      running = abort;
      run(abort.signal).then(
        (result) => {
          if (mine !== current) return;
          running = undefined;
          answer(result);
        },
        () => {
          // A check that fails to run shows nothing; Save still tells the user what the server says.
          if (mine === current) running = undefined;
        },
      );
    }, delay);
  }

  return { schedule, cancel };
}
