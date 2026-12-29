/**
 * Sorting the rows of an import into categories and places (M10 spec §6.3): which rows come in (by their status), which
 * category each goes to (one that is there, or a new one of a kind), and which group of the tree its place is, found
 * by its path or, a name alone, wherever the tree has it. What comes out are the parts the import takes, each one
 * category's rows, and the same rows as the page shows them.
 *
 * An item that is in the catalogue already, by its ID, stays in its category, and keeps its name when its row has
 * none: importing a file again changes items, it doesn't move them between categories.
 */
import type { EquipmentCategory, Preset } from './data';
import { cellFields, cellText, descriptionOf, type FileColumn, freshId, type ItemTarget } from './items-csv';
import { type EquipmentTree, PLACE_SEPARATOR, splitsPlace } from './tree';

/** The columns only sorting reads; they are never sent. */
export const SORT_KEYS: readonly string[] = ['category', 'status', 'deleted'];
/** The most categories one import fills, and the most values a status may have. */
export const MAX_VALUES = 100;

type Translate = (code: string) => string;

/**
 * What a column can be chosen for beside what an item holds: its category, guessed by its header in any language, and
 * the status, never guessed. Only a file from Snipe-IT (`deleted`) says which rows were deleted there.
 */
export function sortTargets(t: Translate, inEvery: (message: string) => string[], deleted: boolean): ItemTarget[] {
  const category = 'app.equipment.csv.category';
  return [
    { key: 'category', label: t(category), headers: ['category', t(category), ...inEvery(category)] },
    { key: 'status', label: t('app.equipment.import.byStatus'), headers: [] },
    ...(deleted ? [{ key: 'deleted', label: t('app.equipment.import.byDeleted'), headers: [] }] : []),
  ];
}

/** Where a file's category goes, as its list says it: `id:<category>`, `new:<kind>`, or '' to leave its items out. */
export const goesTo = (category: { id: string }) => `id:${category.id}`;
export const NEW_KINDS = [
  ['new:loan', 'loan'],
  ['new:instrument', 'instrument'],
  ['new:room', 'room'],
] as const satisfies readonly (readonly [string, Preset])[];

/** The fields a cell can hold of a category just made, by its kind (the presets of the plugin's `presets.py`). */
const NEW_FIELDS: Readonly<Record<Preset, readonly string[]>> = {
  instrument: ['serial_number', 'location'],
  loan: ['serial_number', 'location'],
  room: ['seats', 'location'],
};

/** The file: its rows with the line each is on, and what each of its columns is imported as. */
export interface SortFile {
  rows: readonly (readonly string[])[];
  lines: readonly number[];
  columns: readonly FileColumn[];
  /** A row without a name is named by its ID (a Snipe-IT file: many of its assets have only their tag). */
  namedByIds: boolean;
}

/** What the person chose; `goes` by the category's key in the file. */
export interface SortChoices {
  /** The statuses whose rows stay out, by key. */
  without: ReadonlySet<string>;
  /** Whether rows deleted where they come from come in too. */
  deleted: boolean;
  goes: ReadonlyMap<string, string>;
  /** Where the places the tree lacks are made: '' at the top, a group's node inside it, null not at all. */
  inside: string | null;
}

/** A value of a column, as its first row writes it, and how many rows have it. */
export interface FileValue {
  /** The value as it is compared; '' for the rows without one. */
  key: string;
  name: string;
  count: number;
}

export type PartCategory = { id: string; name: string } | { preset: Preset; name: string };

export interface SortedPart {
  category: PartCategory;
  /** As the import takes them: the core import's keys, and the cells. */
  header: string[];
  rows: string[][];
  /** Each row's place among the rows shown. */
  shown: number[];
}

export interface Sorted {
  parts: SortedPart[];
  /** The rows in the file's order, `category` first, as the page shows them. */
  header: string[];
  rows: string[][];
  lines: number[];
  /** How many rows stay out: their status, or their category's choice. */
  leftOut: number;
  /** How many items stay in another category than their row's goes to. */
  stayed: number;
  /** How many rows have no ID, so each got a fresh one: the same file would add them again. */
  newIds: number;
  newCategories: string[];
  newPlaces: string[];
  /** The columns with a value for a category that has no such field, and nowhere else to put it. */
  lost: { column: string; category: string }[];
}

