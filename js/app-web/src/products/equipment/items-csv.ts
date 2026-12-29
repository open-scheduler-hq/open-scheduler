/**
 * A category's items as a CSV file, and the file's columns read back (M10 spec §6.3, §3.13). The file has the columns
 * ID, Name, Place, How many and Description, then the category's fields a cell can hold (text, number, yes/no, date and
 * choice), headed in the UI's language; pictures and Responsible aren't in it. A German file splits on `;` and has a
 * decimal comma, and text a spreadsheet would run as a formula gets a leading `'`, which the import drops again.
 *
 * The import sends the columns matched, headed by the core import's own keys (`external_id`, `name`, `path`,
 * `capacity`, `description`, `field.<key>`); a Place names its groups from the top, joined by " / ".
 */
import { csvQuery } from '@open-scheduler/elements/plugins';
import { guardCell, writeCsv } from '../../people/csv';
import type { FieldDef } from '../../people/person-type';
import { type EquipmentItem, type EquipmentTree, PLACE_SEPARATOR } from './tree';

/** The field types a cell can hold, as the core's import reads them back. */
const CELL_TYPES: readonly string[] = ['text', 'number', 'boolean', 'date', 'select'];
/** The item's own columns, by the core import's keys, and their headers' messages. */
const OWN = [
  ['external_id', 'app.equipment.csv.id'],
  ['name', 'app.equipment.csv.name'],
  ['path', 'app.equipment.csv.place'],
  ['capacity', 'app.equipment.csv.capacity'],
  ['description', 'app.equipment.csv.description'],
] as const;

type Translate = (code: string, values?: Record<string, string | number>) => string;

/** The category's fields a file holds, in its order. */
export function cellFields(fields: readonly FieldDef[]): FieldDef[] {
  return fields.filter((def) => CELL_TYPES.includes(def.type));
}

/** Whether files in `language` split on `;` and have a decimal comma. */
export function semicolonIn(language: string): boolean {
  return csvQuery(language).delimiter === 'semicolon';
}

function numberText(value: number, semicolon: boolean): string {
  const text = String(value);
  return semicolon ? text.replace('.', ',') : text;
}

function cellOf(def: FieldDef, value: unknown, semicolon: boolean, t: Translate): string {
  if (value === null || value === undefined || value === '') return '';
  switch (def.type) {
    case 'number':
      return typeof value === 'number' ? numberText(value, semicolon) : guardCell(String(value));
    case 'boolean':
      return t(value === true ? 'app.equipment.csv.yes' : 'app.equipment.csv.no');
    case 'date': {
      const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value));
      return day && semicolon ? `${day[3]}.${day[2]}.${day[1]}` : String(value);
    }
    case 'select': {
      const label = (chosen: unknown) =>
        def.options?.find((option) => option.value === chosen)?.label ?? String(chosen);
      return guardCell(Array.isArray(value) ? value.map(label).join('; ') : label(value));
    }
    default:
      return guardCell(typeof value === 'string' ? value : JSON.stringify(value));
  }
}

/** The headers of a category's file in the UI's language, its own columns then its fields'. */
export function itemsHeader(fields: readonly FieldDef[], t: Translate): string[] {
  return [...OWN.map(([, message]) => t(message)), ...cellFields(fields).map((def) => guardCell(def.label))];
}

/** One item's row of the file. */
export function itemRow(item: EquipmentItem, fields: readonly FieldDef[], semicolon: boolean, t: Translate): string[] {
  return [
    guardCell(item.externalId ?? ''),
    guardCell(item.name),
    guardCell(item.path.join(PLACE_SEPARATOR)),
    numberText(item.capacity, semicolon),
    guardCell(item.description ?? ''),
    ...cellFields(fields).map((def) => cellOf(def, item.fields[def.key], semicolon, t)),
  ];
}

/** The category's items, in the tree's order, as a file a spreadsheet in `language` opens. */
export function itemsCsv(
  category: { id: string; fields: readonly FieldDef[] },
  tree: EquipmentTree,
  t: Translate,
  language: string,
): string {
  const semicolon = semicolonIn(language);
  const items = [...tree.items.values()].filter((item) => item.categoryId === category.id);
  return writeCsv(
    itemsHeader(category.fields, t),
    items.map((item) => itemRow(item, category.fields, semicolon, t)),
    semicolon ? ';' : ',',
  );
}

