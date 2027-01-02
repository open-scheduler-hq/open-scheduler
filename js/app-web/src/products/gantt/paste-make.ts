/**
 * What pasted rows become in the plan (M12 spec §5.1): tasks in the plan's own terms, each as it will be, with all that
 * can't be as it was given, and the one change that adds them. What is copied from another plan comes as the same tasks
 * (paste-own.ts). Nothing here needs a browser.
 */
import { instantOf } from '../times';
import { editorOf, OWN } from './chart-data';
import type { Operation, Settings, TaskLink } from './data';
import { WORKED_OUT } from './paste-columns';
import { cellsOf, MOST_ROWS, type Pasted, type PastedTask, type PastedValue, type Why } from './paste-read';
import type { Key } from './rows';
import { addDays } from './task-form';
import { duration, ownText, percent, type Words, when } from './words';

type Clock = Pick<Words, 'unit' | 'zone'>;
type Unit = Words['unit'];

/**
 * A task as it will be added. Its dates are the server's: a day plan's `end` is the day after its last one. A group has
 * only what is its own: its dates, length, progress, status and numbers come from what is in it.
 */
export interface NewTask {
  /** 0 at the top; at most one more than the one's before it. */
  level: number;
  /** Whether the next one is in it. */
  group: boolean;
  name: string;
  note: string;
  color: string | null;
  milestone: boolean;
  milestoneAt: 'start' | 'end';
  parked: boolean;
  fixed: boolean;
  /** It stays among those without a date. */
  unscheduled: boolean;
  /** Where it will stand; null where only the plan says that. */
  start: string | null;
  end: string | null;
  duration: number | null;
  /** What of these three is sent: two at most. */
  sends: Dates;
  deadline: string | null;
  status: string | null;
  progress: number | null;
  fields: Record<string, PastedValue>;
}

export interface Dates {
  start?: string;
  end?: string;
  duration?: number;
}

export interface NewLink {
  id: string;
  /** Their places among the tasks. */
  source: number;
  target: number;
  type: TaskLink['type'];
  lag: number;
}

/**
 * Something that isn't taken over, and why: as `readPasted` says it, or `before`, an end that isn't after its start;
 * `length`, another one than start and end make; `finished`, a progress that the status doesn't go with; `reached`, one
 * of a milestone that is neither 0 nor 100 %; `moment`, a length of a milestone; `locked`, a cell that nobody can type
 * into; `gone`, a line whose task was deleted meanwhile. With how many there are as their `text`: `norow`, lines with
 * no task left to go to, and `room`, those from this task on that one change has no room for.
 */
export interface Unread {
  /** As a spreadsheet counts them, from 1; null: in every row. */
  row: number | null;
  /** The task that the row is. */
  name: string | null;
  column: Key | null;
  text: string;
  why: Why | 'before' | 'length' | 'finished' | 'reached' | 'moment' | 'locked' | 'gone' | 'norow' | 'room';
}

export type Tell = (column: Key, why: Unread['why']) => void;

const MS = { day: 86_400_000, time: 60_000 } as const;
/** How long a task is that nothing else is said of, and at least. */
const SHORTEST = { day: 1, time: 5 } as const;

const later = (unit: Unit, at: string, by: number): string => {
  const moment = new Date(Date.parse(at) + by * MS[unit]).toISOString();
  return unit === 'day' ? moment.slice(0, 10) : moment;
};
export const lengthBetween = (unit: Unit, start: string, end: string): number =>
  (Date.parse(end) - Date.parse(start)) / MS[unit];

/** A date as it was read, as the server takes it: an end, and a time plan's deadline, have their last day in them. */
export function edgeOf({ unit, zone }: Clock, read: string, last: boolean): string {
  const [day = '', time] = read.split('T');
  if (unit === 'day') return last ? addDays(day, 1) : day;
  return time === undefined ? instantOf(last ? addDays(day, 1) : day, '00:00', zone) : instantOf(day, time, zone);
}

export const deadlineOf = (clock: Clock, read: string): string =>
  clock.unit === 'day' ? (read.split('T')[0] ?? '') : edgeOf(clock, read, true);

/**
 * Two of the three at most, and none that contradicts another: what does is told. `apart`: lengths were counted in
 * other days than the plan's, so that they needn't fit.
 */
export function agreed(unit: Unit, { start, end, duration }: Dates, tell: Tell, apart = false): Dates {
  const given = { ...(start !== undefined && { start }), ...(duration !== undefined && { duration }) };
  if (start === undefined || end === undefined) return { ...given, ...(end !== undefined && { end }) };
  const length = lengthBetween(unit, start, end);
  if (length < SHORTEST[unit]) {
    tell('end', 'before');
    return given;
  }
  if (duration !== undefined && duration !== length && !apart) tell('duration', 'length');
  return { start, end };
}

