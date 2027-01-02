/**
 * Pasted cells for tasks that are there already (M12 spec §5.1): down the rows from the cell that has the focus, and to
 * its right, as one change. What takes nothing and what can't be read is told and left as it is, and so is a cell for
 * which nothing was copied. What one change has no room for is told with the task to go on from. Nothing here needs a
 * browser.
 */
import { OWN } from './chart-data';
import type { Operation, Settings, Task, TaskLink } from './data';
import { pasteColumns } from './paste-columns';
import {
  agreed,
  type Dates,
  deadlineOf,
  edgeOf,
  goesWith,
  isTyped,
  MOST_OPERATIONS,
  standing,
  type Tell,
  type Unread,
  valueText,
} from './paste-make';
import { type Asked, cellsOf, type Pasted, type PastedTask, readPasted } from './paste-read';
import { boundBy, insteadOf, isParked, isPinned, type RunsFrom, type Stand } from './paste-stands';
import type { Key } from './rows';
import type { Words } from './words';

/** The cell that has the focus, and the tasks that have a row, from the top down. */
export interface At {
  id: string;
  key: Key;
  rows: readonly string[];
}

export interface IntoCells {
  /** The tasks that are changed, each with what was in its cells and what will be. */
  rows: { task: Task; cells: { key: Key; before: string; after: string }[] }[];
  /** From the one that has the focus to the right. */
  columns: Key[];
  operations: Operation[];
  /** Which row each of them is about. */
  about: number[];
  problems: Unread[];
  /** How many cells change. */
  count: number;
  /** The tasks that won't be at their dates, as the plan doesn't run there. */
  held: string[];
  /** Whether a link holds one of those too: then it may be further on than where the plan puts it. */
  linked: boolean;
  /** Whether an empty cell stands for one that has something in it, and that stays. */
  blank: boolean;
  /** How dates and numbers were read. */
  read: Pick<Pasted, 'ambiguous' | 'dayFirst' | 'numbers'>;
}

/** The text's cells. A spreadsheet ends the last row as every other. */
function gridOf(text: string): string[][] {
  const rows = cellsOf(text);
  const last = rows.at(-1);
  return rows.length > 1 && last?.length === 1 && last[0] === '' ? rows.slice(0, -1) : rows;
}

/** Whether a text is one cell alone, and what it says. */
export function oneCell(text: string): string | null {
  const [first, ...rows] = gridOf(text);
  return rows.length === 0 && first?.length === 1 ? (first[0]?.trim() ?? null) : null;
}

