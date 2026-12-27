/**
 * `<os-list>`'s rows (M5 spec §12.1): one per booking of the read, with each cell as it shows, so the grid sorts and
 * filters by what the user reads. Plain data, without a browser.
 */

import type { Booking, BookingAction, BookingType, FieldDef, PrivateBooking, Timeline } from '../api/types';
import { type WaitingFor, waitingFor } from '../approval';
import { dateFormat } from '../i18n/locale';
import { wallClock } from '../time/zone';
import type { CompiledFilter, FilterBooking } from '../timeline/filter';
import { treeRows } from '../timeline/grouping';
import { type HandoverState, handoverState } from '../timeline/handover';
import type { ResourceRow } from '../timeline/mapping';
import { unitLabel } from '../units';

/** The read's server limit on a window (spec §12.1: "the timeline read's window limit applies"). */
export const MAX_LIST_DAYS = 400;
/** A list without `from` and `to` runs from today for this many days. */
export const DEFAULT_LIST_DAYS = 90;

export interface ListRow {
  id: string;
  /** `private`: a booking the user may not view, with its label and times only. */
  kind: 'booking' | 'private';
  /** '' for a private booking. */
  status: string;
  /** '' for a private booking. */
  typeId: string;
  /** The type's name; a private booking's label (or the word for "Private"). */
  typeName: string;
  color: string;
  /** The booking's resources in the tree's order, and their names with amounts. */
  resourceIds: string[];
  resources: string;
  /** The times as the display zone's wall clock (what the grid sorts by). */
  start: Date;
  end: Date;
  /** The times as the cells show them: a day type's first and last days, in the workspace's zone. */
  startText: string;
  endText: string;
  bookedForId: string | null;
  createdById: string | null;
  /** Names (spec §12.5): the read's, else the id; '' for nobody. */
  bookedFor: string;
  createdBy: string;
  /** The description's first line (the cell), and all of it (what the filter's text matches). */
  description: string;
  fullDescription: string;
  /** Each custom field as its cell shows it, by key. */
  fields: Record<string, string>;
  allowed: BookingAction[];
  seriesId: string | null;
  /** null for a private booking. */
  version: number | null;
  /** The stage a request waits at, for a type with stages (M8 spec §3.5); null otherwise. */
  waiting: WaitingFor | null;
  /** The loan's state (M8 spec §5.1) by `ListOptions.now`; `none` without a handover and for a private booking. */
  handover: HandoverState;
  /** Not yet firm (M8 spec §7.1); false for a private booking. */
  tentative: boolean;
}

export interface ListOptions {
  /** The display zone. */
  zone: string;
  locale: string;
  /** The word for "Private", for a private booking without a label. */
  privateName: string;
  /** A person's name, or their id; by default the read's `users`. */
  nameOf?: (id: string | null) => string;
  /** The words for a half-day type's halves ("Morning", "Afternoon"); without them a noon edge shows its time. */
  halfDays?: { am: string; pm: string };
  /** The clock a row's handover state is read by; now by default. */
  now?: Date;
}

export interface ListColumn {
  key: string;
  /** The label of the first type that has the key, in the read's order. */
  label: string;
  type: string;
}

/** The rows of a read: its bookings, then its private bookings. */
export function listRows(read: Timeline, options: ListOptions): ListRow[] {
  return [
    ...read.bookings.map((booking) => bookingRow(read, booking, options)),
    ...read.private_bookings.map((block) => privateRow(read, block, options)),
  ];
}

/** Whether any of the read's booking types hands over (M8 spec §5.1): the list then shows its Handover column. */
export function handsOver(read: Pick<Timeline, 'booking_types'>): boolean {
  return read.booking_types.some((type) => (type.handover ?? 'none') !== 'none');
}

