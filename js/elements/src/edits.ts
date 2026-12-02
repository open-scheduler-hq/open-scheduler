/**
 * The booking editor's values → the API's create and update bodies. The editor in M1 covers the booking type, start,
 * end and description, plus the amount of a booking with one resource (spec §6.3).
 */
import type { BookingInput, BookingPatch } from '@open-scheduler/core';

/** What Bryntum's editor hands to `beforeEventSave` (only the fields we put in it). */
export interface EditorValues {
  bookingTypeId?: string | null;
  startDate?: Date | null;
  endDate?: Date | null;
  description?: string | null;
  /** The number field gives `null` or `NaN` when empty. */
  amount?: number | null;
}

/** The booking as it was before the edit. */
export interface EditedBooking {
  bookingTypeId: string;
  startDate: Date;
  endDate: Date;
  description: string | null;
  resources: readonly { resource_id: string; amount: number | null }[];
}

function text(value: string | null | undefined): string | null {
  return value === null || value === undefined || value.trim() === '' ? null : value;
}

function amount(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function iso(date: Date | null | undefined, fallback: Date): string {
  return (date ?? fallback).toISOString();
}

/**
 * A new booking on the row it was drawn on. The editor starts with the booking type's default amount, so what it shows
 * is what gets booked: an empty amount means full capacity, as it does on an edit. An empty description is left out.
 */
export function createInput(
  values: EditorValues & { startDate: Date; endDate: Date },
  resourceId: string,
): BookingInput {
  const description = text(values.description);
  return {
    booking_type_id: values.bookingTypeId ?? '',
    start: values.startDate.toISOString(),
    end: values.endDate.toISOString(),
    resources: [{ resource_id: resourceId, amount: amount(values.amount) }],
    ...(description === null ? {} : { description }),
  };
}

/**
 * On a new booking, the amount follows the chosen type's default (`null`: full capacity) until the user picks an amount
 * of their own.
 */
export function followTypeDefault(
  current: number | null | undefined,
  before: number | null | undefined,
  after: number | null | undefined,
): number | null {
  const value = amount(current);
  return value === amount(before) ? amount(after) : value;
}

/**
 * Only what changed. The amount is the single resource's; for a booking with several resources the editor hides it,
 * and their amounts are never touched. A cleared amount means full capacity, as `null` does in the API.
 */
export function updatePatch(values: EditorValues, before: EditedBooking): BookingPatch {
  const patch: BookingPatch = {};
  if (values.bookingTypeId && values.bookingTypeId !== before.bookingTypeId)
    patch.booking_type_id = values.bookingTypeId;
  const start = iso(values.startDate, before.startDate);
  if (start !== before.startDate.toISOString()) patch.start = start;
  const end = iso(values.endDate, before.endDate);
  if (end !== before.endDate.toISOString()) patch.end = end;
  if ('description' in values && text(values.description) !== text(before.description)) {
    patch.description = text(values.description);
  }
  const [only, ...others] = before.resources;
  if (only && others.length === 0 && 'amount' in values && amount(values.amount) !== amount(only.amount)) {
    patch.resources = [{ resource_id: only.resource_id, amount: amount(values.amount) }];
  }
  return patch;
}
