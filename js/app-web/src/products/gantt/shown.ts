/**
 * What a view makes of a plan on the page (M12 spec §5.1): which of its tasks have a row and in which order
 * (`rowsOf`), and the color of each bar with what that color says. Nothing here needs a browser.
 */
import type { Operation, Settings, Task, TaskLink } from './data';
import { type FieldDef, type Row, rowsOf, type ViewSettings } from './rows';
import { countOn, isWhole, PALETTE } from './view-state';
import type { Words } from './words';

export interface Shown {
  /** Null: every task, in the plan's own tree and order. */
  rows: readonly Row[] | null;
  /** How many the filter finds: not the groups that are only there for what is in them. */
  found: number;
  filtered: boolean;
  /** Under headings, in the place of the plan's groups. */
  grouped: boolean;
  /** Whether a task has a row. */
  has(id: string): boolean;
}

/** What a plan's store has of it. */
export type Plans = { tasks: readonly Task[]; settings: Settings };

/**
 * What `view` shows of a plan, calculated anew only for other tasks or other settings: the chart asks as soon as the
 * store has them, and the page again when it draws itself. The plan before is still known, as a change is told by both.
 */
export function shownBy(view: ViewSettings, words: Words): (plan: Plans) => Shown {
  const { t } = words;
  const headings = {
    empty: t('app.gantt.view.heading.empty'),
    yes: t('app.gantt.value.yes'),
    no: t('app.gantt.value.no'),
    critical: t('app.gantt.task.critical'),
    notCritical: t('app.gantt.view.heading.notCritical'),
    late: t('app.gantt.task.late'),
    notLate: t('app.gantt.view.heading.notLate'),
  };
  const filtered = countOn(view.filter) > 0;
  const grouped = view.groupBy !== null;
  const whole = isWhole(view);
  let last: readonly (Plans & { shown: Shown })[] = [];
  return ({ tasks, settings }) => {
    const known = last.find((each) => each.tasks === tasks && each.settings === settings);
    if (known) return known.shown;
    let shown: Shown = { rows: null, found: tasks.length, filtered, grouped, has: () => true };
    if (!whole) {
      const rows = rowsOf(tasks, view, { ...words, fields: settings.fields, statuses: settings.statuses, headings });
      const ids = new Set(rows.flatMap((row) => (row.kind === 'task' ? [row.task.id] : [])));
      const found = rows.filter((row) => row.kind === 'task' && !row.dimmed).length;
      shown = { rows, found, filtered, grouped, has: (id) => ids.has(id) };
    }
    last = [{ tasks, settings, shown }, ...last.slice(0, 1)];
    return shown;
  };
}

/**
 * The tasks in the groups `ids` that have no row. With headings in their place, the groups in them have none either:
 * only what is missing counts then.
 */
function unseenIn(ids: readonly string[], tasks: ReadonlyMap<string, Task>, shown: Shown): Set<string> {
  const found = new Set<string>();
  if (!shown.filtered) return found;
  const groups = new Set(ids);
  for (const task of tasks.values()) {
    if (shown.has(task.id) || (shown.grouped && task.group)) continue;
    for (let at = task.parent_id; at !== null; at = tasks.get(at)?.parent_id ?? null) {
      if (!groups.has(at)) continue;
      found.add(task.id);
      break;
    }
  }
  return found;
}

/** How many they are. */
export const hiddenIn = (ids: readonly string[], tasks: ReadonlyMap<string, Task>, shown: Shown): number =>
  unseenIn(ids, tasks, shown).size;

/** What a change of the reader's did: the plan before and after it, and the tasks that the server changed with it. */
export interface Done {
  operations: readonly Operation[];
  was: ReadonlyMap<string, Task>;
  now: ReadonlyMap<string, Task>;
  tasks: readonly Task[];
}

