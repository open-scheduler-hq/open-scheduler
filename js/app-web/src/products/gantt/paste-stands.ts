/**
 * Where pasted dates can't be (M12 spec §3.4): before the plan's start, or after the end of one planned back, no task
 * stands but one that is fixed or has started. So the dialog says beforehand where each will be instead. What only
 * links hold is the server's to calculate. Nothing here needs a browser.
 */
import type { Plan, Settings, Task, TaskLink } from './data';
import type { NewLink, NewTask } from './paste-make';
import type { Words } from './words';

type Unit = Words['unit'];

/** Where a plan runs from: its start, or the moment after the end of one planned back. */
export type RunsFrom = Pick<Plan, 'anchor' | 'direction'>;

export interface Stand {
  start: string;
  end: string;
}

export interface Moved {
  /** The tasks that won't be at their dates, by their places: where they will be, or null where links say that. */
  stands: ReadonlyMap<number, Stand | null>;
  /** Those of them that will be at the plan's start, or at its end. */
  held: readonly number[];
}

/** Where the plan puts what was to stand there; null: it can stand there. */
export function insteadOf(unit: Unit, { anchor, direction }: RunsFrom, { start, end }: Stand): Stand | null {
  const [at, from, to] = [Date.parse(anchor), Date.parse(start), Date.parse(end)];
  if (direction === 'forward' ? from >= at : to <= at) return null;
  const by = at - (direction === 'forward' ? from : to);
  const moved = (edge: number) => {
    const moment = new Date(edge + by).toISOString();
    return unit === 'day' ? moment.slice(0, 10) : moment;
  };
  return { start: moved(from), end: moved(to) };
}

/** Whether a task stays at its date, whatever the plan or its links ask: it is fixed, has started or is done. */
export function isPinned(
  { statuses }: Pick<Settings, 'statuses'>,
  { fixed, progress, status }: Pick<NewTask, 'fixed' | 'progress' | 'status'>,
): boolean {
  return fixed || (progress ?? 0) > 0 || statuses.find(({ key }) => key === status)?.category === 'done';
}

/** Whether a task is parked, by itself or in a group that is: then nothing calculates where it stands. */
export function isParked(task: Task | undefined, byId: ReadonlyMap<string, Task>): boolean {
  for (let at = task; at; at = byId.get(at.parent_id ?? '')) if (at.parked) return true;
  return false;
}

/** Whether a link may hold a task further on than its date or the plan: one to it, or to a group it is in. */
export function boundBy(
  links: readonly TaskLink[],
  { direction }: RunsFrom,
  byId: ReadonlyMap<string, Task>,
): (task: Task) => boolean {
  const bound = new Set(links.map((link) => (direction === 'forward' ? link.target_id : link.source_id)));
  return (task) => {
    for (let at: Task | undefined = task; at; at = byId.get(at.parent_id ?? '')) if (bound.has(at.id)) return true;
    return false;
  };
}

/** `parked`: they go into a group that is parked, where nothing is calculated. */
export function movedIn(
  tasks: readonly NewTask[],
  links: readonly NewLink[],
  plan: RunsFrom,
  unit: Unit,
  settings: Settings,
  parked = false,
): Moved {
  const stands = new Map<number, Stand | null>();
  if (parked) return { stands, held: [] };

  /** The groups each is in, from the top down. */
  const groups: number[][] = [];
  const above: number[] = [];
  for (const [n, { level }] of tasks.entries()) {
    above.length = level;
    groups.push([...above]);
    above.push(n);
  }
  const isFree = (n: number): boolean => {
    const task = tasks[n] as NewTask;
    const off = task.group || task.unscheduled || [n, ...(groups[n] ?? [])].some((each) => tasks[each]?.parked);
    return !off && !isPinned(settings, task);
  };
  for (const [n, { start, end }] of tasks.entries()) {
    const stand = start !== null && end !== null && isFree(n) ? insteadOf(unit, plan, { start, end }) : null;
    if (stand) stands.set(n, stand);
  }

  // What follows one of them by a link moves with it, unless it has a date of its own that the plan can keep.
  const next = new Map<number, number[]>();
  for (const { source, target } of links) {
    const [from, to] = plan.direction === 'forward' ? [source, target] : [target, source];
    const beside = next.get(from);
    if (beside) beside.push(to);
    else next.set(from, [to]);
  }
  /** Its followers, or those of a group; and a group's tasks: each is asked for once. */
  const once = (of: (n: number) => readonly number[]) => {
    const asked = new Set<number>();
    return (n: number): readonly number[] => {
      if (asked.has(n)) return [];
      asked.add(n);
      return of(n);
    };
  };
  const followers = once((n) => next.get(n) ?? []);
  const inside = once((n) => {
    const all = [n];
    for (let at = n + 1; (tasks[at]?.level ?? -1) > (tasks[n]?.level ?? 0); at += 1) all.push(at);
    return all;
  });
  const moving = [...stands.keys()];
  // It grows while it is gone through.
  for (const n of moving) {
    for (const follower of [n, ...(groups[n] ?? [])].flatMap(followers).flatMap(inside)) {
      const { start, sends } = tasks[follower] as NewTask;
      const dated = sends.start !== undefined || sends.end !== undefined;
      if (start === null || !isFree(follower) || (dated && !stands.has(follower))) continue;
      if (!stands.has(follower)) moving.push(follower);
      stands.set(follower, null);
    }
  }
  return { stands, held: [...stands].flatMap(([n, stand]) => (stand ? [n] : [])) };
}
