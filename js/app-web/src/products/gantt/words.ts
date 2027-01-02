/**
 * Dates, durations, a plan's own fields and its history in words, with what the plan calls its tasks, groups and
 * milestones (M12 spec §3.1, §4.4, §4.6). A day plan's values are days; a time plan's
 * are moments, shown in the plan's zone, and its durations minutes.
 */
import { fieldTypeName } from '../../admin/field-defs';
import { formatDay } from '../../admin/numbers';
import { localOf } from '../times';
import type { HistoryEntry, OwnWords, Period, Plan, Settings, Task, TaskLink } from './data';
import { addDays } from './task-form';

export type T = (key: string, params?: Record<string, unknown>) => string;

/** What a plan may call in its own way: one of each and several of them. */
export const TERMS = ['task', 'tasks', 'group', 'groups', 'milestone', 'milestones'] as const;
export type Term = (typeof TERMS)[number];

export const ourWord = (t: T, term: Term): string => t(`app.gantt.word.${term}`);

/** Stands before each word of the plan's until the text is whole: no keyboard has it. */
const MARK = '\uE000';
/** Texts that stand in the middle of a sentence, whatever they begin with. */
const MIDDLE = 'app.gantt.history.field.';

/**
 * `t` for a plan that calls its tasks, groups and milestones as `own` says, and as we do where it says nothing: in a
 * text `{task}` is the word as it was typed, with a capital where the text begins with it. No case, no article and no
 * gender is made of a word, so the texts need none.
 */
export function withWords(t: T, tag: string, own: OwnWords): T {
  const words = Object.fromEntries(TERMS.map((term) => [term, `${MARK}${own[term] || ourWord(t, term)}`]));
  return (key, params) => {
    const text = t(key, { ...words, ...params });
    if (!text.includes(MARK)) return text;
    const [first = '', ...rest] = text.startsWith(MARK) ? text.slice(1) : text;
    const begun = text.startsWith(MARK) && !key.startsWith(MIDDLE) ? first.toLocaleUpperCase(tag) : first;
    return (begun + rest.join('')).replaceAll(MARK, '');
  };
}

export interface Words {
  /** Knows what the plan calls its tasks (`withWords`): what is said of a plan goes through it. */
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

/** A marked period's first and last day; in a plan of times its two moments. */
export const periodDates = (
  words: Words,
  { start, end, last_day }: Pick<Period, 'start' | 'end' | 'last_day'>,
): string => between(words, start, words.unit === 'day' ? (last_day ?? start) : end);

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

type FieldDef = Settings['fields'][number];

/** A value of a type that only its plugin knows, as it is. */
const plain = (value: unknown): string => (typeof value === 'string' ? value : JSON.stringify(value));

/** A value of one of the plan's own fields as people read it; '' for none. */
export function ownText(words: Words, field: FieldDef, value: unknown): string {
  if (value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0)) return '';
  switch (field.type) {
    case 'number':
      return new Intl.NumberFormat(words.tag, { maximumFractionDigits: 20 }).format(Number(value));
    case 'boolean':
      return words.t(value ? 'app.gantt.value.yes' : 'app.gantt.value.no');
    case 'date':
      return DAY.test(String(value)) ? when(words, String(value)) : plain(value);
    case 'select': {
      const labels = new Map((field.options ?? []).map((option) => [option.value, option.label]));
      const chosen = Array.isArray(value) ? value : [value];
      return chosen.map((each) => labels.get(String(each)) ?? String(each)).join(', ');
    }
  }
  return plain(value);
}

/**
 * What `totals` has for a number field, as it is shown: an average, which nobody typed, with two decimals at most, and
 * a small one with three digits.
 */
export function totalOf(
  settings: Pick<Settings, 'totals'>,
  key: string,
  totals: Readonly<Record<string, number>>,
): number | undefined {
  const total = totals[key];
  if (total === undefined || settings.totals[key] !== 'average') return total;
  return Number(Math.abs(total) < 1 ? total.toPrecision(3) : total.toFixed(2));
}

