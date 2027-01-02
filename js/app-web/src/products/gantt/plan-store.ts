/**
 * The one place that knows a plan in the browser (M12 spec §4.3, §4.7): its tasks and links as the server has them, and
 * what the reader changed and isn't saved yet. The pages draw `state` and call `send`, `undo` and `redo`; the live
 * stream calls `heard` (use-plan.ts).
 *
 * - **One request at a time.** Changes wait in line, in their order, and a read never runs beside one. So an answer
 *   always fits the plan it is put into: the next revision goes straight in, and a later one means that somebody else
 *   changed the plan, whose changes are then read too (`since`), before anything else is sent.
 * - **A change has one id for good.** An answer that never came (no connection, a server starting again) leaves open
 *   whether it was saved, so the same change goes out again, with the same id and the same content: the server saves it
 *   once. It goes on until there is an answer, and what was made meanwhile waits behind it.
 * - **Versions.** An operation carries the version of its task that the person saw. Their own changes raise it, and
 *   those are allowed for: two quick edits of one task both count. Somebody else's aren't: that is a refusal, with the
 *   task as it is now.
 * - **Left** (`close`): nothing is drawn any more, but what was changed is still sent, and only in the name of the one
 *   who changed it: it waits while nobody is signed in, and is dropped once somebody else is.
 */
import { type Problem, retryDelay } from '@open-scheduler/core';
import { problemOf } from '../../api/problems';
import {
  type Change,
  type ChangeNote,
  newId,
  type OpenPlan,
  type Operation,
  type Period,
  type Plan,
  type PlanApi,
  type SettingsPatch,
  type TakenBack,
  type Task,
  type TaskLink,
  type Undone,
  type WholePlan,
} from './data';

/** Milliseconds after which a request without an answer counts as lost. */
const PATIENCE = 30_000;

export interface PlanState {
  /**
   * `failed`: it couldn't be read, `problem` says why. `missing`: there is no such plan for the reader. `gone`: there
   * was one until now, and there isn't any more: deleted, or closed to them. Only a `ready` plan has anything in it.
   */
  readonly phase: 'loading' | 'failed' | 'missing' | 'gone' | 'ready';
  readonly problem: Problem | null;
  readonly plan: OpenPlan | null;
  /** In the order of the table: each group before what is in it. */
  readonly tasks: readonly Task[];
  readonly links: readonly TaskLink[];
  readonly byId: ReadonlyMap<string, Task>;
  /** The marked periods, by their start. */
  readonly periods: readonly Period[];
  readonly revision: number;
  /** Whether the reader has something to take back, or to make again. */
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  /**
   * Whether the plan's last change is the one that was sent from here last: then an undo takes back just that. False
   * too where nobody can tell. Whose a later change is, nothing says: it may be the reader's, made in another tab.
   */
  readonly ownLast: boolean;
  /** Whether something they changed isn't saved yet. */
  readonly saving: boolean;
  /** Whether the last request got no answer: it is tried again by itself. */
  readonly offline: boolean;
}

/** What is wrong with one operation of a change; `operation` is null where it's the plan as a whole. */
export interface Fault {
  readonly operation: number | null;
  readonly field: string | null;
  readonly code: string;
  readonly params: Readonly<Record<string, unknown>>;
}

/** Somebody else changed these tasks since the person saw them. */
export interface Conflict {
  /** As they are now; the plan shows them like this already. */
  readonly tasks: readonly Task[];
  /** The first one's name, and how many. */
  readonly name: string;
  readonly count: number;
  /** They would have been deleted with the group `group`, or null: they are the ones that were to be changed. */
  readonly group: string | null;
}

export interface Saved {
  readonly ok: true;
  /** What the server changed with it, as it is now; only the operations' own tasks where nothing else moved. */
  readonly tasks: readonly Task[];
  /** What to tell the person: a task that couldn't go where it was dropped. */
  readonly notes: readonly ChangeNote[];
  /** What an undo or a redo took back. */
  readonly undone: Undone | null;
}

export interface NotSaved {
  readonly ok: false;
  /** To be said with the translator's `formatProblem`; null when there is nobody to tell: the session has ended. */
  readonly problem: Problem | null;
  readonly faults: readonly Fault[];
  readonly conflict: Conflict | null;
  /** The change that an undo or a redo couldn't take back: `undo(stuck)` leaves it out. */
  readonly stuck: string | null;
}

export type Result = Saved | NotSaved;