/**
 * A letter as Python's `casefold` has it: "ß" is "ss" there, as "SS" is, and `toLowerCase` alone would keep it. Letter
 * by letter, since a "Σ" is lowered otherwise at a word's end; "ı" is no "i", though both have the capital "I".
 */
const folded = (letter: string) => (letter === 'ı' ? letter : letter.toLowerCase().toUpperCase().toLowerCase());

/** A name as two are compared: without case and extra spaces, exactly as the server compares categories' names. */
export function sameName(text: string): string {
  return Array.from(text.trim().replace(/\s+/g, ' '), folded).join('');
}

const at = (file: SortFile, key: string) => file.columns.findIndex((column) => column.key === key);
const cell = (row: readonly string[], index: number) => (index < 0 ? '' : cellText(row[index]));

/** The values of the column imported as `key`, by name, the rows without one last; none when no column is. */
export function valuesOf(file: SortFile, key: string, rows: readonly number[]): FileValue[] {
  const index = at(file, key);
  if (index < 0) return [];
  const found = new Map<string, FileValue>();
  for (const row of rows) {
    const text = cell(file.rows[row] ?? [], index).replace(/\s+/g, ' ');
    const value = found.get(sameName(text));
    if (value) value.count += 1;
    else found.set(sameName(text), { key: sameName(text), name: text, count: 1 });
  }
  return [...found.values()].sort((a, b) =>
    a.key === '' || b.key === '' ? Number(a.key === '') - Number(b.key === '') : a.name.localeCompare(b.name),
  );
}

/** The rows that come in, by their status and whether they were deleted. */
export function rowsIn(file: SortFile, choices: Pick<SortChoices, 'without' | 'deleted'>): number[] {
  const status = at(file, 'status');
  const deleted = at(file, 'deleted');
  return file.rows.flatMap((row, index) =>
    choices.without.has(sameName(cell(row, status))) || (!choices.deleted && cell(row, deleted) !== '') ? [] : [index],
  );
}

/** How many rows were deleted where they come from. */
export function deletedRows(file: SortFile): number {
  const deleted = at(file, 'deleted');
  return file.rows.filter((row) => cell(row, deleted) !== '').length;
}

/** The items the catalogue has, by ID. */
function itemsById(tree: EquipmentTree) {
  return new Map(
    [...tree.items.values()].flatMap((item) => (item.externalId ? [[item.externalId, item] as const] : [])),
  );
}

/**
 * Where each of the file's categories goes unless the person says otherwise: the category of its name; else, when its
 * items are in the catalogue already, the category most of them are in, so a second import makes no category anew; else
 * a new one, of loan items. Rows without a category go to `fallback`.
 */
export function suggested(
  file: SortFile,
  values: readonly FileValue[],
  rows: readonly number[],
  tree: EquipmentTree,
  categories: readonly EquipmentCategory[],
  fallback: EquipmentCategory | undefined,
): Map<string, string> {
  const byName = new Map(categories.map((category) => [sameName(category.name), category]));
  const items = itemsById(tree);
  const category = at(file, 'category');
  const id = at(file, 'external_id');
  const homes = new Map<string, Map<string, number>>();
  for (const row of rows) {
    const cells = file.rows[row] ?? [];
    const home = items.get(cell(cells, id))?.categoryId;
    if (!home) continue;
    const key = sameName(cell(cells, category));
    const counts = homes.get(key) ?? new Map<string, number>();
    counts.set(home, (counts.get(home) ?? 0) + 1);
    homes.set(key, counts);
  }
  return new Map(
    values.map((value): [string, string] => {
      const named = value.key === '' ? fallback : byName.get(value.key);
      if (named) return [value.key, goesTo(named)];
      const [home] = [...(homes.get(value.key) ?? [])].sort((a, b) => b[1] - a[1]);
      if (home) return [value.key, goesTo({ id: home[0] })];
      return [value.key, value.key === '' ? '' : 'new:loan'];
    }),
  );
}

