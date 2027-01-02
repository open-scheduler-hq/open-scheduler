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
  Period,
  Plan,
  PlanApi,
  PlanTemplate,
  SettingsLoss,
  SettingsPatch,
  TakenBack,
  Task,
  TaskLink,
  WholePlan,
} from '../src/products/gantt/data';
import type { SavedView, ViewPatch } from '../src/products/gantt/use-views';
import { asItIs } from '../src/products/gantt/view-state';
import { pluginOut } from './admin';
import { type Handler, json, problem, productsMessages, refused } from './fake-api';
import { apiFor, sessionOut } from './render';

export const PLAN = '0193a0a0-0000-7000-8000-0000000000a1';
/** A task's id by its number. */
export const taskId = (n: number) => `0193a0a0-0000-7000-8000-${String(n).padStart(12, '0')}`;

/** What a new plan has (`settings.py`). */
export const STATUSES: Plan['settings']['statuses'] = [
  { key: 'todo', name: 'To do', color: '#8a94a6', category: 'todo' },
  { key: 'doing', name: 'In progress', color: '#4f7cac', category: 'doing' },
  { key: 'done', name: 'Done', color: '#5b9a78', category: 'done' },
];

export const settingsOut = (overrides: Partial<Plan['settings']> = {}): Plan['settings'] => ({
  fields: [],
  totals: {},
  statuses: [],
  words: {},
  own_tasks: true,
  ...overrides,
});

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
    settings: settingsOut(),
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
    fields: {},
    totals: {},
    ...overrides,
  };
}

const theDayBefore = (day: string) => new Date(Date.parse(day) - 86_400_000).toISOString().slice(0, 10);

/** A marked period by its number: of a day plan, unless its dates have times. */
export function periodOut(n: number, overrides: Partial<Period> = {}): Period {
  const period = { id: taskId(800 + n), name: `Period ${n}`, color: null, ...overrides };
  const { start = '2027-03-02', end = '2027-03-07' } = overrides;
  return { ...period, start, end, last_day: end.length === 10 ? theDayBefore(end) : null };
}

/** What a new plan can start from, as far as the pages see of it. */
export const templateOut = (overrides: Partial<PlanTemplate> = {}): PlanTemplate => ({
  id: taskId(700),
  name: 'Our relaunch',
  description: null,
  unit: 'day',
  direction: 'forward',
  tasks: 8,
  days: 30,
  built_in: false,
  broken: false,
  ...overrides,
});

/** The product's own, in the server's order. */
export const BUILT_IN: readonly PlanTemplate[] = [
  { id: 'blank', name: 'Empty plan', description: 'An empty plan. You add the tasks yourself.', tasks: 0, days: 0 },
  { id: 'construction', name: 'Construction', description: 'A house, trade by trade.', tasks: 43, days: 298 },
  { id: 'event', name: 'Event', description: 'One day by the minute.', tasks: 32, days: 1, unit: 'time' as const },
].map((each) => templateOut({ built_in: true, ...each }));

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
  periods: Map<string, [Period | null, Period | null]>;
  /** The plan's settings before and after, if they changed. */
  settings?: [Settings, Settings];
  skipped?: boolean;
}

type Settings = Plan['settings'];
type FieldDef = Settings['fields'][number];

/** Whether a value can stay as the field is now. */
function fits(field: FieldDef, value: unknown): boolean {
  if (field.type === 'select') {
    const values = new Set((field.options ?? []).map((option) => option.value));
    if (Array.isArray(value) !== Boolean(field.multiple)) return false;
    return (Array.isArray(value) ? value : [value]).every((each) => values.has(String(each)));
  }
  return typeof value === (field.type === 'number' ? 'number' : field.type === 'boolean' ? 'boolean' : 'string');
}

const TOTALS: Record<string, (values: number[]) => number> = {
  sum: (values) => values.reduce((sum, value) => sum + value, 0),
  average: (values) => values.reduce((sum, value) => sum + value, 0) / values.length,
  min: (values) => Math.min(...values),
  max: (values) => Math.max(...values),
};

const refuse = (status: number, code: string, extra: Partial<Problem> = {}) =>
  new ApiProblem(problem(status, code, extra));

