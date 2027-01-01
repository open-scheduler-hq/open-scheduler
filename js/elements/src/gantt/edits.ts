/** What the planner's hand did, as the element's events say it (M12 spec §3.5, §5.3), without Bryntum or the DOM. */
import { type Clock, length, momentMs, type Plan, STEP, shift, toDay, toText } from './model';
import type { Accepted } from './queue';
import type { GanttColumn, GanttLinkType, GanttTask, OsGanttEventMap } from './types';

export type Placed = Pick<OsGanttEventMap['os-gantt-place'], 'start' | 'end' | 'duration'>;
export type Move = Pick<OsGanttEventMap['os-gantt-move'], 'parentId' | 'afterId'>;

/**
 * A bar that was dragged (`start`), whose end was pulled (`end`), or its start (both, as the end stays). Undefined when
 * it's where it was. It keeps at least one step.
 */
export function placed(task: GanttTask, to: { start?: string; end?: string }, clock: Clock): Placed | undefined {
  const { start, end } = task;
  if (!start || !end) return undefined;
  const step = STEP[clock.unit];
  if (to.end === undefined) return to.start === undefined || to.start === start ? undefined : { start: to.start };
  if (to.start === undefined) {
    const least = shift(start, step, clock);
    const last = momentMs(to.end) < momentMs(least) ? least : to.end;
    return last === end ? undefined : { end: last, duration: length(start, last, clock) };
  }
  const latest = shift(end, -step, clock);
  const first = momentMs(to.start) > momentMs(latest) ? latest : to.start;
  return first === start ? undefined : { start: first, end, duration: length(first, end, clock) };
}

/** A link's type, from the ends of the two bars it was pulled from and to; dropped on a bar, it goes to its start. */
export function linkType(from: string | undefined, to: string | undefined): GanttLinkType {
  const atStart = (side: string | undefined) => side === 'start' || side === 'left';
  const atEnd = (side: string | undefined) => side === 'end' || side === 'right';
  return `${atStart(from) ? 's' : 'f'}${atEnd(to) ? 'f' : 's'}`;
}

export type Direction = 'in' | 'out' | 'up' | 'down';

/** Where a row goes by key: into the one above it, out of its group, up or down; undefined where it can't. */
export function moveBy(plan: Plan, id: string, how: Direction): Move | undefined {
  if (!plan.task(id)) return undefined;
  const parentId = plan.parent(id);
  const siblings = plan.children(parentId);
  const at = siblings.indexOf(id);
  const before = siblings[at - 1];
  const after = siblings[at + 1];
  switch (how) {
    case 'in':
      return before === undefined ? undefined : { parentId: before, afterId: plan.children(before).at(-1) ?? null };
    case 'out':
      return parentId === null ? undefined : { parentId: plan.parent(parentId), afterId: parentId };
    case 'up':
      return before === undefined ? undefined : { parentId, afterId: siblings[at - 2] ?? null };
    case 'down':
      return after === undefined ? undefined : { parentId, afterId: after };
  }
}

export type Where = 'before' | 'after' | 'into';

/** Where a row dropped on another goes; undefined into itself or what is below it, and where it already is. */
export function moveTo(plan: Plan, id: string, target: string, where: Where): Move | undefined {
  if (!plan.task(id) || !plan.task(target) || target === id || plan.above(target).includes(id)) return undefined;
  const parentId = where === 'into' ? target : plan.parent(target);
  const others = plan.children(parentId).filter((one) => one !== id);
  const afterId = {
    into: () => others.at(-1) ?? null,
    after: () => target,
    before: () => others[others.indexOf(target) - 1] ?? null,
  }[where]();
  const siblings = plan.children(parentId);
  const isAfter = siblings[siblings.indexOf(id) - 1] ?? null;
  return plan.parent(id) === parentId && isAfter === afterId ? undefined : { parentId, afterId };
}

/** The columns whose value is a moment of the plan, by the plan's clock; any other date is a day. */
const MOMENTS: readonly string[] = ['start', 'end'];

const whole = (value: number, step: number) => Math.max(step, Math.round(value / step) * step);

/** What a task always has: an emptied cell asks for nothing. Dates are taken away in the task's own form. */
const NEVER_EMPTY: readonly string[] = ['name', 'start', 'end', 'duration', 'progress'];

/** Whether the host is asked to take `value`. */
export function asksFor(key: string, value: string | number | null): boolean {
  return value !== null || !NEVER_EMPTY.includes(key);
}

/** 22 November 2033, which tells the order a field writes dates in. */
export const SAMPLE_DAY = new Date(2033, 10, 22);

/**
 * The day `text` names, in the order of `sample` (`SAMPLE_DAY` as the field writes it) or as `2027-02-19`; the year may
 * be short or left out. Null for anything else: a day that doesn't exist isn't taken for the next one that does.
 */
export function readDay(text: string, sample: string, thisYear: number): Date | null {
  const numbers = text.match(/\d+/g) ?? [];
  if (/\p{L}/u.test(text) || numbers.length < 2 || numbers.length > 3) return null;
  const iso = numbers[0]?.length === 4;
  const order = iso ? ['33', '11', '22'] : (sample.match(/\d+/g) ?? []).map((part) => part.slice(-2));
  const parts = numbers.length === 3 ? order : order.filter((part) => part !== '33');
  const named = (part: string) => Number(numbers[parts.indexOf(part)] ?? Number.NaN);
  const given = numbers.length === 3 ? numbers[parts.indexOf('33')] : String(thisYear);
  // Two digits or four: while 2027 is typed, it's the year 202 for a moment, which Bryntum's date picker can't take.
  if (!given || !/^(\d\d|[1-9]\d{3})$/.test(given)) return null;
  const year = Number(given);
  const [month, date] = [named('11'), named('22')];
  const day = new Date(year < 100 ? 2000 + year : year, month - 1, date);
  return day.getMonth() === month - 1 && day.getDate() === date ? day : null;
}

