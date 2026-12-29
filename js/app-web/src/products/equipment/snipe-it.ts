/**
 * The asset files Snipe-IT exports, for the import (M10 spec §6.3): which file is one, what its columns hold, and what
 * its cells say in its own way. There are two: the custom asset report, and the asset list's own export, which has the
 * columns shown there. Both are UTF-8 with commas, and head their columns in the language of whoever exported them:
 * the names here are the English and the German ones. A file in another language is read as any other file.
 *
 * What a column says about a person is never offered to be imported: who has an asset, and their address and notes.
 */
import { plainHeader } from '../../people/csv';
import { guessTargets, type ItemTarget } from './items-csv';

/** What a column of such a file holds, as far as the import takes it, or must keep it out (`person`). */
export type SnipeItColumn =
  | 'tag'
  | 'name'
  | 'model'
  | 'manufacturer'
  | 'serial'
  | 'category'
  | 'location'
  | 'status'
  | 'deleted'
  | 'notes'
  | 'person';

const NAMES: Readonly<Record<SnipeItColumn, readonly string[]>> = {
  tag: ['Asset Tag', 'Asset ID'],
  name: ['Asset Name', 'Name'],
  model: ['Model', 'Modell'],
  manufacturer: ['Manufacturer', 'Hersteller'],
  serial: ['Serial', 'Serial Number', 'Seriennummer'],
  category: ['Category', 'Kategorie'],
  location: ['Location', 'Standort'],
  status: ['Status'],
  deleted: ['Deleted', 'Deleted At', 'Gelöscht', 'Gelöscht am'],
  notes: ['Notes', 'Asset Notes', 'Notizen', 'Anmerkungen'],
  person: [
    ...['Checked Out', 'Checked Out To', 'Username', 'Email', 'Employee No.', 'Employee Number', 'Manager'],
    ...['Department', 'Title', 'Phone', 'Created By', 'User Company', 'User Address', 'User City', 'User State'],
    ...['User Country', 'User Zip', 'User Postcode', 'Herausgegeben', 'Herausgegeben an', 'Mitarbeiternummer'],
    ...['Abteilung', 'Titel', 'Telefonnummer', 'Erstellt von', 'Unternehmen des Benutzers', 'Adressinformation'],
    ...['Stadt des Benuzers', 'Stadt des Benutzers', 'Land des Benutzers', 'Postleitzahl des Benutzers'],
    ...['Benutzer-Unternehmen', 'Benutzeradresse', 'Benutzerstadt', 'Benutzerstaat', 'Benutzerland', 'Benutzer PLZ'],
  ],
};

const COLUMNS = new Map(
  (Object.keys(NAMES) as SnipeItColumn[]).flatMap((column) =>
    NAMES[column].map((name) => [plainHeader(name), column] as const),
  ),
);
/** The importer's sample file splits the person: "Checked Out To: Username", "Checked Out To: Email". */
const PERSON_PART = plainHeader('Checked Out To:');
/** Who has an asset, as the asset list heads it; the custom report has "Checked Out" and "Username" instead. */
const LIST_PERSON = new Set(['Checked Out To', 'Herausgegeben an'].map(plainHeader));
/** An asset's own columns: a tag beside fewer of them could be anyone's file. */
const TELLING: readonly SnipeItColumn[] = ['name', 'model', 'manufacturer', 'serial', 'category', 'location', 'status'];
/** Every such file has a tag and at least this many of those. */
const TOLD_BY = 2;

/** What each column of a file from Snipe-IT holds, null for one the import doesn't know; null for any other file. */
export function snipeItColumns(header: readonly string[]): (SnipeItColumn | null)[] | null {
  const plain = header.map((column) => plainHeader(unguarded(column)));
  const columns = plain.map((name) => (name.startsWith(PERSON_PART) ? 'person' : (COLUMNS.get(name) ?? null)));
  const told = TELLING.filter((column) => columns.includes(column)).length;
  if (!columns.includes('tag') || told < TOLD_BY) return null;
  return ownNotes(columns, plain);
}

