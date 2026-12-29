/**
 * The views' one edit path (M5 spec §2.2): loads that wait for the user, edits that wait for the server, holds on the
 * bookings the user is busy with, and the workspace's stream. Moved out of `<os-timeline>` so the timeline, the
 * calendar and the list act alike. It is headless: it reaches its view only through `SessionHost`.
 */
import { localProblem } from '../api/problem';
import type { BookingWrite, Problem, Warning } from '../api/types';
import { subscribe as subscribeToStream } from '../live/subscribe';
import type {
  EditResult,
  Failure,
  HandoverAction,
  LiveChange,
  RemoveResult,
  StatusAction,
  TimelineController,
} from '../timeline/controller';
import type { BookingRows } from '../timeline/mapping';
import { endingProblem, Throttle } from './live';

/**
 * A booking the view shows but its controller doesn't hold: the page moved the view to another workspace (or server,
 * user or zone) and the new load hasn't replaced the entries yet, or failed. Its controller knows neither the booking's
 * version nor its zone, so nothing is sent; the view says so and loads again (a 404 reloads).
 */
const NOT_HELD: Failure = { ok: false, problem: localProblem('not_found', 404), reload: true };

/** `range`: the view's window moved, so it loads if the window left what it holds; `reload`: it loads again. */
export type LoadKind = 'range' | 'reload';

/** What `os-booking-saved` tells the page. */
export interface SavedDetail {
  booking: BookingWrite;
  warnings: Warning[];
  created: boolean;
}

/** The view a session works for. Each method is one thing the session tells or asks it. */
export interface SessionHost {
  /** The view's controller; a session's work for one the view replaced stops. */
  readonly controller: TimelineController | undefined;
  /** Reads the view's window (`range`: only if it left what's loaded). False: superseded, failed or nothing to load. */
  load(kind: LoadKind): Promise<boolean>;
  /** The server's version of a booking takes the view's. */
  put(rows: BookingRows): Promise<void>;
  /** The booking leaves the view. */
  remove(id: string): void;
  /** The stream is down and tries again (true), or works (false). */
  offline(on: boolean): void;
  /**
   * The server refused, or the request failed: the message, `os-booking-rejected`, and a reload when it says. `type`:
   * the id of the booking's type, where the view holds the booking.
   */
  refused(result: Failure, type?: string): void;
  /** `os-booking-saved`. */
  saved(detail: SavedDetail): void;
  /** `os-booking-deleted`. */
  deleted(id: string): void;
  /** The server accepted a booking of `type`, with warnings to show. */
  warned(warnings: readonly Warning[], type?: string): void;
  /** The stream stopped for good: `os-error`. */
  failed(problem: Problem): void;
  /** An edit was answered or a hold ended: a filter that waited may apply. */
  settled(): void;
  /**
   * The stream brought changes, or lost its place and the view read again: `os-live-change`, for a page that shows more
   * of the workspace than the view does.
   */
  streamed?(): void;
}

/** How the session follows the stream: core's `subscribe`, or a test's. */
type Subscribe = typeof subscribeToStream;

export interface ViewSessionOptions {
  /** Live reloads (a change to the host's rules) run at most once per this many milliseconds. Default 1000. */
  reloadEveryMs?: number;
  /** For tests. */
  subscribe?: Subscribe;
}

const RELOAD_EVERY_MS = 1000;

/**
 * Asks the user before an edit of a booking; no: nothing is sent. `changed` aborts once somebody else changed the
 * booking: what the question says is out of date then, so it goes, and the user is told why.
 */
export type AskFirst = (changed: AbortSignal) => Promise<boolean>;

export class ViewSession {
  readonly #host: SessionHost;
  readonly #subscribe: Subscribe;
  readonly #reloadSoon: Throttle;
  #pendingEdits = 0;
  #holding = 0;
  #deferredLoad: LoadKind | undefined;
  readonly #idleWaiters: Array<() => void> = [];
  /** The questions that are open, each about a held booking. */
  readonly #questions = new Set<{ id: string; changed: AbortController }>();
  #live: { controller: TimelineController; stop: AbortController } | undefined;

