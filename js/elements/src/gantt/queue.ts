/**
 * The one way to the chart (M12 spec §5.3). Bryntum breaks without a word when its data change at the wrong moment: a
 * bar taken out of the plan while it's dragged ends all dragging, and one that changes while it waits for the host's
 * answer jumps back. So every change goes through this queue, the page's own and those of others alike:
 *
 * - Nothing is applied between pointer down and pointer up, nor while a bar waits for its answer. What comes meanwhile
 *   waits in its order and is applied together: for each task and link its last word.
 * - A task deleted while it's dragged or waits stays deleted, whatever comes for it until its answer is in.
 * - A bar's first answer counts. Without one within `patience` the queue gives up on it: the bar goes back to the dates
 *   the host gave last, and everything else goes on. A yes that comes later still counts, unless the host has given
 *   the task other dates meanwhile.
 *
 * It knows no Bryntum and no DOM.
 */
import type { GanttChanges, GanttDone, GanttLink, GanttTask } from './types';

/** What the hand did to a task, as the plan is to keep it once the host agrees. */
export type Accepted = Partial<
  Pick<GanttTask, 'start' | 'end' | 'duration' | 'name' | 'progress' | 'deadline' | 'cells'>
> & {
  /** With `afterId`: the row's new place, after that one or (null) first. */
  parentId?: string | null;
  afterId?: string | null;
};

/** All that is to change on the chart, at once. */
export interface Batch {
  /** Whole new lists; `tasks`, `links` and the deletions come on top of them. */
  allTasks?: readonly GanttTask[];
  allLinks?: readonly GanttLink[];
  tasks: Map<string, GanttTask>;
  links: Map<string, GanttLink>;
  deletedTasks: Set<string>;
  deletedLinks: Set<string>;
  /** Tasks whose answer came: each goes back to the plan, or takes what the host agreed to without saying more. */
  settled: Map<string, Accepted | null>;
  /** How the chart looks changed: its columns, its zoom, its language. */
  look: boolean;
}

/** How an answer came: in time, not at all, or after the queue had given up on it. */
export type Arrival = 'silence' | 'late' | undefined;

export interface Waiting {
  /** What the hand did. */
  dropped?: Accepted;
  /** Ends what stands on the chart until the answer, such as a bar being drawn: once, before any change. */
  end?: (ok: boolean) => void | Promise<void>;
  /** Tells the reader, at once. */
  answered?: (ok: boolean, message: string | undefined, arrival: Arrival) => void;
}

export interface QueueOptions {
  apply: (batch: Batch) => void | Promise<void>;
  /** Milliseconds a bar waits for its answer. */
  patience?: number;
  /** The groups a task is in. */
  above?: (id: string) => readonly string[];
  /** A step of a change failed or took too long: the chart may show something else than the plan. */
  failed?: () => void | Promise<void>;
}

/** Long enough for a host that asks its server again after a lost connection. */
export const PATIENCE_MS = 30_000;

/** How long Bryntum may take to end a drag, and to draw a change. In a chart taken away meanwhile it never does. */
const END_MS = 1000;
const APPLY_MS = 5000;

