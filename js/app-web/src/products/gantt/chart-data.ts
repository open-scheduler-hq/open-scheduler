/**
 * Between a plan as the server gives it and `<os-gantt>` (M12 spec §3.5, §5.3): its tasks and links as the element
 * takes them, and each thing the planner's hand did as an operation. Nothing here needs a browser.
 */
import type { GanttChanges, GanttLink, GanttTask } from '@open-scheduler/elements/gantt';
import type { Operation, Plan, Settings, Task, TaskLink } from './data';
import { type Key, type Row, valueReader } from './rows';
import { duration, isParked, late, ownText, totalOf, type Words } from './words';

type Unit = Plan['unit'];

export interface ChartData {
  tasks: GanttTask[];
  links: GanttLink[];
}

const DAY_MS = 86_400_000;

/**
 * How wide the column of the numbers must be for the longest of `tasks`, which come in the plan's order: "3" in a plan
 * without groups, "10.12.3" further down in another. In steps, as the chart is drawn anew for another width.
 */
export function numberWidth(tasks: readonly Pick<Task, 'id' | 'parent_id'>[]): number {
  const numbers = new Map<string | null, string>();
  const counts = new Map<string | null, number>();
  let longest = 0;
  for (const { id, parent_id } of tasks) {
    const count = (counts.get(parent_id) ?? 0) + 1;
    counts.set(parent_id, count);
    const above = parent_id === null ? '' : `${numbers.get(parent_id) ?? ''}.`;
    const number = above + count;
    numbers.set(id, number);
    const dots = number.split('.').length - 1;
    longest = Math.max(longest, (number.length - dots) * 9.2 + dots * 4.5);
  }
  return Math.max(52, 28 + Math.ceil(longest / 8) * 8);
}

/** A column of one of the plan's own fields is called so, with the field's key behind it. */
export const OWN = 'field:';

/** What one of the plan's own fields is typed with in the table; the others are read there and edited in the dialog. */
export function editorOf(field: Settings['fields'][number]): 'text' | 'number' | 'date' | 'select' | undefined {
  if (field.type === 'boolean') return 'select';
  if (field.type === 'select') return field.multiple ? undefined : 'select';
  return field.type === 'text' || field.type === 'number' || field.type === 'date' ? field.type : undefined;
}

/** The cells that the element reads here and not in the task: its status, and the values of the plan's own fields. */
function cellsOf(task: Task, settings: Settings, words: Words): Record<string, string> {
  const cells: Record<string, string> = task.status === null || task.group ? {} : { status: task.status };
  for (const field of settings.fields) {
    const total = task.group && field.type === 'number';
    const value = total ? totalOf(settings, field.key, task.totals) : task.fields[field.key];
    if (value === undefined || value === null) continue;
    // As its editor has it, which the element writes as people read it; the rest is written here.
    cells[OWN + field.key] = editorOf(field) ? String(value) : ownText(words, field, value);
  }
  return cells;
}

/** The cells of what a view may show besides, to be read there: a task's slack, and a "Yes" for what is marked. */
function marksOf(
  task: Pick<GanttTask, 'critical' | 'late' | 'parked' | 'milestone'>,
  slack: number | null,
  columns: readonly Key[],
  words: Words,
): Record<string, string> {
  const cells: Record<string, string> = {};
  for (const key of ['critical', 'late', 'parked', 'milestone'] as const) {
    if (task[key] && columns.includes(key)) cells[key] = words.t('app.gantt.value.yes');
  }
  if (slack !== null && columns.includes('slack')) cells.slack = duration(words, slack);
  return cells;
}

/** The cells that nobody can type into in a group: the number fields, which show their totals, and the status. */
const lockedIn = (settings: Settings): string[] => [
  'status',
  ...settings.fields.flatMap((field) => (field.type === 'number' ? [OWN + field.key] : [])),
];

/** How a view has the plan; without one, every task has its row, in the color of its status. */
export interface Look {
  /** Null: every task, in the plan's own tree and order. */
  rows: readonly Row[] | null;
  /** Whether a filter says which rows there are: then the groups above what it finds are open. */
  filtered: boolean;
  color(task: Task): string | null;
  columns: readonly Key[];
}

/** A heading's row, so that no task's id is like it. */
const HEADING = 'heading:';