  constructor(host: SessionHost, options: ViewSessionOptions = {}) {
    this.#host = host;
    this.#subscribe = options.subscribe ?? subscribeToStream;
    this.#reloadSoon = new Throttle(() => void this.requestLoad('reload'), options.reloadEveryMs ?? RELOAD_EVERY_MS);
  }

  /** Whether an edit is open, or the user is busy with a booking: loads wait. */
  get busy(): boolean {
    return this.#pendingEdits > 0 || this.#holding > 0;
  }

  /** Whether an edit waits for the server's answer. */
  get editing(): boolean {
    return this.#pendingEdits > 0;
  }

  /** Answers once nothing keeps loads waiting (at once when nothing does). */
  whenIdle(): Promise<void> {
    if (!this.busy) return Promise.resolve();
    return new Promise<void>((resolve) => this.#idleWaiters.push(resolve));
  }

  /** Keeps a booking as the view shows it until the returned function is called (once is enough; more do nothing). */
  hold(id: string): () => void {
    const controller = this.#host.controller;
    if (!controller) return () => undefined;
    controller.hold(id);
    this.#holding++;
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      this.#holding--;
      this.#applyChange(controller, controller.release(id));
      this.#host.settled();
      this.#loadIfIdle();
    };
  }

  /** Holds each of `ids`; returns the release of them all. */
  holdAll(ids: readonly string[]): () => void {
    const releases = ids.map((id) => this.hold(id));
    return () => {
      for (const release of releases) release();
    };
  }

  /** Keeps loads waiting until the returned function is called (once is enough; more do nothing). */
  busyUntil(): () => void {
    this.#holding++;
    let busy = true;
    return () => {
      if (!busy) return;
      busy = false;
      this.#holding--;
      this.#loadIfIdle();
    };
  }

  /**
   * `range` loads only when the view's window left what it holds (the host decides); `reload` always. Waits for open
   * edits and for the bookings the user is busy with; a reload that waits wins over a range.
   */
  async requestLoad(kind: LoadKind): Promise<void> {
    if (this.busy) {
      this.#deferredLoad = kind === 'reload' || this.#deferredLoad === 'reload' ? 'reload' : 'range';
      return;
    }
    await this.#host.load(kind);
  }

  /**
   * Sends a drag, a resize or another edit, then lets the view keep or revert it (`finalize`), then brings the view in
   * line with the answer. `held`: the booking whose live changes wait for the answer. `ask`: the user is asked first;
   * after a no nothing is sent, and the view reverts it.
   */
  async edit(
    send: (controller: TimelineController) => Promise<EditResult>,
    finalize: (ok: boolean) => void,
    options: { held?: string; ask?: AskFirst } = {},
  ): Promise<void> {
    const controller = this.#host.controller;
    if (!controller) {
      finalize(false);
      return;
    }
    if (options.held !== undefined && !controller.known(options.held)) {
      finalize(false);
      this.#host.refused(NOT_HELD);
      return;
    }
    this.#pendingEdits++;
    const type = options.held === undefined ? undefined : controller.known(options.held)?.booking_type_id;
    const release = options.held === undefined ? undefined : this.hold(options.held);
    try {
      const go = await this.#asked(controller, options.held, options.ask);
      if (go !== true) {
        finalize(false);
        if (go) this.#host.refused(go, type);
        return;
      }
      const result = await send(controller);
      if (!result.ok) {
        finalize(false);
        this.#host.refused(result, type);
        return;
      }
      const { warnings: _warnings, ...booking } = result.booking;
      // Lets the view keep its edit, then shows the server's version of the booking.
      finalize(true);
      await this.#host.put(controller.rowsFor(booking));
      this.#host.warned(result.warnings, booking.booking_type_id);
      this.#host.saved({ booking: result.booking, warnings: result.warnings, created: false });
    } catch (error) {
      finalize(false);
      this.#unknownFailure(error);
    } finally {
      release?.();
      this.#editDone();
    }
  }

