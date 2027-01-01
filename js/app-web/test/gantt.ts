/**
 * Gantt plans' test data (M12 spec §3, §4): one plan on a server of its own, as far as the pages see of it. It counts
 * revisions and versions, knows a change that is sent again, and refuses an old version, as the real one does; of the
 * calculation it has only what a page must cope with: a change moves tasks that nobody touched.
 */
import type { Problem } from '@open-scheduler/core';
import { ApiProblem } from '../src/api/problems';
import type { ProductStateOut } from '../src/api/types';
import type {
  Change,
  HistoryEntry,
  ListedPlan,
  Member,
  Operation,
  Plan,
  PlanApi,
  TakenBack,
  Task,
  TaskLink,
  WholePlan,
} from '../src/products/gantt/data';
import { pluginOut } from './admin';
import { type Handler, json, problem, productsMessages, refused } from './fake-api';
import { apiFor, sessionOut } from './render';

export const PLAN = '0193a0a0-0000-7000-8000-0000000000a1';
/** A task's id by its number. */
export const taskId = (n: number) => `0193a0a0-0000-7000-8000-${String(n).padStart(12, '0')}`;

export function planOut(overrides: Partial<ListedPlan> = {}): ListedPlan {
  return {
    id: PLAN,
    name: 'New website',
    description: null,
    color: '#2563eb',
    unit: 'day',
    time_zone: null,
    direction: 'forward',
    anchor: '2027-03-01',
    start: '2027-03-01',
    end: '2027-03-10',
    last_day: '2027-03-09',
    progress: 40,
    access: 'open',
    archived: false,
    owner_id: 'u-alice',
    owner_name: 'Alice',
    own_role: 'manager',
    settings: {},
    revision: 1,
    version: 11,
    next_milestone: null,
    late: 0,
    ...overrides,
  };
}

export function taskOut(n: number, overrides: Partial<Task> = {}): Task {
  return {
    id: taskId(n),
    parent_id: null,
    position: n * 1024,
    name: `Task ${n}`,
    note: '',
    group: false,
    milestone: false,
    milestone_at: 'end',
    duration: 3,
    start: '2027-03-01',
    end: '2027-03-04',
    last_day: '2027-03-03',
    bound: null,
    fixed: false,
    unscheduled: false,
    parked: false,
    deadline: null,
    status: 'todo',
    progress: 0,
    color: null,
    slack: 0,
    critical: false,
    held_by: 'plan',
    held_link_id: null,
    version: 1,
    ...overrides,
  };
}

interface Kept {
  id: string;
  user: string;
  kind: 'edit' | 'undo' | 'redo';
  undoes: string | null;
  said: string;
  /** What people changed: before and after, null where there was none. */
  tasks: Map<string, [Task | null, Task | null]>;
  links: Map<string, [TaskLink | null, TaskLink | null]>;
  moved: Set<string>;
  skipped?: boolean;
}

const refuse = (status: number, code: string, extra: Partial<Problem> = {}) =>
  new ApiProblem(problem(status, code, extra));

/** What the calculation alone sets: no version tells of it. */
const CALCULATED = ['slack', 'group'] as const;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** One plan as the server keeps it. */
export class PlanServer {
  plan: Plan;
  tasks = new Map<string, Task>();
  links = new Map<string, TaskLink>();
  members: Member[] = [];
  /** Every change, the first one made revision `first + 1`. */
  log: Kept[] = [];
  /** The history goes back to here. */
  first: number;
  deleted = false;

  constructor(plan: Partial<Plan> = {}, tasks: readonly Task[] = [], links: readonly TaskLink[] = []) {
    this.plan = planOut(plan);
    for (const task of tasks) this.tasks.set(task.id, { ...task });
    for (const link of links) this.links.set(link.id, { ...link });
    this.first = this.plan.revision;
    this.#calculate();
  }

  /** `user`'s requests, answered at once. */
  api(user = 'u-alice'): PlanApi {
    return {
      read: async () => this.read(user),
      since: async (revision) => this.since(user, revision),
      change: async (body) => this.change(user, body.id, body.operations),
      undo: async ({ id, skip }) => this.takeBack(user, id, 'undo', skip),
      redo: async ({ id, skip }) => this.takeBack(user, id, 'redo', skip),
    };
  }