/** Where a task stands that is sent so. */
export function standing(unit: Unit, sends: Dates, milestone: boolean): Pick<NewTask, 'start' | 'end' | 'duration'> {
  const { start, end } = sends;
  if (start === undefined && end === undefined) {
    return { start: null, end: null, duration: milestone ? 0 : (sends.duration ?? null) };
  }
  // A day plan's milestone is on a day, whose end is where it stands.
  const extent = milestone ? (unit === 'day' ? 1 : 0) : (sends.duration ?? SHORTEST[unit]);
  const from = start ?? later(unit, end as string, -extent);
  const to = end ?? later(unit, from, extent);
  return { start: from, end: to, duration: milestone ? 0 : lengthBetween(unit, from, to) };
}

/** Whether a status goes with a progress: one that is `done` is at 100 %, and no other is. */
export const goesWith = ({ statuses }: Pick<Settings, 'statuses'>, status: string, progress: number): boolean =>
  (statuses.find(({ key }) => key === status)?.category === 'done') === (progress === 100);

/** Both as they can be together: what doesn't go with the status is told. */
export function inStep(
  settings: Settings,
  given: { status: string | null; progress: number | null; milestone: boolean },
  tell: Tell,
): Pick<NewTask, 'status' | 'progress'> {
  const { status, progress, milestone } = given;
  if (progress === null) return { status, progress };
  if (status !== null && !goesWith(settings, status, progress)) tell('progress', 'finished');
  else if (milestone && progress !== 0 && progress !== 100) tell('progress', 'reached');
  else return { status, progress };
  return { status, progress: null };
}

/** The keys of the number fields, which a group has the totals of. */
export const numbersOf = ({ fields }: Pick<Settings, 'fields'>): ReadonlySet<string> =>
  new Set(fields.flatMap(({ key, type }) => (type === 'number' ? [key] : [])));

const isOwn = (key: string): key is `field:${string}` => key.startsWith(OWN);

/** The row of each task that `readPasted` made of `text`. */
function rowsOf(text: string, { tasks, problems, header }: Pasted): number[] {
  const nameless = new Set(problems.flatMap(({ row, why }) => (why === 'name' ? [row] : [])));
  const filled = cellsOf(text.replaceAll('\0', '')).flatMap((cells, n) =>
    cells.some((cell) => cell.trim() !== '') ? [n + 1] : [],
  );
  const body = filled.slice(header ? 1 : 0).slice(0, MOST_ROWS);
  return body.filter((row) => !nameless.has(row)).slice(0, tasks.length);
}

/** What a group has too. */
const ownOf = ({ level, cells }: PastedTask, words: Words, group: boolean): NewTask => ({
  ...bare(level, String(cells.name ?? ''), group),
  parked: cells.parked === true,
  deadline: cells.deadline === undefined ? null : deadlineOf(words, String(cells.deadline)),
});

/** The values of the plan's own fields, without those of `but`. */
function fieldsOf(cells: PastedTask['cells'], but?: ReadonlySet<string>): NewTask['fields'] {
  const fields: NewTask['fields'] = {};
  for (const [key, value] of Object.entries(cells)) {
    const own = key.slice(OWN.length);
    if (isOwn(key) && value !== undefined && !but?.has(own)) fields[own] = value;
  }
  return fields;
}

/** A task of which only the name is known. */
export const bare = (level: number, name: string, group: boolean): NewTask => ({
  level,
  group,
  name,
  note: '',
  color: null,
  milestone: false,
  milestoneAt: 'end',
  parked: false,
  fixed: false,
  unscheduled: false,
  start: null,
  end: null,
  duration: null,
  sends: {},
  deadline: null,
  status: null,
  progress: null,
  fields: {},
});

function taskOf(
  given: PastedTask,
  words: Words,
  settings: Settings,
  how: { dated: boolean; apart: boolean; tell: Tell },
): NewTask {
  const { cells } = given;
  const { unit } = words;
  const length = cells.duration === undefined ? undefined : Number(cells.duration);
  const milestone = cells.milestone === true || length === 0;
  const start = cells.start === undefined ? undefined : edgeOf(words, String(cells.start), false);
  const end = cells.end === undefined ? undefined : edgeOf(words, String(cells.end), true);
  let sends: Dates;
  if (milestone) {
    if (length) how.tell('duration', 'moment');
    // It is where it's finished, if that is said; a day plan takes the day for it.
    const at = end === undefined ? start : unit === 'day' ? addDays(end, -1) : end;
    if (start !== undefined && at !== start) how.tell('start', 'moment');
    sends = at === undefined ? {} : { start: at };
  } else {
    const dates = {
      ...(start !== undefined && { start }),
      ...(end !== undefined && { end }),
      ...(length !== undefined && { duration: length }),
    };
    sends = agreed(unit, dates, how.tell, how.apart);
  }
  const status = typeof cells.status === 'string' ? cells.status : null;
  const progress = typeof cells.progress === 'number' ? cells.progress : null;
  return {
    ...ownOf(given, words, false),
    milestone,
    sends,
    ...standing(unit, sends, milestone),
    // Beside others with dates, one without is to have none yet.
    unscheduled: how.dated && sends.start === undefined && sends.end === undefined,
    ...inStep(settings, { status, progress, milestone }, how.tell),
    fields: fieldsOf(cells),
  };
}