/** A booking's row. */
export function bookingRow(read: Timeline, booking: Booking, options: ListOptions): ListRow {
  const type = read.booking_types.find((known) => known.id === booking.booking_type_id);
  const nameOf = options.nameOf ?? namesOf(read);
  const times = rowTimes(read, booking.start, booking.end, type, options);
  return {
    id: booking.id,
    kind: 'booking',
    status: booking.status,
    typeId: booking.booking_type_id,
    typeName: type?.name ?? '',
    color: type?.color ?? '',
    ...rowResources(read, booking.resources, options.locale),
    ...times,
    bookedForId: booking.booked_for ?? null,
    createdById: booking.created_by ?? null,
    bookedFor: nameOf(booking.booked_for ?? null),
    createdBy: nameOf(booking.created_by ?? null),
    description: (booking.description ?? '').split('\n', 1)[0] ?? '',
    fullDescription: booking.description ?? '',
    fields: fieldTexts(read, type, booking.fields ?? {}, options.locale),
    allowed: [...(read.allowed[booking.id] ?? [])],
    seriesId: booking.series_id ?? null,
    version: booking.version,
    waiting: waitingFor(booking, type),
    handover: handoverState(booking, options.now ?? new Date()),
    tentative: booking.tentative === true,
  };
}

/** A private booking's row: its label and times only (M3 spec §4.7). */
export function privateRow(read: Timeline, block: PrivateBooking, options: ListOptions): ListRow {
  return {
    id: block.id,
    kind: 'private',
    status: '',
    typeId: '',
    typeName: block.label || options.privateName,
    color: '',
    ...rowResources(read, block.resources, options.locale),
    ...rowTimes(read, block.start, block.end, undefined, options),
    bookedForId: null,
    createdById: null,
    bookedFor: '',
    createdBy: '',
    description: '',
    fullDescription: '',
    fields: {},
    allowed: [],
    seriesId: null,
    version: null,
    waiting: null,
    handover: 'none',
    tentative: false,
  };
}

/** One column per custom field key, labelled by the first type that has it, in the read's order. */
export function listColumns(read: Timeline): ListColumn[] {
  const columns = new Map<string, ListColumn>();
  for (const type of read.booking_types) {
    for (const def of type.field_defs) {
      if (!columns.has(def.key)) columns.set(def.key, { key: def.key, label: def.label, type: def.type });
    }
  }
  return [...columns.values()];
}

/**
 * Whether a row shows under the filter (M5 spec §8.1, §12.1): when the timeline would show its booking on one of its
 * rows, with this booking on it. A private booking follows its rows: one shows by itself. A booking with no resource
 * in the tree shows only while no filter is in use. The calendar asks it of its entries too (spec §11.1), with the
 * resources it shows them on.
 */
export function listMatches(filter: CompiledFilter, row: FilterEntry, read: Timeline): boolean {
  return listMatcher(filter, read)(row);
}

/**
 * `listMatches` for a whole pass over the rows: what it needs of the read is gathered once, when the matcher is made,
 * so a store's filter can ask it about every row without reading the read again for each.
 */
export function listMatcher(filter: CompiledFilter, read: Timeline): (row: FilterEntry) => boolean {
  if (!filter.active) return () => true;
  const resources = new Map(read.resources.map((resource) => [resource.id, resource]));
  return (row) => {
    const facts: FilterBooking =
      row.kind === 'private'
        ? { kind: 'block', resourceUserIds: [] }
        : {
            kind: 'booking',
            bookingTypeId: row.typeId,
            description: row.fullDescription,
            bookedFor: row.bookedForId,
            createdBy: row.createdById,
            resourceUserIds: row.resourceIds.map((id) => resources.get(id)?.user_id ?? null),
            tentative: row.tentative,
          };
    if (!filter.bookingShown(facts)) return false;
    return row.resourceIds.some((id) => {
      const resource = resources.get(id);
      if (!resource) return false;
      if (!filter.rowsActive) return true;
      return filter.rowShown({ name: resource.name, fields: resource.fields ?? {}, bookable: true }, [facts]);
    });
  };
}

/** What `listMatches` reads of a row: a booking, or a private one (a block that follows its resources). */
export type FilterEntry = Pick<
  ListRow,
  'kind' | 'typeId' | 'fullDescription' | 'bookedForId' | 'createdById' | 'resourceIds' | 'tentative'
>;

/** The list's window (Decision 7): dates, `to` included; its start and end as wall-clock midnights. */
export interface ListWindow {
  from: string;
  to: string;
  days: number;
  start: Date;
  end: Date;
  /** Whether a longer window was cut to the read's limit. */
  cut: boolean;
}

/**
 * The window `from`–`to` (`YYYY-MM-DD`, `to` included). Without them it runs from `today` (a wall-clock date) for 90
 * days; one of them alone keeps 90 days; a `to` before `from` is `from`; over 400 days it's cut to 400.
 */
