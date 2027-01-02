/**
 * The plan as the chart needs it (M12 spec §3, §5.3): its dates and its tree. It knows no Bryntum and no DOM.
 *
 * Bryntum lays out Dates by their local fields, in whatever zone the reader is. So a day plan's day becomes the local
 * midnight of that date, and a time plan's instant the Date whose local fields show the plan's clock. Days never go
 * through `new Date(text)`, which reads them as UTC.
 */
import { dateFormat, formatLocale, fromWallClock, wallClock } from '@open-scheduler/core';
import type { Accepted, Batch } from './queue';
import type { GanttLink, GanttTask, GanttUnit } from './types';

/** How a plan counts, and by which clock. */
export interface Clock {
  unit: GanttUnit;
  /** The zone of a time plan; a day plan's days are the same in every zone. */
  zone: string;
}

const DAY = /^(\d{4})-(\d\d)-(\d\d)$/;
const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;

/** The smallest step of a drag and of a key, in the plan's unit: a day, or 5 minutes (spec §3.1). */
export const STEP: Readonly<Record<GanttUnit, number>> = { day: 1, time: 5 };

/** The day `text` as a naive number, at midnight UTC; undefined for anything else. */
function dayMs(text: string): number | undefined {
  const match = DAY.exec(text);
  if (!match) return undefined;
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return new Date(ms).toISOString().slice(0, 10) === text ? ms : undefined; // no 30 February
}

const dayText = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const instantText = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** A plan's moment as Bryntum's Date; null for none. */
export function toDate(text: string | null, clock: Clock): Date | null {
  if (!text) return null;
  const day = DAY.exec(text);
  if (day) {
    return dayMs(text) === undefined ? null : new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]));
  }
  if (clock.unit === 'day') return null;
  const instant = new Date(text);
  return Number.isNaN(instant.getTime()) ? null : wallClock(instant, clock.zone);
}

/** The day nearest to a Date's local fields: where the clocks change at midnight, a day begins at one. */
export function toDay(date: Date): string {
  return dayText(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate() + (date.getHours() >= 12 ? 1 : 0)));
}

/** Bryntum's Date as the plan writes it, on the plan's step. */
export function toText(date: Date, clock: Clock): string {
  if (clock.unit === 'day') return toDay(date);
  const step = STEP.time * MINUTE_MS;
  return instantText(Math.round(fromWallClock(date, clock.zone).getTime() / step) * step);
}

/** A view from `from` to `to`: the first and the last day it has something of; a time plan's as moments on its step. */
export function inView(from: Date, to: Date, clock: Clock): [string, string] {
  const step = STEP.time * MINUTE_MS;
  const text = (date: Date) =>
    clock.unit === 'day'
      ? dayText(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()))
      : instantText(Math.floor(fromWallClock(date, clock.zone).getTime() / step) * step);
  return [text(from), text(new Date(Math.max(+from, +to - 1)))];
}

/** A plan's moment as a number: milliseconds. */
export function momentMs(text: string): number {
  return dayMs(text) ?? new Date(text).getTime();
}

/** `text` moved by `units` of the plan: days, or minutes that pass. */
export function shift(text: string, units: number, clock: Clock): string {
  if (clock.unit === 'day') return dayText(momentMs(text) + units * DAY_MS);
  return instantText(momentMs(text) + units * MINUTE_MS);
}

/** A time plan's `text` moved on its clock: an evening stays one when the clocks change. */
export function shiftClock(
  text: string,
  { days = 0, hours = 0 }: { days?: number; hours?: number },
  clock: Clock,
): string {
  const at = toDate(text, clock);
  if (!at) return text;
  const [year, month, day] = [at.getFullYear(), at.getMonth(), at.getDate() + days];
  const to = new Date(year, month, day, at.getHours() + hours, at.getMinutes(), at.getSeconds());
  return instantText(fromWallClock(to, clock.zone).getTime());
}

/** How long it is from `start` to `end`, in the plan's unit. */
export function length(start: string, end: string, clock: Clock): number {
  return Math.round((momentMs(end) - momentMs(start)) / (clock.unit === 'day' ? DAY_MS : MINUTE_MS));
}

/** The last day before the exclusive `end`. */
export function lastDay(end: string): string {
  return dayText(momentMs(end) - DAY_MS);
}