  read(user: string): WholePlan {
    this.#there();
    return structuredClone({
      ...this.plan,
      tasks: this.#ordered(),
      links: [...this.links.values()],
      ...this.#undoable(user),
    });
  }

  since(user: string, revision: number): Change {
    this.#there();
    if (revision > this.plan.revision) throw refuse(422, 'validation_failed');
    if (revision < this.first) throw refuse(410, 'products.gantt_changes_gone');
    return this.#asNow(user, this.log.slice(revision - this.first));
  }

  change(user: string, id: string, operations: readonly Operation[]): Change {
    this.#there();
    const said = JSON.stringify(operations);
    const known = this.log.find((kept) => kept.id === id);
    if (known) {
      if (known.said !== said) throw refuse(409, 'products.gantt_change_reused');
      return this.#asNow(user, [known]);
    }
    if (this.plan.archived) throw refuse(409, 'products.gantt_archived');
    const old = operations.flatMap((operation) => {
      if (!('version' in operation)) return [];
      const task = this.tasks.get(operation.id);
      return task && task.version !== operation.version ? [task] : [];
    });
    if (old[0]) {
      const params = { name: old[0].name, count: old.length, inside: 'no', group: null, tasks: structuredClone(old) };
      throw refuse(409, 'products.gantt_task_changed', { params });
    }
    const errors = operations.flatMap((operation, n) =>
      'version' in operation && !this.tasks.has(operation.id)
        ? [{ code: 'products.gantt_task_gone', path: ['operations', n, 'id'], params: {} }]
        : [],
    );
    if (errors.length > 0) throw refuse(422, 'validation_failed', { errors });
    return this.#keep(user, id, 'edit', null, said, () => {
      for (const operation of operations) this.#apply(operation);
    });
  }

  takeBack(user: string, id: string, kind: 'undo' | 'redo', skip?: string | null): TakenBack {
    this.#there();
    const undone = (kept: Kept) => ({
      id: kept.id,
      revision: this.first + this.log.indexOf(kept) + 1,
      kind: kept.kind,
    });
    const known = this.log.find((kept) => kept.id === id);
    if (known) {
      const taken = this.log.find((kept) => kept.id === known.undoes) as Kept;
      return { ...this.#asNow(user, [known]), undone: undone(taken) };
    }
    if (skip) {
      const left = this.#next(user, kind);
      if (left?.id !== skip) throw refuse(409, `products.gantt_nothing_to_${kind}`);
      left.skipped = true;
    }
    const target = this.#next(user, kind);
    if (!target) throw refuse(409, `products.gantt_nothing_to_${kind}`);
    const after = this.log.slice(this.log.indexOf(target) + 1);
    const inTheWay = after.some(
      (kept) => kept.user !== user && [...kept.tasks.keys()].some((t) => target.tasks.has(t)),
    );
    if (inTheWay) {
      const params = { name: 'Dig', person: 'Ben', who: 'person', change: target.id };
      throw refuse(409, 'products.gantt_undo_changed', { params });
    }
    const change = this.#keep(user, id, kind, target.id, '', () => {
      for (const [id, [before]] of target.tasks) {
        if (!before) this.tasks.delete(id);
        else this.tasks.set(id, { ...before, version: this.tasks.get(id)?.version ?? this.plan.revision + 1 });
      }
      for (const [id, [before]] of target.links) {
        if (before) this.links.set(id, before);
        else this.links.delete(id);
      }
    });
    return { ...change, undone: undone(target) };
  }

  #there(): void {
    if (this.deleted) throw refuse(404, 'products.not_a_gantt_plan');
  }

  /** What `user` would take back next: an undo their last edit or redo, a redo their last undo with no edit since. */
  #next(user: string, kind: 'undo' | 'redo'): Kept | null {
    const own = this.log.filter((kept) => kept.user === user && kept.tasks.size + kept.links.size > 0);
    const taken = new Set(own.map((kept) => kept.undoes));
    for (const kept of own.reverse()) {
      if (taken.has(kept.id) || kept.skipped) continue;
      if (kind === 'redo' && kept.kind === 'edit') return null;
      if ((kept.kind === 'undo') === (kind === 'redo')) return kept;
    }
    return null;
  }

  #undoable(user: string) {
    return { can_undo: this.#next(user, 'undo') !== null, can_redo: this.#next(user, 'redo') !== null };
  }

  #keep(user: string, id: string, kind: Kept['kind'], undoes: string | null, said: string, run: () => void): Change {
    const was = structuredClone({ tasks: this.tasks, links: this.links });
    run();
    this.#calculate();
    const kept: Kept = { id, user, kind, undoes, said, tasks: new Map(), links: new Map(), moved: new Set() };
    for (const task of new Set([...was.tasks.keys(), ...this.tasks.keys()])) {
      const [before, after] = [was.tasks.get(task) ?? null, this.tasks.get(task) ?? null];
      const plain = (one: Task | null) => one && { ...one, slack: 0, version: 0 };
      if (!same(plain(before), plain(after))) {
        // A task that became a group, or is none any more, has lost what was its own.
        if (before && after) after.version = before.version + 1;
        kept.tasks.set(task, structuredClone([before, after]));
      } else if (!same(before, after)) kept.moved.add(task);
    }
    for (const link of new Set([...was.links.keys(), ...this.links.keys()])) {
      const [before, after] = [was.links.get(link) ?? null, this.links.get(link) ?? null];
      if (!same(before, after)) kept.links.set(link, structuredClone([before, after]));
    }
    this.plan.revision += 1;
    this.log.push(kept);
    return this.#asNow(user, [kept]);
  }

  #asNow(user: string, changes: readonly Kept[]): Change {
    const tasks = new Set(changes.flatMap((kept) => [...kept.tasks.keys(), ...kept.moved]));
    const links = new Set(changes.flatMap((kept) => [...kept.links.keys()]));
    const { revision, direction, anchor, start, end, last_day, progress } = this.plan;
    return structuredClone({
      revision,
      tasks: this.#ordered().filter((task) => tasks.has(task.id)),
      links: [...this.links.values()].filter((link) => links.has(link.id)),
      deleted_tasks: [...tasks].filter((id) => !this.tasks.has(id)),
      deleted_links: [...links].filter((id) => !this.links.has(id)),
      plan: { direction, anchor, start, end, last_day, progress },
      notes: [],
      ...this.#undoable(user),
    });
  }

  #children(parent: string | null): Task[] {
    return [...this.tasks.values()]
      .filter((task) => task.parent_id === parent)
      .sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : 1));
  }

  #ordered(parent: string | null = null): Task[] {
    return this.#children(parent).flatMap((task) => [task, ...this.#ordered(task.id)]);
  }

  /** A task's spare time is how many stand after it, so most changes move others. */
  #calculate(): void {
    const ordered = this.#ordered();
    for (const [n, task] of ordered.entries()) {
      task[CALCULATED[0]] = ordered.length - n - 1;
      task[CALCULATED[1]] = this.#children(task.id).length > 0;
    }
  }

  /** `id`'s place below `parent`, right after `after` (null: first, undefined: last). */
  #seat(id: string, parent: string | null, after: string | null | undefined): void {
    const siblings = this.#children(parent).filter((task) => task.id !== id);
    const at = after === undefined ? siblings.length : siblings.findIndex((task) => task.id === after) + 1;
    const low = siblings[at - 1]?.position ?? 0;
    const high = siblings[at]?.position ?? low + 2048;
    const task = this.tasks.get(id);
    if (task) Object.assign(task, { parent_id: parent, position: (low + high) / 2 });
  }

  #apply(operation: Operation): void {
    const task = 'id' in operation ? this.tasks.get(operation.id) : undefined;
    switch (operation.op) {
      case 'task.add': {
        const { op: _, id, parent_id = null, after_id, ...values } = operation;
        const made = { ...taskOut(0), id, parent_id, name: values.name };
        if (values.start) made.start = values.start;
        this.tasks.set(id, made);
        this.#seat(id, parent_id, after_id);
        break;
      }
      case 'task.change':
      case 'task.place': {
        const { op: _, id: __, version: ___, ...values } = operation;
        Object.assign(task as Task, values);
        break;
      }
      case 'task.move':
        this.#seat(operation.id, operation.parent_id ?? null, operation.after_id);
        break;
      case 'task.delete': {
        const gone = new Set([operation.id, ...this.#ordered(operation.id).map((below) => below.id)]);
        for (const id of gone) this.tasks.delete(id);
        for (const link of [...this.links.values()]) {
          if (gone.has(link.source_id) || gone.has(link.target_id)) this.links.delete(link.id);
        }
        break;
      }
      case 'link.add': {
        const { op: _, type = 'fs', lag = 0, ...link } = operation;
        this.links.set(link.id, { ...link, type, lag, broken: false });
        break;
      }
      case 'link.delete':
        this.links.delete(operation.id);
        break;
      case 'link.change': {
        const { op: _, id, ...values } = operation;
        Object.assign(this.links.get(id) as TaskLink, values);
        break;
      }
      case 'plan.change': {
        const { op: _, ...values } = operation;
        Object.assign(this.plan, values);
        break;
      }
      default:
        throw new Error(`the fake server has no ${(operation as Operation).op}`);
    }
  }
}

