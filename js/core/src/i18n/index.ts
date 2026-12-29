/**
 * Messages for every error, item and warning code (spec §5.6, §6.4), as ICU messages formatted with
 * `intl-messageformat`. Times show in the translator's time zone, by default the browser's (M2 spec §10.2). A
 * translator takes any BCP 47 tag (M5 spec §15.1): its language picks the messages, the whole tag the formats.
 */
import { IntlMessageFormat, type Options } from 'intl-messageformat';
import type { Problem } from '../api/types';
import { browserZone, wallClock } from '../time/zone';
import de from './de.json';
import en from './en.json';
import { canonicalLocale, dateFormat, formatLocale, messageLanguage, PSEUDO_LOCALE, wordsLocale } from './locale';

export {
  canonicalLocale,
  dateFormat,
  formatLocale,
  messageLanguage,
  PSEUDO_LOCALE,
  weekStartDay,
  wordsLocale,
} from './locale';

export const LOCALES = ['en', 'de'] as const;
export type Locale = (typeof LOCALES)[number];
export type Messages = Readonly<Record<string, string>>;

export const messages: Readonly<Record<Locale, Messages>> = { en, de };

export type Params = Readonly<Record<string, unknown>>;
export type Path = readonly (string | number)[];

/** Whose days a booking has, when its type books days, whole ones or halves: the zone they are in. */
export interface DaysOf {
  zone: string;
}

export interface TranslatorOptions {
  /** The IANA zone times show in, e.g. a timeline's display zone; default: the browser's. */
  timeZone?: string;
  /**
   * What its messages are about is booked in days: a span of them reads as days of their zone ("Jan 18, 2027, the
   * morning"), whatever zone times show in. Without it, or for anything else, as days or times in `timeZone`.
   */
  days?: DaysOf;
  /**
   * More texts over the built-in ones, later catalogs winning (M4 spec §9.3): the server plugins', then the UI
   * registry's. A text that isn't an ICU message, or isn't text, is left out with a warning.
   */
  messages?: readonly Messages[];
}

export interface Translator {
  /** The canonical tag, e.g. `de-AT`: what `Intl` formats with. */
  readonly locale: string;
  /** The language of the messages: German for any German tag, else English. */
  readonly language: Locale;
  /** The zone times show in; undefined for the browser's. */
  readonly timeZone: string | undefined;
  /** The message for `code`; `path` (of a validation item) fills `{path}`, `{field}` and `{hasPath}`. */
  t(code: string, params?: Params, path?: Path): string;
  /** A line for each thing the validation items say, the message for the code, or the server's English `detail` for unknown codes. */
  formatProblem(problem: Problem): string;
}

const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

/** The param of each code that holds an ISO 8601 duration (spec §2.2): it reads as words, e.g. "8 hours". */
const DURATION_PARAMS = new Map([
  ['booking.too_short', 'min'],
  ['booking.too_long', 'max'],
  ['booking.too_large', 'max'],
  ['booking.too_soon', 'min'],
  ['booking.too_far_ahead', 'max'],
]);
/** The params of each code that hold a calendar date, `YYYY-MM-DD`: they read as dates, the same in every zone. */
const DATE_PARAMS = new Map([
  ['quota.exceeded', ['period_start', 'period_end']],
  ['ui.form.uses', ['period_start', 'period_end']],
]);
/** The params of each code that hold an amount in the unit its `unit` param names (M2 spec §6.4). */
const AMOUNT_PARAMS = new Map([
  ['quota.exceeded', ['available', 'used']],
  ['ui.form.uses', ['amount', 'remaining']],
]);
/** A quota unit's unit of `Intl.NumberFormat`; `bookings` are counted with `ui.bookings_count`. */
const AMOUNT_UNITS = new Map([
  ['days', 'day'],
  ['hours', 'hour'],
  ['working_hours', 'hour'],
]);
/** The param of each code whose list offers alternatives, "a, b or c"; any other list reads "a, b and c". */
const ALTERNATIVES = new Map([['field.invalid_option', 'options']]);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DURATION = /^P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/;
const DURATION_UNITS = ['year', 'month', 'week', 'day', 'hour', 'minute', 'second'] as const;

