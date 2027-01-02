/**
 * The rows a saved view shows of a plan (M12 spec §5.1): what its filter finds, sorted and grouped. Only what is shown
 * changes, never the plan. Nothing here needs a browser.
 *
 * - **Filtered:** the tree with what is found, and the groups above it, `dimmed`.
 * - **Sorted:** the tree too: what is in a group is sorted there, groups among tasks by what they show themselves.
 * - **Grouped:** headings instead of the tree, with the tasks under them, each once and sorted there. A group of the
 *   tree is there only where it has a value of its own: the rest it shows is its tasks', who are there themselves.
 *
 * A view may be older or newer than this page: what isn't known asks nothing.
 *
 * Dates are compared as people read them: in a day plan an `end` is the last day, in a time plan a moment belongs to
 * its day in the plan's zone. Durations and slack are in the plan's unit: days, or minutes.
 */
import { formatDay } from '../../admin/numbers';
import type { components } from '../../api/products-schema';
import { instantOf } from '../times';
import type { Task } from './data';
import { addDays } from './task-form';
import { late, type Words } from './words';

export type Key =
  | 'number'
  | 'name'
  | 'start'
  | 'end'
  | 'duration'
  | 'progress'
  | 'status'
  | 'deadline'
  | 'slack'
  | 'critical'
  | 'late'
  | 'parked'
  | 'milestone'
  | `field:${string}`;

/** `is` and `isNot` take one value or several. The others but `empty` and `notEmpty` never match an empty value. */
export interface Condition {
  key: Key;
  op: 'is' | 'isNot' | 'contains' | 'before' | 'after' | 'less' | 'more' | 'empty' | 'notEmpty';
  value?: string | number | boolean | string[];
}

export interface Filter {
  /** In the name, whatever its case and accents; needed besides the conditions, whatever `match` says. */
  text: string;
  match: 'all' | 'any';
  conditions: Condition[];
}

/** A view as the server keeps it (M12 spec §4.2). */
export interface ViewSettings {
  columns: { key: Key; width?: number }[];
  filter: Filter;
  sort: { key: Key; down: boolean }[];
  groupBy: 'status' | 'critical' | 'late' | `field:${string}` | null;
  colorBy: 'none' | 'status' | 'critical' | `field:${string}`;
  zoom: 'hour' | 'day' | 'week' | 'month' | 'quarter' | 'year';
  critical: boolean;
}

export type FieldDef = components['schemas']['FieldDef'];

/** A task with the plan's own fields, and on a group their totals, by the fields' keys. */
export type PlanTask = Task & { fields?: Record<string, unknown>; totals?: Record<string, number> };

/** `tag`, `unit`, `zone` and `today` are those of the page's `Words`. */
export interface RowsContext extends Pick<Words, 'tag' | 'unit' | 'zone' | 'today'> {
  /** The plan's own fields, which are there now. */
  fields: readonly FieldDef[];
  /** In the plan's order, which sorting follows. */
  statuses: readonly { key: string; name: string }[];
  /** What the headings say that no value says itself. */
  headings: Record<'empty' | 'yes' | 'no' | 'critical' | 'notCritical' | 'late' | 'notLate', string>;
}

export type Row =
  | {
      kind: 'task';
      task: PlanTask;
      /** Only there for what is below it. */
      dimmed: boolean;
      /** How deep in the tree; 0 under a heading. */
      depth: number;
    }
  | { kind: 'heading'; key: string; label: string; count: number };

/** What a cell holds; null: nothing. */
export type Value = string | number | boolean | string[] | null;
type Filled = NonNullable<Value>;

export interface Choice {
  value: string;
  label: string;
}

export type Kind = 'text' | 'number' | 'date' | 'boolean' | 'choice';

/** How a column's values are compared and read. */
export interface Column {
  kind: Kind;
  choices: readonly Choice[];
}