// --- The product as the app's pages read it --------------------------------------------------------------------------

export const GANTT_WORKSPACE = '0193a0a0-0000-7000-8000-0000000000b1';

export const GANTT_PRODUCT: ProductStateOut = {
  id: 'products.gantt',
  plugin: 'open-scheduler-products',
  name: 'products.gantt.name',
  description: 'products.gantt.description',
  pages: [
    {
      id: 'home',
      label: 'products.gantt.page.home',
      icon: 'chart',
      delivery: { kind: 'builtin', page: 'gantt.home' },
      permissions: [],
    },
  ],
  home: 'home',
  added: true,
  enabled: true,
  workspace_id: GANTT_WORKSPACE,
};

const SPACE = {
  id: GANTT_WORKSPACE,
  name: 'Gantt plans',
  time_zone: 'Europe/Berlin',
  description: null,
  views: { default: 'timeline', range: 'month', host: { today: true } },
  metadata: {},
  external_id: null,
  product: 'products.gantt',
  created_at: '2027-01-01T00:00:00Z',
  updated_at: '2027-01-01T00:00:00Z',
};

/** The workspace's stream: `heard` tells every page of a plan's change, `restart` and `drop` end it. */
export function ganttStream() {
  const open = new Set<ReadableStreamDefaultController<Uint8Array>>();
  let seq = 0;
  let down = false;
  const write = (text: string) => {
    for (const controller of [...open]) {
      try {
        controller.enqueue(new TextEncoder().encode(text));
      } catch {
        open.delete(controller);
      }
    }
  };
  return {
    handler: () => {
      if (down) return refused(503, 'internal');
      let mine: ReadableStreamDefaultController<Uint8Array>;
      const body = new ReadableStream<Uint8Array>({
        start: (controller) => {
          mine = controller;
          open.add(controller);
        },
        cancel: () => void open.delete(mine),
      });
      return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    },
    /** Whether it answers: not, while `down`. */
    set down(value: boolean) {
      down = value;
    },
    heard(planId: string, data: Record<string, unknown>, type = 'products.gantt_plan_changed') {
      seq += 1;
      const ops = [{ op: 'plugin', type, subject_id: planId, data }];
      write(`event: message\nid: ${seq}\ndata: ${JSON.stringify({ ops })}\n\n`);
    },
    restart() {
      write('event: restart\ndata: {}\n\n');
      open.clear();
    },
  };
}