/** An ISO 8601 duration in words, such as "1 day, 12 hours" or "1 Tag, 12 Stunden"; anything else as it is. */
function durationText(text: string, locale: string): string {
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
function dateText(text: string, locale: string): string {
  const day = new Date(`${text}T00:00:00Z`);
  if (!DATE.test(text) || Number.isNaN(day.getTime())) return text;
  return dateFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(day);
}

/** An instant the API sent, or a host's own `Date`; null for anything else. */
function instant(value: unknown): Date | null {
  const time = value instanceof Date || (typeof value === 'string' && TIMESTAMP.test(value)) ? new Date(value) : null;
  return time === null || Number.isNaN(time.getTime()) ? null : time;
}

/**
 * The time from `start` to `end` as a reader says it: the day once when both are on it ("Jan 18, 2027, 12:15 – 1:30 PM"),
 * whole days without a time, the last one included ("Jan 18 – 20, 2027"). They are days of what is booked, else of
 * `timeZone`, by default the browser's.
 */
function spanText(start: Date, end: Date, context: Context): string {
  const { locale, timeZone, days } = context;
  const inDays =
    (days && daysText(start, end, days.zone, true, context)) ??
    daysText(start, end, timeZone ?? browserZone(), false, context);
  if (inDays) return inDays;
  const format = dateFormat(locale, { dateStyle: 'medium', timeStyle: 'short', ...(timeZone ? { timeZone } : {}) });
  return format.formatRange(start, end);
}

const before = (time: Date) => new Date(time.getTime() - 1);
const dayIn = (time: Date, zone: string) => dateFormat('en', { dateStyle: 'short', timeZone: zone }).format(time);
/** Not "at 0:00": where the clocks change at midnight, a day may begin at one. */
const dayBegins = (time: Date, zone: string) => dayIn(time, zone) !== dayIn(before(time), zone);
const midday = (time: Date, zone: string) => {
  const wall = wallClock(time, zone);
  return wall.getHours() === 12 && wall.getMinutes() + wall.getSeconds() + wall.getMilliseconds() === 0;
};

/** `start` to `end` as days of `zone`, with `halves` halves of them in words; undefined when it isn't such days. */
function daysText(start: Date, end: Date, zone: string, halves: boolean, context: Context): string | undefined {
  if (end <= start) return undefined;
  const [late, early] = [halves && midday(start, zone), halves && midday(end, zone)];
  if (!(late || dayBegins(start, zone)) || !(early || dayBegins(end, zone))) return undefined;
  const last = before(end);
  const range = dateFormat(context.locale, { dateStyle: 'medium', timeZone: zone }).formatRange(start, last);
  if (!late && !early) return range;
  if (late && early) return context.half('ui.when.midday_to_midday', range);
  if (dayIn(start, zone) === dayIn(last, zone)) return context.half(late ? 'ui.when.pm' : 'ui.when.am', range);
  return context.half(late ? 'ui.when.from_midday' : 'ui.when.to_midday', range);
}

/** The time from which something is so, as `spanText` says a start: "Jan 18, 2027", or with a time. */
function fromText(at: Date, context: Context): string {
  const { locale, timeZone, days } = context;
  const zone = timeZone ?? browserZone();
  const on = (day: string) => dateFormat(locale, { dateStyle: 'medium', timeZone: day }).format(at);
  if (days && dayBegins(at, days.zone)) return on(days.zone);
  if (days && midday(at, days.zone)) return context.half('ui.when.midday_on', on(days.zone));
  if (dayBegins(at, zone)) return on(zone);
  return dateFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: zone }).format(at);
}

interface Context {
  /** The tag `Intl` formats numbers and dates with. */
  locale: string;
  /** The locale of the words inside a message: units, durations, lists and plurals (`wordsLocale`). */
  words: string;
  timeZone: string | undefined;
  days: DaysOf | undefined;
  /** `days` with the half of them that `code` says. */
  half(code: string, days: string): string;
  /** "3 bookings": `ui.bookings_count` for `count`. */
  bookings(count: number): string;
  /** The text of `code` when the catalog has one. */
  text(code: string): string | undefined;
}

/**
 * A list param in words, e.g. "Saturday and Sunday": each item as the text of `<code>.<param>.<item>` when there is
 * one, else as it is; numbers in the locale's digits.
 */
function listText(code: string, key: string, items: readonly unknown[], context: Context): string {
  const words = items.map((item) => {
    if (typeof item === 'number') return new Intl.NumberFormat(context.locale).format(item);
    const word = typeof item === 'string' ? item : (JSON.stringify(item) ?? String(item));
    return context.text(`${code}.${key}.${word}`) ?? word;
  });
  const type = ALTERNATIVES.get(code) === key ? 'disjunction' : 'conjunction';
  return new Intl.ListFormat(context.words, { style: 'long', type }).format(words);
}