/** What the stream tells of the plan: the event's `data`. */
export type Heard = Readonly<Record<string, unknown>>;

export interface PlanStore {
  /** The same object until something changes. */
  readonly state: PlanState;
  subscribe(listener: () => void): () => void;
  /**
   * Resolves once the change is saved and in `state`, or refused. `seen`: the revision the reader decided on, if the
   * plan may have gone on since.
   */
  send(operations: readonly Operation[], seen?: number): Promise<Result>;
  /** The plan's own settings: a change in the same line, which one undo takes back. */
  settings(body: SettingsPatch): Promise<Result>;
  /** `skip`: the change that a refusal named (`stuck`), left out from now on for the one before it. */
  undo(skip?: string): Promise<Result>;
  redo(skip?: string): Promise<Result>;
  /** What PATCH answered, so the page shows it at once. */
  put(plan: Plan): void;
  /** Reads the whole plan: at first, after "Try again", and with each new stream, which tells only what comes then. */
  load(): void;
  /** Asks what changed, where no stream tells it. */
  check(): void;
  heard(data: Heard): void;
  /** Tries at once what waits for the connection. */
  retry(): void;
  /** The page is left: nothing more is read, and what waits is still sent. Resolves once nothing does. */
  close(): Promise<void>;
}

interface Job {
  readonly id: string;
  readonly kind: 'change' | 'settings' | 'undo' | 'redo';
  readonly operations: readonly Operation[];
  /** What `settings` sends. */
  readonly settings: SettingsPatch;
  readonly skip: string | undefined;
  /** The plan's revision that the person had before them. */
  readonly seen: number;
  done(result: Result): void;
}

const NOTHING: PlanState = {
  phase: 'loading',
  problem: null,
  plan: null,
  tasks: [],
  links: [],
  byId: new Map(),
  periods: [],
  revision: 0,
  canUndo: false,
  canRedo: false,
  ownLast: false,
  saving: false,
  offline: false,
};

/** No answer, or one that says nothing of the request itself: whether it was carried out is open, or it is to wait. */
const unanswered = ({ status }: Problem) => status === 0 || [408, 429, 502, 503, 504].includes(status);

/** The reader has no such plan: it isn't there, not theirs, or the whole product isn't. */
const noPlan = ({ status, code }: Problem) => status === 403 || status === 404 || code === 'products.gantt_missing';

/** What the server no longer knows, or never did: then the plan is read whole. */
const unknownRevision = ({ status }: Problem) => status === 410 || status === 422;

/** `tasks` as the table shows them: by place among their siblings, each group before what is in it. */
export function inOrder(tasks: Iterable<Task>): Task[] {
  const below = new Map<string | null, Task[]>();
  const known = new Map([...tasks].map((task) => [task.id, task]));
  for (const task of known.values()) {
    const parent = task.parent_id !== null && known.has(task.parent_id) ? task.parent_id : null;
    const siblings = below.get(parent);
    if (siblings) siblings.push(task);
    else below.set(parent, [task]);
  }
  for (const siblings of below.values()) siblings.sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : 1));
  const ordered: Task[] = [];
  const open = [...(below.get(null) ?? [])].reverse();
  for (let task = open.pop(); task; task = open.pop()) {
    ordered.push(task);
    open.push(...[...(below.get(task.id) ?? [])].reverse());
  }
  return ordered;
}

/** As the server refuses what this tab sends after somebody else signed in in another one. */
const SOMEBODY_ELSE: Problem = {
  status: 403,
  title: 'Forbidden',
  code: 'csrf.failed',
  detail: 'This tab shows somebody else’s session by now.',
  params: {},
};

const byStart = (periods: Iterable<Period>): Period[] =>
  [...periods].sort((a, b) => Date.parse(a.start) - Date.parse(b.start) || a.name.localeCompare(b.name));

/** A refusal in the page's terms. */
function refusalOf(problem: Problem | null): NotSaved {
  const params = problem?.params ?? {};
  const conflict =
    problem?.code === 'products.gantt_task_changed'
      ? {
          tasks: (params.tasks ?? []) as Task[],
          name: String(params.name ?? ''),
          count: Number(params.count ?? 1),
          group: params.inside === 'yes' ? String(params.group ?? '') : null,
        }
      : null;
  const faults = (problem?.errors ?? []).map(({ path, code, params }): Fault => {
    const at = path.indexOf('operations');
    const number = at < 0 ? Number.NaN : Number(path[at + 1]);
    const field = at < 0 ? undefined : path[at + 2];
    return {
      operation: Number.isInteger(number) ? number : null,
      field: field === undefined ? null : String(field),
      code,
      params: params ?? {},
    };
  });
  // In the refusal itself, or with what the plan would have had wrong.
  const stuck = params.change ?? faults.find((fault) => fault.params.change !== undefined)?.params.change;
  return { ok: false, problem, faults, conflict, stuck: typeof stuck === 'string' ? stuck : null };
}