export interface GanttWorld {
  language?: 'en' | 'de';
  /** Whether they may make plans; by default. */
  make?: boolean;
  /** The plans the list has; the server's plan by default. */
  plans?: Plan[];
  server?: PlanServer;
  /** What the plan's history has, the newest first. */
  history?: HistoryEntry[];
  /** Whom its managers may add. */
  candidates?: { user_id: string; name: string }[];
  more?: Record<string, Handler>;
}

const answered = (run: () => unknown): Response => {
  try {
    return json(run());
  } catch (error) {
    if (error instanceof ApiProblem) return json(error.problem, error.problem.status);
    throw error;
  }
};

/** Organization `a` with Gantt plans added, for Alice. */
export function ganttWorld(options: GanttWorld = {}) {
  const session = sessionOut();
  if (options.language) session.user.locale = options.language;
  const server = options.server ?? new PlanServer({}, [taskOut(1)]);
  const plans = options.plans ?? [server.plan];
  const stream = ganttStream();
  const one = '/api/v1/plugins/products/gantt/plans/{plan_id}';
  const api = apiFor(session, undefined, {
    'GET /api/app/v1/products': () => json([GANTT_PRODUCT]),
    'GET /api/v1/workspaces': () => json({ items: [SPACE], next_cursor: null, actions: {} }),
    'GET /api/v1/notices/count': () => json({ unread: 0 }),
    'GET /api/app/v1/sample-organization': () => json({ offered: false }),
    'GET /api/v1/plugins': () =>
      json([
        pluginOut('open-scheduler-products', {
          builtin: true,
          routes: true,
          messages: productsMessages(options.language),
        }),
      ]),
    'GET /api/v1/plugins/ai/status': () => json({ booking: false, setup: false }),
    'GET /api/v1/plugins/products/gantt': () =>
      json({
        workspace_id: GANTT_WORKSPACE,
        can: { make: options.make ?? true },
        user_id: 'u-alice',
        time_zone: 'Europe/Berlin',
        today: '2027-03-10',
        week_start: 1,
      }),
    'GET /api/v1/plugins/products/gantt/plans': (request) => {
      const archived = request.query.get('archived') === 'true';
      const q = (request.query.get('q') ?? '').toLowerCase();
      const items = plans.filter((plan) => plan.archived === archived && plan.name.toLowerCase().includes(q));
      return json({ items, next_cursor: null });
    },
    'POST /api/v1/plugins/products/gantt/plans': (request) => {
      const body = request.body as { name: string };
      const made = planOut({ id: taskId(900 + plans.length), name: body.name, start: null, end: null, progress: 0 });
      plans.push(made);
      return json(made, 201);
    },
    [`PATCH ${one}`]: (request) => {
      const plan = plans.find((each) => each.id === request.params.plan_id);
      if (!plan) return refused(404, 'products.not_a_gantt_plan');
      if (request.headers.get('if-match') !== `"${plan.version}"`) return refused(412, 'products.gantt_plan_stale');
      Object.assign(plan, request.body, { version: plan.version + 1 });
      return json(plan);
    },
    [`GET ${one}`]: (request) =>
      request.params.plan_id === server.plan.id
        ? answered(() => server.read('u-alice'))
        : refused(404, 'products.not_a_gantt_plan'),
    [`GET ${one}/changes`]: (request) => answered(() => server.since('u-alice', Number(request.query.get('since')))),
    [`POST ${one}/changes`]: (request) => {
      const body = request.body as { id: string; operations: Operation[] };
      return answered(() => server.change('u-alice', body.id, body.operations));
    },
    [`DELETE ${one}`]: () => {
      server.deleted = true;
      plans.splice(0);
      return new Response(null, { status: 204 });
    },
    [`POST ${one}/undo`]: (request) => {
      const body = request.body as { id: string; skip?: string };
      return answered(() => server.takeBack('u-alice', body.id, 'undo', body.skip));
    },
    [`POST ${one}/redo`]: (request) => {
      const body = request.body as { id: string; skip?: string };
      return answered(() => server.takeBack('u-alice', body.id, 'redo', body.skip));
    },
    [`GET ${one}/history`]: () => json({ items: options.history ?? [], next_cursor: null }),
    [`GET ${one}/members`]: () => json({ items: server.members }),
    [`GET ${one}/people`]: (request) => {
      const q = (request.query.get('q') ?? '').toLowerCase();
      const items = (options.candidates ?? []).filter((each) => each.name.toLowerCase().includes(q));
      return json({ items, more: false });
    },
    [`PUT ${one}/members/{user_id}`]: (request) => {
      const id = decodeURIComponent(request.params.user_id ?? '');
      const { role } = request.body as { role: Member['role'] };
      let member = server.members.find((each) => each.user_id === id);
      if (member) member.role = role;
      else {
        const name = options.candidates?.find((each) => each.user_id === id)?.name ?? null;
        member = { user_id: id, name, role, owner: false };
        server.members.push(member);
      }
      return json({ member, own_role: id === 'u-alice' ? role : 'manager' });
    },
    [`DELETE ${one}/members/{user_id}`]: (request) => {
      const id = decodeURIComponent(request.params.user_id ?? '');
      server.members = server.members.filter((each) => each.user_id !== id);
      return json({ member: null, own_role: id === 'u-alice' ? null : 'manager' });
    },
    'GET /api/v1/workspaces/{workspace_id}/stream': stream.handler,
    ...options.more,
  });
  return Object.assign(api, { server, stream, plans });
}