/** A group of the tree with the names of those above it and its own, the top one first. */
export interface Group {
  id: string;
  path: string[];
}

/** The tree's groups in its order, but for those whose names a Place would split. */
export function groupsOf(tree: EquipmentTree): Group[] {
  const paths = new Map<string, string[]>();
  return tree.nodes.flatMap((node) => {
    const above = node.parentId === null ? [] : paths.get(node.parentId);
    if (node.label === null || splitsPlace(node.label) || !above) return [];
    const path = [...above, node.label];
    paths.set(node.id, path);
    return [{ id: node.id, path }];
  });
}

const pathKey = (path: readonly string[]) => path.map(sameName).join('\n');

/** Finds the file's places among the tree's groups. */
export function placeFinder(tree: EquipmentTree) {
  const groups = groupsOf(tree);
  const byPath = new Map<string, string[]>();
  const byName = new Map<string, string[][]>();
  for (const { path } of groups) {
    if (!byPath.has(pathKey(path))) byPath.set(pathKey(path), path);
    const name = sameName(path[path.length - 1] ?? '');
    byName.set(name, [...(byName.get(name) ?? []), path]);
  }
  return {
    groups,
    /** The group a place names: by its whole path, or a single name wherever the tree has it, the first of several. */
    find(place: string): { path: string[]; others: number } | null {
      const names = place.split(PLACE_SEPARATOR);
      const exact = byPath.get(pathKey(names));
      if (exact) return { path: exact, others: 0 };
      const [first, ...others] = names.length === 1 ? (byName.get(sameName(place)) ?? []) : [];
      return first ? { path: first, others: others.length } : null;
    },
    /** Where a place the tree lacks is made: under the part of its path that is there, else in `inside`. */
    under(place: string, inside: string): string[] {
      const names = place.split(PLACE_SEPARATOR).map((name) => name.trim());
      for (let length = names.length - 1; length > 0; length -= 1) {
        const there = byPath.get(pathKey(names.slice(0, length)));
        if (there) return [...there, ...names.slice(length)];
      }
      return [...(groups.find((group) => group.id === inside)?.path ?? []), ...names];
    },
  };
}

/** The places of `rows`: how many the tree has, those it has more than once, and those it lacks. */
export function placesOf(file: SortFile, rows: readonly number[], tree: EquipmentTree) {
  const places = placeFinder(tree);
  const names = valuesOf(file, 'path', rows).flatMap((value) => (value.key === '' ? [] : [value.name]));
  const found = names.map((name) => ({ name, there: places.find(name) }));
  return {
    found: found.filter(({ there }) => there !== null).length,
    several: found.filter(({ there }) => there !== null && there.others > 0).map(({ name }) => name),
    missing: found.filter(({ there }) => there === null).map(({ name }) => name),
  };
}

/** The rows that come in and whose category isn't left out. */
export function rowsKept(file: SortFile, rows: readonly number[], goes: ReadonlyMap<string, string>): number[] {
  const category = at(file, 'category');
  return rows.filter((row) => (goes.get(sameName(cell(file.rows[row] ?? [], category))) ?? '') !== '');
}