/** What the calculation alone sets: no version tells of it. */
const CALCULATED = ['slack', 'group'] as const;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** As `ops.py` has it. */
export const MAX_PERIODS = 200;

/** One plan as the server keeps it. */
export class PlanServer {
  plan: Plan;
  tasks = new Map<string, Task>();
  links = new Map<string, TaskLink>();
  periods = new Map<string, Period>();
  /** Where the plan is once its tasks are as they are now, for a test that needs it to move. */
  dates: (server: PlanServer) => Partial<Pick<Plan, 'start' | 'end' | 'last_day'>> = () => ({});
  members: Member[] = [];
  /** Every change, the first one made revision `first + 1`. */
  log: Kept[] = [];
  /** What the plan itself shows for its number fields. */
  totals: Record<string, number> = {};
  /** The history goes back to here. */
  first: number;
  deleted = false;

  constructor(
    plan: Partial<Plan> = {},
    tasks: readonly Task[] = [],
    links: readonly TaskLink[] = [],
    periods: readonly Period[] = [],
  ) {
    this.plan = planOut(plan);
    for (const task of tasks) this.tasks.set(task.id, { ...task });
    for (const link of links) this.links.set(link.id, { ...link });
    for (const period of periods) this.periods.set(period.id, { ...period });
    this.first = this.plan.revision;
    this.#calculate();
  }

