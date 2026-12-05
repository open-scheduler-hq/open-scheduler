/** Helpers for a view's live updates (M3 spec §6.6), shared by the views (M5 spec §2.2). */
import { localProblem } from '../api/problem';
import type { Problem } from '../api/types';
import type { StreamEnding } from '../live/subscribe';

/**
 * Runs `run` at most once per `interval` milliseconds: a call soon after a run waits for the interval's end, and the
 * calls that come meanwhile share that one run.
 */
export class Throttle {
  readonly #run: () => void;
  readonly #interval: number;
  #last = Number.NEGATIVE_INFINITY;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(run: () => void, interval: number) {
    this.#run = run;
    this.#interval = interval;
  }

  call(): void {
    if (this.#timer !== undefined) return;
    const wait = this.#last + this.#interval - Date.now();
    if (wait <= 0) {
      this.#fire();
      return;
    }
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.#fire();
    }, wait);
  }

  /** Forgets a run that waits. */
  cancel(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  #fire(): void {
    this.#last = Date.now();
    this.#run();
  }
}

/** The problem a stream that stopped for good stands for, as the server says it for other requests. */
export function endingProblem(ending: StreamEnding): Problem {
  if (ending === 'forbidden') return localProblem('forbidden', 403);
  if (ending === 'gone') return localProblem('not_found', 404);
  return localProblem('unknown', 0);
}
