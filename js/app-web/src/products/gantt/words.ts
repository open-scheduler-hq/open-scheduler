/**
 * Dates, durations and a plan's history in words (M12 spec §3.1, §4.6). A day plan's values are days; a time plan's
 * are moments, shown in the plan's zone, and its durations minutes.
 */
import { formatDay } from '../../admin/numbers';
import { localOf } from '../times';
import type { HistoryEntry, Plan, Task, TaskLink } from './data';
import { addDays } from './task-form';

export type T = (key: string, params?: Record<string, unknown>) => string;

export interface Words {
  t: T;
  /** The reader's language, for `Intl`. */
  tag: string;
  unit: Plan['unit'];
  /** The zone a time plan's moments are shown in. */
  zone: string;
  /** What it is now: the organization's day in a plan of days, the moment in one of times. */
  today: string;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A day, or a moment in the plan's zone. */
export function when(words: Words, value: string): string {
  if (DAY.test(value)) return formatDay(value, words.tag);
  const format = new Intl.DateTimeFormat(words.tag, { dateStyle: 'medium', timeStyle: 'short', timeZone: words.zone });
  return format.format(new Date(value));
}

/** A span as short as the language writes it ("Mar 1 – 14, 2027"); one day or moment once. */
function between(words: Words, first: string, last: string): string {
  const days = DAY.test(first);
  const format = new Intl.DateTimeFormat(words.tag, {
    dateStyle: 'medium',
    ...(days ? { timeZone: 'UTC' } : { timeStyle: 'short', timeZone: words.zone }),
  });
  return format.formatRange(new Date(first), new Date(last));
}

/** The months in view, for the chart's bar; the days of them where it shows hours. */
export function periodText(words: Words, start: string, end: string, hours: boolean): string {
  const timeZone = words.unit === 'day' ? 'UTC' : words.zone;
  const [from, to] = [new Date(start), new Date(end)];
  const say = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(words.tag, { ...options, timeZone });
  if (hours) return say({ dateStyle: 'medium' }).formatRange(from, to);
  const one = say({ month: 'long', year: 'numeric' });
  if (one.format(from) === one.format(to)) return one.format(from);
  return say({ month: 'short', year: 'numeric' }).formatRange(from, to); // the bar has room for no more
}

/** The days a plan covers, for the list and its head. */
export function planDates(words: Words, plan: Plan): string {
  if (plan.start === null || plan.end === null) return words.t('app.gantt.plans.noDates');
  // A day plan's people read its last day; a time plan's end is the moment after its last one.
  const day = plan.unit === 'day';
  const first = day ? plan.start : localOf(plan.start, words.zone).day;
  const last = day
    ? (plan.last_day ?? plan.start)
    : localOf(new Date(Date.parse(plan.end) - 1).toISOString(), words.zone).day;
  return between(words, first, last);
}

export function taskDates(words: Words, task: Task): string {
  if (task.start === null) return words.t('app.gantt.task.noDate');
  const last = words.unit === 'day' ? task.last_day : task.end;
  if (task.milestone) return when(words, words.unit === 'day' ? (task.last_day ?? task.start) : task.start);
  return between(words, task.start, last ?? task.start);
}

/** The sentence why a task is where it is (spec §3.6); null for one that nothing holds (a group, one without dates). */
export function heldBy(
  words: Words,
  plan: Plan,
  task: Task,
  byId: ReadonlyMap<string, Task>,
  links: readonly TaskLink[],
): string | null {
  const { t } = words;
  const forward = plan.direction === 'forward';
  const direction = forward ? 'forward' : 'backward';
  if (task.held_by === null) return null;
  if (task.held_by === 'plan') return t(`app.gantt.held.plan.${direction}`);
  if (task.held_by === 'own_date') {
    const own = forward ? task.start : words.unit === 'day' ? task.last_day : task.end;
    return own === null ? null : t(`app.gantt.held.ownDate.${direction}`, { date: when(words, own) });
  }
  if (task.held_by !== 'link') return t(`app.gantt.held.${task.held_by}`);
  const link = links.find((each) => each.id === task.held_link_id);
  // A forward plan's task is held by what leads to it; a backward one's by what it leads to.
  const other = link && byId.get(forward ? link.source_id : link.target_id);
  if (!link || !other) return null;
  const [theirs, mine] = forward ? [link.type[0], link.type[1]] : [link.type[1], link.type[0]];
  const edge = (of: Task, side: string | undefined) =>
    words.unit === 'day' ? (side === 's' ? of.start : of.last_day) : side === 's' ? of.start : of.end;
  const [own, their] = [edge(task, mine), edge(other, theirs)];
  if (own === null || their === null) return null;
  return t('app.gantt.held.link', {
    mine: mine === 's' ? 'start' : 'end',
    theirs: theirs === 's' ? 'start' : 'end',
    date: when(words, own),
    other: when(words, their),
    name: other.name,
  });
}

export function duration(words: Words, value: number): string {
  const amount = (number: number, unit: 'day' | 'hour' | 'minute') =>
    new Intl.NumberFormat(words.tag, { style: 'unit', unit, unitDisplay: unit === 'day' ? 'long' : 'short' }).format(
      number,
    );
  if (words.unit === 'day') return amount(value, 'day');
  // A lag may be negative; its sign is said once, before the whole of it.
  const length = Math.abs(value);
  const [hours, minutes] = [Math.floor(length / 60), length % 60];
  const parts = [hours > 0 && amount(hours, 'hour'), (minutes > 0 || hours === 0) && amount(minutes, 'minute')];
  return `${value < 0 ? '-' : ''}${parts.filter(Boolean).join(' ')}`;
}

export const percent = (words: Words, progress: number): string =>
  new Intl.NumberFormat(words.tag, { style: 'percent' }).format(progress / 100);

/**
 * Not finished, and either over or ending after its deadline: what the plans' list counts (`marks.py`). A group counts
 * by its own deadline alone, as its tasks are marked themselves. A day plan's deadline is the last day it may end on.
 */
export function late({ unit, today }: Pick<Words, 'unit' | 'today'>, task: Task): boolean {
  if (task.end === null || task.progress >= 100) return false;
  const last = unit === 'day' ? task.last_day : task.end;
  const missed = task.deadline !== null && last !== null && Date.parse(last) > Date.parse(task.deadline);
  return missed || (!task.group && Date.parse(task.end) <= Date.parse(today));
}

/** A task under a parked group is out of the plan as the group is. */
export function isParked(task: Task, byId: ReadonlyMap<string, Task>): boolean {
  for (let at: Task | undefined = task; at; at = at.parent_id === null ? undefined : byId.get(at.parent_id)) {
    if (at.parked) return true;
  }
  return false;
}

const STATUSES = ['todo', 'doing', 'done'];
const LINKS = ['fs', 'ss', 'ff', 'sf'];

/** One value of the history. */
function value(words: Words, field: string, of: unknown): string {
  const { t } = words;
  if (field === 'parent') {
    const parent = of as { name: string | null } | null;
    return parent ? quoted(words, parent.name) : t('app.gantt.history.top');
  }
  if (of === null || of === '') return t('app.gantt.history.none');
  if (typeof of === 'boolean') return t(of ? 'app.gantt.history.yes' : 'app.gantt.history.no');
  const text = String(of);
  if (field === 'duration' || field === 'lag') return duration(words, Number(of));
  if (field === 'progress') return percent(words, Number(of));
  if (field === 'status' && STATUSES.includes(text)) return t(`app.gantt.status.${text}`);
  if (field === 'direction') return t(`app.gantt.plan.form.${text === 'backward' ? 'backward' : 'forward'}`);
  if (field === 'milestone_at') return t(`app.gantt.history.at.${text === 'start' ? 'start' : 'end'}`);
  if (field === 'type' && LINKS.includes(text)) return t(`app.gantt.history.link.${text}`);
  if (['start', 'end', 'last_day', 'not_before', 'not_after', 'deadline'].includes(field)) return when(words, text);
  if (field === 'color') return text;
  return t('app.gantt.history.quoted', { text });
}

/** How much of somebody else's note stands in a message. */
const NOTE = 200;

/** What differs in `now` from `was` that a task's dates, length and progress don't say: "note “Rock”, fixed yes". */
export function changedBesides(words: Words, direction: Plan['direction'], was: Task, now: Task): string | null {
  // A backward day plan's own date is the day after its last one.
  const bound = (day: string | null) =>
    day !== null && direction === 'backward' && words.unit === 'day' ? addDays(day, -1) : day;
  const shown = (task: Task): [field: string, value: unknown][] => [
    ['note', task.note.length > NOTE ? `${task.note.slice(0, NOTE)}…` : task.note],
    ['status', task.status],
    ['deadline', task.deadline],
    [direction === 'forward' ? 'not_before' : 'not_after', bound(task.bound)],
    ['fixed', task.fixed],
    ['milestone_at', task.milestone_at],
    ['parked', task.parked],
  ];
  const before = shown(was);
  const differing = shown(now).filter(([field, of], n) =>
    field === 'note' ? was.note !== now.note : of !== before[n]?.[1],
  );
  if (differing.length === 0) return null;
  return differing
    .map(([field, of]) => `${words.t(`app.gantt.history.field.${field}`)} ${value(words, field, of)}`)
    .join(', ');
}

const quoted = ({ t }: Words, name: string | null): string =>
  name === null ? t('app.gantt.history.unnamed') : t('app.gantt.history.quoted', { text: name });

type Fields = HistoryEntry['plan'];

const changes = (words: Words, fields: Fields, of: 'field' | 'planField' = 'field'): string =>
  fields
    .map((each) =>
      words.t('app.gantt.history.fromTo', {
        field: words.t(`app.gantt.history.${of}.${each.field}`),
        before: value(words, each.field, each.before),
        after: value(words, each.field, each.after),
      }),
    )
    .join('; ');

/** What one change did, a sentence each. */
export function historyLines(words: Words, entry: HistoryEntry, oneTask: boolean): string[] {
  const { t } = words;
  const lines: string[] = [];
  if (entry.kind !== 'edit') lines.push(t(`app.gantt.history.${entry.kind}`));
  for (const task of entry.tasks) {
    const name = quoted(words, task.name);
    if (task.change !== 'changed') lines.push(t(`app.gantt.history.${task.change}`, { name }));
    else if (task.fields.length > 0) {
      lines.push(t('app.gantt.history.changed', { name, changes: changes(words, task.fields) }));
    } else lines.push(t('app.gantt.history.moved', { name }));
  }
  // With one task's history alone, the others of a change aren't listed: nothing is counted as left out then.
  const more = entry.task_count - entry.tasks.length;
  if (more > 0 && !oneTask) lines.push(t('app.gantt.history.moreTasks', { count: more }));
  for (const link of entry.links) {
    const ends = { source: quoted(words, link.source.name), target: quoted(words, link.target.name) };
    if (link.change === 'added') lines.push(t('app.gantt.history.linked', ends));
    else if (link.change === 'deleted') lines.push(t('app.gantt.history.unlinked', ends));
    else lines.push(t('app.gantt.history.relinked', { ...ends, changes: changes(words, link.fields) }));
  }
  if (entry.plan.length > 0) lines.push(`${changes(words, entry.plan, 'planField')}.`);
  return lines;
}
