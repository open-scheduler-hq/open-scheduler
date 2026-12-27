/**
 * The booking form's draft (M5 spec §4): what the user has filled in, and the API bodies it becomes. Plain data and
 * pure functions, so the rules are tested without a browser. An edit sends only what changed (§4.4), so an endpoint the
 * user didn't touch keeps its stored value even off the grid, and `booked_for` keeps following the row (M3 spec §2.2).
 */
import type { Booking, BookingInput, BookingPatch, BookingType, FieldDef } from '../api/types';
import { gridOf } from '../time/grid';
import { placed } from './times';

export interface DraftAllocation {
  readonly resourceId: string;
  /** In the resource type's unit; null: the resource's full capacity. */
  readonly amount: number | null;
}

export interface Draft {
  readonly bookingTypeId: string;
  readonly resources: readonly DraftAllocation[];
  readonly start: Date;
  readonly end: Date;
  /** Whom it's for: a user id, null for nobody, undefined while the user hasn't chosen (the server decides). */
  readonly bookedFor: string | null | undefined;
  /** Custom field values by key; a key without a value is left out. */
  readonly fields: Readonly<Record<string, unknown>>;
  readonly description: string | null;
  /** "Confirm now": send `status: confirmed`. */
  readonly confirm: boolean;
  /** "Save anyway": send `override_rules`. */
  readonly overrideRules: boolean;
  /** Not yet firm (M8 spec §7.1): on a type with `tentative`, or kept from the stored booking until cleared. */
  readonly tentative: boolean;
}

/** Whether a field value counts as filled in: not missing, not null, not empty text. */
export function hasValue(value: unknown): boolean {
  return value !== undefined && value !== null && !(typeof value === 'string' && value.trim() === '');
}

function text(value: string | null | undefined): string | null {
  return value === null || value === undefined || value.trim() === '' ? null : value;
}

/** The fields to send: the filled-in ones, without the keys the user can't see (`hidden`), which the server keeps. */
function sentFields(fields: Readonly<Record<string, unknown>>, hidden: ReadonlySet<string>): Record<string, unknown> {
  const sent: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (!hidden.has(key) && hasValue(value)) sent[key] = value;
  }
  return sent;
}

/** What a new booking starts from: a resource's `amount` left out takes the type's default. */
export interface DraftInit {
  readonly bookingTypeId?: string;
  readonly resources?: readonly { readonly resourceId: string; readonly amount?: number | null }[];
  readonly start: Date;
  readonly end: Date;
  readonly bookedFor?: string | null;
  readonly fields?: Readonly<Record<string, unknown>>;
  readonly description?: string | null;
}

/**
 * The types a new booking may take: those that aren't archived (M8 spec §7.3) nor a kind's prototype (M10 spec
 * §3.6).
 */
export function openTypes<T extends Pick<BookingType, 'archived'> & { readonly prototype?: boolean }>(
  types: readonly T[],
): T[] {
  return types.filter((type) => type.archived !== true && type.prototype !== true);
}

/**
 * A new booking's draft: the type asked for (else the first), never an archived one, the
 * type's default amount on each resource. Without a type open to new bookings, `bookingTypeId` is ''.
 */
export function newDraft(types: readonly BookingType[], init: DraftInit): Draft {
  const open = openTypes(types);
  const type = open.find((t) => t.id === init.bookingTypeId) ?? open[0];
  const amount = type?.default_amount ?? null;
  return {
    bookingTypeId: type?.id ?? '',
    resources: (init.resources ?? []).map((r) => ({
      resourceId: r.resourceId,
      amount: r.amount === undefined ? amount : r.amount,
    })),
    start: init.start,
    end: init.end,
    bookedFor: init.bookedFor,
    fields: { ...(init.fields ?? {}) },
    description: init.description ?? null,
    confirm: false,
    overrideRules: false,
    tentative: false,
  };
}

/** The draft of a stored booking. */
/** What a booking and a series' template share: what a draft is made from and compared with. */
export type Template = Pick<
  Booking,
  'booking_type_id' | 'resources' | 'start' | 'end' | 'fields' | 'description' | 'booked_for' | 'tentative'