/** `same`: whether the one whose changes these are is signed in; null while nobody is. */
export function createPlanStore(api: PlanApi, same: () => boolean | null = () => true): PlanStore {
  /** The plan as it is known, and as the page sees it: the same until the page is left. */
  let now = NOTHING;
  let shown = NOTHING;
  const listeners = new Set<() => void>();
  const queue: Job[] = [];
  let running = false;
  let closed = false;
  /** Told once the page was left and nothing waits any more. */
  let left: () => void = () => undefined;
  /** The session ended: the connection leads to the sign-in page, and no request is made any more. */
  let ended = false;
  /** Why nothing is sent once it ended: null where the sign-in page says it. */
  const over = () => refusalOf(same() === false ? SOMEBODY_ELSE : null);

  // What is to be read: the whole plan, or what changed since ours.
  let whole = false;
  let changes = false;
  /** The latest revision that was told of. */
  let wanted = 0;
  /**
   * The latest revision an event told of. The first event with a revision is the change itself; another with the same
   * one says that the plan's name, people or access changed. Null before the first whole read, which sets it: what
   * happened before that is in it. `anew`: the next whole read does so again, as a new stream tells nothing of before.
   */
  let told: number | null = null;
  let anew = true;
  const reading = new AbortController();
  /** Whether a whole read is on its way. */
  let coming = false;

  /** The revision that the last change sent from here made, null where that isn't known or it was an undo. */
  let own: number | null = null;

  /** By task: the version a change of the reader's own found, and the one it made of it. */
  const raised = new Map<string, Map<number, number>>();

  /** Ends the wait for the next try. */
  let wake: () => void = () => undefined;
  let failures = 0;
  let later: ReturnType<typeof setTimeout> | undefined;

  const update = (next: Partial<PlanState>) => {
    const revision = next.revision ?? now.revision;
    now = { ...now, ...next, ownLast: own !== null && own === revision };
    if (closed) return;
    shown = now;
    for (const listener of [...listeners]) listener();
  };

  const behind = () => whole || changes || wanted > now.revision;

  /** The request's answer, or what is thrown for none within `PATIENCE`. */
  async function within<T>(run: (signal: AbortSignal) => Promise<T>, left?: AbortSignal): Promise<T> {
    const controller = new AbortController();
    const leave = () => controller.abort(new Error('left'));
    const timer = setTimeout(() => controller.abort(new Error('no answer')), PATIENCE);
    left?.addEventListener('abort', leave, { once: true });
    try {
      return await Promise.race([
        run(controller.signal),
        new Promise<never>((_, reject) => {
          controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true });
        }),
      ]);
    } finally {
      clearTimeout(timer);
      left?.removeEventListener('abort', leave);
    }
  }

  function putWhole(plan: WholePlan): void {
    const { tasks, links, periods, can_undo, can_redo, ...head } = plan;
    update({
      phase: 'ready',
      problem: null,
      plan: head,
      tasks,
      links,
      byId: new Map(tasks.map((task) => [task.id, task])),
      periods: byStart(periods),
      revision: head.revision,
      canUndo: can_undo,
      canRedo: can_redo,
    });
    if (anew) told = Math.max(told ?? 0, head.revision);
    anew = false;
  }

  /** Only what fits: an answer to `since` our revision, or the change that made the next one. */
  function putChange(change: Change): void {
    if (!now.plan) return;
    const byId = new Map(now.byId);
    for (const task of change.tasks) byId.set(task.id, task);
    for (const id of change.deleted_tasks) byId.delete(id);
    const links = new Map(now.links.map((link) => [link.id, link]));
    for (const link of change.links) links.set(link.id, link);
    for (const id of change.deleted_links) links.delete(id);
    const periods = new Map(now.periods.map((period) => [period.id, period]));
    for (const period of change.periods) periods.set(period.id, period);
    for (const id of change.deleted_periods) periods.delete(id);
    const moved = change.tasks.length > 0 || change.deleted_tasks.length > 0;
    update({
      plan: {
        ...now.plan,
        ...change.plan,
        ...(change.settings && { settings: change.settings }),
        revision: change.revision,
      },
      tasks: moved ? inOrder(byId.values()) : now.tasks,
      links: change.links.length > 0 || change.deleted_links.length > 0 ? [...links.values()] : now.links,
      byId,
      periods: change.periods.length > 0 || change.deleted_periods.length > 0 ? byStart(periods.values()) : now.periods,
      revision: change.revision,
      canUndo: change.can_undo,
      canRedo: change.can_redo,
    });
  }

  /** Reads what is to be read. False: it got no answer, and is still to be read. */
  async function read(): Promise<boolean> {
    const asked = { whole: whole || !now.plan, changes, wanted };
    // What is told from here on may be newer than the answer: it asks again.
    whole = false;
    changes = false;
    coming = asked.whole;
    try {
      if (asked.whole) putWhole(await within(api.read, reading.signal));
      else putChange(await within((signal) => api.since(now.revision, signal), reading.signal));
      if (wanted === asked.wanted) wanted = Math.min(wanted, now.revision);
      failures = 0;
      if (now.offline) update({ offline: false });
      return true;
    } catch (error) {
      const { problem, handled } = problemOf(error);
      if (handled) ended = true;
      if (handled || closed) return false;
      if (noPlan(problem)) {
        if (wanted === asked.wanted) wanted = 0;
        const phase = now.plan || now.phase === 'gone' ? 'gone' : 'missing';
        update({ ...NOTHING, phase, problem, saving: now.saving });
        return true;
      }
      if (!asked.whole && unknownRevision(problem)) {
        whole = true;
        return read();
      }
      whole ||= asked.whole;
      changes ||= asked.changes;
      if (!now.plan) update({ phase: 'failed', problem });
      else update({ offline: unanswered(problem) });
      return false;
    } finally {
      coming = false;
    }
  }

  /** `operations` with the versions that the reader's own changes made of those they saw. */
  function versioned(operations: readonly Operation[]): Operation[] {
    return operations.map((operation) => {
      if (!('version' in operation)) return { ...operation };
      let { version } = operation;
      const own = raised.get(operation.id);
      for (let next = own?.get(version); next !== undefined; next = own?.get(version)) version = next;
      return { ...operation, version };
    });
  }

  /**
   * Keeps which versions the reader's own change raised. With the next revision, nobody else's change is among them.
   * Otherwise only for the tasks it named, whose versions the server compared: at the first try, that is, as a change
   * that is sent again is answered with the tasks as they are by then.
   */
  function keepRaised(answer: Change, operations: readonly Operation[], again: boolean): void {
    const keep = (id: string, from: number, to: number) => {
      if (to <= from) return;
      const own = raised.get(id) ?? new Map<number, number>();
      raised.set(id, own.set(from, to));
    };
    const after = new Map(answer.tasks.map((task) => [task.id, task.version]));
    if (answer.revision === now.revision + 1) {
      for (const [id, version] of after) keep(id, now.byId.get(id)?.version ?? version, version);
    } else if (!again) {
      for (const operation of operations) {
        if ('version' in operation) keep(operation.id, operation.version, after.get(operation.id) ?? 0);
      }
    }
  }

  const sleep = (attempt: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, retryDelay(attempt));
      wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });

  async function perform(job: Job): Promise<Result> {
    const operations = versioned(job.operations);
    const sent = (signal: AbortSignal): Promise<Change & Partial<Pick<TakenBack, 'undone'>>> => {
      if (job.kind === 'change') {
        return api.change({ id: job.id, revision: job.seen, operations, dry_run: false }, signal);
      }
      if (job.kind === 'settings') return api.settings(job.settings, signal);
      return api[job.kind]({ id: job.id, ...(job.skip !== undefined && { skip: job.skip }) }, signal);
    };
    let answer: Awaited<ReturnType<typeof sent>>;
    for (let tries = 1; ; tries += 1) {
      const signedIn = same();
      if (signedIn === false) {
        ended = true;
        return over();
      }
      if (signedIn === null) {
        await sleep(tries);
        continue;
      }
      try {
        answer = await within(sent);
        // One that is sent again is answered with the plan's revision of by then, which may be somebody else's.
        const known = job.kind === 'change' && (tries === 1 || answer.revision === now.revision + 1);
        own = known ? answer.revision : null;
        if (now.offline) update({ offline: false });
        keepRaised(answer, operations, tries > 1);
        break;
      } catch (error) {
        const { problem, handled } = problemOf(error);
        if (handled) ended = true;
        if (handled) return refusalOf(null);
        if (!unanswered(problem)) {
          if (now.offline) update({ offline: false });
          await lookAgain(problem);
          return refusalOf(problem);
        }
        update({ offline: true });
        await sleep(tries);
      }
    }
    // Settings go without an id. Those that are so already, as this or somebody else's save made them, are answered
    // without what that did to the tasks, and nothing in the answer tells: what changed is read.
    if (answer.revision === now.revision + 1 && job.kind !== 'settings') putChange(answer);
    wanted = Math.max(wanted, answer.revision);
    if (!closed && behind()) await read();
    return { ok: true, tasks: answer.tasks, notes: answer.notes, undone: answer.undone ?? null };
  }

  /** After a refusal: the plan isn't what the page shows, or the reader's part in it isn't. */
  async function lookAgain(problem: Problem): Promise<void> {
    if (closed) return;
    if (noPlan(problem) || problem.code === 'products.gantt_archived') whole = true;
    else if ([409, 412, 422].includes(problem.status)) changes = true;
    else return;
    await read();
  }

  async function run(): Promise<void> {
    if (running) return;
    running = true;
    clearTimeout(later);
    try {
      for (;;) {
        const answered = closed || ended || !behind() || (await read());
        const job = queue[0];
        if (!job) {
          if (closed || ended || !behind()) return;
          if (answered) continue;
          if (now.phase === 'failed') return;
          failures += 1;
          later = setTimeout(() => void run(), retryDelay(failures));
          return;
        }
        const result = ended ? over() : now.phase === 'ready' ? await perform(job) : refusalOf(now.problem);
        queue.shift();
        if (queue.length === 0) update({ saving: false });
        job.done(result);
      }
    } finally {
      running = false;
      if (closed) left();
    }
  }

  function enqueue(
    kind: Job['kind'],
    {
      operations = [],
      settings = {},
      skip,
      seen = now.revision,
    }: {
      operations?: readonly Operation[];
      settings?: SettingsPatch;
      skip?: string | undefined;
      seen?: number | undefined;
    },
  ): Promise<Result> {
    if (ended) return Promise.resolve(over());
    if (closed || now.phase !== 'ready') return Promise.resolve(refusalOf(now.problem));
    return new Promise((done) => {
      const kept = operations.map((operation) => ({ ...operation }));
      queue.push({ id: newId(), kind, operations: kept, settings: structuredClone(settings), skip, seen, done });
      if (!now.saving) update({ saving: true });
      void run();
    });
  }

  return {
    get state() {
      return shown;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    send: (operations, seen) => enqueue('change', { operations, seen }),
    settings: (settings) => enqueue('settings', { settings }),
    undo: (skip) => enqueue('undo', { skip }),
    redo: (skip) => enqueue('redo', { skip }),
    put(plan) {
      if (!now.plan || now.plan.id !== plan.id) return;
      // Its dates, its settings and its revision come with the changes, and may be newer or older than those here.
      const { direction, anchor, start, end, last_day, progress, totals, settings, revision } = now.plan;
      const kept = { direction, anchor, start, end, last_day, progress, totals, settings, revision };
      update({ plan: { ...plan, ...kept } });
      wanted = Math.max(wanted, plan.revision);
      // What is being read may be from before.
      if (coming) whole = true;
      void run();
    },
    load() {
      if (closed) return;
      if (now.phase !== 'ready') update({ phase: 'loading', problem: null });
      whole = true;
      anew = true;
      void run();
    },
    check() {
      if (closed || now.phase !== 'ready') return;
      changes = true;
      void run();
    },
    heard(data) {
      if (closed) return;
      const revision = typeof data.revision === 'number' ? data.revision : null;
      // Somebody who loses the plan is told so by `open` or `user`; the plan itself says whether the reader has.
      const lost = data.open === true || data.user !== undefined;
      if (lost || revision === null || (told !== null && revision <= told)) whole = true;
      else {
        told = revision;
        wanted = Math.max(wanted, revision);
      }
      void run();
    },
    retry() {
      wake();
      if (now.phase !== 'failed' && behind()) void run();
    },
    close() {
      closed = true;
      reading.abort();
      clearTimeout(later);
      listeners.clear();
      return new Promise((done) => {
        if (running) left = done;
        else done();
      });
    },
  };
}