const KINDS: Readonly<Record<Exclude<Key, `field:${string}`>, Kind>> = {
  number: 'text',
  name: 'text',
  start: 'date',
  end: 'date',
  duration: 'number',
  progress: 'number',
  status: 'choice',
  deadline: 'date',
  slack: 'number',
  critical: 'boolean',
  late: 'boolean',
  parked: 'boolean',
  milestone: 'boolean',
};

const OWN = 'field:';
const isOwn = (key: string): key is `field:${string}` => key.startsWith(OWN);
const ownKey = (key: string): string => key.slice(OWN.length);

/** Says whether a text from elsewhere is a column's key; an own field's as the server takes them. */
export const isKey = (text: string): text is Key =>
  Object.hasOwn(KINDS, text) || /^field:[a-z][a-z0-9_]{0,63}$/.test(text);

const ZOOMS: readonly ViewSettings['zoom'][] = ['hour', 'day', 'week', 'month', 'quarter', 'year'];

/** `stored` whole, without what names a column that isn't known or a field that the plan doesn't have any more. */
export function viewIn(stored: Partial<ViewSettings> | null | undefined, fields: readonly FieldDef[]): ViewSettings {
  const view = stored ?? {};
  const there = new Set(fields.map((field) => field.key));
  const known = (key: unknown) => typeof key === 'string' && isKey(key) && (!isOwn(key) || there.has(ownKey(key)));
  // It may be one that the browser kept from another version, so nothing is taken for granted.
  const list = <Of extends { key: Key }>(of: readonly Of[] | undefined): Of[] =>
    Array.isArray(of) ? of.filter((each: Of | null) => known(each?.key)) : [];
  const { text, match, conditions }: Partial<Filter> = view.filter ?? {};
  return {
    columns: list(view.columns),
    filter: {
      text: typeof text === 'string' ? text : '',
      match: match === 'any' ? 'any' : 'all',
      conditions: list(conditions),
    },
    sort: list(view.sort),
    groupBy: view.groupBy && known(view.groupBy) ? view.groupBy : null,
    colorBy: view.colorBy && known(view.colorBy) ? view.colorBy : 'none',
    zoom: ZOOMS.find((zoom) => zoom === view.zoom) ?? 'week',
    critical: view.critical === true,
  };
}

export function columnOf(key: Key, { fields, statuses }: Pick<RowsContext, 'fields' | 'statuses'>): Column {
  if (!isOwn(key)) {
    const choices = key === 'status' ? statuses.map((status) => ({ value: status.key, label: status.name })) : [];
    return { kind: KINDS[key], choices };
  }
  const field = fields.find((each) => each.key === ownKey(key));
  switch (field?.type) {
    case 'number':
    case 'date':
    case 'boolean':
      return { kind: field.type, choices: [] };
    case 'select':
      return { kind: 'choice', choices: field.options ?? [] };
  }
  return { kind: 'text', choices: [] };
}

/** What a task or a group has under an own field's `key`. A text or a list without anything in it is none. */
function kept(values: Record<string, unknown> | undefined, key: string): Value {
  // A field's key may be a name that every object knows, such as `constructor`.
  const value = values && Object.hasOwn(values, key) ? values[key] : null;
  if (value === undefined || value === null || value === '') return null;
  if (Array.isArray(value)) return value.length > 0 ? value.map(String) : null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  return JSON.stringify(value); // a plugin's type: whatever it holds
}

