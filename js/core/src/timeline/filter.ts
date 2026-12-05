/**
 * The timeline's filter (M5 spec §8.1): plain data, the same in every view, compiled into two predicates over plain
 * rows and bookings, so the views apply it through their stores and the core tests it without a browser.
 */
import type { Timeline } from '../api/types';

export interface Filter {
  /** Resource names and booking descriptions, ignoring case and accents. */
  readonly text?: string;
  /** A resource field's key and the values to keep; "" keeps resources without a value. */
  readonly fields?: Readonly<Record<string, readonly string[]>>;
  /** This workspace's booking types to show; absent shows them all. */
  readonly bookingTypes?: readonly string[];
  /** Only the bookings the user is involved in, and the rows they're on. */
  readonly mine?: boolean;
}

/** A field a filter (or a grouping) offers: a non-private `select` field of the tree's resource types. */
export interface FilterField {
  readonly key: string;
  readonly label: string;
  readonly options: readonly { readonly value: string; readonly label: string }[];
}

/** What the filter reads of a booking on the timeline. */
export interface FilterBooking {
  /** `block`: a busy, private or other workspace's block, which follows its row and has no text to match. */
  readonly kind: 'booking' | 'block';
  readonly bookingTypeId?: string | undefined;
  readonly description?: string | null | undefined;
  readonly bookedFor?: string | null | undefined;
  readonly createdBy?: string | null | undefined;
  /** The users of the booking's resources (null for a resource that isn't a person). */
  readonly resourceUserIds: readonly (string | null)[];
}

/** What the filter reads of a resource row. */
export interface FilterRow {
  readonly name: string;
  readonly fields: Readonly<Record<string, unknown>>;
  readonly bookable: boolean;
}

export interface CompiledFilter {
  /** Whether any part is in use; when not, every row and booking shows. */
  readonly active: boolean;
  /** Whether rows are filtered at all (a text, a field or "Only mine"); the types alone hide only bookings. */
  readonly rowsActive: boolean;
  bookingShown(booking: FilterBooking): boolean;
  /**
   * Whether a resource row matches, given the bookings on it. A group row never matches by itself: the views' stores
   * keep it while a row below it shows (docs/bryntum.md).
   */
  rowShown(row: FilterRow, bookings: readonly FilterBooking[]): boolean;
}

export interface FilterContext {
  /** The user, for "Only mine". */
  readonly userId: string;
  /** The keys of text fields, which match by containment rather than by value. */
  readonly textFields: ReadonlySet<string>;
}

/** Lower case without accents, for a text that ignores both. */
export function foldText(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

function usedFields(filter: Filter): [string, readonly string[]][] {
  return Object.entries(filter.fields ?? {}).filter(([, values]) => values.length > 0);
}

/** How many parts are in use: the text, each field with values, the types, "Only mine". */
export function filterParts(filter: Filter): number {
  return (
    (filter.text?.trim() ? 1 : 0) +
    usedFields(filter).length +
    (filter.bookingTypes === undefined ? 0 : 1) +
    (filter.mine === true ? 1 : 0)
  );
}

export function isEmptyFilter(filter: Filter): boolean {
  return filterParts(filter) === 0;
}

function strings(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((item) => typeof item === 'string') ? [...value] : undefined;
}

/** A filter a page gave (a property, an event's detail), keeping only what a filter holds. */
export function cleanFilter(value: unknown): Filter {
  if (typeof value !== 'object' || value === null) return {};
  const given = value as Record<string, unknown>;
  const fields: Record<string, string[]> = {};
  if (typeof given.fields === 'object' && given.fields !== null) {
    for (const [key, values] of Object.entries(given.fields)) {
      const kept = strings(values);
      if (kept && kept.length > 0) fields[key] = kept;
    }
  }
  const types = strings(given.bookingTypes);
  return {
    ...(typeof given.text === 'string' && given.text !== '' ? { text: given.text } : {}),
    ...(Object.keys(fields).length > 0 ? { fields } : {}),
    ...(types ? { bookingTypes: types } : {}),
    ...(given.mine === true ? { mine: true } : {}),
  };
}

function empty(value: unknown): boolean {
  return value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0);
}

function valueMatches(value: unknown, chosen: readonly string[], text: boolean): boolean {
  if (empty(value)) return chosen.includes('');
  const wanted = chosen.filter((choice) => choice !== '');
  const values = Array.isArray(value) ? value : [value];
  if (text) {
    const folded = wanted.map(foldText);
    return values.some((item) => folded.some((choice) => foldText(String(item)).includes(choice)));
  }
  return values.some((item) => wanted.includes(String(item)));
}

export function compileFilter(filter: Filter, context: FilterContext): CompiledFilter {
  const text = foldText(filter.text?.trim() ?? '');
  const fields = usedFields(filter);
  const types = filter.bookingTypes === undefined ? undefined : new Set(filter.bookingTypes);
  const onlyMine = filter.mine === true;
  const isMine = (booking: FilterBooking) =>
    booking.bookedFor === context.userId ||
    booking.createdBy === context.userId ||
    booking.resourceUserIds.includes(context.userId);
  const bookingShown = (booking: FilterBooking): boolean => {
    if (booking.kind === 'block') return true;
    if (types && !types.has(booking.bookingTypeId ?? '')) return false;
    return !onlyMine || isMine(booking);
  };
  return {
    active: filterParts(filter) > 0,
    rowsActive: text !== '' || fields.length > 0 || onlyMine,
    bookingShown,
    rowShown(row, bookings) {
      const kept = bookings.filter((booking) => booking.kind === 'booking' && bookingShown(booking));
      if (
        text &&
        !foldText(row.name).includes(text) &&
        !kept.some((booking) => foldText(booking.description ?? '').includes(text))
      ) {
        return false;
      }
      for (const [key, chosen] of fields) {
        if (!valueMatches(row.fields[key], chosen, context.textFields.has(key))) return false;
      }
      return !onlyMine || kept.length > 0;
    },
  };
}

/** The non-private `select` fields of the resource types the tree uses; a key two types share is one field. */
export function filterFields(timeline: Timeline): FilterField[] {
  const inTree = new Set(timeline.nodes.map((node) => node.resource_id).filter((id) => id !== null));
  const used = new Set(timeline.resources.filter((r) => inTree.has(r.id)).map((r) => r.resource_type_id));
  const byKey = new Map<string, { key: string; label: string; options: { value: string; label: string }[] }>();
  for (const type of timeline.resource_types) {
    if (!used.has(type.id)) continue;
    for (const def of type.field_defs) {
      if (def.type !== 'select' || def.private) continue;
      const field = byKey.get(def.key) ?? { key: def.key, label: def.label, options: [] };
      byKey.set(def.key, field);
      for (const option of def.options ?? []) {
        if (!field.options.some((known) => known.value === option.value)) {
          field.options.push({ value: option.value, label: option.label });
        }
      }
    }
  }
  return [...byKey.values()];
}

/** The keys of the tree's types' text fields, which a filter matches by containment. */
export function textFieldKeys(timeline: Timeline): Set<string> {
  return new Set(
    timeline.resource_types.flatMap((type) => type.field_defs.filter((def) => def.type === 'text').map((d) => d.key)),
  );
}
