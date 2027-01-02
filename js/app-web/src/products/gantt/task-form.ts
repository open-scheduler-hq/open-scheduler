/**
 * What a task's dialog shows in its fields, and what saving them sends (M12 spec §3.5): only what was changed, in one
 * change, with the version the dialog began with. Nothing here needs a browser.
 */
import { instantOf, localOf } from '../times';
import type { Operation, Plan, Settings, Task } from './data';

type Unit = Plan['unit'];

/** `days` after `day` (`YYYY-MM-DD`). */
export const addDays = (day: string, days: number): string =>
  new Date(Date.parse(day) + days * 86_400_000).toISOString().slice(0, 10);

export interface Setting {
  unit: Unit;
  zone: string;
  direction: Plan['direction'];
}

/** A date or a moment as its field has it: a day, or the day and time in the plan's zone. */
export function fieldOf({ unit, zone }: Setting, value: string | null): string {
  if (value === null) return '';
  if (unit === 'day') return value;
  const { day, time } = localOf(value, zone);
  return `${day}T${time}`;
}

/** A field's day or moment as the server takes it. */
export const sentAs = ({ unit, zone }: Setting, field: string): string =>
  unit === 'day' ? field : instantOf(field.slice(0, 10), field.slice(11), zone);

/** What each field starts with. A time plan's length is typed in hours. */
export function valuesOf(setting: Setting, task: Task) {
  const day = setting.unit === 'day';
  // A backward plan's own date is the moment after its last one.
  const bound =
    task.bound !== null && day && setting.direction === 'backward' ? addDays(task.bound, -1) : (task.bound ?? null);
  return {
    name: task.name,
    note: task.note,
    start: fieldOf(setting, task.start),
    end: fieldOf(setting, day ? task.last_day : task.end),
    duration: String(day ? task.duration : task.duration / 60),
    bound: fieldOf(setting, bound),
    deadline: fieldOf(setting, task.deadline),
    progress: String(task.progress),
    status: task.status ?? '',
    milestone_at: task.milestone_at,
    fixed: task.fixed,
    milestone: task.milestone,
    parked: task.parked,
  };
}

/**
 * The operations for what differs in `form` from what the fields began with. A field the form doesn't have isn't
 * changed; `boxes` names the checkboxes it has, as an empty one sends nothing. `fields`: what was changed of the plan's
 * own fields (`fieldChanges`), whose editors aren't controls of the form.
 */