/** What a file's column can be imported as: a core import key, its label in the UI and the headers that name it. */
export interface ItemTarget {
  key: string;
  label: string;
  headers: string[];
}

/** A header as it's compared: without a formula guard, case, spaces, `-` and `_`. */
const plain = (text: string) =>
  text
    .trim()
    .replace(/^'(?=[=+\-@\t\r])/, '')
    .toLowerCase()
    .replace(/[\s_-]/g, '');

/**
 * The columns a category's file can have: the item's own, then its fields', with every header that names each;
 * `inEvery` says a message in every language (i18n's `inEveryLanguage`), for a file a colleague downloaded in theirs.
 */
export function itemTargets(
  fields: readonly FieldDef[],
  t: Translate,
  inEvery: (message: string) => string[] = () => [],
): ItemTarget[] {
  return [
    ...OWN.map(([key, message]) => ({ key, label: t(message), headers: [key, t(message), ...inEvery(message)] })),
    ...cellFields(fields).map((def) => ({
      key: `field.${def.key}`,
      label: def.label,
      headers: [def.label, def.key, `field.${def.key}`],
    })),
  ];
}

/**
 * Each column's target key, by the header that names it, '' for none; each target once at most, the first column
 * naming it taking it, so a file whose headers repeat (a field called "Name") still matches column by column.
 */
export function guessTargets(header: readonly string[], targets: readonly ItemTarget[]): string[] {
  const taken = new Set<string>();
  return header.map((column) => {
    const wanted = plain(column);
    const found = targets.find(
      (target) => !taken.has(target.key) && target.headers.some((name) => plain(name) === wanted),
    );
    if (!found) return '';
    taken.add(found.key);
    return found.key;
  });
}

/** A fresh ID for an item a file adds: `eq-` and 10 random lowercase hex characters, as the server gives one. */
export function freshId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(5));
  return `eq-${[...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

/** A cell as the core's import reads it: trimmed, without the formula guard `'`. */
export function cellText(cell: string | undefined): string {
  const text = (cell ?? '').trim();
  return /^'[=+\-@\t\r]/.test(text) ? text.slice(1) : text;
}

/** A column of the file chosen, with what it is imported as (`key`, '' left out). */
export interface FileColumn {
  /** Its place in the file. */
  index: number;
  header: string;
  key: string;
  /** Its cells say themselves what they are about: a description, notes. */
  prose: boolean;
}

/** One description of several columns: a line each, named by its header unless it's prose; alone, a cell as it is. */
export function descriptionOf(said: readonly { header: string; prose: boolean; value: string }[]): string {
  if (said.length === 1) return said[0]?.value ?? '';
  return said
    .filter(({ value }) => value !== '')
    .map(({ header, prose, value }) => (prose ? value : `${header.trim()}: ${value}`))
    .join('\n');
}

/**
 * The file to send: only the columns matched, headed by their keys, the descriptions as one, and an ID in every row: a
 * fresh one where a row has none (an ID column added first when the file has none), and how many got one (`newIds`).
 */
export function fileToSend(
  rows: readonly (readonly string[])[],
  columns: readonly FileColumn[],
  fresh: () => string = freshId,
): { header: string[]; rows: string[][]; newIds: number } {
  const used = columns.filter((column) => column.key !== '');
  const described = used.filter((column) => column.key === 'description');
  const kept = used.filter((column) => column.key !== 'description' || column === described[0]);
  const header = kept.map((column) => column.key);
  const idAt = header.indexOf('external_id');
  let newIds = 0;
  const freshOne = () => {
    newIds += 1;
    return fresh();
  };
  const sent = rows.map((row) => {
    const cells = kept.map((column) =>
      column === described[0] && described.length > 1
        ? descriptionOf(described.map((each) => ({ ...each, value: cellText(row[each.index]) })))
        : (row[column.index] ?? ''),
    );
    if (idAt < 0) return [freshOne(), ...cells];
    if ((cells[idAt] ?? '').trim() === '') cells[idAt] = freshOne();
    return cells;
  });
  return { header: idAt < 0 ? ['external_id', ...header] : header, rows: sent, newIds };
}
