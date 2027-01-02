/**
 * Copied tasks as text (M12 spec §5.1): a header and a line for each, tabs between the cells, for a spreadsheet, and
 * `readPasted` reads them back the same. Beside it stands our own format, in which the links among the tasks survive;
 * `readOwn` takes it from a clipboard, which anything can have written, and only if all of it is right.
 * Nothing here needs a browser.
 *
 * As in the CSV exports, a text that a spreadsheet would run as a formula begins with a `'`. Days are written as the
 * language does where a spreadsheet takes that for a day: `01.03.2027` in German, else `2027-03-01`.
 */
import { messageLanguage } from '@open-scheduler/core';
import { guardCell } from '../../people/csv';
import { localOf } from '../times';
import type { Task, TaskLink } from './data';
import { LONGEST_NAME, LONGEST_TEXT, MOST_DAYS, MOST_NUMBER, MOST_ROWS, markIn, type PasteColumn } from './paste-read';
import { isDay, isKey, nearest, type PlanTask, type Value, valueReader } from './rows';
import type { Words } from './words';

/** The plan that tasks are copied from, as the page has it. */
export interface CopiedFrom extends Pick<Words, 'unit' | 'zone' | 'today'> {
  links: readonly TaskLink[];
  /** All of its tasks, in any order. */
  byId: ReadonlyMap<string, Task>;
  /** What a cell says for yes and no; `readPasted` knows the English and German words. */
  says: Record<'yes' | 'no', string>;
}

/** What people enter of a task; the plan calculates the rest anew. */
const ENTERED = [
  'name',
  'note',
  'milestone',
  'milestone_at',
  'duration',
  'start',
  'end',
  'bound',
  'fixed',
  'unscheduled',
  'parked',
  'deadline',
  'status',
  'progress',
  'color',
] as const satisfies readonly (keyof Task)[];

export interface CopiedTask extends Pick<Task, (typeof ENTERED)[number]> {
  /** Its id where it was copied, which `links` and `parent_id` name. */
  id: string;
  /** The copied group next above it; null: none. */
  parent_id: string | null;
  /** Without what isn't plain, a plugin's values say. */
  fields: Record<string, FieldValue>;
}

type FieldValue = string | number | boolean | string[];

/** Our own format, as `writeCopied` writes and `readOwn` reads it. */
export interface Copied {
  format: 'open-scheduler.gantt';
  version: 1;
  unit: Words['unit'];
  /** What the statuses and fields are called there, as another plan may have others by the same keys. */
  columns: readonly PasteColumn[];
  tasks: CopiedTask[];
  links: Pick<TaskLink, 'source_id' | 'target_id' | 'type' | 'lag'>[];
}

