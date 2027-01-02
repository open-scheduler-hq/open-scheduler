/**
 * Parked tasks (M12 spec §3.2): out of the plan's dates until somebody brings them back, and with a group all that is in
 * it. What parking did is said with what it did to the plan, whichever way it was done: in a row's menu or in the
 * task's dialog.
 */
import { deleteOperations } from './chart-data';
import type { Operation, Task } from './data';
import type { PlanState, PlanStore } from './plan-store';
import type { Filter } from './rows';
import { changedUnseen, hiddenIn, type Shown } from './shown';
import { duration, isParked, type Words, when } from './words';

/** What shows them and nothing else. */
export const PARKED: Filter = {
  text: '',
  match: 'all',
  conditions: [{ key: 'parked', op: 'is', value: true }],
};

/** The outermost group over `task` that is parked: as long as it is, nothing under it comes back. */
export function parkedWith(task: Task, byId: ReadonlyMap<string, Task>): Task | undefined {
  let found: Task | undefined;
  for (let id = task.parent_id; id !== null; ) {
    const at = byId.get(id);
    if (at?.parked) found = at;
    id = at?.parent_id ?? null;
  }
  return found;
}

/** Those that count as parked: tasks, as a group is only what holds them. In the order of the table. */
export const parkedTasks = (tasks: readonly Task[], byId: ReadonlyMap<string, Task>): Task[] =>
  tasks.filter((task) => !task.group && isParked(task, byId));

/** Those of `ids` that can be parked, without what goes along with a group among them, and those that come back. */
export function parkable(ids: readonly string[], byId: ReadonlyMap<string, Task>) {
  const chosen = ids.flatMap((id) => byId.get(id) ?? []);
  const park = chosen.filter((task) => !isParked(task, byId));
  const back = chosen.filter((task) => task.parked && !parkedWith(task, byId));
  const under = chosen.map((task) => parkedWith(task, byId));
  const groups = [...new Set(under.flatMap((group) => group ?? []))].filter((group) => !back.includes(group));
  return {
    /** As many as were chosen for it. */
    count: park.length,
    park: outermost(park, byId),
    back,
    /** The parked groups that hold others of them, and aren't chosen themselves: those come back with their group. */
    groups,
    /** Whether all of them are parked with one and the same of these. */
    together: groups.length === 1 && under.every((group) => group === groups[0]),
  };
}

/** Without those that are in another of them. */
function outermost(tasks: readonly Task[], byId: ReadonlyMap<string, Task>): Task[] {
  const among = new Set(tasks.map(({ id }) => id));
  const under = (task: Task): boolean => {
    for (let at = task.parent_id; at !== null; at = byId.get(at)?.parent_id ?? null) if (among.has(at)) return true;
    return false;
  };
  return tasks.filter((task) => !under(task));
}

export const parking = (tasks: readonly Task[], parked: boolean): Operation[] =>
  tasks.map(({ id, version }) => ({ op: 'task.change', id, version, parked }));

/** Where the plan ends now, or where it starts if it is counted back from its end, and how much that moved. */
function moved(words: Words, before: PlanState, after: PlanState): string | null {
  const { t, unit } = words;
  // Others' changes came along: what moved the plan is anybody's guess.
  if (!before.plan || !after.plan || after.revision !== before.revision + 1) return null;
  const edge = after.plan.direction === 'backward' ? 'start' : 'end';
  const at = ({ plan }: PlanState) => plan && (edge === 'end' && unit === 'day' ? plan.last_day : plan[edge]);
  const [was, now] = [at(before) ?? null, at(after) ?? null];
  if (was === now) return null;
  if (now === null) return t('app.gantt.parked.undated');
  if (was === null) return t('app.gantt.parked.dated', { edge, date: when(words, now) });
  const by = (Date.parse(now) - Date.parse(was)) / (unit === 'day' ? 86_400_000 : 60_000);
  const way = by > 0 ? 'later' : 'earlier';
  return t('app.gantt.parked.moved', { edge, date: when(words, now), by: duration(words, Math.abs(by)), way });
}

/** Whether it parks a task, or brings it back. */
const isParking = (operation: Operation) =>
  operation.op === 'task.change' && typeof operation.parked === 'boolean' ? operation : undefined;

/** Whether a change parks something: what it did is said by whoever sent it (`saidOfParking`). */
export const parks = (operations: readonly Operation[]): boolean => operations.some(isParking);

/** A change that parked tasks, or brought them back: the plan before and after it, and what the server changed. */
export interface Parked {
  operations: readonly Operation[];
  tasks: readonly Task[];
  before: PlanState;
  after: PlanState;
}

/**
 * What is said of parking: that it was done to `count` tasks, or to the one it was done to, and what it did to the plan.
 * And what the reader didn't see of it, by what `shownOf` a plan: in the groups that went, and moved through the links.
 */
export function saidOfParking(
  words: Words,
  done: Parked,
  count: number,
  shownOf: (state: PlanState) => Shown,
): string | null {
  const { t } = words;
  const { before, after } = done;
  const asked = done.operations.flatMap((each) => isParking(each) ?? []);
  const [first] = asked;
  const ids = asked.map(({ id }) => id);
  const name = first && (after.byId.get(first.id) ?? before.byId.get(first.id))?.name;
  if (!first || name === undefined) return null;
  const parked = first.parked === true;
  const hidden = hiddenIn(ids, before.byId, shownOf(before));
  const { inside } = deleteOperations(ids, before.byId);
  const change = { operations: done.operations, tasks: done.tasks, was: before.byId, now: after.byId };
  const unseen = changedUnseen(change, before.links, shownOf(after));
  const also = unseen ? unseen.count - unseen.inside : 0;
  return [
    hidden > 0 && count === 1
      ? t('app.gantt.parked.group', { parked: parked ? 'yes' : 'no', name, count: inside })
      : t(parked ? 'app.gantt.parked.done' : 'app.gantt.parked.back', {
          // "2 of them" are of all that went.
          count: hidden > 0 ? ids.length + inside : count,
          name,
        }),
    hidden > 0 && t('app.gantt.view.hidden', { count: hidden }),
    moved(words, before, after),
    also > 0 && t('app.gantt.view.hiddenAlso', { count: also }),
  ]
    .filter(Boolean)
    .join(' ');
}

/**
 * `store` for a task's dialog, whose box parks it among all else it saves: says what that did, once it's there. All
 * else is the store's own, its state as it is now among it.
 */
export function sayingParked(store: PlanStore, say: (done: Parked) => void): PlanStore {
  const send: PlanStore['send'] = async (operations, seen) => {
    const before = store.state;
    const result = await store.send(operations, seen);
    if (result.ok && parks(operations)) say({ operations, tasks: result.tasks, before, after: store.state });
    return result;
  };
  return Object.create(store, { send: { value: send } });
}