export function listWindow(from: string | null, to: string | null, today: Date): ListWindow {
  const first = parseDay(from);
  const last = parseDay(to);
  let start: Date;
  let days: number;
  if (first && last) {
    start = first;
    days = Math.max(1, dayCount(first, last) + 1);
  } else if (first) {
    start = first;
    days = DEFAULT_LIST_DAYS;
  } else if (last) {
    start = addDays(last, 1 - DEFAULT_LIST_DAYS);
    days = DEFAULT_LIST_DAYS;
  } else {
    start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    days = DEFAULT_LIST_DAYS;
  }
  const cut = days > MAX_LIST_DAYS;
  return windowOf(start, Math.min(days, MAX_LIST_DAYS), cut);
}

/** The window moved by `count` lengths (Back: -1, Forward: 1). */
export function stepWindow(window: ListWindow, count: number): ListWindow {
  return windowOf(addDays(window.start, count * window.days), window.days, false);
}

function windowOf(start: Date, days: number, cut: boolean): ListWindow {
  const end = addDays(start, days);
  return { from: dayText(start), to: dayText(addDays(end, -1)), days, start, end, cut };
}

function parseDay(text: string | null): Date | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text?.trim() ?? '');
  if (!match) return undefined;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date : undefined;
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

/** Whole days from `a` to `b` (local midnights; daylight saving changes don't count). */
function dayCount(a: Date, b: Date): number {
  return Math.round(
    (Date.UTC(b.getFullYear(), b.getMonth(), b.getDate()) - Date.UTC(a.getFullYear(), a.getMonth(), a.getDate())) /
      86_400_000,
  );
}