const headingRow = (row: Extract<Row, { kind: 'heading' }>, position: number, words: Words): GanttTask => ({
  id: HEADING + row.key,
  parentId: null,
  name: words.t('app.gantt.view.heading.count', { name: row.label, count: row.count }),
  heading: true,
  group: true,
  milestone: false,
  start: null,
  end: null,
  duration: 0,
  progress: 0,
  critical: false,
  late: false,
  parked: false,
  editable: false,
  color: null,
  deadline: null,
  position,
});

export function ganttData(
  tasks: readonly Task[],
  links: readonly TaskLink[],
  editable: boolean,
  words: Words,
  settings: Settings,
  look?: Look,
): ChartData {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const colors = new Map(settings.statuses.map((status) => [status.key, status.color]));
  // Its own one, else its status's: a group has none of its own.
  const ofStatus = (task: Task) =>
    task.color ?? (task.group || task.status === null ? null : (colors.get(task.status) ?? null));
  const color = look?.color ?? ofStatus;
  const locked = lockedIn(settings);
  const rows: readonly Row[] = look?.rows ?? tasks.map((task) => ({ kind: 'task', task, dimmed: false, depth: 0 }));
  // With rows of its own, the plan's numbers and places aren't the rows' any more.
  const read = look?.rows && valueReader(tasks, words);
  let heading: string | null = null;
  const there = new Set<string>();
  return {
    tasks: rows.map((row, place): GanttTask => {
      if (row.kind === 'heading') {
        heading = HEADING + row.key;
        return headingRow(row, place, words);
      }
      const { dimmed } = row;
      const task = row.task as Task;
      there.add(task.id);
      const dated = task.start !== null && task.end !== null;
      // A milestone is one moment: where it stands on its day.
      const start = dated ? (task.milestone ? task.end : task.start) : null;
      const marks = {
        critical: task.critical,
        late: late(words, task),
        parked: isParked(task, byId),
        milestone: task.milestone,
      };
      return {
        id: task.id,
        parentId: heading ?? task.parent_id,
        name: task.name,
        group: task.group,
        start,
        end: dated ? task.end : null,
        duration: task.duration,
        progress: task.progress,
        ...marks,
        editable,
        color: color(task),
        cells: {
          ...cellsOf(task, settings, words),
          ...(look && marksOf(marks, task.slack, look.columns, words)),
        },
        ...(task.group && { locked }),
        deadline: task.deadline,
        position: read ? place : task.position,
        ...(task.milestone && { milestoneAt: task.milestone_at }),
        ...(read && { number: String(read(task, 'number') ?? '') }),
        ...(dimmed && { dimmed }),
        ...(look?.filtered && task.group && { unfolded: true }),
      };
    }),
    // One to a task that isn't shown leads nowhere.
    links: (read ? links.filter((link) => there.has(link.source_id) && there.has(link.target_id)) : links).map(
      (link) => ({
        id: link.id,
        source: link.source_id,
        target: link.target_id,
        type: link.type,
        lag: link.lag,
        broken: link.broken,
      }),
    ),
  };
}

function differing<T extends { id: string }>(before: readonly T[], now: readonly T[], again: ReadonlySet<string>) {
  const old = new Map(before.map((each) => [each.id, JSON.stringify(each)]));
  const changed = now.filter((each) => again.has(each.id) || old.get(each.id) !== JSON.stringify(each));
  const there = new Set(now.map((each) => each.id));
  return { changed, gone: before.filter((each) => !there.has(each.id)).map((each) => each.id) };
}

/**
 * What the element has to be told to get from `before` to `now`; null: nothing. The tasks in `again` are told even if
 * they are as they were: a bar the server didn't move still stands where it was dropped.
 */
export function dataChanges(before: ChartData, now: ChartData, again: readonly string[] = []): GanttChanges | null {
  const tasks = differing(before.tasks, now.tasks, new Set(again));
  const links = differing(before.links, now.links, new Set());
  const changes: GanttChanges = {
    ...(tasks.changed.length > 0 && { tasks: tasks.changed }),
    ...(tasks.gone.length > 0 && { deletedTasks: tasks.gone }),
    ...(links.changed.length > 0 && { links: links.changed }),
    ...(links.gone.length > 0 && { deletedLinks: links.gone }),
  };
  return Object.keys(changes).length > 0 ? changes : null;
}

/** The chart has the moment a milestone stands at; the server takes its day. */
function startOf(task: Task, moment: string, unit: Unit): string {
  if (!task.milestone || unit !== 'day' || task.milestone_at !== 'end') return moment;
  return new Date(Date.parse(moment) - DAY_MS).toISOString().slice(0, 10);
}

