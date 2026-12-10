/**
 * The attributes of `<os-booking-form>` (M5 spec §4.1) and its `draft` property, read into typed options and the
 * model's start.
 */
import { parseLocale } from '../options';
import { parseTheme, type Theme } from '../theme';
import type { FormInit } from './model';

export const FORM_ATTRIBUTES = [
  'api-base',
  'workspace',
  'locale',
  'theme',
  'credentials',
  'time-zone',
  'booking',
  'series',
  'booking-type',
  'resources',
  'start',
  'end',
] as const;

export interface FormOptions {
  apiBase: string;
  workspaceId: string;
  /** A canonical BCP 47 tag (M5 spec §15.1). */
  locale: string;
  /** `light` (default), `dark` or `auto`, which follows the system (M5 spec §16.3). */
  theme: Theme;
  credentials: RequestCredentials;
  /** The zone to show times of day in: an IANA name, or `local`; null: the workspace's. */
  timeZone: string | null;
  /** The booking to edit, or what to fill a new one with. */
  init: FormInit;
}

/** A partial booking to start from (the `draft` property); it wins over the attributes. */
export interface FormDraft {
  readonly booking_type_id?: string;
  readonly resources?: readonly (string | { readonly resource_id: string; readonly amount?: number | null })[];
  readonly start?: string | Date;
  readonly end?: string | Date;
  readonly fields?: Readonly<Record<string, unknown>>;
  readonly description?: string | null;
  readonly booked_for?: string | null;
  /** An RFC 5545 rule: a new booking opens with its Repeat section set to it, in the workspace's zone (M9 §4.5). */
  readonly rule?: string | null;
  /** Tentative, for a type that takes tentative bookings (M8 spec §7.1). */
  readonly tentative?: boolean;
}

const REQUIRED = ['api-base', 'workspace'] as const;

/** The form's language: as the views read theirs. */
export const parseFormLocale = parseLocale;

/** An ISO 8601 time with its offset (or a Date); undefined for anything it can't read. */
function instant(value: string | Date | null | undefined): Date | undefined {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? undefined : new Date(value.getTime());
  const text = value?.trim() ?? '';
  if (!/^\d{4}-\d{2}-\d{2}T/.test(text)) return undefined;
  const time = Date.parse(text);
  return Number.isNaN(time) ? undefined : new Date(time);
}

/** The booking to edit, or what to fill a new one with, from the attributes. */
export function readFormInit(read: (name: string) => string | null): FormInit {
  const text = (name: string) => read(name)?.trim() ?? '';
  const resources = [
    ...new Set(
      text('resources')
        .split(',')
        .map((id) => id.trim()),
    ),
  ].filter((id) => id !== '');
  const start = instant(read('start'));
  const end = instant(read('end'));
  return {
    ...(text('booking') === '' ? {} : { bookingId: text('booking') }),
    ...(text('series') === '' ? {} : { seriesId: text('series') }),
    ...(text('booking-type') === '' ? {} : { bookingTypeId: text('booking-type') }),
    ...(resources.length === 0 ? {} : { resources: resources.map((resourceId) => ({ resourceId })) }),
    ...(start ? { start } : {}),
    ...(end ? { end } : {}),
  };
}

export function readFormOptions(
  read: (name: string) => string | null,
): { options: FormOptions } | { missing: string[] } {
  const text = (name: string) => read(name)?.trim() ?? '';
  const missing = REQUIRED.filter((name) => text(name) === '');
  if (missing.length > 0) return { missing };
  const init = readFormInit(read);
  return {
    options: {
      apiBase: text('api-base'),
      workspaceId: text('workspace'),
      locale: parseLocale(read('locale')),
      theme: parseTheme(read('theme')),
      credentials: text('credentials') === 'include' ? 'include' : 'same-origin',
      timeZone: text('time-zone') || null,
      init,
    },
  };
}

/** The attributes' start with the `draft` property's values over it. */
export function formInit(attributes: FormInit, draft: FormDraft | null | undefined): FormInit {
  if (!draft) return attributes;
  const start = instant(draft.start);
  const end = instant(draft.end);
  return {
    ...attributes,
    ...(draft.booking_type_id === undefined ? {} : { bookingTypeId: draft.booking_type_id }),
    ...(draft.resources === undefined
      ? {}
      : {
          resources: draft.resources.map((item) =>
            typeof item === 'string'
              ? { resourceId: item }
              : { resourceId: item.resource_id, ...(item.amount === undefined ? {} : { amount: item.amount }) },
          ),
        }),
    ...(start ? { start } : {}),
    ...(end ? { end } : {}),
    ...(draft.fields === undefined ? {} : { fields: { ...draft.fields } }),
    ...(draft.description === undefined ? {} : { description: draft.description }),
    ...(draft.booked_for === undefined ? {} : { bookedFor: draft.booked_for }),
    ...(draft.rule ? { rule: draft.rule } : {}),
    ...(draft.tentative === undefined ? {} : { tentative: draft.tentative }),
  };
}