/** `tasks` as a tree: each group before what is in it, and those in one group in the order they come. */
function treeOf(tasks: readonly PlanTask[]): { task: PlanTask; depth: number }[] {
  const ids = new Set(tasks.map((task) => task.id));
  const inside = new Map<string | null, PlanTask[]>();
  for (const task of tasks) {
    const group = task.parent_id !== null && ids.has(task.parent_id) ? task.parent_id : null;
    const siblings = inside.get(group);
    if (siblings) siblings.push(task);
    else inside.set(group, [task]);
  }
  const ordered: { task: PlanTask; depth: number }[] = [];
  // Without recursion: a plan may be as deep as it has tasks.
  const below = (group: string | null, depth: number) =>
    (inside.get(group) ?? []).map((task) => ({ task, depth })).reverse();
  const open = below(null, 0);
  for (let next = open.pop(); next; next = open.pop()) {
    ordered.push(next);
    for (const each of below(next.task.id, next.depth + 1)) open.push(each);
  }
  return ordered;
}

/** `tasks` in the table's order, as `inOrder` in plan-store.ts has them; that one can't be loaded without a page. */
const inOrder = (tasks: readonly PlanTask[]): PlanTask[] =>
  treeOf([...tasks].sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : 1))).map(({ task }) => task);

/** Each task's outline number (`1.2.1`). `tasks`: in the table's order. */
function outline(tasks: readonly PlanTask[]): Map<string, string> {
  const numbers = new Map<string, string>();
  const counts = new Map<string, number>();
  for (const { id, parent_id } of tasks) {
    const group = parent_id === null ? undefined : numbers.get(parent_id);
    const at = (group !== undefined && parent_id) || ''; // not the number, a text as long as the plan is deep
    const count = (counts.get(at) ?? 0) + 1;
    counts.set(at, count);
    numbers.set(id, group === undefined ? String(count) : `${group}.${count}`);
  }
  return numbers;
}

/**
 * What `own` says of a task itself, or else of the nearest group above it that it says something of; null: of none.
 * `byId` may be in any order, as the store's is after a move. Each task is asked once, however deep the plan is.
 */
export function nearest<Said>(
  byId: ReadonlyMap<string, Task>,
  own: (task: Task) => Said | undefined,
): (task: Task) => Said | null {
  const known = new Map<string, Said | null>();
  return (task) => {
    const way: string[] = [];
    let said: Said | null | undefined;
    for (let at: Task | undefined = task; at && said === undefined; at = byId.get(at.parent_id ?? '')) {
      const before = known.get(at.id);
      said = before === undefined ? own(at) : before;
      way.push(at.id);
      if (said === undefined) known.set(at.id, null); // so that the walk would end if tasks were in each other
    }
    for (const id of way) known.set(id, said ?? null);
    return said ?? null;
  };
}

/** Reads what a column says of a task, among `tasks` in any order. */
export function valueReader(
  tasks: readonly PlanTask[],
  now: Pick<Words, 'unit' | 'today'>,
): (task: PlanTask, key: Key) => Value {
  let numbers: Map<string, string> | undefined;
  let parked: ((task: Task) => true | null) | undefined;
  const day = now.unit === 'day';
  return (task, key) => {
    switch (key) {
      case 'number':
        numbers ??= outline(inOrder(tasks));
        return numbers.get(task.id) ?? null;
      case 'start':
        // A milestone is one moment: in a day plan the day it stands on.
        return task.milestone && day ? (task.last_day ?? task.start) : task.start;
      case 'end':
        return day ? task.last_day : task.end;
      case 'late':
        return late(now, task);
      case 'parked':
        // What is in a parked group is parked with it.
        parked ??= nearest(new Map(tasks.map((each) => [each.id, each])), (each) => each.parked || undefined);
        return parked(task) === true;
      case 'name':
      case 'duration':
      case 'progress':
      case 'status':
      case 'deadline':
      case 'slack':
      case 'critical':
      case 'milestone':
        return task[key];
    }
    const own = ownKey(key);
    return (task.group ? kept(task.totals, own) : null) ?? kept(task.fields, own);
  };
}

/** `value`, or null for one that an own field of that kind can't have: it may have been of another. */
function fitting(value: Value, { kind }: Column): Value {
  switch (kind) {
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? value : null;
    case 'boolean':
      return typeof value === 'boolean' ? value : null;
    case 'date':
      return typeof value === 'string' && isDay(value) ? value : null;
    case 'choice':
      return typeof value === 'string' || Array.isArray(value) ? value : null;
  }
  return value;
}