const MINUTES = { week: 10_080, day: 1440, hour: 60, minute: 1 } as const;
/** Lengths in words, as one types them in English and German: "2w", "3 Tage", "1 Std.", "30 min". */
const WORDS: readonly (readonly [RegExp, keyof typeof MINUTES])[] = [
  [/^(w|wks?|weeks?|wo|woche|wochen)$/, 'week'],
  [/^(d|days?|t|tage?|tagen)$/, 'day'],
  [/^(h|hrs?|hours?|std|stunden?)$/, 'hour'],
  [/^(m|mins?|minutes?|minuten?)$/, 'minute'],
];

/**
 * A length as people write it, in the plan's own step: "5", "2 weeks"; in a time plan "1:30", "90 min", "1 h 30" too,
 * and its plain number is hours, as in the task's form. Null for what is no length, and for hours in a day plan.
 */
export function readLength(text: string, { unit }: Clock): number | null {
  const given = text.trim().toLowerCase();
  const clock = /^(\d+):([0-5]\d)$/.exec(given);
  const parts = [...given.matchAll(/(\d+(?:[.,]\d+)?)\s*(\p{L}*)\.?[\s,]*/gu)];
  let minutes = 0;
  if (clock) {
    if (unit === 'day') return null;
    minutes = Number(clock[1]) * 60 + Number(clock[2]);
  } else {
    if (parts.map(([part]) => part).join('') !== given) return null;
    let before: keyof typeof MINUTES | undefined;
    for (const [n, [, amount = '', word = '']] of parts.entries()) {
      const named = WORDS.find(([words]) => words.test(word))?.[1];
      // "1 h 30": the minutes need no word after the hours.
      const meant = word === '' ? (n === 0 ? (unit === 'day' ? 'day' : 'hour') : before === 'hour' && 'minute') : named;
      if (!meant || (unit === 'day' && MINUTES[meant] < MINUTES.day)) return null;
      // The bigger first, each once; and nothing after a plain number.
      if (n > 0 && (!before || MINUTES[meant] >= MINUTES[before])) return null;
      minutes += Number(amount.replace(',', '.')) * MINUTES[meant];
      before = word === '' ? undefined : meant;
    }
  }
  if (minutes <= 0) return null;
  return whole(unit === 'day' ? minutes / MINUTES.day : minutes, STEP[unit]);
}

/** A length as its editor begins: "5", or a time plan's as "1:30". */
export const writeLength = (length: number, { unit }: Clock): string =>
  unit === 'day' ? String(length) : `${Math.floor(length / 60)}:${String(length % 60).padStart(2, '0')}`;

/** What a column's editor holds, as the event says it: a date as text, null for an emptied cell. */
export function typed(
  column: GanttColumn,
  value: unknown,
  clock: Clock,
  task?: Pick<GanttTask, 'milestone' | 'milestoneAt'>,
): string | number | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    if (clock.unit === 'time' && MOMENTS.includes(column.key)) return toText(value, clock);
    const day = toDay(value);
    // The cell shows the last day; `end` is the day after it, in the event as in a task. So is the moment of a
    // milestone at a day's end.
    const midnight = column.key === 'start' && task?.milestone && task.milestoneAt !== 'start';
    return column.key === 'end' || midnight ? shift(day, 1, clock) : day;
  }
  // Days and minutes are whole, and at least a step long.
  if (typeof value === 'number') return column.key === 'duration' ? whole(value, STEP[clock.unit]) : value;
  const text = String(value).trim();
  if (column.key === 'duration') return readLength(text, clock);
  return text === '' ? null : text;
}

/** The dates of a bar that was `placed`: one that was dragged keeps its length. */
export function landed(task: GanttTask, to: Placed, clock: Clock): Accepted {
  const start = to.start ?? task.start;
  if (to.end !== undefined) return { start, end: to.end, duration: to.duration ?? task.duration };
  if (!start || !task.start || !task.end) return { start };
  return { start, end: shift(start, length(task.start, task.end, clock), clock) };
}

/** What the plan keeps of a typed value when the host agrees to it and says no more: for dates, what goes with them. */
export function afterEdit(task: GanttTask, key: string, value: string | number | null, clock: Clock): Accepted {
  const { start, end } = task;
  switch (key) {
    case 'name':
      return { name: String(value ?? '') };
    case 'progress':
      return { progress: Number(value ?? 0) };
    case 'deadline':
      return { deadline: value === null ? null : String(value) };
    case 'start':
      return typeof value === 'string' ? landed(task, { start: value }, clock) : {};
    case 'end':
      if (typeof value !== 'string' || !start) return {};
      // Before its start: the host will say no, and until then the length stays what it was.
      if (momentMs(value) <= momentMs(start)) return { end: value };
      return { end: value, duration: length(start, value, clock) };
    case 'duration':
      if (typeof value !== 'number') return {};
      return start && end ? { end: shift(start, value, clock), duration: value } : { duration: value };
  }
  return { cells: { [key]: value === null ? '' : String(value) } };
}