/** Guarded as the exports do. One that begins like a guarded text gets a `'` more: reading it takes that one away. */
function guarded(value: string): string {
  const text = value.replace(/\r\n?/g, '\n');
  return /^'+[=+\-@\t]/.test(text) ? `'${text}` : guardCell(text);
}

/**
 * As the exports quote text (`writeCsv`): also for a spreadsheet that splits it at a comma or a semicolon and would run
 * what follows. A number with a comma stays one.
 */
const quoted = (text: string): string =>
  /[",;\t\r\n]/.test(text) && !/^-?\d+(?:,\d+)?$/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;

/** Several choices, `; ` between them. One that has a `;` itself stands in quotes, as does one that begins with any. */
const several = (labels: readonly string[]): string =>
  labels.map((label) => (/[;\r\n]|^\s*"/.test(label) ? `"${label.replaceAll('"', '""')}"` : label)).join('; ');

const isMoment = (value: string): boolean =>
  /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(value) && !Number.isNaN(Date.parse(value));

/** Hours and minutes: a spreadsheet can add them up. Slack may be less than none. */
function clock(minutes: number): string {
  const length = Math.abs(minutes);
  return `${minutes < 0 ? '-' : ''}${Math.floor(length / 60)}:${String(length % 60).padStart(2, '0')}`;
}

/** Says a value as a cell's text, without quotes; a moment by the clock of `zone`. What isn't of its column's kind is a
 * text like any other, guarded. */
function cellWriter(
  locale: string,
  { zone, says }: Pick<CopiedFrom, 'zone' | 'says'>,
): (value: Value, column: PasteColumn) => string {
  const german = messageLanguage(locale) === 'de';
  const mark = markIn(locale);
  // Never an exponent, nor marks between thousands.
  const numbers = new Intl.NumberFormat('en', { useGrouping: false, maximumFractionDigits: 20 });
  return (value, column) => {
    if (value === null) return '';
    switch (column.type) {
      case 'number':
        if (typeof value === 'number') return numbers.format(value).replace('.', mark);
        break;
      case 'percent':
        if (typeof value === 'number') return `${value}%`;
        break;
      case 'duration':
        if (typeof value === 'number') return column.times ? guarded(clock(value)) : String(value);
        break;
      case 'boolean':
        if (typeof value === 'boolean') return value ? says.yes : says.no;
        break;
      case 'date': {
        if (typeof value !== 'string' || !(isDay(value) || isMoment(value))) break;
        const { day, time } = isDay(value) ? { day: value, time: null } : localOf(value, zone);
        const shown = german ? day.split('-').reverse().join('.') : day;
        return time === null ? shown : `${shown} ${time}`;
      }
      case 'select': {
        const label = (one: string) => column.options?.find((option) => option.value === one)?.label ?? one;
        return guarded(Array.isArray(value) ? several(value.map(label)) : label(String(value)));
      }
    }
    return guarded(Array.isArray(value) ? several(value) : String(value));
  };
}

/**
 * `tasks`: those copied, in the table's order. `columns`: in the order to write them, the name among them, which its
 * level's spaces stand before. The outline number isn't written: a spreadsheet makes a day or a decimal of `1.2`, and
 * the spaces say the same.
 */
export function writeCopied(
  tasks: readonly PlanTask[],
  columns: readonly PasteColumn[],
  locale: string,
  from: CopiedFrom,
): { text: string; own: string } {
  const copied = new Set(tasks.map((task) => task.id));
  const nearestCopied = nearest(from.byId, (task) => (copied.has(task.id) ? task.id : undefined));
  /** The copied group next above a task. */
  const groupOf = (task: Task): string | null => {
    const group = from.byId.get(task.parent_id ?? '');
    return group ? nearestCopied(group) : null;
  };
  const written = columns.filter((column) => column.key !== 'number');
  const read = valueReader([...from.byId.values()], from);
  const say = cellWriter(locale, from);
  const levels = new Map<string, number>();
  const lines = tasks.map((task) => {
    const group = groupOf(task);
    const level = group === null ? 0 : (levels.get(group) ?? 0) + 1;
    levels.set(task.id, level);
    return written.map((column) => {
      const text = say(read(task, column.key), column);
      return quoted(column.key === 'name' ? '  '.repeat(level) + text : text);
    });
  });
  const header = written.map((column) => quoted(guarded(column.label)));
  const own: Copied = {
    format: 'open-scheduler.gantt',
    version: 1,
    unit: from.unit,
    columns: columns.map(({ key, label, type, options, multiple, times }) => {
      const choices = options?.map((option) => ({ value: option.value, label: option.label }));
      return { key, label, type, options: choices, multiple, times };
    }),
    tasks: tasks.map((task) => ({
      ...(Object.fromEntries(ENTERED.map((key) => [key, task[key]])) as Pick<Task, (typeof ENTERED)[number]>),
      id: task.id,
      parent_id: groupOf(task),
      fields: Object.fromEntries(
        Object.entries(task.fields ?? {}).filter((entry): entry is [string, FieldValue] => isFieldValue(entry[1])),
      ),
    })),
    links: from.links
      .filter((link) => copied.has(link.source_id) && copied.has(link.target_id))
      .map(({ source_id, target_id, type, lag }) => ({ source_id, target_id, type, lag })),
  };
  return { text: [header, ...lines].map((cells) => cells.join('\t')).join('\n'), own: JSON.stringify(own) };
}

type Check = (value: unknown) => boolean;

const oneOf =
  (...these: readonly unknown[]): Check =>
  (value) =>
    these.includes(value);
const isFlag = oneOf(true, false);
const maybe =
  (check: Check): Check =>
  (value) =>
    value === null || check(value);
const listOf =
  (check: Check, most: number): Check =>
  (value) =>
    Array.isArray(value) && value.length <= most && value.every(check);
const whole =
  (least: number, most: number): Check =>
  (value) =>
    Number.isInteger(value) && Number(value) >= least && Number(value) <= most;

/** A text of `most` characters, an emoji being one, as the server counts. It stores neither NUL nor half an emoji. */
const textUpTo =
  (most: number): Check =>
  (value) =>
    typeof value === 'string' &&
    value.length <= 2 * most &&
    (value.length <= most || [...value].length <= most) &&
    !value.includes('\0') &&
    !/\p{Surrogate}/u.test(value);
const filledUpTo = (most: number): Check => {
  const fits = textUpTo(most);
  return (value) => fits(value) && String(value).trim() !== '';
};

/** An object with all of `parts`, maybe `more`, and nothing else: no `__proto__` either, which JSON can have. */
const shaped =
  (parts: Readonly<Record<string, Check>>, more: Readonly<Record<string, Check>> = {}): Check =>
  (value) => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
    return (
      Object.keys(parts).every((key) => Object.hasOwn(value, key)) &&
      Object.entries(value).every(([key, part]) => {
        const check = Object.hasOwn(parts, key) ? parts[key] : Object.hasOwn(more, key) ? more[key] : undefined;
        return check?.(part) ?? false;
      })
    );
  };

