/**
 * Tasks copied in this plan or in another one, in our own format (copy-write.ts), as tasks of this plan (M12 spec
 * §5.1): with their links, notes, colors and progress. Statuses and fields are found by their keys, else by their
 * names, and what this plan doesn't have is counted. Nothing here needs a browser.
 */
import { instantOf, localOf } from '../times';
import { OWN } from './chart-data';
import type { Copied, CopiedTask } from './copy-write';
import { newId, type Plan, type Settings } from './data';
import {
  bare,
  type Dates,
  goesWith,
  type Left,
  lengthBetween,
  type NewLink,
  type NewTask,
  numbersOf,
  standing,
} from './paste-make';
import type { PasteColumn, PastedValue } from './paste-read';
import { folded } from './rows';
import { addDays } from './task-form';
import type { Words } from './words';

export interface FromOwn {
  tasks: NewTask[];
  links: NewLink[];
  /** In the order it was met. */
  left: Left[];
}

const DAY_MINUTES = 1440;

/** Dates and lengths of a plan of the other kind, as this one has them; of the same kind as they are. */
function converter(from: Words['unit'], { unit, zone }: Pick<Words, 'unit' | 'zone'>) {
  if (from === unit) {
    const same = (at: string) => at;
    return { start: same, end: same, deadline: same, length: (of: number): number | null => of };
  }
  if (unit === 'time') {
    const midnight = (day: string) => instantOf(day, '00:00', zone);
    return {
      start: midnight,
      end: midnight,
      deadline: (day: string) => midnight(addDays(day, 1)),
      length: (days: number): number | null => days * DAY_MINUTES,
    };
  }
  const day = (moment: string) => localOf(moment, zone).day;
  // What ends at midnight had its last day before it.
  const last = (moment: string) => day(new Date(Date.parse(moment) - 1).toISOString());
  return {
    start: day,
    end: (moment: string) => addDays(last(moment), 1),
    deadline: last,
    length: (minutes: number) => (minutes % DAY_MINUTES === 0 ? minutes / DAY_MINUTES : null),
  };
}

/**
 * The tasks that only a link among the copied ones keeps where they are, forwards from the ones before them, backwards
 * from those after them. It keeps them there again, so they get no date of their own, and follow as they did.
 */
function heldByLinks({ tasks, links, unit }: Copied, direction: Plan['direction']): ReadonlySet<string> {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const held = new Set<string>();
  for (const { source_id, target_id, type, lag } of links) {
    const [source, target] = [byId.get(source_id), byId.get(target_id)];
    const from = type[0] === 's' ? source?.start : source?.end;
    const to = type[1] === 's' ? target?.start : target?.end;
    if (from && to && lengthBetween(unit, from, to) === lag) held.add(direction === 'forward' ? target_id : source_id);
  }
  return held;
}