/** Without case and accents, as a search takes a text. */
export const folded = (text: string): string =>
  text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('ß', 'ss').trim();

const labelOf = ({ choices }: Column, value: string): string =>
  choices.find((choice) => choice.value === value)?.label ?? value;

/** A text, a choice or several as they are read. */
const textOf = (column: Column, value: Filled): string =>
  (Array.isArray(value) ? value : [value]).map((each) => labelOf(column, String(each))).join(', ');

export const isDay = (text: string): boolean => {
  const at = /^\d{4}-\d{2}-\d{2}$/.test(text) ? Date.parse(text) : Number.NaN;
  return !Number.isNaN(at) && new Date(at).toISOString().startsWith(text);
};

/** Says whether a day, or a moment in `zone`, is before `day` (below 0), on it (0) or after it (above 0). */
function beside(day: string, zone: string): (value: string) => number {
  let edges: [number, number] | undefined;
  return (value) => {
    if (value.length === day.length) return value < day ? -1 : Number(value > day);
    edges ??= [Date.parse(instantOf(day, '00:00', zone)), Date.parse(instantOf(addDays(day, 1), '00:00', zone))];
    const at = Date.parse(value);
    return at < edges[0] ? -1 : Number(at >= edges[1]);
  };
}

type Test = (value: Filled) => boolean;

/** Whether a value is one of `wanted`; null: none of those can be meant, as nothing was entered yet. */
function oneOf(column: Column, wanted: readonly (string | number | boolean)[], zone: string): Test | null {
  const tests = wanted.flatMap((one): Test[] => {
    switch (column.kind) {
      case 'number':
        return Number.isFinite(Number(one)) ? [(value) => value === Number(one)] : [];
      case 'date': {
        if (!isDay(String(one))) return [];
        const side = beside(String(one), zone);
        return [(value) => side(String(value)) === 0];
      }
      case 'boolean':
        return [(value) => value === (one === true || one === 'true')];
      case 'choice':
        return [(value) => (Array.isArray(value) ? value.includes(String(one)) : value === one)];
    }
    const text = folded(String(one));
    return [(value) => folded(String(value)) === text];
  });
  return tests.length > 0 ? (value) => tests.some((test) => test(value)) : null;
}

/** What a condition asks of a value that isn't empty; null for one without a value to compare with yet. */
function testOf(condition: Condition, column: Column, zone: string): Test | null {
  const { op, value } = condition;
  const given = (Array.isArray(value) ? value : [value ?? '']).filter((one) => String(one).trim() !== '');
  const first = given[0];
  if (first === undefined) return null;
  switch (op) {
    case 'is':
    case 'isNot':
      return oneOf(column, given, zone);
    case 'contains': {
      const parts = given.map((one) => folded(String(one)));
      return (of) => parts.some((part) => folded(textOf(column, of)).includes(part));
    }
    case 'before':
    case 'after': {
      if (column.kind !== 'date' || !isDay(String(first))) return null;
      const side = beside(String(first), zone);
      return op === 'before' ? (of) => side(String(of)) < 0 : (of) => side(String(of)) > 0;
    }
    case 'less':
    case 'more': {
      const limit = Number(first);
      if (column.kind !== 'number' || Number.isNaN(limit)) return null;
      return op === 'less' ? (of) => Number(of) < limit : (of) => Number(of) > limit;
    }
  }
  return null;
}

type Reader = ReturnType<typeof valueReader>;

