/**
 * What a person chose to see of a plan (M12 spec §5.1): one of the plan's views, or all its tasks as they are, and what
 * they changed in it since. Only the parts that differ from the saved view are kept, in the person's own browser: what
 * somebody else saves in a shared view meanwhile comes in beside them. Nothing here needs a page.
 */
import type { Plan } from './data';
import { type Condition, type FieldDef, type Filter, isKey, type Key, type ViewSettings, viewIn } from './rows';

/** What the browser keeps for a person and a plan: ids and settings, nothing that is in the plan. */
export interface Kept {
  /** The chosen view; null: all tasks. */
  view: string | null;
  /** What was changed in it, each part whole. */
  changed: Partial<ViewSettings>;
  /** How wide the columns of the plan as it is were pulled: no view has them. */
  widths: Partial<Record<Key, number>>;
}

export const NOTHING: Kept = { view: null, changed: {}, widths: {} };

/** The most that a view sorts by. */
export const MOST_SORTS = 3;

/** "All tasks": the plan as it is, with every column, in the colors of the statuses. */
export const asItIs = (unit: Plan['unit']): ViewSettings => ({
  columns: [],
  ...withoutRows(),
  colorBy: 'status',
  zoom: unit === 'time' ? 'hour' : 'week',
  critical: false,
});

/** The parts that say which rows there are, asking nothing: every task, in the plan's own order. */
export const withoutRows = (): Pick<ViewSettings, 'filter' | 'sort' | 'groupBy'> => ({
  filter: { text: '', match: 'all', conditions: [] },
  sort: [],
  groupBy: null,
});

/** Whether a condition asks something: one without a value does once that is given. */
const asks = ({ op, value }: Condition): boolean =>
  op === 'empty' ||
  op === 'notEmpty' ||
  (Array.isArray(value) ? value : [value ?? '']).some((one) => String(one).trim() !== '');

/** What of a filter asks something. */
export const filledIn = (filter: Filter): Filter => ({
  ...filter,
  text: filter.text.trim(),
  conditions: filter.conditions.filter(asks),
});

export function countOn(filter: Filter): number {
  const { text, conditions } = filledIn(filter);
  return Number(text !== '') + conditions.length;
}

/** Whether every task shows, in the plan's own order: only then a row can be moved to another place. */
export const isWhole = ({ filter, sort, groupBy }: ViewSettings): boolean =>
  countOn(filter) === 0 && sort.length === 0 && groupBy === null;

// The columns

/** The columns of the plan as it is, before its own fields; the first two always stay. */
const OURS = ['number', 'name', 'start', 'end', 'duration', 'progress', 'status'] as const satisfies Key[];
const MARKS = ['deadline', 'slack', 'critical', 'late', 'parked', 'milestone'] as const satisfies Key[];

export const ALWAYS: readonly Key[] = ['number', 'name'];

const everyColumn = (fields: readonly FieldDef[]): Key[] => [
  ...OURS,
  ...fields.map((field): Key => `field:${field.key}`),
];

/**
 * Whether the columns are those of the plan as it is: none is named, or each in the plan's order, as where only one of
 * them is pulled wider. Then nobody chose them, and "End" gives way where the chart has no room for it.
 */
export function isStandard({ columns }: ViewSettings, fields: readonly FieldDef[]): boolean {
  const every = everyColumn(fields);
  return columns.length === 0 || (columns.length === every.length && columns.every(({ key }, n) => key === every[n]));
}

/** What there is to choose from, in the order it is offered. */
export const offered = (fields: readonly FieldDef[]): Key[] => [...everyColumn(fields), ...MARKS];

/** The columns that show, in their order: those the view names, or every one of the plan as it is. */
export function columnsOf({ columns }: ViewSettings, fields: readonly FieldDef[]): Key[] {
  if (columns.length === 0) return everyColumn(fields);
  return [...ALWAYS, ...columns.map(({ key }) => key).filter((key) => !ALWAYS.includes(key))];
}

/**
 * What is kept once a column was pulled to `width`. The columns of a saved view are its own from then on, so they are
 * all named, also one that there is no room for now; beside the plan as it is, only the width is.
 */
export function pulled(
  now: ViewSettings,
  kept: Kept,
  key: Key,
  width: number,
  fields: readonly FieldDef[],
): { widths: Kept['widths'] } | { changed: Pick<ViewSettings, 'columns'> } {
  if (now.columns.length === 0 && kept.view === null) return { widths: { ...kept.widths, [key]: width } };
  const columns = columnsOf(now, fields).map((each): ViewSettings['columns'][number] => {
    const before = each === key ? width : now.columns.find((column) => column.key === each)?.width;
    return { key: each, ...(before !== undefined && { width: before }) };
  });
  return { changed: { columns } };
}

/**
 * `keys` as the view's columns, each as wide as it is now. Where the saved view names none, every one of them in the
 * plan's order is no choice: a field that comes later shows too.
 */