/** Waits for `step`, but not for longer than `ms`: then it goes on by itself. Whether it was over by then. */
export async function within(ms: number, step: unknown): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((resolve) => {
    timer = setTimeout(resolve, ms, false);
  });
  try {
    return await Promise.race([Promise.resolve(step).then(() => true), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** One step that fails, or never ends, must not keep every later change from the chart. */
async function inTime(step: () => void | Promise<void>, ms: number): Promise<boolean> {
  try {
    return await within(ms, step());
  } catch (error) {
    console.error('<os-gantt> could not show a change', error);
    return false;
  }
}

interface Hold {
  id: string | null;
  dropped: Accepted | undefined;
  /** Whether the host has said anything about the task since it was dropped. */
  heard: boolean;
  over: boolean;
  timer: ReturnType<typeof setTimeout>;
}

function both(one: Accepted | null, other: Accepted): Accepted {
  const cells = { ...one?.cells, ...other.cells };
  return { ...one, ...other, ...(Object.keys(cells).length > 0 && { cells }) };
}

function emptyBatch(): Batch {
  return {
    tasks: new Map(),
    links: new Map(),
    deletedTasks: new Set(),
    deletedLinks: new Set(),
    settled: new Map(),
    look: false,
  };
}

export class ChangeQueue {
  readonly #options: QueueOptions;
  /** The bars that wait; one whose answer came late is no longer among them, but still listens (`#listening`). */
  readonly #holds = new Set<Hold>();
  readonly #listening = new Set<Hold>();
  #batch: Batch | undefined;
  #ends: (() => void | Promise<void>)[] = [];
  #there: (() => void)[] = [];
  #calm: (() => void)[] = [];
  #pressed: { id: string | null } | undefined;
  #running = false;

  constructor(options: QueueOptions) {
    this.#options = options;
  }

  /** Whether a change would wait now. */
  get busy(): boolean {
    return this.#pressed !== undefined || this.#holds.size > 0;
  }

  /** Changes some tasks and links. Resolves once they're on the chart. */
  add(changes: GanttChanges): Promise<void> {
    const batch = this.#next();
    for (const id of changes.deletedTasks ?? []) {
      batch.tasks.delete(id);
      batch.deletedTasks.add(id);
      this.#hear(id);
    }
    for (const task of changes.tasks ?? []) {
      if (this.#stays(task.id, batch)) continue;
      batch.deletedTasks.delete(task.id);
      batch.tasks.set(task.id, task);
      this.#hear(task.id);
    }
    for (const id of changes.deletedLinks ?? []) {
      batch.links.delete(id);
      batch.deletedLinks.add(id);
    }
    for (const link of changes.links ?? []) {
      batch.deletedLinks.delete(link.id);
      batch.links.set(link.id, link);
    }
    return this.#soon();
  }

  /** Sets all tasks anew, all links, or both. Resolves once they're on the chart. */
  replace(lists: { tasks?: readonly GanttTask[]; links?: readonly GanttLink[] }): Promise<void> {
    const batch = this.#next();
    if (lists.tasks) {
      batch.allTasks = lists.tasks;
      batch.tasks.clear();
      batch.deletedTasks.clear();
      for (const hold of this.#listening) hold.heard = true;
      for (const id of batch.settled.keys()) batch.settled.set(id, null);
    }
    if (lists.links) {
      batch.allLinks = lists.links;
      batch.links.clear();
      batch.deletedLinks.clear();
    }
    return this.#soon();
  }

  /**
   * Resolves once the pointer is up and nothing is being drawn. For what changes nothing, as a scroll: bars that wait
   * for their answer hold back only changes.
   */
  calm(): Promise<void> {
    const calm = new Promise<void>((resolve) => this.#calm.push(resolve));
    this.#tellCalm();
    return calm;
  }

  /** The chart is to look otherwise. */
  look(): Promise<void> {
    this.#next().look = true;
    return this.#soon();
  }

  /** The pointer went down, on the bar or row of `id`, if on one. */
  press(id: string | null = null): void {
    this.#pressed = { id };
  }

  /** The pointer is up again, or gone. */
  release(): void {
    if (!this.#pressed) return;
    this.#pressed = undefined;
    void this.#flush();
    this.#tellCalm();
  }

  /** The bar of `id` waits for the host; `id` null: one that is no task yet. Returns what gives it the answer. */
  wait(id: string | null, waiting: Waiting): GanttDone {
    const hold: Hold = {
      id,
      dropped: waiting.dropped,
      heard: false,
      over: false,
      timer: setTimeout(() => {
        waiting.answered?.(false, undefined, 'silence');
        this.#settle(hold, waiting, false);
      }, this.#options.patience ?? PATIENCE_MS),
    };
    this.#holds.add(hold);
    this.#listening.add(hold);
    return (ok, message) => {
      if (hold.over) return;
      hold.over = true;
      const late = !this.#holds.has(hold);
      waiting.answered?.(ok, message, late ? 'late' : undefined);
      if (ok) this.#overtake(hold);
      if (!late) this.#settle(hold, waiting, ok);
      else if (ok && !hold.heard && id !== null && waiting.dropped) {
        const { settled } = this.#next();
        settled.set(id, both(settled.get(id) ?? null, waiting.dropped));
        void this.#soon();
      }
      this.#listening.delete(hold);
    };
  }

  /** Whether the task of `id` waits for its answer. */
  waits(id: string): boolean {
    return [...this.#holds].some((hold) => hold.id === id);
  }

  #tellCalm(): void {
    const drawsSoon = this.#batch !== undefined && this.#holds.size === 0;
    if (this.#pressed || this.#running || drawsSoon) return;
    for (const resolve of this.#calm.splice(0)) resolve();
  }

  #settle(hold: Hold, waiting: Waiting, ok: boolean): void {
    clearTimeout(hold.timer);
    const batch = this.#next();
    // A move may have taken the task out of a deleted group: then the plan says whether it's still there.
    const moves = ok && waiting.dropped?.parentId !== undefined;
    if (hold.id !== null && !batch.deletedTasks.has(hold.id) && (moves || !this.#deleted(hold.id, batch))) {
      // A task can wait for several answers: two cells were typed into, one after the other.
      const before = batch.settled.get(hold.id) ?? null;
      batch.settled.set(hold.id, hold.heard ? null : ok && waiting.dropped ? both(before, waiting.dropped) : before);
    }
    const { end } = waiting;
    if (end) this.#ends.push(() => end(ok));
    this.#holds.delete(hold);
    void this.#soon();
  }

  #next(): Batch {
    this.#batch ??= emptyBatch();
    return this.#batch;
  }

  /** The host has said something newer about the task: it counts over what waits to be drawn, too. */
  #hear(id: string): void {
    for (const hold of this.#listening) if (hold.id === id) hold.heard = true;
    if (this.#batch?.settled.has(id)) this.#batch.settled.set(id, null);
  }

  /**
   * After a yes, one that comes still later for an earlier drop of the same values says nothing any more. Only those
   * the queue gave up on: the others are still drawn in their order.
   */
  #overtake(hold: Hold): void {
    const values = Object.keys(hold.dropped ?? {});
    for (const older of this.#listening) {
      if (older === hold) return;
      if (older.id !== hold.id || this.#holds.has(older)) continue;
      if (values.some((value) => value in (older.dropped ?? {}))) older.heard = true;
    }
  }

  #deleted(id: string, batch: Batch): boolean {
    return (
      batch.deletedTasks.has(id) || (this.#options.above?.(id) ?? []).some((group) => batch.deletedTasks.has(group))
    );
  }

  /** Whether a task stays deleted: its bar is in the reader's hand, or waits. */
  #stays(id: string, batch: Batch): boolean {
    return (this.#pressed?.id === id || this.waits(id)) && this.#deleted(id, batch);
  }

  /** After what comes in the same breath, such as tasks and then links. */
  #soon(): Promise<void> {
    const there = new Promise<void>((resolve) => this.#there.push(resolve));
    queueMicrotask(() => void this.#flush());
    return there;
  }

  async #flush(): Promise<void> {
    if (this.#running) return;
    this.#running = true;
    try {
      while (this.#batch && !this.busy) {
        const batch = this.#batch;
        const ends = this.#ends;
        const there = this.#there;
        this.#batch = undefined;
        this.#ends = [];
        this.#there = [];
        let shown = true;
        for (const end of ends) shown = (await inTime(end, END_MS)) && shown;
        shown = (await inTime(() => this.#options.apply(batch), APPLY_MS)) && shown;
        if (!shown) await inTime(() => this.#options.failed?.(), APPLY_MS);
        for (const resolve of there) resolve();
      }
    } finally {
      this.#running = false;
      this.#tellCalm();
    }
  }
}