export interface FromText {
  tasks: NewTask[];
  /** In the order of the rows; first what is about all of them. */
  problems: Unread[];
  /** The plan's columns that the text has, in the plan's order; of `settings` its own fields come last. */
  found: Key[];
  /** Those it has too, which the plan works out itself. */
  workedOut: Key[];
}

const ORDER: readonly Key[] = [
  'name',
  'start',
  'end',
  'duration',
  'progress',
  'status',
  'deadline',
  'parked',
  'milestone',
];

/** `pasted`: what `readPasted` made of `text` with all columns of the plan. */
export function fromText(pasted: Pasted, text: string, words: Words, settings: Settings): FromText {
  const rows = rowsOf(text, pasted);
  const names = new Map(pasted.tasks.map(({ cells }, n) => [rows[n], String(cells.name ?? '')]));
  const problems = pasted.problems.map((each): Unread => ({ ...each, name: names.get(each.row) ?? null }));
  const keys = new Set([
    ...pasted.tasks.flatMap(({ cells }) => Object.keys(cells) as Key[]),
    ...problems.flatMap(({ column }) => column ?? []),
  ]);
  const how = { dated: keys.has('start') || keys.has('end'), apart: pasted.workingDays };
  const numbers = numbersOf(settings);
  const tasks = pasted.tasks.map((given, n): NewTask => {
    const { cells } = given;
    if ((pasted.tasks[n + 1]?.level ?? 0) > given.level) {
      return { ...ownOf(given, words, true), fields: fieldsOf(cells, numbers) };
    }
    const tell: Tell = (column, why) => {
      const value = cells[column];
      const shown = typeof value === 'number' ? value : String(value ?? '');
      problems.push({
        row: rows[n] ?? null,
        name: String(cells.name ?? ''),
        column,
        text: said(words, column, shown),
        why,
      });
    };
    return taskOf(given, words, settings, { ...how, tell });
  });
  const all = ({ why, column }: Unread) =>
    why === 'rows' || (why === 'name' && column === 'name' && tasks.length === 0);
  return {
    tasks,
    problems: [
      ...problems.filter(all),
      ...problems.filter((each) => !all(each)).sort((a, b) => (a.row ?? 0) - (b.row ?? 0)),
    ],
    found: [
      ...ORDER.filter((key) => keys.has(key)),
      ...settings.fields.map(({ key }): Key => `field:${key}`).filter((key) => keys.has(key)),
    ],
    workedOut: WORKED_OUT.filter((key) => keys.has(key)),
  };
}

/** A value as it was read, in words. */
function said(words: Words, column: Key, value: string | number): string {
  if (column === 'duration') return duration(words, Number(value));
  if (column === 'progress') return percent(words, Number(value));
  const [day = '', time] = String(value).split('T');
  return time === undefined ? when(words, day) : when(words, instantOf(day, time, words.zone));
}

/** What a cell of the table says; `value` as the server has it. */
export function valueText(words: Words, settings: Settings, key: Key, value: unknown): string {
  if (value === null || value === undefined || value === '') return '';
  if (isOwn(key)) {
    const field = settings.fields.find((each) => OWN + each.key === key);
    return field ? ownText(words, field, value) : String(value);
  }
  switch (key) {
    case 'start':
    case 'deadline':
      return when(words, String(value));
    case 'end':
      return when(words, words.unit === 'day' ? addDays(String(value), -1) : String(value));
    case 'duration':
      return duration(words, Number(value));
    case 'progress':
      return percent(words, Number(value));
    case 'status':
      return settings.statuses.find((each) => each.key === value)?.name ?? String(value);
    case 'parked':
    case 'milestone':
      return value === true ? words.t('app.gantt.value.yes') : '';
  }
  return String(value);
}

/** A cell of the table that shows what will be made. */
export function cellText(words: Words, settings: Settings, task: NewTask, key: Key): string {
  if (isOwn(key)) return valueText(words, settings, key, task.fields[key.slice(OWN.length)]);
  if (task.unscheduled && key === 'start') return words.t('app.gantt.task.noDate');
  if (task.milestone && key === 'duration') return words.t('app.gantt.task.milestone');
  return valueText(words, settings, key, task[key as keyof NewTask]);
}