/** An amount in a quota's unit, such as "2.5 days", "1 Stunde" or "3 bookings"; a unit it doesn't know, as a number. */
function amountText(value: unknown, unit: unknown, context: Context): unknown {
  const amount = typeof value === 'number' ? value : typeof value === 'string' && value !== '' ? Number(value) : NaN;
  if (Number.isNaN(amount)) return value;
  if (unit === 'bookings') return context.bookings(amount);
  const name = typeof unit === 'string' ? AMOUNT_UNITS.get(unit) : undefined;
  if (!name) return new Intl.NumberFormat(context.locale).format(amount);
  return new Intl.NumberFormat(context.words, { style: 'unit', unit: name, unitDisplay: 'long' }).format(amount);
}

function present(value: unknown): 'yes' | 'no' {
  return typeof value === 'string' && value !== '' ? 'yes' : 'no';
}

/** The params a message selects its sentence by, empty unless the problem gives them. */
const SELECTED_BY = new Map<string, string[]>([
  ['value.invalid', ['reason']],
  ['handover.state', ['state']],
  ['booking.checked_out', ['reason']],
]);

function prepare(code: string, params: Params, path: Path, context: Context): Record<string, unknown> {
  const { locale, timeZone } = context;
  // FastAPI's items start with where the value was sent: the body is what the person filled in, so it goes unsaid.
  const parts = (path[0] === 'body' ? path.slice(1) : path).map(String);
  const values: Record<string, unknown> = {
    path: parts.join('.'),
    field: parts.at(-1) ?? '',
    hasPath: parts.length > 0 ? 'yes' : 'no',
    hasResource: present(params.resource_name),
    hasGroup: present(params.group_name),
    hasPeriod: present(params.period_start),
    // a `concurrent` limit's scope, null when unnamed or private (M8 spec §2.4)
    hasScope: present(params.scope),
    // a quota finding about a subject the user may not see has no amounts (M3 spec §4.5)
    hasAmounts: params.used === undefined || params.used === null ? 'no' : 'yes',
    // a conflict that is there whoever else has it: the booking asks for more than the resource has at all
    beyondCapacity: Number(params.amount) > Number(params.capacity) ? 'yes' : 'no',
    // what a booking leaves of a quota, null when the user may not see it (M5 spec §3.5)
    hasRemaining: params.remaining === undefined || params.remaining === null ? 'no' : 'yes',
    // the other bookings a conflict names, those the user may see (M5 spec §4.5)
    hasBookings: Array.isArray(params.bookings) && params.bookings.length > 0 ? 'yes' : 'no',
  };
  // What runs from `start` to `end` as one span, the way it's said; a message may still name the two on their own.
  const [start, end] = [instant(params.start), instant(params.end)];
  if (start && end) values.when = spanText(start, end, context);
  const at = instant(params.at);
  if (at) values.from = fromText(at, context);
  // A message that selects its sentence by a param takes the generic sentence without it: `value.invalid` by the
  // item's reason, a handover refusal by the booking's state or why it's refused (M8 spec §5.1).
  for (const key of SELECTED_BY.get(code) ?? []) values[key] = '';
  for (const [key, value] of Object.entries(params)) {
    if (typeof value === 'string' && DURATION_PARAMS.get(code) === key)
      values[key] = durationText(value, context.words);
    else if (typeof value === 'string' && DATE_PARAMS.get(code)?.includes(key)) values[key] = dateText(value, locale);
    else if (AMOUNT_PARAMS.get(code)?.includes(key)) values[key] = amountText(value, params.unit, context);
    else if (typeof value === 'string' && TIMESTAMP.test(value)) {
      // ICU formats a Date in the browser's zone, so another zone's times go in as its wall clock.
      const time = instant(value);
      values[key] = time === null ? value : timeZone === undefined ? time : wallClock(time, timeZone);
    } else if (Array.isArray(value)) values[key] = listText(code, key, value, context);
    else if (value === null || value === undefined) values[key] = '';
    else values[key] = value;
  }
  return values;
}

/** Texts already warned about: a broken text warns once, however many translators read it. */
const warned = new Set<string>();

/**
 * How a translator's messages format: numbers with the tag, dates with the tag in the Gregorian calendar,
 * and plurals with the words' locale, so "{count, plural, one {# booking} …}" counts in English for any English text.
 * Our messages are text: `<b>` in one is two characters and a letter, not rich-text markup.
 */