/** What `totals` has for the plan's number fields, each with its field's name and what kind of a total it is. */
export function settingsTotals(
  words: Words,
  settings: Pick<Settings, 'fields' | 'totals'>,
  totals: Readonly<Record<string, number>>,
): string[] {
  return settings.fields.flatMap((field) => {
    const [kind, total] = [settings.totals[field.key], totalOf(settings, field.key, totals)];
    if (kind === undefined || total === undefined) return [];
    return [words.t(`app.gantt.total.${kind}`, { field: field.label, value: ownText(words, field, total) })];
  });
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
  if (of === null && field === 'color') return t('app.gantt.history.ownColor');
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
export function changedBesides(
  words: Words,
  { direction, settings }: Pick<Plan, 'direction' | 'settings'>,
  was: Task,
  now: Task,
): string | null {
  const statusName = (key: string | null) => {
    const known = settings.statuses.find((status) => status.key === key);
    return known && quoted(words, known.name);
  };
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
  const own = settings.fields
    .filter(({ key }) => JSON.stringify(was.fields[key] ?? null) !== JSON.stringify(now.fields[key] ?? null))
    .map(
      (field) => `${field.label}: ${ownText(words, field, now.fields[field.key]) || words.t('app.gantt.history.none')}`,
    );
  const said = differing.map(([field, of]) => {
    const now = (field === 'status' && statusName(of as string | null)) || value(words, field, of);
    return `${words.t(`app.gantt.history.field.${field}`)} ${now}`;
  });
  return [...said, ...own].join(', ') || null;
}

const quoted = ({ t }: Words, name: string | null): string =>
  name === null ? t('app.gantt.history.unnamed') : t('app.gantt.history.quoted', { text: name });

type Fields = HistoryEntry['plan'];
type FieldChange = Fields[number];

/** The plan's own fields in a history: `field:` and the field's key. */
const OWN = 'field:';

/** A value of an own field there. The field may be gone by now, so the value speaks for itself. */
function ownValue(words: Words, of: unknown, label: string | null | undefined): string {
  if (label) return label;
  if (Array.isArray(of) && of.length > 0) return of.map(plain).join(', ');
  if (of === null || of === '' || Array.isArray(of)) return words.t('app.gantt.history.none');
  if (typeof of === 'number') return new Intl.NumberFormat(words.tag, { maximumFractionDigits: 20 }).format(of);
  if (typeof of === 'string') return DAY.test(of) ? when(words, of) : of;
  return typeof of === 'boolean' ? value(words, 'own', of) : plain(of);
}

/** "Cost: 2,400 → 3,000". */
const ownChange = (words: Words, field: string, before: string, after: string): string =>
  words.t('app.gantt.history.own', { field, before, after });

const changes = (words: Words, fields: Fields, of: 'field' | 'planField' = 'field'): string =>
  fields
    .map((each) => {
      if (each.field.startsWith(OWN)) {
        const [before, after] = [
          ownValue(words, each.before, each.before_label),
          ownValue(words, each.after, each.after_label),
        ];
        return ownChange(words, each.label ?? each.field.slice(OWN.length), before, after);
      }
      // A status by its name now; one without says what it is by itself.
      const said = (of: unknown, label: string | null | undefined) =>
        label ? quoted(words, label) : value(words, each.field, of);
      return words.t('app.gantt.history.fromTo', {
        field: words.t(`app.gantt.history.${of}.${each.field}`),
        before: said(each.before, each.before_label),
        after: said(each.after, each.after_label),
      });
    })
    .join('; ');

/** One value of a field's or a status's definition. */
function partValue(words: Words, { field }: FieldChange, of: unknown): string {
  if (of !== null && field === 'type') return fieldTypeName(words.t, String(of));
  if (of !== null && field === 'category') return words.t(`app.gantt.status.${String(of)}`);
  if (Array.isArray(of)) return quoted(words, of.map(plain).join(', '));
  if (of !== null && typeof of === 'object') return JSON.stringify(of);
  return value(words, field, of);
}

/** What became of the plan's fields, statuses, totals or words. */
function settingsLine(words: Words, entry: HistoryEntry['settings'][number]): string {
  const { t } = words;
  const { part, fields } = entry;
  const at = `app.gantt.history.settings.${part}`;
  switch (part) {
    case 'field':
    case 'status': {
      const parts = fields.map((each) =>
        t('app.gantt.history.fromTo', {
          field: t(`app.gantt.history.part.${each.field}`),
          before: partValue(words, each, each.before),
          after: partValue(words, each, each.after),
        }),
      );
      return t(`${at}.${entry.change}`, { name: quoted(words, entry.name ?? entry.key), changes: parts.join('; ') });
    }
    case 'totals': {
      const kind = (of: unknown) =>
        of === null ? t('app.gantt.history.none') : t(`app.gantt.total.kind.${String(of)}`);
      const totals = fields.map((each) => ownChange(words, each.label ?? '', kind(each.before), kind(each.after)));
      return t(at, { changes: totals.join('; ') });
    }
    case 'words': {
      // The word itself, and for none of the plan's own the one of ours.
      const word = (each: FieldChange, of: unknown) => quoted(words, String(of ?? ourWord(t, each.field as Term)));
      const renamed = fields.map((each) => `${word(each, each.before)} → ${word(each, each.after)}`);
      return t(at, { changes: renamed.join('; ') });
    }
    case 'own_tasks':
      return t('app.gantt.history.settings.ownTasks', { on: fields[0]?.after === true ? 'yes' : 'no' });
  }
  return t(at);
}

/** What became of a marked period; one that came or went, with when it is. */
function periodLine(words: Words, { name, change, fields }: HistoryEntry['periods'][number]): string {
  const had = (field: string) => {
    const of = fields.find((each) => each.field === field);
    return String((change === 'added' ? of?.after : of?.before) ?? '');
  };
  const said =
    change === 'changed'
      ? { changes: changes(words, fields) }
      : { dates: periodDates(words, { start: had('start'), end: had('end'), last_day: had('last_day') }) };
  return words.t(`app.gantt.history.period.${change}`, { name: quoted(words, name), ...said });
}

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
  for (const period of entry.periods) lines.push(periodLine(words, period));
  const morePeriods = entry.period_count - entry.periods.length;
  if (morePeriods > 0) lines.push(t('app.gantt.history.morePeriods', { count: morePeriods }));
  if (entry.plan.length > 0) lines.push(`${changes(words, entry.plan, 'planField')}.`);
  for (const part of entry.settings) lines.push(settingsLine(words, part));
  return lines;
}