export function changesOf(
  setting: Setting,
  begun: Task,
  version: number,
  form: FormData,
  boxes: readonly string[],
  fields: Readonly<Record<string, unknown>> = {},
): Operation[] {
  const was = valuesOf(setting, begun);
  const day = setting.unit === 'day';
  const text = (name: 'name' | 'note' | 'start' | 'end' | 'duration' | 'progress' | 'status' | 'milestone_at') => {
    const typed = form.get(name);
    if (typed === null) return undefined;
    const value = name === 'name' ? String(typed).trim() : String(typed).replaceAll('\r\n', '\n');
    return value === was[name] ? undefined : value;
  };
  /** '' once a date is taken away. */
  const date = (name: 'bound' | 'deadline') => {
    const typed = form.get(name);
    return typed === null || typed === was[name] ? undefined : String(typed);
  };
  const box = (name: 'fixed' | 'milestone' | 'parked') => {
    const checked = form.get(name) !== null;
    return boxes.includes(name) && checked !== was[name] ? checked : undefined;
  };

  const [name, note, status, side] = [text('name'), text('note'), text('status'), text('milestone_at')];
  // No choice shows a status that the plan doesn't offer any more: then there's nothing to send.
  const chosen = status === '' ? undefined : status;
  const [fixed, milestone, parked] = [box('fixed'), box('milestone'), box('parked')];
  const [deadline, progress] = [date('deadline'), text('progress')];
  const change = {
    ...(name !== undefined && { name }),
    ...(note !== undefined && { note }),
    ...(fixed !== undefined && { fixed }),
    ...(milestone !== undefined && { milestone }),
    ...(side !== undefined && { milestone_at: side as Task['milestone_at'] }),
    ...(deadline !== undefined && { deadline: deadline === '' ? null : sentAs(setting, deadline) }),
    ...(chosen !== undefined && { status: chosen }),
    ...(progress !== undefined && progress !== '' && { progress: Number(progress) }),
    ...(parked !== undefined && { parked }),
    ...(Object.keys(fields).length > 0 && { fields }),
  };

  const [start, end, length] = [text('start'), text('end'), text('duration')];
  const duration = length ? Math.round(Number(length) * (day ? 1 : 60)) : undefined;
  // A day plan's people type the last day; its end is the day after.
  const endSent = (field: string) => (day ? addDays(field, 1) : sentAs(setting, field));
  const place = {
    ...(start && { start: sentAs(setting, start) }),
    ...(end && { end: endSent(end) }),
    ...(duration !== undefined && { duration }),
  };

  const at = { id: begun.id, version };
  const operations: Operation[] = [];
  if (Object.keys(change).length > 0) operations.push({ op: 'task.change', ...at, ...change });
  if (Object.keys(place).length > 0) operations.push({ op: 'task.place', ...at, ...place });

  const bound = date('bound');
  if (bound === '') operations.push({ op: 'task.place', ...at, start: null });
  else if (bound !== undefined && setting.direction === 'forward') {
    operations.push({ op: 'task.place', ...at, start: sentAs(setting, bound) });
  } else if (bound !== undefined) {
    // "Not after" moves the end alone, so the length goes with it: a new end by itself would change the length.
    const milestoneNow = milestone ?? begun.milestone;
    operations.push({
      op: 'task.place',
      ...at,
      end: endSent(bound),
      ...(!milestoneNow && { duration: duration ?? begun.duration }),
    });
  }
  return operations;
}

/** Of a group, only these: its numbers come from what is in it. */
export const ownFields = (fields: Settings['fields'], task: Pick<Task, 'group'>): Settings['fields'] =>
  task.group ? fields.filter((field) => field.type !== 'number') : fields;

/** What `now` has otherwise than `was`, by the fields' keys; null where a value was taken away. */
export function fieldChanges(
  fields: Settings['fields'],
  was: Task['fields'],
  now: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const changed = fields.flatMap(({ key, type }): [string, unknown][] => {
    // A box that nobody has ticked says no more than no value does; the choices of a list have no order.
    const plain = (value: unknown) => {
      if (type === 'boolean') return value ?? false;
      return Array.isArray(value) ? (value.length > 0 ? [...value].sort() : null) : (value ?? null);
    };
    const same = JSON.stringify(plain(was[key])) === JSON.stringify(plain(now[key]));
    return same ? [] : [[key, now[key] ?? null]];
  });
  return Object.fromEntries(changed);
}

export type Way = 'up' | 'down' | 'in' | 'out';

/** The move that `way` means for `task` in the tree, or null where there is none. `tasks`: in the table's order. */
export function moveOf(tasks: readonly Task[], task: Task, way: Way): Operation | null {
  const siblings = tasks.filter((each) => each.parent_id === task.parent_id);
  const at = siblings.findIndex((each) => each.id === task.id);
  const move = { op: 'task.move', id: task.id, version: task.version } as const;
  const above = siblings[at - 1];
  if (way === 'up')
    return above ? { ...move, parent_id: task.parent_id, after_id: siblings[at - 2]?.id ?? null } : null;
  if (way === 'in') return above ? { ...move, parent_id: above.id } : null;
  if (way === 'down') {
    const below = siblings[at + 1];
    return below ? { ...move, parent_id: task.parent_id, after_id: below.id } : null;
  }
  const group = tasks.find((each) => each.id === task.parent_id);
  return group ? { ...move, parent_id: group.parent_id, after_id: group.id } : null;
}
