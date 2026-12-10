/** The list's rows as its grid's store holds them (`<os-list>`). */
import type { ListRow } from '@open-scheduler/core';

/** The prefix of a custom field's column and record field: `field_<key>`. */
export const FIELD_PREFIX = 'field_';

/** A row as the grid's store holds it: the list row without `fields`, each custom field as `field_<key>`. */
export type StoreRow = Omit<ListRow, 'fields'> & Record<string, unknown>;

/**
 * A row as the store holds it: every custom column's field set, so a value that went doesn't stay. A tentative
 * booking's row is hatched (M8 spec §7.1) through the record's `cls`, which a firm one clears: a record's `set` keeps
 * what it isn't given (review I2).
 */
export function storeRow(row: ListRow, fieldKeys: readonly string[]): StoreRow {
  const { fields, ...rest } = row;
  const stored: StoreRow = { ...rest, cls: row.tentative ? 'os-tentative' : '' };
  for (const key of fieldKeys) stored[`${FIELD_PREFIX}${key}`] = fields[key] ?? '';
  return stored;
}