/**
 * The custom report heads the notes about the person who has an asset "Notes" too, before the asset's status, and the
 * asset's own after it; each of the two can be there without the other, and without another word about the person. So
 * the asset's are those after the status. Without a status they are the last of two, or the only ones of the asset
 * list, which has no others. Anywhere else nobody can tell whose they are: they stay unknown (null), so that a
 * person's are never taken for the asset's.
 */
function ownNotes(columns: (SnipeItColumn | null)[], plain: readonly string[]): (SnipeItColumn | null)[] {
  const last = columns.lastIndexOf('notes');
  const status = columns.indexOf('status');
  const told =
    status < 0 ? columns.indexOf('notes') !== last || plain.some((name) => LIST_PERSON.has(name)) : last > status;
  return columns.map((column, index) => {
    if (column !== 'notes') return column;
    if (!told) return null;
    return index === last ? column : 'person';
  });
}

/** Whether a column is headed as notes are, the asset's or a person's. */
export function isNotes(header: string): boolean {
  return COLUMNS.get(plainHeader(header)) === 'notes';
}

const KEYS = {
  tag: 'external_id',
  name: 'name',
  category: 'category',
  location: 'path',
  status: 'status',
  deleted: 'deleted',
  notes: 'description',
} as const;
const SERIAL = 'field.serial_number';

/**
 * What each column is imported as unless the person chooses otherwise, '' for one left out: what an item itself has;
 * a field of the category's named like the column, a custom one of Snipe-IT's too; and model and manufacturer, where
 * no field is named so, as lines of the description.
 */
export function snipeItKeys(
  header: readonly string[],
  columns: readonly (SnipeItColumn | null)[],
  targets: readonly ItemTarget[],
): string[] {
  const fields = targets.filter((target) => target.key.startsWith('field.'));
  const others = header.map((name, index) => {
    const column = columns[index] ?? null;
    return column === null || column === 'model' || column === 'manufacturer' || column === 'serial' ? name : '';
  });
  const named = guessTargets(others, fields);
  const serial = fields.some((field) => field.key === SERIAL) && !named.includes(SERIAL) ? SERIAL : 'description';
  return header.map((_, index) => {
    const column = columns[index] ?? null;
    const field = named[index] ?? '';
    if (column === null) return field;
    if (column === 'person') return '';
    if (column === 'serial') return field || serial;
    if (column === 'model' || column === 'manufacturer') return field || 'description';
    return KEYS[column];
  });
}

/** A cell without the mark Snipe-IT puts before one that a spreadsheet would run as a formula. */
export function unguarded(cell: string): string {
  return /^`[=+\-@\t\r]/.test(cell) ? cell.slice(1) : cell;
}

/**
 * The file with its quotes doubled as CSV asks: PHP, which writes the report, leaves a quote after a backslash single
 * (`5\" disk`). For a file that doesn't read as it is, since elsewhere a backslash may end a cell.
 */
export function withQuotesDoubled(text: string): string {
  return text.replace(/\\"(?!,|\r|\n|$)/g, '\\""');
}

/** The type the report writes after a status' name, in English in every language: "Broken (archived)". */
const TYPE = /\((deployed|deployable|undeployable|pending|archived)\)\s*$/i;
/** The types of the assets Snipe-IT gives to nobody. */
const NOT_LENT: ReadonlySet<string> = new Set(['archived', 'undeployable']);
/** The names people give to the status of what they no longer have, or can't use again. */
const GONE = new RegExp(
  [
    ...['archiv', 'retired', 'decommission', 'disposed', '\\blost\\b', 'stolen', '\\bsold\\b', 'scrap', 'not fixable'],
    ...['ausgemustert', 'ausgesondert', 'entsorgt', 'stillgelegt', 'verloren', 'gestohlen', 'verkauft', 'schrott'],
    ...['nicht reparierbar', 'nicht reparabel', 'irreparabel'],
  ].join('|'),
  'i',
);

/**
 * Whether a status says that an asset is gone or can't be lent: by its type, which the report gives, and by its name
 * where there is none, as in the asset list, or where the type is "pending", which says only that it isn't ready.
 */
export function isGone(status: string): boolean {
  const type = TYPE.exec(status)?.[1]?.toLowerCase();
  return type === undefined || type === 'pending' ? GONE.test(status) : NOT_LENT.has(type);
}