/** Whether people can type into a column of the chart's table, but for the name. */
export function isTyped(key: Key, { fields }: Pick<Settings, 'fields'>): boolean {
  if (!isOwn(key)) return ['start', 'end', 'duration', 'progress', 'status', 'deadline'].includes(key);
  const field = fields.find((each) => OWN + each.key === key);
  return field !== undefined && editorOf(field) !== undefined;
}

// The change

/** In the order they are named in. */
const DETAILS: readonly Detail[] = ['note', 'parked', 'fixed', 'milestone_at'];

/** As many operations as the server takes at once. */
export const MOST_OPERATIONS = 2000;

/**
 * What isn't taken over from another plan, or has no room in one change, and how often: a field that isn't here, or is
 * of another `kind`; a `choice` its field hasn't got; a `status` that isn't here, or is of another `category`, so that
 * the progress doesn't go with it; lengths in `hours` in a plan of days, and the `lag` of links alike.
 */
export interface Left {
  why: 'field' | 'kind' | 'choice' | 'status' | 'category' | 'hours' | 'lag' | 'details' | 'links';
  /** The field, the choice or the status, where it is about one. */
  name: string;
  /** The field a choice is of. */
  of?: string;
  /** What those without their `details` lack. */
  missing?: Detail[];
  count: number;
}

/** What a task can have that only a second operation adds. */
type Detail = 'note' | 'parked' | 'fixed' | 'milestone_at';

export interface Adding {
  operations: Operation[];
  /** Which task each of them is about. */
  about: number[];
  /** What has no room among them: all tasks are in, then what is parked or fixed, then the links, then the notes. */
  left: Left[];
}

/** `ids`: those the tasks get. `place`: in which group (null: none), and after which task there; without one, last. */
export function addOperations(
  tasks: readonly NewTask[],
  ids: readonly string[],
  place: { parent: string | null; after?: string },
  links: readonly NewLink[] = [],
): Adding {
  const id = (n: number) => ids[n] as string;
  const above: string[] = [];
  let after = place.after;
  const added = tasks.map((task, n): Operation => {
    above.length = task.level;
    const parent = above.at(-1) ?? place.parent;
    const top = task.level === 0 && after !== undefined ? { after_id: after } : {};
    if (task.level === 0 && after !== undefined) after = id(n);
    above.push(id(n));
    const { color, deadline, status, progress, fields, milestone, unscheduled } = task;
    return {
      op: 'task.add',
      id: id(n),
      ...(parent !== null && { parent_id: parent }),
      ...top,
      name: task.name,
      ...(milestone && { milestone }),
      ...task.sends,
      ...(unscheduled && { unscheduled }),
      ...(status !== null && { status }),
      ...(progress !== null && { progress }),
      ...(deadline !== null && { deadline }),
      ...(color !== null && { color }),
      ...(Object.keys(fields).length > 0 && { fields }),
    };
  });
  // What `task.add` doesn't take: no version of theirs can be old, as they come with the same change.
  const more = tasks.flatMap((task, n): { n: number; has: Partial<Record<Detail, unknown>> }[] => {
    const has = {
      ...(task.note !== '' && { note: task.note }),
      ...(task.parked && { parked: true }),
      ...(task.fixed && { fixed: true }),
      ...(task.milestone && task.milestoneAt === 'start' && { milestone_at: 'start' }),
    };
    return Object.keys(has).length > 0 ? [{ n, has }] : [];
  });
  // First what decides where a task stands, as links do too, and a note alone doesn't.
  const isNote = ({ has }: (typeof more)[number]) => Object.keys(has).join() === 'note';
  const [standing, notes] = [more.filter((each) => !isNote(each)), more.filter(isNote)];
  const room = Math.max(0, MOST_OPERATIONS - added.length);
  const stood = standing.slice(0, room);
  const tied = links.slice(0, room - stood.length);
  const noted = notes.slice(0, room - stood.length - tied.length);
  const detailed = [...stood, ...noted];
  const without = [...standing.slice(stood.length), ...notes.slice(noted.length)];
  const missing = DETAILS.filter((key) => without.some(({ has }) => key in has));
  const apart = links.length - tied.length;
  return {
    operations: [
      ...added,
      ...detailed.map(({ n, has }) => ({ op: 'task.change', id: id(n), version: 1, ...has }) as Operation),
      ...tied.map(
        ({ id: own, source, target, type, lag }): Operation => ({
          op: 'link.add',
          id: own,
          source_id: id(source),
          target_id: id(target),
          type,
          lag,
        }),
      ),
    ],
    about: [...tasks.keys(), ...detailed.map(({ n }) => n), ...tied.map(({ target }) => target)],
    left: [
      ...(without.length > 0 ? [{ why: 'details' as const, name: '', missing, count: without.length }] : []),
      ...(apart > 0 ? [{ why: 'links' as const, name: '', count: apart }] : []),
    ],
  };
}