const DATE: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' };

/** Whether the clock of `tag` says AM and PM. */
export const hasHalves = (tag: string) => dateFormat(tag, { hour: 'numeric' }).resolvedOptions().hour12 === true;

/** A day and a time: "8:00 AM", but "08:00" on a clock of 24 hours. */
const dayAndTime = (tag: string, clock: Clock) =>
  dateFormat(tag, { ...DATE, hour: hasHalves(tag) ? 'numeric' : '2-digit', minute: '2-digit', timeZone: clock.zone });

/** A moment for people: a day, or in a time plan a day and a time by the plan's clock. */
export function momentText(text: string, clock: Clock, locale: string): string {
  const tag = formatLocale(locale);
  if (DAY.test(text)) return dateFormat(tag, { ...DATE, timeZone: 'UTC' }).format(momentMs(text));
  return dayAndTime(tag, clock).format(momentMs(text));
}

/** From when to when a task runs, for people: its first and its last day, or its times; nothing without dates. */
export function spanText(
  task: Pick<GanttTask, 'start' | 'end' | 'milestone' | 'milestoneAt'>,
  clock: Clock,
  locale: string,
): string {
  const { start, end } = task;
  if (!start || !end) return '';
  const tag = formatLocale(locale);
  if (clock.unit === 'time') {
    if (task.milestone || start === end) return momentText(start, clock, locale);
    return dayAndTime(tag, clock).formatRange(momentMs(start), momentMs(end));
  }
  if (task.milestone) return momentText(milestoneDay(task), clock, locale);
  return dateFormat(tag, { ...DATE, timeZone: 'UTC' }).formatRange(momentMs(start), momentMs(lastDay(end)));
}

/** The day a milestone is on: one at a day's end stands at the next midnight (spec §3.2). */
export function milestoneDay(task: Pick<GanttTask, 'start' | 'milestoneAt'>): string {
  const at = task.start ?? '';
  return task.milestoneAt === 'start' ? at : lastDay(at);
}

/** The task as the hand left it, if the host agrees. */
export function withAccepted(task: GanttTask, { afterId: _, cells, ...rest }: Accepted): GanttTask {
  return { ...task, ...rest, ...(cells && { cells: { ...task.cells, ...cells } }) };
}

/**
 * Of rows that were at `places` (-1: not there yet) and are to be in this order, as many as can stay where they are
 * while the others go to their places around them: a longest rising run. Gives where they are in the list.
 */
export function rising(places: readonly number[]): Set<number> {
  /** For runs of each length, where the one ends that ends lowest; and what comes before each in its run. */
  const ends: number[] = [];
  const before: number[] = [];
  for (const [at, place] of places.entries()) {
    if (place < 0) continue;
    let [low, high] = [0, ends.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((places[ends[middle] ?? 0] ?? 0) < place) low = middle + 1;
      else high = middle;
    }
    before[at] = ends[low - 1] ?? -1;
    ends[low] = at;
  }
  const stay = new Set<number>();
  for (let at = ends.at(-1) ?? -1; at >= 0; at = before[at] ?? -1) stay.add(at);
  return stay;
}

/** A heading is nobody's to change, whatever its host says. */
const taken = (task: GanttTask): GanttTask => (task.heading && task.editable ? { ...task, editable: false } : task);

/** What a change of the plan means for the chart. */
export interface PlanDiff {
  /** Another plan altogether: everything is drawn anew. */
  fresh: boolean;
  /** Tasks whose row or bar is to be drawn again. */
  changed: string[];
  /** In an order in which each group comes before what is in it. */
  added: string[];
  removed: string[];
  /** The groups (null: the top) with other tasks in them, or in another order. */
  arranged: (string | null)[];
  linksChanged: string[];
  linksRemoved: string[];
}

type Children = Map<string | null, string[]>;
const NONE: readonly string[] = [];

/** The tasks and links the host gave last, and the tasks' tree. */
export class Plan {
  #tasks = new Map<string, GanttTask>();
  /** The same before the last change. */
  #before: ReadonlyMap<string, GanttTask> = new Map();
  #links = new Map<string, GanttLink>();
  #children: Children = new Map();
  #parents = new Map<string, string | null>();

  task(id: string): GanttTask | undefined {
    return this.#tasks.get(id);
  }