  /**
   * The answer to `ask` about the held booking `id`, or why there is none to give: somebody else changed the booking
   * while the user dragged it, or while the question was open. A yes to what is no longer so would be refused by the
   * server too, and a question that stays open reads as if nothing had happened.
   */
  async #asked(controller: TimelineController, id: string | undefined, ask?: AskFirst): Promise<boolean | Failure> {
    if (!ask) return true;
    const outdated = () => (id === undefined ? undefined : controller.outdated(id));
    const before = outdated();
    if (before) return before;
    const question = { id: id ?? '', changed: new AbortController() };
    this.#questions.add(question);
    try {
      const yes = await ask(question.changed.signal);
      return outdated() ?? yes;
    } finally {
      this.#questions.delete(question);
    }
  }

  /**
   * Approve, decline or cancel (M2 spec §5.2): `ask` asks for an optional comment (null: the user changed their mind),
   * then it's sent. A booking that still shows takes the server's version (approved: no longer hatched); a declined or
   * cancelled one leaves the view. Either way `saved` tells the page the new status. The user decides on the booking as
   * it shows: its live changes wait for the dialog and the answer. A handover (`check_out`, `return`; M8 spec §5.1)
   * goes the same way; `release` counts only on a return.
   */
  async changeStatus(
    action: StatusAction | HandoverAction,
    id: string,
    ask: () => Promise<{ comment?: string; release?: boolean } | null>,
  ): Promise<void> {
    const release = this.hold(id);
    try {
      const answer = await ask();
      const controller = this.#host.controller;
      if (!answer || !controller) return;
      const type = controller.known(id)?.booking_type_id;
      if (type === undefined) {
        this.#host.refused(NOT_HELD);
        return;
      }
      this.#pendingEdits++;
      try {
        const { comment, release } = answer;
        const result =
          action === 'check_out'
            ? await controller.checkOut(id, { ...(comment === undefined ? {} : { comment }) })
            : action === 'return'
              ? await controller.returnBooking(id, {
                  ...(comment === undefined ? {} : { comment }),
                  ...(release ? { release } : {}),
                })
              : await controller[action](id, comment);
        if (!result.ok) {
          this.#host.refused(result, type);
          return;
        }
        if (result.shown) await this.#host.put(controller.rowsFor(result.booking));
        else this.#host.remove(id);
        this.#host.saved({ booking: result.booking as BookingWrite, warnings: [], created: false });
      } catch (error) {
        this.#unknownFailure(error);
      } finally {
        this.#editDone();
      }
    } finally {
      release();
    }
  }

  /**
   * Deletes a booking. `finalize`: the view's own removal (Bryntum's), kept or reverted by the answer; without it the
   * session removes the row once the server agrees. `ask`: the user is asked first; after a no nothing is sent. The
   * booking's live changes wait for both answers.
   */
  async remove(id: string, finalize?: (ok: boolean) => void, ask?: AskFirst): Promise<void> {
    const controller = this.#host.controller;
    if (!controller) {
      finalize?.(false);
      return;
    }
    const type = controller.known(id)?.booking_type_id;
    if (type === undefined) {
      finalize?.(false);
      this.#host.refused(NOT_HELD);
      return;
    }
    this.#pendingEdits++;
    const release = this.hold(id);
    try {
      const go = await this.#asked(controller, id, ask);
      if (go !== true) {
        finalize?.(false);
        if (go) this.#host.refused(go, type);
        return;
      }
      const result: RemoveResult = await controller.remove(id);
      finalize?.(result.ok);
      if (!result.ok) {
        this.#host.refused(result, type);
        return;
      }
      if (!finalize) this.#host.remove(id);
      this.#host.deleted(id);
    } catch (error) {
      finalize?.(false);
      this.#unknownFailure(error);
    } finally {
      release();
      this.#editDone();
    }
  }

  /**
   * Follows the workspace's stream once a load said where from, while `enabled` (the view is on a page and its `live`
   * is on) and `visible` (its tab shows: browsers allow six connections per host over HTTP/1.1, so a hidden tab lets
   * its stream go). Following the same controller's stream already does nothing.
   */
  startLive(enabled: boolean, visible: boolean): void {
    const controller = this.#host.controller;
    const after = controller?.lastSeq;
    if (!controller || after === undefined || !enabled || !visible) return;
    if (this.#live?.controller === controller) return;
    this.stopLive();
    const live = { controller, stop: new AbortController() };
    this.#live = live;
    const current = () => this.#live === live;
    this.#subscribe(
      controller.client,
      controller.workspaceId,
      {
        ops: (seq, ops) => {
          if (!current()) return;
          this.#applyChange(controller, controller.apply(seq, ops));
          for (const { id, changed } of this.#questions) if (controller.outdated(id)) changed.abort();
          this.#host.streamed?.();
        },
        status: (online) => {
          if (current()) this.#host.offline(!online);
        },
        resync: () => this.#resync(controller),
        end: (ending, problem) => {
          if (!current()) return;
          this.#live = undefined; // a later load tries again
          this.#host.offline(false);
          this.#host.failed(problem ?? endingProblem(ending));
        },
      },
      { after, signal: live.stop.signal },
    ).catch((error: unknown) => console.error(error));
  }

  stopLive(): void {
    this.#live?.stop.abort();
    this.#live = undefined;
    this.#host.offline(false);
  }

  /**
   * The view left the page: the stream stops, a waiting live reload and a deferred load are dropped, and what waited
   * for the view to be idle goes on (a waiting resync gives up: its load finds no view).
   */
  reset(): void {
    this.stopLive();
    this.#reloadSoon.cancel();
    this.#deferredLoad = undefined;
    for (const wake of this.#idleWaiters.splice(0)) wake();
  }

  /** An edit that threw: as a refusal that reloads, since what the server holds is unknown. */
  #unknownFailure(error: unknown): void {
    this.#host.refused({ ok: false, problem: localProblem('unknown', 0), reload: true });
    console.error(error);
  }

  #editDone(): void {
    this.#pendingEdits--;
    this.#host.settled();
    this.#loadIfIdle();
  }

  /** Once nothing keeps loads waiting: what waited for that, and the load that did. */
  #loadIfIdle(): void {
    if (this.busy) return;
    for (const wake of this.#idleWaiters.splice(0)) wake();
    if (!this.#deferredLoad) return;
    const kind = this.#deferredLoad;
    this.#deferredLoad = undefined;
    void this.requestLoad(kind);
  }

  /**
   * The stream restarted (M3 spec §6.5): once the user is done with the bookings they hold and edits are answered,
   * loads the view again, which also brings changes to the host's own rules, and the stream goes on after it.
   */
  async #resync(controller: TimelineController): Promise<number> {
    await this.whenIdle();
    if (controller !== this.#host.controller) throw new Error('the view changed');
    if (!(await this.#host.load('reload'))) throw new Error('the view did not load');
    const seq = controller.lastSeq;
    if (seq === undefined) throw new Error('the view did not load');
    this.#host.streamed?.();
    return seq;
  }

  /** Brings the view in line with a live change from `controller`, if it's still the view's. */
  #applyChange(controller: TimelineController, change: LiveChange): void {
    if (controller !== this.#host.controller) return;
    for (const id of change.remove) this.#host.remove(id);
    for (const rows of change.put) void this.#host.put(rows).catch((error: unknown) => console.error(error));
    if (change.reload.length > 0) this.#reloadSoon.call();
  }
}