/** A bar dragged (`start`), or pulled at its end (`end`, `duration`) or its start (all three). */
export function placeOperation(
  task: Task,
  to: { start?: string | null; end?: string; duration?: number },
  unit: Unit,
): Operation {
  const at = { op: 'task.place' as const, id: task.id, version: task.version };
  const { start, end, duration } = to;
  if (start !== undefined) {
    return {
      ...at,
      start: start === null ? null : startOf(task, start, unit),
      ...(duration !== undefined && { duration }),
    };
  }
  return duration === undefined ? { ...at, ...(end !== undefined && { end }) } : { ...at, duration };
}

/** A typed cell; null for a column that no operation stands for. `fields`: the plan's own. */
export function editOperation(
  task: Task,
  key: string,
  value: string | number | null,
  unit: Unit,
  fields: Settings['fields'] = [],
): Operation | null {
  const change = { op: 'task.change' as const, id: task.id, version: task.version };
  if (key.startsWith(OWN)) {
    const field = fields.find((each) => OWN + each.key === key);
    if (!field) return null;
    return {
      ...change,
      fields: { [field.key]: field.type === 'boolean' && value !== null ? value === 'true' : value },
    };
  }
  switch (key) {
    case 'status':
      // A task always has one: an emptied cell goes back to it.
      return value === null ? null : { ...change, status: String(value) };
    case 'name':
      return { ...change, name: String(value ?? '') };
    case 'progress':
      return { ...change, progress: Number(value ?? 0) };
    case 'deadline':
      return { ...change, deadline: value === null ? null : String(value) };
    case 'start':
      return placeOperation(task, { start: value === null ? null : String(value) }, unit);
    case 'end':
      return placeOperation(task, { end: String(value ?? '') }, unit);
    case 'duration':
      return placeOperation(task, { duration: Number(value ?? 0) }, unit);
  }
  return null;
}

/** Dates drawn for a task without any, or (without `task`) a new one, drawn or named in the last row. */
export function drawOperation(
  task: Task | undefined,
  drawn: { start: string | null; end: string | null; name?: string },
  unit: Unit,
  newName: string,
  id: string,
): Operation {
  const { start, end } = drawn;
  if (task) {
    if (task.milestone) return placeOperation(task, { ...(start !== null && { start }) }, unit);
    const at = { op: 'task.place' as const, id: task.id, version: task.version };
    return { ...at, ...(start !== null && { start }), ...(end !== null && { end }) };
  }
  const length = start && end ? (Date.parse(end) - Date.parse(start)) / (unit === 'day' ? DAY_MS : 60_000) : null;
  return {
    op: 'task.add',
    id,
    name: drawn.name || newName,
    milestone: false,
    unscheduled: false,
    ...(start !== null && { start }),
    ...(length !== null && { duration: length }),
  };
}

/** Deleting `ids`: a group takes what is in it along, so only the outermost are asked for. */
export function deleteOperations(ids: readonly string[], byId: ReadonlyMap<string, Task>) {
  const asked = new Set(ids);
  const under = (task: Task, these: ReadonlySet<string>): boolean => {
    for (let at = task.parent_id; at !== null; at = byId.get(at)?.parent_id ?? null) {
      if (these.has(at)) return true;
    }
    return false;
  };
  const roots = ids.flatMap((id) => byId.get(id) ?? []).filter((task) => !under(task, asked));
  const gone = new Set(roots.map((task) => task.id));
  return {
    operations: roots.map((task): Operation => ({ op: 'task.delete', id: task.id, version: task.version })),
    /** The first task among them, and the group to ask about, if there is one. */
    first: roots[0],
    group: roots.find((task) => task.group),
    inside: [...byId.values()].filter((task) => under(task, gone)).length,
  };
}

/** What is said of it once it's done. `hidden`: how many of them had no row, which whoever deleted them didn't see. */
export function saidOfDeleting(
  { t }: Pick<Words, 't'>,
  { operations, first, inside }: Pick<ReturnType<typeof deleteOperations>, 'operations' | 'first' | 'inside'>,
  hidden: number,
): string {
  // What was in a deleted group went with it.
  const said = t('app.gantt.chart.deleted', { count: operations.length + inside, name: first?.name ?? '' });
  return hidden > 0 ? `${said} ${t('app.gantt.view.wasHidden', { count: hidden })}` : said;
}