export function named(
  keys: readonly Key[],
  saved: ViewSettings,
  now: ViewSettings,
  widths: Kept['widths'],
  fields: readonly FieldDef[],
): ViewSettings['columns'] {
  const columns = keys.map((key) => {
    const width = now.columns.find((column) => column.key === key)?.width ?? widths[key];
    return { key, ...(width !== undefined && { width }) };
  });
  return saved.columns.length === 0 && isStandard({ ...now, columns }, fields) ? [] : columns;
}

// What differs from the saved view

const PARTS = [
  'columns',
  'filter',
  'sort',
  'groupBy',
  'colorBy',
  'zoom',
  'critical',
] as const satisfies (keyof ViewSettings)[];
/** Changed all the time, so they alone don't make a view a changed one. They are saved with the rest. */
const PASSING: readonly (keyof ViewSettings)[] = ['zoom', 'critical'];

/** Whether only such a part, or how wide a column is, makes `next` another than `before`. */
export const passes = (before: Kept, next: Kept): boolean =>
  before.view === next.view &&
  PARTS.every((part) => PASSING.includes(part) || same(before.changed[part], next.changed[part]));

/** Whether two settings say the same, in whichever order an object has its parts. */
function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  const [one, other] = [a as Record<string, unknown>, b as Record<string, unknown>];
  const keys = Object.keys(one);
  return keys.length === Object.keys(other).length && keys.every((key) => key in other && same(one[key], other[key]));
}

/** `changed` once `patch` is in it as well: what is as it is saved is no change. */
export function changedBy(
  saved: ViewSettings,
  changed: Partial<ViewSettings>,
  patch: Partial<ViewSettings>,
): Partial<ViewSettings> {
  const all = { ...changed, ...patch };
  return Object.fromEntries(
    PARTS.flatMap((part) => (part in all && !same(all[part], saved[part]) ? [[part, all[part]]] : [])),
  );
}

/** What shows: the saved view with what was changed in it, without what names a field that is gone. */
export function currentOf(
  saved: ViewSettings,
  changed: Partial<ViewSettings>,
  fields: readonly FieldDef[],
): ViewSettings {
  const now = viewIn({ ...saved, ...changed }, fields);
  return {
    ...now,
    columns: now.columns.map(({ key, width }) => ({ key, ...(isWidth(width) && { width }) })),
    sort: now.sort.slice(0, MOST_SORTS),
  };
}

/** Whether saving would change the view. */
export function differs(saved: ViewSettings, now: ViewSettings): boolean {
  const [before, after] = [saved, now].map((each) => ({ ...each, filter: filledIn(each.filter) })) as [
    ViewSettings,
    ViewSettings,
  ];
  return PARTS.some((part) => !PASSING.includes(part) && !same(before[part], after[part]));
}

/** What is sent. The widths of the plan as it is are only a view's if that names its columns. */
export function forSaving(now: ViewSettings, widths: Kept['widths'], fields: readonly FieldDef[]): ViewSettings {
  const named = now.columns.length > 0 || Object.keys(widths).length === 0;
  const columns = named
    ? now.columns
    : everyColumn(fields).map((key) => ({ key, ...(widths[key] !== undefined && { width: widths[key] }) }));
  return { ...now, columns, filter: filledIn(now.filter) };
}

// In the browser

type KeptStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const placeOf = (user: string, plan: string) => `os.gantt-view.${user}.${plan}`;

const isWidth = (width: unknown): width is number => typeof width === 'number' && width >= 10 && width <= 5000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** What is kept for `user` in `plan`; of an entry that can't be read, or only in part, what can. */
export function readKept(storage: KeptStorage | null, user: string, plan: string): Kept {
  let stored: unknown;
  try {
    stored = JSON.parse(storage?.getItem(placeOf(user, plan)) ?? 'null');
  } catch {
    return NOTHING;
  }
  if (!isRecord(stored)) return NOTHING;
  const { view, changed, widths } = stored;
  const parts = isRecord(changed) ? PARTS.filter((part) => part in changed) : [];
  // `currentOf` takes only what it knows of each part.
  return {
    view: typeof view === 'string' ? view : null,
    changed: Object.fromEntries(parts.map((part) => [part, (changed as Record<string, unknown>)[part]])),
    widths: isRecord(widths)
      ? (Object.fromEntries(
          Object.entries(widths).filter(([key, width]) => isKey(key) && isWidth(width)),
        ) as Kept['widths'])
      : {},
  };
}

export function keep(storage: KeptStorage | null, user: string, plan: string, kept: Kept): void {
  try {
    if (same(kept, NOTHING)) storage?.removeItem(placeOf(user, plan));
    else storage?.setItem(placeOf(user, plan), JSON.stringify(kept));
  } catch {
    // Not kept: the next visit shows the plan as it is.
  }
}

// Colors

/**
 * For choices, which have no color of their own: by their place in the list, so that each keeps its color as long as
 * the list is the same. Each stands out on a light page and on a dark one.
 */
export const PALETTE = [
  '#2f7fd6',
  '#c8701a',
  '#2b9a5b',
  '#a35fd0',
  '#d6456a',
  '#1f9aa0',
  '#8a7f22',
  '#7a6bd8',
  '#a8674a',
  '#c34fb0',
] as const;