>;

export function storedDraft(booking: Template): Draft {
  return {
    bookingTypeId: booking.booking_type_id,
    resources: booking.resources.map((r) => ({ resourceId: r.resource_id, amount: r.amount ?? null })),
    start: new Date(booking.start),
    end: new Date(booking.end),
    bookedFor: undefined,
    fields: { ...booking.fields },
    description: booking.description,
    confirm: false,
    overrideRules: false,
    tentative: booking.tentative === true,
  };
}

/** Whether two values of a draft are the same: dates by instant, the rest by their JSON. */
function same(a: unknown, b: unknown): boolean {
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * The user's changes on someone else's newer version (spec §4.4, after a 412): each part of `mine` that differs from
 * `base`, the version the user started from, keeps the user's value; every other part takes `theirs`. Custom fields
 * merge key by key, so a field either side changed keeps that side's value, and one the user cleared stays cleared.
 */
export function rebaseDraft(mine: Draft, base: Draft, theirs: Draft): Draft {
  const pick = <K extends keyof Draft>(key: K): Draft[K] => (same(mine[key], base[key]) ? theirs[key] : mine[key]);
  const fields: Record<string, unknown> = {};
  for (const key of new Set([
    ...Object.keys(theirs.fields),
    ...Object.keys(mine.fields),
    ...Object.keys(base.fields),
  ])) {
    const value = same(mine.fields[key], base.fields[key]) ? theirs.fields[key] : mine.fields[key];
    if (value !== undefined) fields[key] = value;
  }
  return {
    bookingTypeId: pick('bookingTypeId'),
    resources: pick('resources'),
    start: pick('start'),
    end: pick('end'),
    bookedFor: pick('bookedFor'),
    fields,
    description: pick('description'),
    confirm: pick('confirm'),
    overrideRules: pick('overrideRules'),
    tentative: pick('tentative'),
  };
}

/**
 * The draft after the user picks another type (spec §4.3): the times go to the new type's grid, each amount to its
 * default, and the fields to the new type's, keeping the values of keys the two types share.
 */
export function switchType(draft: Draft, to: BookingType, gridZone: string): Draft {
  const keys = new Set(to.field_defs.map((def) => def.key));
  const fields = Object.fromEntries(Object.entries(draft.fields).filter(([key]) => keys.has(key)));
  const times = placed(draft.start, draft.end, { start: true, end: true }, gridOf(to), gridZone);
  return {
    ...draft,
    bookingTypeId: to.id,
    resources: draft.resources.map((r) => ({ resourceId: r.resourceId, amount: to.default_amount ?? null })),
    start: times.start,
    end: times.end,
    fields,
    confirm: draft.confirm && to.approval === 'required',
    tentative: draft.tentative && to.tentative === true,
  };
}

/** The body of `POST /v1/bookings`. `booked_for` only when the user chose; empty fields and description left out. */
export function createInput(draft: Draft, hidden: ReadonlySet<string> = new Set()): BookingInput {
  const description = text(draft.description);
  const fields = sentFields(draft.fields, hidden);
  return {
    booking_type_id: draft.bookingTypeId,
    start: draft.start.toISOString(),
    end: draft.end.toISOString(),
    resources: draft.resources.map((r) => ({ resource_id: r.resourceId, amount: r.amount })),
    ...(Object.keys(fields).length > 0 ? { fields } : {}),
    ...(description === null ? {} : { description }),
    ...(draft.bookedFor === undefined ? {} : { booked_for: draft.bookedFor }),
    ...(draft.confirm ? { status: 'confirmed' as const } : {}),
    ...(draft.overrideRules ? { override_rules: true } : {}),
    ...(draft.tentative ? { tentative: true } : {}),
  };
}

function sameAllocations(draft: Draft, stored: Template): boolean {
  const key = (id: string, amount: number | null | undefined) => `${id}\u0000${amount ?? ''}`;
  const now = draft.resources.map((r) => key(r.resourceId, r.amount)).sort();
  const before = stored.resources.map((r) => key(r.resource_id, r.amount)).sort();
  return now.length === before.length && now.every((item, index) => item === before[index]);
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * The body of `PATCH /v1/bookings/{id}`: only what differs from `stored`. `fields` goes whole when any visible field
 * changed, without the keys the user can't see (`hidden`), which the server keeps (M3 spec §4.3).
 */
export function changedPatch(draft: Draft, stored: Template, hidden: ReadonlySet<string> = new Set()): BookingPatch {
  const patch: BookingPatch = {};
  if (draft.bookingTypeId !== stored.booking_type_id) patch.booking_type_id = draft.bookingTypeId;
  if (draft.start.getTime() !== new Date(stored.start).getTime()) patch.start = draft.start.toISOString();
  if (draft.end.getTime() !== new Date(stored.end).getTime()) patch.end = draft.end.toISOString();
  if (!sameAllocations(draft, stored)) {
    patch.resources = draft.resources.map((r) => ({ resource_id: r.resourceId, amount: r.amount }));
  }
  const now = sentFields(draft.fields, hidden);
  const before = sentFields(stored.fields, hidden);
  const keys = new Set([...Object.keys(now), ...Object.keys(before)]);
  if ([...keys].some((key) => !sameValue(now[key], before[key]))) patch.fields = now;
  if (text(draft.description) !== text(stored.description)) patch.description = text(draft.description);
  if (draft.bookedFor !== undefined && draft.bookedFor !== stored.booked_for) patch.booked_for = draft.bookedFor;
  if (draft.confirm) patch.status = 'confirmed';
  if (draft.overrideRules) patch.override_rules = true;
  if (draft.tentative !== (stored.tentative === true)) patch.tentative = draft.tentative;
  return patch;
}

/** The private field keys of a type: the ones the form hides and never sends when the user may not see them. */
export function privateKeys(type: Pick<BookingType, 'field_defs'> | undefined): string[] {
  return (type?.field_defs ?? []).filter((def: FieldDef) => def.private === true).map((def) => def.key);
}

/**
 * Whether the draft can be checked and saved: a type, a resource, times in order, and every required field the user
 * sees filled in (spec §4.5).
 */
export function isComplete(draft: Draft, type: BookingType | undefined, hidden: ReadonlySet<string> = new Set()) {
  if (!type || type.id !== draft.bookingTypeId || draft.resources.length === 0) return false;
  if (!(draft.start.getTime() < draft.end.getTime())) return false;
  return type.field_defs.every((def) => !def.required || hidden.has(def.key) || hasValue(draft.fields[def.key]));
}

/**
 * Whom a new booking is for when the user hasn't chosen, as the server decides it (M3 spec §2.2): the user of its only
 * resource that is a user; nobody (null) when none is and one is a person without a user (`isUnlinked`); else the
 * creator, `me`.
 */
export function defaultBookedFor(
  resources: readonly DraftAllocation[],
  userOf: (resourceId: string) => string | null | undefined,
  me: string,
  isUnlinked: (resourceId: string) => boolean = () => false,
): string | null {
  const users = resources.map((r) => userOf(r.resourceId)).filter((user): user is string => !!user);
  if (users.length === 1) return users[0] as string;
  return users.length === 0 && resources.some((r) => isUnlinked(r.resourceId)) ? null : me;
}

/** The save button's label: "Send request" when the dry run says the booking would wait for approval. */
export function saveLabel(status: Booking['status'] | undefined): 'save' | 'request' {
  return status === 'requested' ? 'request' : 'save';
}

/**
 * The value the fallback editor sends (spec §5.2): the stored value when its text is unchanged; else the JSON the
 * text holds, or the text itself as a string.
 */
export function fallbackValue(text: string, stored: unknown, storedText: string): unknown {
  if (text === storedText) return stored;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** The text the fallback editor shows for a value: its JSON, or nothing for no value. */
export function fallbackText(value: unknown): string {
  return value === undefined ? '' : JSON.stringify(value);
}
