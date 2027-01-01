/**
 * Between a plan as the server gives it and `<os-gantt>` (M12 spec §3.5, §5.3): its tasks and links as the element
 * takes them, and each thing the planner's hand did as an operation. Nothing here needs a browser.
 */
import type { GanttChanges, GanttLink, GanttTask } from '@open-scheduler/elements/gantt';
import type { Operation, Plan, Task, TaskLink } from './data';
import { isParked, late, type Words } from './words';

type Unit = Plan['unit'];

export interface ChartData {
  tasks: GanttTask[];
  links: GanttLink[];
}

const DAY_MS = 86_400_000;

export function ganttData(
  tasks: readonly Task[],
  links: readonly TaskLink[],
  editable: boolean,
  now: Pick<Words, 'unit' | 'today'>,
): ChartData {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  return {
    tasks: tasks.map((task) => {
      const dated = task.start !== null && task.end !== null;
      // A milestone is one moment: where it stands on its day.
      const start = dated ? (task.milestone ? task.end : task.start) : null;
      return {
        id: task.id,
        parentId: task.parent_id,
        name: task.name,
        milestone: task.milestone,
        group: task.group,
        start,
        end: dated ? task.end : null,
        duration: task.duration,
        progress: task.progress,
        critical: task.critical,
        late: late(now, task),
        parked: isParked(task, byId),
        editable,
        color: task.color,
        deadline: task.deadline,
        position: task.position,
        ...(task.milestone && { milestoneAt: task.milestone_at }),
      };
    }),
    links: links.map((link) => ({
      id: link.id,
      source: link.source_id,
      target: link.target_id,
      type: link.type,
      lag: link.lag,
      broken: link.broken,
    })),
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

/** A typed cell; null for a column that no operation stands for. */
export function editOperation(task: Task, key: string, value: string | number | null, unit: Unit): Operation | null {
  const change = { op: 'task.change' as const, id: task.id, version: task.version };
  switch (key) {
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