// The server's limits (M12 spec §4.3).
const [MOST_FIELDS, MOST_OPTIONS, MOST_LINKS] = [50, 200, 10_000];
/** More than 2,000 tasks can have: a plan's notes and own texts are 2,000,000 characters at most. */
const LONGEST_OWN = 20_000_000;

const isId: Check = (value) => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
const isOption = filledUpTo(200);
const isLongText = textUpTo(LONGEST_TEXT);
const isOptions = listOf(isOption, MOST_OPTIONS);
const isFieldValue = (value: unknown): value is FieldValue =>
  typeof value === 'number' ? Math.abs(value) <= MOST_NUMBER : isFlag(value) || isLongText(value) || isOptions(value);

const isFields: Check = (value) => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return entries.length <= MOST_FIELDS && entries.every(([key, one]) => isKey(`field:${key}`) && isFieldValue(one));
};

/** A day plan's day, or a time plan's moment in UTC, in its steps of five minutes; 2200 begins as the last end. */
const dateIn =
  (unit: Words['unit']): Check =>
  (value) => {
    if (typeof value !== 'string' || value.length > 20) return false;
    const [day = '', time] = unit === 'day' ? [value] : [value.slice(0, 10), value.slice(10)];
    if (time !== undefined && !/^T(?:[01]\d|2[0-3]):[0-5][05]:00Z$/.test(time)) return false;
    return isDay(day) && day >= '1970-01-01' && day <= '2200-01-01';
  };

const isColumn = shaped(
  {
    key: (value) => typeof value === 'string' && isKey(value),
    label: filledUpTo(200),
    type: oneOf('text', 'number', 'percent', 'date', 'duration', 'select', 'boolean'),
  },
  { options: listOf(shaped({ value: isOption, label: isOption }), MOST_OPTIONS), multiple: isFlag, times: isFlag },
);

function copiedIn(unit: Words['unit']): (value: unknown) => value is Copied {
  const isDate = maybe(dateIn(unit));
  const longest = MOST_DAYS * (unit === 'day' ? 1 : 24 * 60);
  const parts: Record<keyof CopiedTask, Check> = {
    id: isId,
    parent_id: maybe(isId),
    name: filledUpTo(LONGEST_NAME),
    note: isLongText,
    milestone: isFlag,
    milestone_at: oneOf('start', 'end'),
    duration: whole(0, longest),
    start: isDate,
    end: isDate,
    bound: isDate,
    fixed: isFlag,
    unscheduled: isFlag,
    parked: isFlag,
    deadline: isDate,
    status: maybe(filledUpTo(64)),
    progress: whole(0, 100),
    color: maybe((value) => typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value)),
    fields: isFields,
  };
  const link = shaped({
    source_id: isId,
    target_id: isId,
    type: oneOf('fs', 'ss', 'ff', 'sf'),
    lag: whole(-longest, longest),
  });
  const copied = shaped({
    format: oneOf('open-scheduler.gantt'),
    version: oneOf(1),
    unit: oneOf(unit),
    columns: listOf(isColumn, 100),
    tasks: listOf(shaped(parts), MOST_ROWS),
    links: listOf(link, MOST_LINKS),
  } satisfies Record<keyof Copied, Check>);
  return (value): value is Copied => copied(value);
}
const isCopied = { day: copiedIn('day'), time: copiedIn('time') };

/**
 * What `writeCopied` gave as `own`; null for anything else, whoever wrote it. Each task is there once and after the
 * group it's in, so there is no circle among them; each link is between two of them. What the plan it goes into says to
 * it, its statuses, fields and circles of links, is for the server.
 */
export function readOwn(text: string): Copied | null {
  if (text.length > LONGEST_OWN) return null;
  let copied: unknown;
  try {
    copied = JSON.parse(text);
  } catch {
    return null; // no JSON, or nested too deep for it
  }
  if (!isCopied.day(copied) && !isCopied.time(copied)) return null;
  const ids = new Set<string>();
  for (const { id, parent_id } of copied.tasks) {
    if (ids.has(id) || (parent_id !== null && !ids.has(parent_id))) return null;
    ids.add(id);
  }
  const pairs = new Set<string>();
  for (const { source_id, target_id } of copied.links) {
    if (source_id === target_id || !ids.has(source_id) || !ids.has(target_id)) return null;
    pairs.add(`${source_id} ${target_id}`);
  }
  const keys = new Set(copied.columns.map(({ key }) => key));
  return pairs.size === copied.links.length && keys.size === copied.columns.length ? copied : null;
}