  /** `user`'s requests, answered at once. */
  api(user = 'u-alice'): PlanApi {
    return {
      read: async () => this.read(user),
      since: async (revision) => this.since(user, revision),
      change: async (body) => this.change(user, body.id, body.operations),
      settings: async (body) => this.settings(user, body),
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
      periods: [...this.periods.values()],
      totals: this.totals,
      ...this.#undoable(user),
    });
  }

  /** What new settings would take from the tasks. */
  loss(body: SettingsPatch): SettingsLoss {
    const { fields, statuses } = this.plan.settings;
    const tasks = [...this.tasks.values()];
    const having = (key: string) => tasks.map((task) => task.fields[key]).filter((value) => value !== undefined);
    const lost = fields.flatMap((field): [string, number][] => {
      const next = (body.fields ?? fields).find((each) => each.key === field.key);
      if (!next) return [[field.key, having(field.key).length]];
      const wrong = having(field.key).filter((value) => !fits(next, value)).length;
      return wrong > 0 ? [[field.key, wrong]] : [];
    });
    const gone = statuses.filter((status) => !(body.statuses ?? statuses).some((each) => each.key === status.key));
    return {
      fields: Object.fromEntries(lost),
      statuses: Object.fromEntries(
        gone.map(({ key }) => [key, tasks.filter((task) => !task.group && task.status === key).length]),
      ),
    };
  }

  settings(user: string, body: SettingsPatch): Change {
    this.#there();
    const now = this.plan.settings;
    const { replace_statuses: instead = {}, revision: _, ...parts } = body;
    const given = Object.fromEntries(Object.entries(parts).filter(([, part]) => part !== null && part !== undefined));
    const next = structuredClone({ ...now, ...given }) as Settings;
    next.totals = Object.fromEntries(
      Object.entries(next.totals).filter(([key]) => next.fields.some((field) => field.key === key)),
    );
    // No change, whatever the revision: with the plan's settings, and nothing of what made them so.
    if (same(now, next)) return { ...this.#asNow(user, []), settings: structuredClone(now) };
    this.#current(body);
    const { statuses: gone } = this.loss(body);
    const used = Object.entries(gone).find(([key, count]) => count > 0 && !instead[key]);
    if (used) {
      const name = now.statuses.find((each) => each.key === used[0])?.name;
      throw refuse(409, 'products.gantt_status_used', { params: { key: used[0], name, count: used[1] } });
    }
    const category = (statuses: Settings['statuses'], key: string) =>
      statuses.find((status) => status.key === key)?.category;
    return this.#keep(user, `settings ${this.log.length}`, 'edit', null, '', () => {
      this.plan.settings = next;
      for (const task of this.tasks.values()) {
        for (const key of Object.keys(task.fields)) {
          const field = next.fields.find((each) => each.key === key);
          if (!field || !fits(field, task.fields[key])) delete task.fields[key];
        }
        if (task.status === null) continue;
        const before = category(now.statuses, task.status);
        task.status = instead[task.status] ?? task.status;
        const after = category(next.statuses, task.status);
        if (before !== after) task.progress = after === 'done' ? 100 : task.progress === 100 ? 0 : task.progress;
      }
    });
  }

  /** Nobody else may have changed the settings since the caller saw them. */
  #current({ revision }: SettingsPatch): void {
    if (revision === undefined || revision === null) return;
    const since = this.log.slice(Math.max(revision - this.first, 0));
    if (since.some((kept) => kept.settings)) throw refuse(412, 'products.gantt_plan_stale');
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
    /** In which group each is that this change adds: what comes after it may stand beside it. */
    const added = new Map(
      operations.flatMap((operation) =>
        operation.op === 'task.add' ? [[operation.id, operation.parent_id ?? null] as const] : [],
      ),
    );
    const there = (id: string) => this.tasks.has(id) || added.has(id);
    const errors = operations.flatMap((operation, n) => {
      if (operation.op === 'task.add' && operation.after_id) {
        // One that is in another group by now is no place either.
        const { after_id: after } = operation;
        const group = this.tasks.get(after)?.parent_id ?? added.get(after) ?? null;
        if (group !== (operation.parent_id ?? null) || !there(after)) {
          const error = { code: 'products.gantt_place_gone', path: ['operations', n, 'after_id'], params: {} };
          return [error];
        }
      }
      const wrong = (code: string, field: string, params = {}) => [
        { code: `products.gantt_${code}`, path: ['operations', n, field], params },
      ];
      if (('version' in operation || operation.op === 'group.copy') && !there(operation.id)) {
        return wrong('task_gone', 'id');
      }
      if (operation.op === 'period.change' || operation.op === 'period.delete') {
        if (!this.periods.has(operation.id)) return wrong('period_gone', 'id');
      }
      if (operation.op === 'period.add' && this.periods.size >= MAX_PERIODS) {
        return wrong('too_many_periods', 'id', { max: MAX_PERIODS });
      }
      if (operation.op === 'period.add' || operation.op === 'period.change') {
        const { start, end } = { ...this.periods.get(operation.id), ...operation };
        if (start && end && Date.parse(end) <= Date.parse(start)) {
          return wrong('ends_before_start', operation.end ? 'end' : 'start');
        }
      }
      return [];
    });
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
      if (target.settings) this.plan.settings = structuredClone(target.settings[0]);
      for (const [id, [before]] of target.tasks) {
        if (!before) this.tasks.delete(id);
        else this.tasks.set(id, { ...before, version: this.tasks.get(id)?.version ?? this.plan.revision + 1 });
      }
      for (const [id, [before]] of target.links) {
        if (before) this.links.set(id, before);
        else this.links.delete(id);
      }
      for (const [id, [before]] of target.periods) {
        if (before) this.periods.set(id, before);
        else this.periods.delete(id);
      }
    });
    return { ...change, undone: undone(target) };
  }

  #there(): void {
    if (this.deleted) throw refuse(404, 'products.not_a_gantt_plan');
  }

  /** What `user` would take back next: an undo their last edit or redo, a redo their last undo with no edit since. */
  #next(user: string, kind: 'undo' | 'redo'): Kept | null {
    const own = this.log.filter(
      (kept) => kept.user === user && (kept.settings || kept.tasks.size + kept.links.size + kept.periods.size > 0),
    );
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
    const { tasks, links, periods } = this;
    const was = structuredClone({ tasks, links, periods, settings: this.plan.settings });
    run();
    this.#calculate();
    const none = { tasks: new Map(), links: new Map(), periods: new Map(), moved: new Set<string>() };
    const kept: Kept = { id, user, kind, undoes, said, ...none };
    for (const task of new Set([...was.tasks.keys(), ...this.tasks.keys()])) {
      const [before, after] = [was.tasks.get(task) ?? null, this.tasks.get(task) ?? null];
      const plain = (one: Task | null) => one && { ...one, slack: 0, version: 0, totals: {} };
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
    for (const period of new Set([...was.periods.keys(), ...this.periods.keys()])) {
      const [before, after] = [was.periods.get(period) ?? null, this.periods.get(period) ?? null];
      if (!same(before, after)) kept.periods.set(period, structuredClone([before, after]));
    }
    if (!same(was.settings, this.plan.settings)) kept.settings = structuredClone([was.settings, this.plan.settings]);
    this.plan.revision += 1;
    this.log.push(kept);
    return this.#asNow(user, [kept]);
  }

  #asNow(user: string, changes: readonly Kept[]): Change {
    const tasks = new Set(changes.flatMap((kept) => [...kept.tasks.keys(), ...kept.moved]));
    const links = new Set(changes.flatMap((kept) => [...kept.links.keys()]));
    const periods = new Set(changes.flatMap((kept) => [...kept.periods.keys()]));
    const { revision, direction, anchor, start, end, last_day, progress } = this.plan;
    return structuredClone({
      revision,
      tasks: this.#ordered().filter((task) => tasks.has(task.id)),
      links: [...this.links.values()].filter((link) => links.has(link.id)),
      deleted_tasks: [...tasks].filter((id) => !this.tasks.has(id)),
      deleted_links: [...links].filter((id) => !this.links.has(id)),
      periods: [...this.periods.values()].filter((period) => periods.has(period.id)),
      deleted_periods: [...periods].filter((id) => !this.periods.has(id)),
      settings: changes.some((kept) => kept.settings) ? this.plan.settings : null,
      plan: { direction, anchor, start, end, last_day, progress, totals: this.totals },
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
      task.totals = task.group ? this.#totalsOf(this.#ordered(task.id)) : {};
    }
    this.totals = this.#totalsOf(ordered);
    Object.assign(this.plan, this.dates(this));
  }

  #totalsOf(tasks: readonly Task[]): Record<string, number> {
    return Object.fromEntries(
      Object.entries(this.plan.settings.totals).flatMap(([key, kind]) => {
        const values = tasks.flatMap(({ fields }) => (typeof fields[key] === 'number' ? [fields[key]] : []));
        return values.length > 0 ? [[key, TOTALS[kind]?.(values) ?? 0]] : [];
      }),
    );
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
        const { op: _, id, parent_id = null, after_id, fields, ...values } = operation;
        const given = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
        const made: Task = { ...taskOut(0), ...given, id, parent_id, fields: fields ?? {} };
        if (made.unscheduled) Object.assign(made, { start: null, end: null, last_day: null });
        if (made.milestone) Object.assign(made, { duration: 0, end: made.start, last_day: made.start });
        this.tasks.set(id, made);
        this.#seat(id, parent_id, after_id);
        break;
      }
      case 'task.change': {
        const { op: _, id: __, version: ___, fields = {}, ...values } = operation;
        Object.assign(task as Task, values);
        for (const [key, value] of Object.entries(fields ?? {})) {
          if (value === null || value === '') delete (task as Task).fields[key];
          else (task as Task).fields[key] = value;
        }
        break;
      }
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
      case 'group.copy': {
        const { id, new_id, name } = operation;
        // Each of what is below it gets an id of its own, made of the old one and the copy's.
        const ids = new Map([
          [id, new_id],
          ...this.#ordered(id).map((below) => [below.id, `${new_id}/${below.id}`]),
        ] as [string, string][]);
        for (const [old, copy] of ids) {
          const made = { ...(this.tasks.get(old) as Task), id: copy, progress: 0, status: 'todo', version: 1 };
          if (old === id) made.name = name ?? made.name;
          else made.parent_id = ids.get(made.parent_id ?? '') ?? null;
          this.tasks.set(copy, made);
        }
        this.#seat(new_id, task?.parent_id ?? null, id);
        for (const link of [...this.links.values()]) {
          const [source, target] = [ids.get(link.source_id), ids.get(link.target_id)];
          if (!source || !target) continue;
          const made = `${new_id}/${link.id}`;
          this.links.set(made, { ...link, id: made, source_id: source, target_id: target });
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
      case 'period.add':
      case 'period.change': {
        const { op: _, ...values } = operation;
        const given = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== null));
        this.periods.set(operation.id, periodOut(0, { ...this.periods.get(operation.id), ...given }));
        break;
      }
      case 'period.delete':
        this.periods.delete(operation.id);
        break;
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