function messageOptions(words: string): Options {
  const numbers = new Map<string, Intl.NumberFormat>();
  const dates = new Map<string, Intl.DateTimeFormat>();
  const plurals = new Map<string, Intl.PluralRules>();
  const cached = <T>(cache: Map<string, T>, key: unknown, make: () => T): T => {
    const id = JSON.stringify(key);
    let found = cache.get(id);
    if (found === undefined) {
      found = make();
      cache.set(id, found);
    }
    return found;
  };
  return {
    ignoreTag: true,
    formatters: {
      getNumberFormat: (locales, opts) =>
        cached(numbers, [locales, opts], () => new Intl.NumberFormat(locales, opts as Intl.NumberFormatOptions)),
      getDateTimeFormat: (locales, opts) => cached(dates, [locales, opts], () => dateFormat(locales as string, opts)),
      getPluralRules: (_locales, opts) => cached(plurals, opts, () => new Intl.PluralRules(words, opts)),
    },
  };
}

/** `text` as an ICU message, or undefined, with a warning, when it isn't one. */
function parse(code: string, text: unknown, locale: string, options: Options): IntlMessageFormat | undefined {
  let problem: unknown = 'not text';
  if (typeof text === 'string') {
    try {
      return new IntlMessageFormat(text, locale, undefined, options);
    } catch (error) {
      problem = error;
    }
  }
  const key = `${locale}\u0000${code}\u0000${String(text)}`;
  if (!warned.has(key)) {
    warned.add(key);
    console.warn(`The text of ${code} isn't an ICU message, so it's left out:`, problem);
  }
  return undefined;
}

/**
 * A translator for `tag`, any BCP 47 tag; a missing or broken one is English. In the pseudo-locale `en-XA` every
 * message comes back wrapped in `⟦…⟧` (M5 spec §15.3), so a text that isn't ours shows bare.
 */
export function createTranslator(tag: string, options: TranslatorOptions = {}): Translator {
  const { timeZone } = options;
  const locale = canonicalLocale(tag);
  const language = messageLanguage(locale);
  const formats = formatLocale(locale);
  const words = wordsLocale(locale);
  const formatting = messageOptions(words);
  const wrap = locale === PSEUDO_LOCALE ? (text: string) => `⟦${text}⟧` : (text: string) => text;
  // The last catalog that has a text for a code wins, unless that text is broken.
  const catalogs = [messages[language], ...(options.messages ?? [])].reverse();
  const compiled = new Map<string, IntlMessageFormat | undefined>();

  /** The message of `code`, read when it is first said: an app's thousands of texts would take too long at once. */
  function find(code: string): IntlMessageFormat | undefined {
    if (!compiled.has(code)) {
      let format: IntlMessageFormat | undefined;
      for (const catalog of catalogs) {
        // `hasOwn`, so that any key is a code, even one a plain object has (`__proto__`, `constructor`).
        if (Object.hasOwn(catalog, code)) format = parse(code, catalog[code], formats, formatting);
        if (format) break;
      }
      compiled.set(code, format);
    }
    return compiled.get(code);
  }

  const context: Context = {
    locale: formats,
    words,
    timeZone,
    days: options.days,
    half: (code, days) => text(code, { days }),
    bookings: (count) => text('ui.bookings_count', { count }),
    text: (code) => (find(code) ? text(code) : undefined),
  };

  /** The message for `code`, unwrapped: what goes inside another message too. */
  function text(code: string, params: Params = {}, path: Path = []): string {
    const format = find(code);
    if (!format) return unknown();
    try {
      return String(format.format(prepare(code, params, path, context)));
    } catch {
      return unknown(); // a param the message needs is missing
    }
  }

  function t(code: string, params: Params = {}, path: Path = []): string {
    return wrap(text(code, params, path));
  }

  /** The text for "unknown", or the built-in one when a plugin's rewording needs params. */
  function unknown(): string {
    try {
      return String(find('unknown')?.format({}) ?? 'unknown');
    } catch {
      return String(
        new IntlMessageFormat(messages[language].unknown ?? 'unknown', formats, undefined, formatting).format({}),
      );
    }
  }

  function formatProblem(problem: Problem): string {
    if (problem.errors?.length) {
      // Once what two of them say alike, such as a limit that two of the resources break.
      return [...new Set(problem.errors.map((item) => t(item.code, item.params ?? {}, item.path)))].join('\n');
    }
    if (find(problem.code)) return t(problem.code, problem.params ?? {});
    return problem.detail || t('unknown');
  }

  return { locale, language, timeZone, t, formatProblem };
}