function dayText(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function namesOf(read: Timeline): (id: string | null) => string {
  const names = new Map((read.users ?? []).map((user) => [user.id, user.display_name]));
  return (id) => {
    if (id === null) return '';
    const name = names.get(id) ?? '';
    return name === '' ? id : name;
  };
}

/** The tree's resources' places in its order, each once; kept per tree, which a read and its live changes share. */
const ORDERS = new WeakMap<object, Map<string, number>>();

function treeOrder(read: Timeline): Map<string, number> {
  const cached = ORDERS.get(read.nodes);
  if (cached) return cached;
  const order = new Map<string, number>();
  const visit = (rows: readonly ResourceRow[]) => {
    for (const row of rows) {
      if (row.resourceId !== null && !order.has(row.resourceId)) order.set(row.resourceId, order.size);
      visit(row.children ?? []);
    }
  };
  visit(treeRows(read));
  ORDERS.set(read.nodes, order);
  return order;
}

function rowResources(
  read: Timeline,
  allocations: readonly { resource_id: string; amount?: number | null }[],
  locale: string,
): { resourceIds: string[]; resources: string } {
  const order = treeOrder(read);
  const place = (id: string) => order.get(id) ?? order.size;
  const sorted = [...allocations].sort((a, b) => place(a.resource_id) - place(b.resource_id));
  const number = new Intl.NumberFormat(locale);
  const names = sorted.map((allocation) => {
    const resource = read.resources.find((known) => known.id === allocation.resource_id);
    const name = resource?.name ?? allocation.resource_id;
    const amount = allocation.amount;
    if (amount === null || amount === undefined || amount === resource?.capacity) return name;
    const type = read.resource_types.find((known) => known.id === resource?.resource_type_id);
    const unit = type ? unitLabel(type, locale, amount) : '';
    return `${name} (${number.format(amount)}${unit ? ` ${unit}` : ''})`;
  });
  return { resourceIds: sorted.map((allocation) => allocation.resource_id), resources: names.join(', ') };
}

function rowTimes(
  read: Timeline,
  startIso: string,
  endIso: string,
  type: BookingType | undefined,
  options: ListOptions,
): Pick<ListRow, 'start' | 'end' | 'startText' | 'endText'> {
  const startUtc = new Date(startIso);
  const endUtc = new Date(endIso);
  const start = wallClock(startUtc, options.zone);
  const end = wallClock(endUtc, options.zone);
  const when = dateFormat(options.locale, { dateStyle: 'medium', timeStyle: 'short' });
  const zone = read.workspace.time_zone;
  // A private block has no type: one from midnight to midnight in the workspace is whole days, named as a day type's.
  const midnight = (utc: Date) => {
    const shown = wallClock(utc, zone);
    return shown.getHours() === 0 && shown.getMinutes() === 0 && shown.getSeconds() === 0;
  };
  const wholeDays = type === undefined && endUtc > startUtc && midnight(startUtc) && midnight(endUtc);
  if (type?.granularity === 'day' || type?.granularity === 'half_day' || wholeDays) {
    // A day type's days are the workspace's: its first day, and the day its end includes (spec §12.1). A half-day
    // type's edge at noon names its half, as the form picks it.
    const date = dateFormat(options.locale, { dateStyle: 'medium' });
    const edge = (utc: Date, which: 'start' | 'end'): string => {
      const shown = wallClock(utc, zone);
      const noon = shown.getHours() === 12 && shown.getMinutes() === 0;
      if (type?.granularity === 'half_day' && noon) {
        const halves = options.halfDays;
        if (!halves) return when.format(shown);
        return `${date.format(shown)} (${which === 'start' ? halves.pm : halves.am})`;
      }
      const last = which === 'end' ? new Date(Math.max(startUtc.getTime(), utc.getTime() - 1)) : utc;
      return date.format(wallClock(last, zone));
    };
    return { start, end, startText: edge(startUtc, 'start'), endText: edge(endUtc, 'end') };
  }
  return { start, end, startText: when.format(start), endText: when.format(end) };
}

function fieldTexts(
  read: Timeline,
  type: BookingType | undefined,
  values: Record<string, unknown>,
  locale: string,
): Record<string, string> {
  const defs = new Map<string, FieldDef>();
  for (const def of type?.field_defs ?? []) defs.set(def.key, def);
  // A key the booking's own type lacks reads as the first type that has it does.
  for (const known of read.booking_types)
    for (const def of known.field_defs) if (!defs.has(def.key)) defs.set(def.key, def);
  const texts: Record<string, string> = {};
  for (const [key, value] of Object.entries(values)) {
    const def = defs.get(key);
    const names = def?.type === 'resource' ? resourceNames(read, [value].flat()) : undefined;
    texts[key] = fieldValueText(def, value, locale, names);
  }
  return texts;
}

/** The read's names of the resources with these ids, as `fieldValueText` takes them. */
function resourceNames(read: Timeline, ids: readonly unknown[]): Map<string, string> {
  const known = read.resources.filter((resource) => ids.includes(resource.id));
  return new Map(known.map((resource) => [`resource:${resource.id}`, resource.name]));
}

const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * A field's value as its cell shows it: an option's label, a list joined, ✓ for true, a date in the locale; users and
 * groups by the names given (`kind:id`), those unknown left out; nothing for a picture, which is drawn instead (M8
 * part E). What names something else by its id, a `resource` field or a plugin's own type (`products.location`), goes by
 * the names given too (`<type>:<id>`): an id tells a reader nothing, so without a name it is left out.
 */
export function fieldValueText(
  def: FieldDef | undefined,
  value: unknown,
  locale: string,
  names: ReadonlyMap<string, string> = new Map(),
): string {
  if (Array.isArray(value))
    return value
      .map((item) => fieldValueText(def, item, locale, names))
      .filter((text) => text !== '')
      .join(', ');
  if (value === null || value === undefined || def?.type === 'image') return '';
  if (def?.type === 'principals' && typeof value === 'object') {
    const { kind, id } = value as { kind?: unknown; id?: unknown };
    return names.get(`${String(kind)}:${String(id)}`) ?? '';
  }
  if (typeof value === 'string' && (def?.type === 'resource' || def?.type.includes('.')))
    return names.get(`${def.type}:${value}`) ?? (ID.test(value) ? '' : value);
  if (typeof value === 'boolean') return value ? '✓' : '';
  if (def?.type === 'select') {
    const option = (def.options ?? []).find((known) => known.value === value);
    return option?.label ?? String(value);
  }
  if (def?.type === 'date' && typeof value === 'string') {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (match) {
      const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
      return dateFormat(locale, { dateStyle: 'medium' }).format(date);
    }
  }
  if (typeof value === 'number') return new Intl.NumberFormat(locale).format(value);
  if (typeof value === 'object') return '';
  return String(value);
}