/** The rows sorted as chosen: the parts to send, and what the page says of them. */
export function sorted(
  file: SortFile,
  choices: SortChoices,
  tree: EquipmentTree,
  categories: readonly EquipmentCategory[],
  fresh: () => string = freshId,
): Sorted {
  const items = itemsById(tree);
  const places = placeFinder(tree);
  const byId = new Map(categories.map((category) => [category.id, category]));
  const index = (key: string) => at(file, key);
  const sent = file.columns.filter((column) => column.key !== '' && !SORT_KEYS.includes(column.key));
  const describes = sent.some((column) => column.key === 'description');
  const rows = rowsIn(file, choices);
  const names = new Map(valuesOf(file, 'category', rows).map((value) => [value.key, value.name]));

  const parts = new Map<string, SortedPart & { cells: Map<string, string>[] }>();
  const shown: { category: string; cells: Map<string, string> }[] = [];
  const lines: number[] = [];
  const made = new Map<string, string>();
  const lost = new Map<string, { column: string; category: string }>();
  let stayed = 0;
  let newIds = 0;

  const placeOf = (place: string): string => {
    if (place === '') return '';
    const there = places.find(place);
    if (there) return there.path.join(PLACE_SEPARATOR);
    if (choices.inside === null) return '';
    const path = places.under(place, choices.inside);
    // Two spellings of one new place are one group.
    const spelled = made.get(pathKey(path)) ?? path.join(PLACE_SEPARATOR);
    made.set(pathKey(path), spelled);
    return spelled;
  };

  for (const at of rows) {
    const row = file.rows[at] ?? [];
    const own = cell(row, index('external_id'));
    const item = items.get(own);
    const key = sameName(cell(row, index('category')));
    const wanted = choices.goes.get(key) ?? '';
    if (wanted === '') continue;
    const kind = NEW_KINDS.find(([value]) => value === wanted)?.[1];
    const home = item && byId.get(item.categoryId);
    if (home && wanted !== goesTo(home)) stayed += 1;
    const there = home ?? byId.get(wanted.replace(/^id:/, ''));
    const category: PartCategory | null = there
      ? { id: there.id, name: there.name }
      : kind
        ? { preset: kind, name: names.get(key) ?? '' }
        : null;
    if (!category) continue;
    const fields = there ? cellFields(there.fieldDefs).map((def) => def.key) : NEW_FIELDS[kind ?? 'loan'];

    if (own === '') newIds += 1;
    const cells = new Map<string, string>([['external_id', own || fresh()]]);
    const described: FileColumn[] = [];
    for (const column of sent) {
      const field = column.key.startsWith('field.') ? column.key.slice(6) : null;
      if (column.key === 'external_id') continue;
      if (column.key === 'description') described.push(column);
      else if (field === null || fields.includes(field)) cells.set(column.key, cell(row, column.index));
      // What the category has no field for goes into the description, beside the rest.
      else if (describes) described.push(column);
      else if (cell(row, column.index) !== '') {
        lost.set(`${column.header}\n${category.name}`, { column: column.header, category: category.name });
      }
    }
    if (file.namedByIds && !cells.get('name')) cells.set('name', item?.name ?? own);
    if (cells.has('path')) cells.set('path', placeOf(cells.get('path') ?? ''));
    if (described.length > 0) {
      const said = described.map((column) => ({ ...column, value: cell(row, column.index) }));
      cells.set('description', descriptionOf(said));
    }

    const id = 'id' in category ? goesTo(category) : `${wanted}\n${key}`;
    const part = parts.get(id) ?? { category, header: [], rows: [], shown: [], cells: [] };
    parts.set(id, part);
    part.shown.push(shown.length);
    part.cells.push(cells);
    shown.push({ category: category.name, cells });
    lines.push(file.lines[at] ?? at + 2);
  }

  const order = ['external_id', 'name', 'path', 'capacity', 'description'];
  const keys = (all: readonly Map<string, string>[]) => {
    const found = new Set(all.flatMap((cells) => [...cells.keys()]));
    return [...order.filter((key) => found.has(key)), ...[...found].filter((key) => !order.includes(key))];
  };
  const line = (cells: Map<string, string>, header: readonly string[]) => header.map((key) => cells.get(key) ?? '');
  const header = keys(shown.map((row) => row.cells));
  const sortedParts = [...parts.values()].map(({ cells, ...part }) => {
    const own = keys(cells);
    return { ...part, header: own, rows: cells.map((row) => line(row, own)) };
  });
  return {
    parts: sortedParts,
    header: ['category', ...header],
    rows: shown.map((row) => [row.category, ...line(row.cells, header)]),
    lines,
    leftOut: file.rows.length - shown.length,
    stayed,
    newIds,
    newCategories: sortedParts.flatMap((part) => ('preset' in part.category ? [part.category.name] : [])),
    newPlaces: [...made.values()],
    lost: [...lost.values()],
  };
}