/** What the filter asks of a task; null: nothing. */
function matcher(filter: Filter, read: Reader, context: RowsContext): ((task: PlanTask) => boolean) | null {
  const conditions = filter.conditions.flatMap((condition): ((task: PlanTask) => boolean)[] => {
    const { key, op } = condition;
    const column = columnOf(key, context);
    // A group has no status, and a number only as a total: without one, the condition isn't about it.
    const notOfGroups = key === 'status' || (isOwn(key) && column.kind === 'number');
    const about = (task: PlanTask, value: Value) => value !== null || !(task.group && notOfGroups);
    const on = (says: (value: Value) => boolean) => [
      (task: PlanTask) => {
        const value = read(task, key);
        return about(task, value) && says(value);
      },
    ];
    if (op === 'empty') return on((value) => value === null);
    if (op === 'notEmpty') return on((value) => value !== null);
    const test = testOf(condition, column, context.zone);
    if (test === null) return [];
    return op === 'isNot'
      ? on((value) => value === null || !test(value))
      : on((value) => value !== null && test(value));
  });
  const text = folded(filter.text);
  if (text === '' && conditions.length === 0) return null;
  return (task) => {
    if (text !== '' && !folded(task.name).includes(text)) return false;
    if (conditions.length === 0) return true;
    return filter.match === 'any' ? conditions.some((one) => one(task)) : conditions.every((one) => one(task));
  };
}

type Compare = (a: Filled, b: Filled) => number;

/** Numbers and days from the lowest, choices in the plan's order, what is marked first, texts as in a dictionary. */
function comparer(column: Column, collator: Intl.Collator): Compare {
  switch (column.kind) {
    case 'number':
      return (a, b) => Number(a) - Number(b);
    case 'date':
      return (a, b) => (a < b ? -1 : Number(a > b));
    case 'boolean':
      return (a, b) => Number(b) - Number(a);
    case 'text':
      return (a, b) => collator.compare(String(a), String(b));
  }
  const places = new Map(column.choices.map((choice, place) => [choice.value, place]));
  // A choice that isn't offered any more comes after the others.
  const place = (value: string) => places.get(value) ?? places.size;
  return (a, b) => {
    const [these, those] = [a, b].map((each) => (Array.isArray(each) ? each : [String(each)])) as [string[], string[]];
    for (const [n, one] of these.entries()) {
      const other = those[n];
      if (other === undefined) return 1;
      const order = place(one) - place(other) || collator.compare(one, other);
      if (order !== 0) return order;
    }
    return these.length - those.length;
  };
}

/** Several choices in the plan's order, in whichever order they were made; any other value as it is. */
function arranged(value: Value, column: Column): Value {
  if (!Array.isArray(value)) return value;
  const offered = column.choices.map((choice) => choice.value);
  return [...offered.filter((each) => value.includes(each)), ...value.filter((each) => !offered.includes(each))];
}

/** Empty values last, `down` or not. */
function order(a: Value, b: Value, compare: Compare, down: boolean): number {
  if (a === null || b === null) return Number(a === null) - Number(b === null);
  return down ? compare(b, a) : compare(a, b);
}

/** Sorts tasks that are in the table's order; equal ones stay so. */
type Sort = (tasks: readonly PlanTask[]) => readonly PlanTask[];

function sorter(sort: ViewSettings['sort'], read: Reader, collator: Intl.Collator, context: RowsContext): Sort {
  if (sort.length === 0) return (tasks) => tasks;
  const by = sort.map(({ key, down }) => {
    // The outline number says the place in the table.
    const column: Column = key === 'number' ? { kind: 'number', choices: [] } : columnOf(key, context);
    return { key, down, column, compare: comparer(column, collator) };
  });
  // Each value is read once, not at each comparison.
  return (tasks) =>
    tasks
      .map((task, place) => ({
        task,
        values: by.map(({ key, column }) => (key === 'number' ? place : arranged(read(task, key), column))),
      }))
      .sort((a, b) => {
        for (const [n, { compare, down }] of by.entries()) {
          const found = order(a.values[n] ?? null, b.values[n] ?? null, compare, down);
          if (found !== 0) return found;
        }
        return 0;
      })
      .map(({ task }) => task);
}