const MAKES_PLANS = 'products.gantt_plan_make';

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
    {
      id: 'templates',
      label: 'products.gantt.page.templates',
      icon: 'grid',
      delivery: { kind: 'builtin', page: 'gantt.templates' },
      permissions: [MAKES_PLANS, 'workspace.admin'],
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

/** A plan's saved views, as far as the reader sees them (`views.py`). */
export class ViewServer {
  items: SavedView[];
  /** How many there may be of each kind. */
  max = 100;

  constructor(
    private readonly plan: () => Plan,
    views: readonly SavedView[] = [],
  ) {
    this.items = structuredClone([...views]);
  }

  list(): SavedView[] {
    return structuredClone(this.items.map((view) => ({ ...view, can_change: this.#may(view) })));
  }

  add(body: { name: string; shared?: boolean; settings: SavedView['settings'] }): SavedView {
    const shared = body.shared ?? false;
    if (shared && this.plan().own_role === 'viewer') throw refuse(403, 'products.gantt_not_allowed');
    this.#free(body.name, shared);
    if (this.items.filter((view) => view.shared === shared).length >= this.max) {
      throw refuse(409, 'products.gantt_too_many_views', { params: { max: this.max } });
    }
    const id = taskId(850 + this.items.length);
    const made = { ...structuredClone(body), shared, id, mine: true, can_change: true };
    this.items.push(made);
    return structuredClone(made);
  }

  change(id: string, body: ViewPatch): SavedView {
    const view = this.#one(id);
    this.#free(body.name ?? view.name, body.shared ?? view.shared, id);
    Object.assign(view, structuredClone(body));
    return structuredClone(view);
  }

  remove(id: string): void {
    const view = this.#one(id);
    this.items = this.items.filter((each) => each !== view);
  }

  #may = (view: SavedView) => !view.shared || (this.plan().own_role !== 'viewer' && !this.plan().archived);

  #one(id: string): SavedView {
    const view = this.items.find((each) => each.id === id);
    if (!view) throw refuse(404, 'products.not_a_gantt_view');
    if (!this.#may(view)) throw refuse(403, 'products.gantt_not_allowed');
    return view;
  }

  #free(name: string, shared: boolean, but?: string): void {
    const taken = this.items.find(
      (view) => view.id !== but && view.shared === shared && view.name.toLowerCase() === name.toLowerCase(),
    );
    if (taken) throw refuse(409, 'products.gantt_view_name_taken', { params: { name: taken.name } });
  }
}

export const viewOut = (
  n: number,
  { settings, ...overrides }: Partial<Omit<SavedView, 'settings'>> & { settings?: Partial<SavedView['settings']> } = {},
): SavedView => ({
  id: taskId(800 + n),
  name: `View ${n}`,
  shared: false,
  mine: true,
  can_change: true,
  ...overrides,
  settings: { ...asItIs('day'), ...settings },
});

export interface GanttWorld {
  language?: 'en' | 'de';
  /** Whether they may make plans; by default. */
  make?: boolean;
  /** The plans the list has; the server's plan by default. */
  plans?: Plan[];
  server?: PlanServer;
  /** What the organization made itself to start plans from. */
  templates?: PlanTemplate[];
  /** What the plan's history has, the newest first. */
  history?: HistoryEntry[];
  /** The saved views that are there. */
  views?: readonly SavedView[];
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
  const templates = options.templates ?? [];
  const stream = ganttStream();
  const views = new ViewServer(() => server.plan, options.views);
  const one = '/api/v1/plugins/products/gantt/plans/{plan_id}';
  const template = '/api/v1/plugins/products/gantt/plan-templates/{template_id}';
  const taken = (name: string, id?: string) =>
    templates.some((each) => each.id !== id && each.name.toLowerCase() === name.toLowerCase())
      ? refused(409, 'products.gantt_template_name_taken', { params: { name } })
      : null;
  const noTemplate = () => refused(404, 'products.not_a_gantt_template');
  const api = apiFor(session, undefined, {
    'GET /api/app/v1/products': () => json([GANTT_PRODUCT]),
    'GET /api/v1/workspaces': () => json({ items: [SPACE], next_cursor: null, actions: {} }),
    'GET /api/v1/me': (request) =>
      json({
        user: { id: 'u-alice', display_name: 'Alice', groups: [] },
        tenant_admin: false,
        permissions: request.query.get('workspace_id') === null ? null : (options.make ?? true) ? [MAKES_PLANS] : [],
      }),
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
      const body = request.body as { name: string; template?: string };
      const from = body.template;
      if (from !== undefined && ![...BUILT_IN, ...templates].some((each) => each.id === from)) {
        const errors = [{ code: 'products.not_a_gantt_template', path: ['template'], params: {} }];
        return refused(422, 'validation_failed', { errors });
      }
      const made = planOut({ id: taskId(900 + plans.length), name: body.name, start: null, end: null, progress: 0 });
      plans.push(made);
      return json(made, 201);
    },
    'GET /api/v1/plugins/products/gantt/plan-templates': () =>
      (options.make ?? true) ? json({ items: [...BUILT_IN, ...templates] }) : refused(403, 'forbidden'),
    [`POST ${one}/template`]: (request) => {
      const { name, description = null } = request.body as { name: string; description?: string | null };
      const refusal = taken(name);
      if (refusal) return refusal;
      const made = templateOut({ id: taskId(700 + templates.length), name, description });
      templates.push(made);
      return json(made, 201);
    },
    [`PATCH ${template}`]: (request) => {
      const found = templates.find((each) => each.id === request.params.template_id);
      const body = request.body as { name?: string; description?: string };
      if (!found) return noTemplate();
      const refusal = body.name === undefined ? null : taken(body.name, found.id);
      if (refusal) return refusal;
      Object.assign(found, body, body.description === '' && { description: null });
      return json(found);
    },
    [`DELETE ${template}`]: (request) => {
      const at = templates.findIndex((each) => each.id === request.params.template_id);
      if (at < 0) return noTemplate();
      templates.splice(at, 1);
      return new Response(null, { status: 204 });
    },
    [`POST ${one}/copy`]: (request) => {
      const from = plans.find((each) => each.id === request.params.plan_id) ?? server.plan;
      const { name } = request.body as { name: string };
      const made = planOut({ ...from, id: taskId(900 + plans.length), name, progress: 0, own_role: 'manager' });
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
    [`GET ${one}`]: (request) => {
      if (request.params.plan_id === server.plan.id) return answered(() => server.read('u-alice'));
      // A plan that was made here is another one, with nothing in it.
      const made = plans.find((each) => each.id === request.params.plan_id);
      return made ? json(new PlanServer(made).read('u-alice')) : refused(404, 'products.not_a_gantt_plan');
    },
    [`GET ${one}/changes`]: (request) => answered(() => server.since('u-alice', Number(request.query.get('since')))),
    [`POST ${one}/changes`]: (request) => {
      const body = request.body as { id: string; operations: Operation[] };
      return answered(() => server.change('u-alice', body.id, body.operations));
    },
    [`PATCH ${one}/settings`]: (request) => {
      const body = request.body as SettingsPatch;
      const dry = request.query.get('dry_run') === 'true';
      return answered(() => (dry ? server.loss(body) : server.settings('u-alice', body)));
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
    [`GET ${one}/views`]: () => json({ items: views.list() }),
    [`POST ${one}/views`]: (request) => answered(() => views.add(request.body as Parameters<ViewServer['add']>[0])),
    'PATCH /api/v1/plugins/products/gantt/views/{view_id}': (request) =>
      answered(() => views.change(request.params.view_id ?? '', request.body as ViewPatch)),
    'DELETE /api/v1/plugins/products/gantt/views/{view_id}': (request) => {
      const answer = answered(() => views.remove(request.params.view_id ?? '') ?? null);
      return answer.ok ? new Response(null, { status: 204 }) : answer;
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
  return Object.assign(api, { server, stream, plans, views, templates });
}