const quoted = (cell: string): string => (/["\t\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell);

/** What a task's cell holds now, as the server has it. */
export const held = (task: Task, key: Key): unknown =>
  key.startsWith(OWN)
    ? task.fields[key.slice(OWN.length)]
    : key === 'status' && task.group
      ? null
      : task[key as 'name'];

/** Whether a cell of a column that can be typed into takes something for this task. */
function takes(task: Task, key: Key, { fields }: Settings): boolean {
  if (task.group) {
    const field = fields.find((each) => OWN + each.key === key);
    return key === 'deadline' || (field !== undefined && field.type !== 'number');
  }
  return !(task.milestone && (key === 'duration' || key === 'end'));
}

/**
 * Where a task is put by dates as they are sent. A new end alone leaves the start where it is, and a length alone both:
 * then it has no new date of its own.
 */
function putAt(unit: Words['unit'], task: Task, dates: Dates): { start: string; end: string } | null {
  if (dates.start === undefined && dates.end === undefined) return null;
  const from = dates.start === undefined && dates.duration === undefined ? task.start : null;
  const all = { duration: task.duration, ...dates, ...(from !== null && { start: from }) };
  const { start, end } = standing(unit, all, task.milestone);
  return start !== null && end !== null ? { start, end } : null;
}

/** What is sent of a task: where it's put, and what else changes. */
function operationsFor(task: Task, dates: Dates, values: ReadonlyMap<Key, unknown>): Operation[] {
  const at = { id: task.id, version: task.version };
  const fields = [...values].flatMap(([key, value]) =>
    key.startsWith(OWN) ? [[key.slice(OWN.length), value] as const] : [],
  );
  const own = [...values].filter(([key]) => !key.startsWith(OWN));
  return [
    ...(Object.keys(dates).length > 0 ? [{ op: 'task.place' as const, ...at, ...dates }] : []),
    ...(values.size > 0
      ? [
          {
            op: 'task.change' as const,
            ...at,
            ...Object.fromEntries(own),
            ...(fields.length > 0 && { fields: Object.fromEntries(fields) }),
          },
        ]
      : []),
  ];
}

/**
 * `shown`: the table's columns. Null: the text is none for these cells, as it has a header, is wider than the columns
 * that are left, or begins in one that nobody types into or in the name.
 */
export function intoCells(
  text: string,
  at: At,
  shown: readonly Key[],
  plan: RunsFrom & { byId: ReadonlyMap<string, Task>; links: readonly TaskLink[]; settings: Settings },
  words: Words,
  asked: Omit<Asked, 'header'> = {},
): IntoCells | null {
  const { settings, byId } = plan;
  const { unit } = words;
  const grid = gridOf(text);
  const width = grid.reduce((most, cells) => Math.max(most, cells.length), 0);
  const from = shown.indexOf(at.key);
  const first = at.rows.indexOf(at.id);
  if (from < 0 || first < 0 || !isTyped(at.key, settings) || from + width > shown.length) return null;
  const columns = shown.slice(from, from + width);
  const all = pasteColumns(words, settings, [], true);
  if (readPasted(text, all, words.tag).header) return null;

  const typed = columns.flatMap((key, n) => (isTyped(key, settings) ? [{ key, n }] : []));
  const known = new Map(all.map((column) => [column.key, column]));
  const name = known.get('name');
  // Each row gets a name, so that one without anything in it counts too.
  const lines = grid.map((cells) => ['-', ...typed.map(({ n }) => quoted(cells[n] ?? ''))].join('\t'));
  const pasted = readPasted(
    lines.join('\n'),
    [...(name ? [name] : []), ...typed.flatMap(({ key }) => known.get(key) ?? [])],
    words.tag,
    { ...asked, header: false },
  );
  const there = at.rows.slice(first);

  const result: Omit<IntoCells, 'problems' | 'count'> = {
    ...{ rows: [], columns, operations: [], about: [] },
    ...{ held: [], linked: false, blank: false, read: pasted },
  };
  const isBound = boundBy(plan.links, plan, byId);
  const problems: Unread[] = [];
  const unread = new Map<number, Unread[]>();
  for (const each of pasted.problems) unread.set(each.row, [...(unread.get(each.row) ?? []), { ...each, name: null }]);

  /** The first line that has no room. */
  let full = pasted.tasks.length;
  for (const [n, { cells }] of pasted.tasks.entries()) {
    const id = there[n];
    if (id === undefined) break;
    const task = byId.get(id);
    if (!task) {
      // Deleted meanwhile: the lines after it keep to their rows.
      const text = (grid[n] ?? []).filter((cell) => cell.trim() !== '').join(' ');
      if (text !== '') problems.push({ row: n + 1, name: null, column: null, text, why: 'gone' });
      continue;
    }
    const raw = (key: Key) => grid[n]?.[columns.indexOf(key)]?.trim() ?? '';
    const told: Unread[] = (unread.get(n + 1) ?? []).map((each) => ({ ...each, name: task.name }));
    const tell: Tell = (column, why) => told.push({ row: n + 1, name: task.name, column, text: raw(column), why });
    const given = new Map<Key, PastedTask['cells'][Key]>();
    for (const { key } of typed) {
      if (cells[key] === undefined) continue;
      if (takes(task, key, settings)) given.set(key, cells[key]);
      else tell(key, 'locked');
    }
    const dates = datesOf(task, given, words, tell);
    const values = valuesOf(task, given, words, settings, tell);
    const stand = standOf(task, dates, values);
    const changed = (key: Key, value: unknown) => {
      const [before, after] = [held(task, key), value].map((each) => valueText(words, settings, key, each));
      if (before === after) return [];
      // Where it will be, as the plan has no place for it where it was to be. With a link it may be further on.
      const date = stand && (key === 'start' || key === 'end') ? valueText(words, settings, key, stand[key]) : null;
      if (date !== null && isBound(task)) {
        const shown = words.t('app.gantt.paste.insteadLinked', { direction: plan.direction, date, text: after });
        return [{ key, before: '', after: shown }];
      }
      const shown = date === null ? after : words.t('app.gantt.paste.instead', { date, text: after });
      return [{ key, before: before === date ? '' : (before ?? ''), after: shown ?? '' }];
    };
    const moved = Object.entries(dates).flatMap(([key, value]) => changed(key as Key, value));
    const others = [...values].flatMap(([key, value]) => changed(key, value));
    const sent = new Map(others.flatMap(({ key }) => [[key, values.get(key)] as const]));
    const operations = operationsFor(task, moved.length > 0 ? dates : {}, sent);
    if (result.operations.length + operations.length > MOST_OPERATIONS) {
      full = n;
      break;
    }
    problems.push(...told);
    const isLeft = (key: Key) => takes(task, key, settings) && valueText(words, settings, key, held(task, key)) !== '';
    result.blank ||= typed.some(({ key }) => raw(key) === '' && isLeft(key));
    if (operations.length === 0) continue;
    const order = (key: Key) => columns.indexOf(key);
    result.about.push(...operations.map(() => result.rows.length));
    result.operations.push(...operations);
    result.rows.push({ task, cells: [...moved, ...others].sort((a, b) => order(a.key) - order(b.key)) });
    if (stand && moved.length > 0) {
      result.held.push(task.name);
      result.linked ||= isBound(task);
    }
  }

  const locked = columns.filter((key, n) => !isTyped(key, settings) && grid.some((cells) => cells[n]?.trim()));
  const room = Math.min(grid.length, there.length) - full;
  const norow = grid.length - there.length;
  const next = there.slice(full).find((id) => byId.has(id));
  return {
    ...result,
    // First what is about many of them: of a long list only the first ones are shown.
    problems: [
      ...locked.map((column): Unread => ({ row: null, name: null, column, text: '', why: 'locked' })),
      ...about(room, full, 'room', byId.get(next ?? '')?.name ?? ''),
      ...about(norow, there.length, 'norow', null),
      ...problems,
    ],
    count: result.rows.reduce((count, { cells }) => count + cells.length, 0),
  };

  function about(count: number, from: number, why: 'room' | 'norow', name: string | null): Unread[] {
    return count > 0 ? [{ row: from + 1, name, column: null, text: String(count), why }] : [];
  }

  /** Where the plan puts a task instead of at these dates; null: it can be there. */
  function standOf(task: Task, dates: Dates, values: ReadonlyMap<Key, unknown>): Stand | null {
    const put = putAt(unit, task, dates);
    const [status, progress] = [values.get('status'), values.get('progress')];
    // As the server keeps both in step: what is no longer done begins anew, and a progress brings its own status.
    const now = status !== undefined && task.progress === 100 ? 0 : task.progress;
    const pinned = isPinned(settings, {
      fixed: task.fixed,
      progress: typeof progress === 'number' ? progress : now,
      status: typeof status === 'string' ? status : progress === undefined ? task.status : null,
    });
    return put && !pinned && !isParked(task, byId) ? insteadOf(unit, plan, put) : null;
  }

  function datesOf(task: Task, given: ReadonlyMap<Key, unknown>, clock: Words, tell: Tell): Dates {
    const [start, end, length] = [given.get('start'), given.get('end'), given.get('duration')];
    if (length === 0) tell('duration', 'duration');
    const dates: Dates = {
      ...(start !== undefined && { start: edgeOf(clock, String(start), false) }),
      ...(end !== undefined && { end: edgeOf(clock, String(end), true) }),
      ...(length !== undefined && length !== 0 && { duration: Number(length) }),
    };
    if (task.milestone || dates.end === undefined || dates.start !== undefined || dates.duration !== undefined) {
      return task.milestone ? dates : agreed(unit, dates, tell);
    }
    // An end alone makes it longer or shorter from where it starts.
    const { start: _, ...alone } = agreed(unit, { ...dates, ...(task.start && { start: task.start }) }, tell);
    return alone;
  }

  function valuesOf(
    task: Task,
    given: ReadonlyMap<Key, unknown>,
    clock: Words,
    of: Settings,
    tell: Tell,
  ): Map<Key, unknown> {
    const values = new Map<Key, unknown>();
    for (const [key, value] of given) {
      if (key === 'deadline') values.set(key, deadlineOf(clock, String(value)));
      else if (key === 'progress' || key === 'status' || key.startsWith(OWN)) values.set(key, value);
    }
    const [status, progress] = [values.get('status'), values.get('progress')];
    if (typeof progress !== 'number') return values;
    if (typeof status === 'string' && !goesWith(of, status, progress)) {
      tell('progress', 'finished');
      values.delete('progress');
    } else if (task.milestone && progress !== 0 && progress !== 100) {
      tell('progress', 'reached');
      values.delete('progress');
    }
    return values;
  }
}