/** The task a change is about: of a link, the one it leads to. */
function subjectOf({ operations, now, was }: Done, links: readonly TaskLink[]): Task | undefined {
  for (const each of operations) {
    if (each.op.startsWith('task.') && 'id' in each) return now.get(each.id);
    const link = 'target_id' in each ? each : links.find(({ id }) => 'id' in each && each.id === id);
    const target = link && (now.get(link.target_id) ?? was.get(link.target_id));
    if (target) return target;
  }
  return undefined;
}

/**
 * What changed with a task and has no row: what is in the group that was moved or parked (`inside`: how many those
 * are), and what went to other dates through the links. Not a group that only spans what is in it. `links` as they were
 * before the change.
 */
export function changedUnseen(
  done: Done,
  links: readonly TaskLink[],
  shown: Shown,
): { task: Task; count: number; inside: number } | null {
  const { operations, was, now, tasks } = done;
  const task = subjectOf(done, links);
  if (!task || !shown.filtered) return null;
  const moved = operations.flatMap((each) =>
    each.op === 'task.move' || each.op === 'task.place' || (each.op === 'task.change' && 'parked' in each)
      ? [each.id]
      : [],
  );
  const own = new Set([task.id, ...operations.flatMap((each) => ('id' in each ? [each.id] : []))]);
  const unseen = unseenIn(moved, now, shown);
  const inside = unseen.size;
  for (const after of tasks) {
    const before = was.get(after.id);
    if (!before || after.group || own.has(after.id) || shown.has(after.id)) continue;
    if (before.start !== after.start || before.end !== after.end) unseen.add(after.id);
  }
  return unseen.size > 0 ? { task, count: unseen.size, inside } : null;
}

// Colors

export interface Meaning {
  key: string;
  color: string;
  label: string;
}

export interface Colors {
  /** Of a task's bar; null: the chart's own. */
  of(task: Task): string | null;
  /** What the colors say that are among `tasks`, in the plan's order. */
  meaning(tasks: readonly Task[]): Meaning[];
}

/** For what the color says nothing of, and red as the chart's own critical bars; both stand out in light and dark. */
const PLAIN = '#6b8099';
const CRITICAL = '#d9534f';

const ONE_CHOICE = (field: FieldDef) => field.type === 'select' && !field.multiple;

/** The fields a bar can have its color from: one color can say one choice, not several. */
export const coloring = (fields: readonly FieldDef[]): FieldDef[] => fields.filter(ONE_CHOICE);

/** A group has no color of the view's: its bar only spans what is in it. */
export function colorsOf(colorBy: ViewSettings['colorBy'], settings: Settings, { t }: Pick<Words, 't'>): Colors {
  const field = coloring(settings.fields).find(({ key }) => colorBy === `field:${key}`);
  if (colorBy !== 'status' && colorBy !== 'critical' && !field) return { of: (task) => task.color, meaning: () => [] };
  const meanings: Meaning[] = field
    ? [
        ...(field.options ?? []).map(({ value, label }, n) => ({
          key: value,
          color: PALETTE[n % PALETTE.length] ?? PLAIN,
          label,
        })),
        { key: '', color: PLAIN, label: t('app.gantt.view.heading.empty') },
      ]
    : colorBy === 'status'
      ? settings.statuses.map(({ key, color, name }) => ({ key, color, label: name }))
      : [
          { key: 'true', color: CRITICAL, label: t('app.gantt.task.critical') },
          { key: 'false', color: PLAIN, label: t('app.gantt.view.heading.notCritical') },
        ];
  const keyOf = (task: Task): string | null => {
    if (task.group) return null;
    if (field) return String(task.fields[field.key] ?? '');
    return colorBy === 'status' ? task.status : String(task.critical);
  };
  const colors = new Map(meanings.map(({ key, color }) => [key, color]));
  return {
    of: (task) => {
      // A color of its own wins over its status's, which it was given to stand out from.
      if (colorBy === 'status' && task.color) return task.color;
      const key = keyOf(task);
      return key === null ? null : (colors.get(key) ?? null);
    },
    meaning: (tasks) => {
      const there = new Set(tasks.map(keyOf));
      return meanings.filter(({ key }) => there.has(key));
    },
  };
}
