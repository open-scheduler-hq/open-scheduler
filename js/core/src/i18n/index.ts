/**
 * Messages for every error, item and warning code (spec §5.6, §6.4), as ICU messages formatted with
 * `intl-messageformat`. Times show in the translator's time zone, by default the browser's (M2 spec §10.2).
 */
import { IntlMessageFormat } from 'intl-messageformat';
import type { Problem } from '../api/types';
import { wallClock } from '../time/zone';
import de from './de.json';
import en from './en.json';

export const LOCALES = ['en', 'de'] as const;
export type Locale = (typeof LOCALES)[number];
export type Messages = Readonly<Record<string, string>>;

export const messages: Readonly<Record<Locale, Messages>> = { en, de };

export type Params = Readonly<Record<string, unknown>>;
export type Path = readonly (string | number)[];

export interface TranslatorOptions {
  /** The IANA zone times show in, e.g. a timeline's display zone; default: the browser's. */
  timeZone?: string;
}

export interface Translator {
  readonly locale: Locale;
  /** The zone times show in; undefined for the browser's. */
  readonly timeZone: string | undefined;
  /** The message for `code`; `path` (of a validation item) fills `{path}`, `{field}` and `{hasPath}`. */
  t(code: string, params?: Params, path?: Path): string;
  /** One line per validation item, the message for the code, or the server's English `detail` for unknown codes. */
  formatProblem(problem: Problem): string;
}

const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

/** The param of each code that holds an ISO 8601 duration (spec §2.2): it reads as words, e.g. "8 hours". */
const DURATION_PARAMS = new Map([
  ['booking.too_short', 'min'],
  ['booking.too_long', 'max'],
  ['booking.too_soon', 'min'],
  ['booking.too_far_ahead', 'max'],
]);
/** The params of each code that hold a calendar date, `YYYY-MM-DD`: they read as dates, the same in every zone. */
const DATE_PARAMS = new Map([['quota.exceeded', ['period_start', 'period_end']]]);
/** The params of each code that hold an amount in the unit its `unit` param names (M2 spec §6.4). */
const AMOUNT_PARAMS = new Map([['quota.exceeded', ['available', 'used']]]);
/** A quota unit's unit of `Intl.NumberFormat`; `bookings` are counted with `ui.bookings_count`. */
const AMOUNT_UNITS = new Map([
  ['days', 'day'],
  ['hours', 'hour'],
  ['working_hours', 'hour'],
]);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DURATION = /^P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/;
const DURATION_UNITS = ['year', 'month', 'week', 'day', 'hour', 'minute', 'second'] as const;

/** An ISO 8601 duration in words, such as "1 day, 12 hours" or "1 Tag, 12 Stunden"; anything else as it is. */
function durationText(text: string, locale: Locale): string {
  const match = text.endsWith('T') ? null : DURATION.exec(text);
  const parts = DURATION_UNITS.flatMap((unit, index) => {
    const amount = Number(match?.[index + 1] ?? 0);
    return amount > 0
      ? [new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'long' }).format(amount)]
      : [];
  });
  return parts.length > 0 ? new Intl.ListFormat(locale, { style: 'long', type: 'unit' }).format(parts) : text;
}

/** A calendar date in words, such as "Jan 1, 2027" or "01.01.2027"; anything else as it is. */
function dateText(text: string, locale: Locale): string {
  const day = new Date(`${text}T00:00:00Z`);
  if (!DATE.test(text) || Number.isNaN(day.getTime())) return text;
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(day);
}

interface Context {
  locale: Locale;
  timeZone: string | undefined;
  /** "3 bookings": `ui.bookings_count` for `count`. */
  bookings(count: number): string;
}

/** An amount in a quota's unit, such as "2.5 days", "1 Stunde" or "3 bookings"; a unit it doesn't know, as a number. */
function amountText(value: unknown, unit: unknown, context: Context): unknown {
  const amount = typeof value === 'number' ? value : typeof value === 'string' && value !== '' ? Number(value) : NaN;
  if (Number.isNaN(amount)) return value;
  if (unit === 'bookings') return context.bookings(amount);
  const name = typeof unit === 'string' ? AMOUNT_UNITS.get(unit) : undefined;
  const options: Intl.NumberFormatOptions = name ? { style: 'unit', unit: name, unitDisplay: 'long' } : {};
  return new Intl.NumberFormat(context.locale, options).format(amount);
}

function present(value: unknown): 'yes' | 'no' {
  return typeof value === 'string' && value !== '' ? 'yes' : 'no';
}

function prepare(code: string, params: Params, path: Path, context: Context): Record<string, unknown> {
  const { locale, timeZone } = context;
  const parts = path.map(String);
  const values: Record<string, unknown> = {
    path: parts.join('.'),
    field: parts.at(-1) ?? '',
    hasPath: parts.length > 0 ? 'yes' : 'no',
    hasResource: present(params.resource_name),
    hasPeriod: present(params.period_start),
    // a quota finding about a subject the user may not see has no amounts (M3 spec §4.5)
    hasAmounts: params.used === undefined || params.used === null ? 'no' : 'yes',
  };
  for (const [key, value] of Object.entries(params)) {
    if (typeof value === 'string' && DURATION_PARAMS.get(code) === key) values[key] = durationText(value, locale);
    else if (typeof value === 'string' && DATE_PARAMS.get(code)?.includes(key)) values[key] = dateText(value, locale);
    else if (AMOUNT_PARAMS.get(code)?.includes(key)) values[key] = amountText(value, params.unit, context);
    else if (typeof value === 'string' && TIMESTAMP.test(value)) {
      // ICU formats a Date in the browser's zone, so another zone's times go in as its wall clock.
      values[key] = timeZone === undefined ? new Date(value) : wallClock(new Date(value), timeZone);
    } else if (Array.isArray(value)) values[key] = value.map(String).join(', ');
    else if (value === null || value === undefined) values[key] = '';
    else values[key] = value;
  }
  return values;
}

export function createTranslator(locale: Locale, options: TranslatorOptions = {}): Translator {
  const { timeZone } = options;
  const catalog = messages[locale];
  const compiled = new Map<string, IntlMessageFormat>();

  function compile(code: string): IntlMessageFormat {
    let format = compiled.get(code);
    if (!format) {
      format = new IntlMessageFormat(catalog[code] ?? catalog.unknown ?? code, locale);
      compiled.set(code, format);
    }
    return format;
  }

  const context: Context = { locale, timeZone, bookings: (count) => t('ui.bookings_count', { count }) };

  function t(code: string, params: Params = {}, path: Path = []): string {
    const known = Object.hasOwn(catalog, code) ? code : 'unknown';
    try {
      return String(compile(known).format(prepare(known, params, path, context)));
    } catch {
      return String(compile('unknown').format({})); // a param the message needs is missing
    }
  }

  function formatProblem(problem: Problem): string {
    if (problem.errors?.length) {
      return problem.errors.map((item) => t(item.code, item.params ?? {}, item.path)).join('\n');
    }
    if (Object.hasOwn(catalog, problem.code)) return t(problem.code, problem.params ?? {});
    return problem.detail || t('unknown');
  }

  return { locale, timeZone, t, formatProblem };
}
