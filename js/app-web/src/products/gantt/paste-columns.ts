/**
 * A plan's columns as pasted text is read into them, and as copied tasks are written from them (M12 spec §5.1).
 * Nothing here needs a browser.
 */
import type { Settings } from './data';
import type { PasteColumn } from './paste-read';
import type { Key } from './rows';
import { columnLabel } from './view-words';
import type { Words } from './words';

const TYPES: Readonly<Record<Exclude<Key, `field:${string}`>, PasteColumn['type']>> = {
  number: 'text',
  name: 'text',
  start: 'date',
  end: 'date',
  duration: 'duration',
  progress: 'percent',
  status: 'select',
  deadline: 'date',
  slack: 'duration',
  critical: 'boolean',
  late: 'boolean',
  parked: 'boolean',
  milestone: 'boolean',
};

/** What the plan works out itself: it may stand in a text, and is never taken from it. */
export const WORKED_OUT: readonly Key[] = ['number', 'slack', 'critical', 'late'];

const OWN_TYPES: readonly string[] = ['number', 'date', 'boolean', 'select'] satisfies PasteColumn['type'][];
const typeOf = (type: string) => (OWN_TYPES.includes(type) ? type : 'text') as PasteColumn['type'];

/** Whether a field's values are ours to read: a plugin knows alone what is in its own. */
const isPlain = ({ type }: Settings['fields'][number]): boolean => type === 'text' || OWN_TYPES.includes(type);

/**
 * All columns, those of `first` before the others: a text without a header has its cells in that order. `reads`: to
 * read a text, so without the fields of types that only a plugin knows.
 */
export function pasteColumns(
  { t, unit }: Pick<Words, 't' | 'unit'>,
  settings: Pick<Settings, 'fields' | 'statuses'>,
  first: readonly Key[] = [],
  reads = false,
): PasteColumn[] {
  const times = unit === 'time';
  const ours = (Object.entries(TYPES) as [Key, PasteColumn['type']][]).map(([key, type]): PasteColumn => {
    const options = settings.statuses.map(({ key, name }) => ({ value: key, label: name }));
    return {
      key,
      label: columnLabel(t, key, settings.fields),
      type,
      ...(type === 'select' && { options }),
      ...(times && (type === 'date' || type === 'duration') && { times }),
    };
  });
  const own = settings.fields
    .filter((field) => !reads || isPlain(field))
    .map((field): PasteColumn => {
      const key: Key = `field:${field.key}`;
      const type = typeOf(field.type);
      if (type !== 'select') return { key, label: field.label, type };
      const options = (field.options ?? []).map(({ value, label }) => ({ value, label }));
      return { key, label: field.label, type, options, multiple: field.multiple ?? false };
    });
  const known = new Map([...ours, ...own].map((column) => [column.key, column]));
  const order = new Set([...first.filter((key) => known.has(key)), ...known.keys()]);
  return [...order].flatMap((key) => known.get(key) ?? []);
}