/** The tree: every task, or what `matches` finds with the groups above it; those in one group as `sorted` has them. */
function tree(tasks: readonly PlanTask[], matches: ((task: PlanTask) => boolean) | null, sorted: Sort): Row[] {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const found = new Set((matches ? tasks.filter(matches) : tasks).map((task) => task.id));
  const shown = new Set<string>();
  for (const id of found) {
    for (
      let at = byId.get(id);
      at && !shown.has(at.id);
      at = at.parent_id === null ? undefined : byId.get(at.parent_id)
    ) {
      shown.add(at.id);
    }
  }
  // Sorted once as a whole, they are in order within each group as well.
  return treeOf(sorted(tasks.filter((each) => shown.has(each.id)))).map(
    ({ task, depth }): Row => ({ kind: 'task', task, dimmed: !found.has(task.id), depth }),
  );
}

/** What a heading says of `value`, `groupBy`'s. */
function headingText(groupBy: Key, column: Column, value: Value, { headings, tag }: RowsContext): string {
  if (value === null) return headings.empty;
  if (groupBy === 'critical') return value ? headings.critical : headings.notCritical;
  if (groupBy === 'late') return value ? headings.late : headings.notLate;
  switch (column.kind) {
    case 'boolean':
      return value ? headings.yes : headings.no;
    case 'number':
      return new Intl.NumberFormat(tag, { maximumFractionDigits: 20 }).format(Number(value));
    case 'date':
      return formatDay(String(value), tag);
  }
  return textOf(column, value);
}

/** What `groupBy` finds a group of the tree by: a field's value or a missed deadline of its own, nothing else. */
function hasItsOwn(task: PlanTask, groupBy: Key, value: Value, column: Column): boolean {
  if (groupBy === 'late') return value === true;
  return isOwn(groupBy) && fitting(kept(task.fields, ownKey(groupBy)), column) !== null;
}

/** `all`: the plan's tasks, in any order. `view`: null or undefined is the plan without one. */
export function rowsOf(
  all: readonly PlanTask[],
  view: Partial<ViewSettings> | null | undefined,
  context: RowsContext,
): Row[] {
  const tasks: readonly PlanTask[] = inOrder(all);
  const { filter, sort, groupBy } = viewIn(view, context.fields);
  const says = valueReader(tasks, context);
  const own = new Map(context.fields.map(({ key }) => [OWN + key, columnOf(`${OWN}${key}`, context)]));
  const read: Reader = (task, key) => {
    const column = own.get(key);
    return column ? fitting(says(task, key), column) : says(task, key);
  };
  const matches = matcher(filter, read, context);
  const collator = new Intl.Collator(context.tag, { numeric: true });
  const sorted = sorter(sort, read, collator, context);
  if (groupBy === null) return tree(tasks, matches, sorted);

  const column = columnOf(groupBy, context);
  const under = new Map<string, { value: Value; tasks: PlanTask[] }>();
  for (const task of sorted(matches ? tasks.filter(matches) : tasks)) {
    const value = arranged(read(task, groupBy), column);
    if (task.group && !hasItsOwn(task, groupBy, value, column)) continue;
    const key = value === null ? '' : Array.isArray(value) ? JSON.stringify(value) : String(value);
    const heading = under.get(key);
    if (heading) heading.tasks.push(task);
    else under.set(key, { value, tasks: [task] });
  }
  const compare = comparer(column, collator);
  const down = sort.some((each) => each.key === groupBy && each.down);
  return [...under]
    .sort(([, a], [, b]) => order(a.value, b.value, compare, down))
    .flatMap(([key, { value, tasks: these }]): Row[] => [
      { kind: 'heading', key, label: headingText(groupBy, column, value, context), count: these.length },
      ...these.map((task): Row => ({ kind: 'task', task, dimmed: false, depth: 0 })),
    ]);
}