/** `columns`: this plan's, as a text is read into them (`pasteColumns`). */
export function fromOwn(
  copied: Copied,
  columns: readonly PasteColumn[],
  words: Words,
  settings: Settings,
  direction: Plan['direction'],
): FromOwn {
  const counts = new Map<string, Left>();
  const leave = (why: Left['why'], name = '', of?: string) => {
    const key = JSON.stringify([why, name, of]);
    const before = counts.get(key);
    counts.set(key, { why, name, ...(of !== undefined && { of }), count: (before?.count ?? 0) + 1 });
  };
  const choose = (options: PasteColumn['options'], value: string, label: string) =>
    options?.find((one) => one.value === value) ?? options?.find((one) => folded(one.label) === folded(label));
  const there = new Map(copied.columns.map((column) => [column.key, column]));
  const labelOf = (column: PasteColumn | undefined, value: string) =>
    column?.options?.find((one) => one.value === value)?.label ?? value;

  const found = new Map<string, PasteColumn | 'kind' | 'field'>();
  /** This plan's column for a field of theirs: of the same type, by its key or else by its name. */
  const columnFor = (key: string): PasteColumn | 'kind' | 'field' => {
    const known = found.get(key);
    if (known) return known;
    const theirs = there.get(`field:${key}`);
    const named = (label: string) => theirs !== undefined && folded(label) === folded(theirs.label);
    const fits = columns.filter((one) => one.key.startsWith(OWN) && one.type === (theirs?.type ?? one.type));
    const column =
      fits.find((one) => one.key === OWN + key) ??
      fits.find((one) => named(one.label)) ??
      (settings.fields.some((field) => field.key === key || named(field.label)) ? 'kind' : 'field');
    found.set(key, column);
    return column;
  };
  const fieldsOf = (task: CopiedTask, takes: (key: string) => boolean): NewTask['fields'] => {
    const fields: NewTask['fields'] = {};
    for (const [key, value] of Object.entries(task.fields)) {
      const column = columnFor(key);
      const theirs = there.get(`field:${key}`);
      const name = theirs?.label ?? key;
      if (typeof column === 'string') {
        leave(column, name);
        continue;
      }
      const own = column.key.slice(OWN.length);
      if (!takes(own)) continue;
      const taken = column.type === 'select' ? chosen(value, column, theirs) : value;
      if (taken !== null) fields[own] = taken;
    }
    return fields;
  };
  const chosen = (value: PastedValue, column: PasteColumn, theirs: PasteColumn | undefined): PastedValue | null => {
    const values = (Array.isArray(value) ? value : [value]).flatMap((each) => {
      const label = labelOf(theirs, String(each));
      const option = choose(column.options, String(each), label);
      if (!option) leave('choice', label, column.label);
      return option?.value ?? [];
    });
    if (column.multiple) return values.length > 0 ? values : null;
    const [first, ...others] = values;
    for (const other of others) leave('choice', labelOf(column, other), column.label);
    return first ?? null;
  };

  const turn = converter(copied.unit, words);
  const same = copied.unit === words.unit;
  const held = same ? heldByLinks(copied, direction) : new Set<string>();
  const numbers = numbersOf(settings);
  const forward = direction === 'forward';

  /** What is sent of a task's dates. */
  const datesOf = (task: CopiedTask): Dates => {
    const { start, end, bound } = task;
    const length = turn.length(task.duration);
    if (length === null) leave('hours');
    const lasts = length === null || task.milestone ? {} : { duration: length };
    if (task.unscheduled) return lasts;
    if (start === null || end === null) {
      // Parked, it stands nowhere, but has the date it will go back to.
      return bound === null
        ? lasts
        : { ...(forward ? { start: turn.start(bound) } : { end: turn.end(bound) }), ...lasts };
    }
    if (held.has(task.id) && !task.fixed && task.progress === 0) {
      if (bound === null) return lasts;
      if (forward ? bound <= start : bound >= end)
        return { ...(forward ? { start: bound } : { end: bound }), ...lasts };
    }
    if (task.milestone) {
      // It stands at one end of its day; in a plan of times, at that moment.
      const at = words.unit === 'time' && task.milestone_at === 'end' ? turn.end(end) : turn.start(start);
      return { start: at };
    }
    return length === null ? { start: turn.start(start), end: turn.end(end) } : { start: turn.start(start), ...lasts };
  };

  const groups = new Set(copied.tasks.map(({ parent_id }) => parent_id));
  const levels = new Map<string, number>();
  const tasks = copied.tasks.map((task): NewTask => {
    const level = task.parent_id === null ? 0 : (levels.get(task.parent_id) ?? 0) + 1;
    levels.set(task.id, level);
    const group = groups.has(task.id);
    const common = {
      ...bare(level, task.name, group),
      note: task.note,
      color: task.color,
      parked: task.parked,
      deadline: task.deadline === null ? null : turn.deadline(task.deadline),
    };
    if (group) return { ...common, fields: fieldsOf(task, (key) => !numbers.has(key)) };
    const sends = datesOf(task);
    const label = task.status === null ? '' : labelOf(there.get('status'), task.status);
    const statuses = columns.find(({ key }) => key === 'status')?.options;
    const status = task.status === null ? undefined : choose(statuses, task.status, label)?.value;
    const fits = status !== undefined && goesWith(settings, status, task.progress);
    if (task.status !== null && !fits) leave(status === undefined ? 'status' : 'category', label);
    const stood = same && task.start !== null && task.end !== null;
    return {
      ...common,
      milestone: task.milestone,
      milestoneAt: task.milestone_at,
      fixed: task.fixed,
      unscheduled: task.unscheduled,
      sends,
      ...standing(words.unit, sends, task.milestone),
      // A link may hold it: then the plan says where it is, and that is where it was.
      ...(stood && { start: task.start, end: task.end, duration: task.duration }),
      status: fits ? status : null,
      progress: task.progress,
      fields: fieldsOf(task, () => true),
    };
  });

  const places = new Map(copied.tasks.map(({ id }, n) => [id, n]));
  const links = copied.links.map(({ source_id, target_id, type, lag }): NewLink => {
    const length = turn.length(lag);
    if (length === null) leave('lag');
    return {
      id: newId(),
      source: places.get(source_id) as number,
      target: places.get(target_id) as number,
      type,
      lag: length ?? 0,
    };
  });
  return { tasks, links, left: [...counts.values()] };
}