  /** A task that the last change took out, as it was. */
  gone(id: string): GanttTask | undefined {
    return this.#tasks.has(id) ? undefined : this.#before.get(id);
  }

  /** A link that is drawn: both its ends are in the plan. */
  link(id: string): GanttLink | undefined {
    const link = this.#links.get(id);
    return link && this.#stands(link) ? link : undefined;
  }

  tasks(): IterableIterator<GanttTask> {
    return this.#tasks.values();
  }

  links(): GanttLink[] {
    return [...this.#links.values()].filter((link) => this.#stands(link));
  }

  children(parent: string | null): readonly string[] {
    return this.#children.get(parent) ?? NONE;
  }

  parent(id: string): string | null {
    return this.#parents.get(id) ?? null;
  }

  /** The groups `id` is in, the nearest first. */
  above(id: string): string[] {
    const groups: string[] = [];
    for (let at = this.parent(id); at !== null; at = this.parent(at)) groups.push(at);
    return groups;
  }

  /** Where it stands in the plan, such as 1.2. */
  numberOf(id: string): string {
    return [id, ...this.above(id)]
      .map((one) => this.children(this.parent(one)).indexOf(one) + 1)
      .reverse()
      .join('.');
  }

  /** From its earliest to its latest moment, deadlines included; undefined without any. */
  reach(clock: Clock): [string, string] | undefined {
    const moments: string[] = [];
    for (const { start, end, deadline } of this.#tasks.values()) {
      if (start) moments.push(start);
      if (end) moments.push(end);
      if (deadline) moments.push(deadlineEnd(deadline, clock));
    }
    const known = moments.filter((text) => !Number.isNaN(momentMs(text)));
    const first = known[0];
    if (first === undefined) return undefined;
    return known.reduce<[string, string]>(
      ([from, to], text) => [momentMs(text) < momentMs(from) ? text : from, momentMs(text) > momentMs(to) ? text : to],
      [first, first],
    );
  }

  /** Takes a batch of changes, and says what of it shows. */
  change(batch: Batch): PlanDiff {
    const { tasks: oldTasks, links: oldLinks, children: oldChildren } = this.#now();
    const tasks = batch.allTasks ? new Map(batch.allTasks.map((task) => [task.id, taken(task)])) : new Map(oldTasks);
    const links = batch.allLinks ? new Map(batch.allLinks.map((link) => [link.id, link])) : new Map(oldLinks);

    for (const [id, task] of batch.tasks) tasks.set(id, taken(task));
    // What the host agreed to counts before the deletions: a row moved into a deleted group goes with it, and one
    // moved out of it stays.
    const moved: [string, string | null][] = [];
    const again = new Set<string>();
    for (const [id, accepted] of batch.settled) {
      const task = tasks.get(id);
      if (!task) continue; // deleted meanwhile, and not added back
      again.add(id);
      if (!accepted) continue;
      tasks.set(id, withAccepted(task, accepted));
      if (accepted.afterId !== undefined) moved.push([id, accepted.afterId]);
    }
    // A deleted group takes with it what is in it now.
    for (let gone = [...batch.deletedTasks]; gone.length > 0; ) {
      for (const id of gone) tasks.delete(id);
      const groups = new Set(gone);
      gone = [...tasks.values()]
        .filter(({ parentId }) => parentId !== null && groups.has(parentId))
        .map(({ id }) => id);
    }
    for (const id of batch.deletedLinks) links.delete(id);
    for (const [id, link] of batch.links) links.set(id, link);

    this.#before = oldTasks;
    this.#tasks = tasks;
    this.#links = links;
    this.#arrange();
    for (const [id, afterId] of moved) if (tasks.has(id)) this.#putAfter(id, afterId);

    const fresh =
      oldTasks.size === 0 || (batch.allTasks !== undefined && ![...tasks.keys()].some((id) => oldTasks.has(id)));
    const drawn = (from: Map<string, GanttTask>, link: GanttLink | undefined) =>
      link !== undefined && from.has(link.source) && from.has(link.target);
    const removed = [...oldTasks.keys()].filter((id) => !tasks.has(id));
    for (const id of removed) {
      // The links of a deleted task go with it: nobody could delete them later.
      for (const link of links.values()) {
        if (!batch.links.has(link.id) && !batch.allLinks && (link.source === id || link.target === id))
          links.delete(link.id);
      }
    }
    return {
      fresh,
      changed: [...oldTasks.keys()].filter(
        (id) => tasks.has(id) && (again.has(id) || !same(oldTasks.get(id), tasks.get(id))),
      ),
      added: this.#inOrder().filter((id) => !oldTasks.has(id)),
      removed,
      arranged: [...new Set([...oldChildren.keys(), ...this.#children.keys()])].filter(
        (parent) =>
          (parent === null || tasks.has(parent)) &&
          (oldChildren.get(parent) ?? NONE).join('\n') !== this.children(parent).join('\n'),
      ),
      linksChanged: [...links.values()]
        .filter(
          (link) =>
            drawn(tasks, link) && !(drawn(oldTasks, oldLinks.get(link.id)) && same(oldLinks.get(link.id), link)),
        )
        .map((link) => link.id),
      linksRemoved: [...oldLinks.values()]
        .filter((link) => drawn(oldTasks, link) && !drawn(tasks, links.get(link.id)))
        .map((link) => link.id),
    };
  }

  #now() {
    return { tasks: this.#tasks, links: this.#links, children: this.#children };
  }

  #stands(link: GanttLink): boolean {
    return this.#tasks.has(link.source) && this.#tasks.has(link.target);
  }

  /** Builds the tree. A task whose group isn't there, or is below itself, shows at the top rather than not at all. */
  #arrange(): void {
    const parents = new Map<string, string | null>();
    for (const { id, parentId } of this.#tasks.values()) {
      parents.set(id, parentId !== null && parentId !== id && this.#tasks.has(parentId) ? parentId : null);
    }
    for (const id of parents.keys()) {
      const seen = new Set<string>();
      for (let at: string | null = id; at !== null; at = parents.get(at) ?? null) {
        if (seen.has(at)) {
          parents.set(id, null);
          break;
        }
        seen.add(at);
      }
    }
    const children: Children = new Map();
    for (const [id, parent] of parents) {
      const siblings = children.get(parent);
      if (siblings) siblings.push(id);
      else children.set(parent, [id]);
    }
    const place = (id: string) => this.#tasks.get(id)?.position ?? Number.POSITIVE_INFINITY;
    for (const siblings of children.values()) {
      siblings.sort((a, b) => (place(a) === place(b) ? 0 : place(a) - place(b)));
    }
    this.#parents = parents;
    this.#children = children;
  }

  /** Puts a row after `afterId`, or first, and keeps it there: by its `position`, or its place in the list. */
  #putAfter(id: string, afterId: string | null): void {
    const siblings = this.children(this.parent(id)).filter((one) => one !== id);
    const at = afterId === null ? 0 : siblings.indexOf(afterId) + 1;
    siblings.splice(at, 0, id);
    const numbered = siblings.some((one) => this.#tasks.get(one)?.position !== undefined);
    const order = new Map<string, GanttTask>();
    const inPlace = new Set(siblings);
    const queue = [...siblings];
    for (const [one, task] of this.#tasks) {
      const next = inPlace.has(one) ? (queue.shift() ?? one) : one;
      const known = this.#tasks.get(next) ?? task;
      order.set(next, numbered && inPlace.has(next) ? { ...known, position: siblings.indexOf(next) } : known);
    }
    this.#tasks = order;
    this.#arrange();
  }

  #inOrder(): string[] {
    const all: string[] = [];
    const visit = (parent: string | null) => {
      for (const id of this.children(parent)) {
        all.push(id);
        visit(id);
      }
    };
    visit(null);
    return all;
  }
}

/** The moment a deadline is over: in a day plan the end of its day. */
export function deadlineEnd(deadline: string, clock: Clock): string {
  return clock.unit === 'day' || DAY.test(deadline) ? dayText(momentMs(deadline) + DAY_MS) : deadline;
}

/** Whether two tasks or links say the same. */
function same(a: object | undefined, b: object | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const [one, other] = [a as Record<string, unknown>, b as Record<string, unknown>];
  for (const key of new Set([...Object.keys(one), ...Object.keys(other)])) {
    const [x, y] = [one[key], other[key]];
    if (Object.is(x, y)) continue;
    if (x && y && typeof x === 'object' && typeof y === 'object' && same(x, y)) continue;
    return false;
  }
  return true;
}
