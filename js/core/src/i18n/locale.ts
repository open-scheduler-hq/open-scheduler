/**
 * Locale tags (M5 spec §15.1, §15.2). A view's `locale` is any BCP 47 tag. Its language picks our messages (German
 * for any `de` tag, else English), and the whole tag formats dates, times and numbers and gives the first day of the
 * week. `en-XA` is the pseudo-locale of the text checks (§15.3): English messages wrapped in `⟦…⟧`.
 */
import type { Locale } from './index';
import { FIRST_DAYS } from './week-start';

/** The pseudo-locale: every message of ours comes back as `⟦…⟧`, so a text written into the code shows bare. */
export const PSEUDO_LOCALE = 'en-XA';

/** `value` as a canonical tag (`de-at` → `de-AT`, `en_GB` → `en-GB`); a missing or broken one is `en`. */
export function canonicalLocale(value: string | null | undefined): string {
  const text = value?.trim().replaceAll('_', '-') ?? '';
  if (text === '') return 'en';
  try {
    return Intl.getCanonicalLocales(text)[0] ?? 'en';
  } catch {
    return 'en';
  }
}

/** The language of our messages for `tag`: German for any German tag, else English. */
export function messageLanguage(tag: string): Locale {
  return tag.toLowerCase().split('-')[0] === 'de' ? 'de' : 'en';
}

/** The tag `Intl` formats with: the tag itself, but `en` for the pseudo-locale (Chromium's ICU has its own `en-XA`). */
export function formatLocale(tag: string): string {
  return tag === PSEUDO_LOCALE ? 'en' : tag;
}

/** The values of the first-day keyword (`-u-fw-…`, BCP 47), Sunday first as Bryntum counts. */
const FIRST_DAY_KEYWORDS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

type WeekLocale = Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } };

/**
 * The first day of `tag`'s week, as Bryntum counts it (0 Sunday … 6 Saturday): from `Intl` where it knows
 * (`getWeekInfo()`, or `weekInfo` in older browsers), else from the tag's first-day keyword (`-u-fw-mon`, which
 * Intl honours where it knows weeks), else from CLDR's table by the tag's region, or the region a tag without one
 * maximizes to (`en` is the US). Monday everywhere else.
 */
export function weekStartDay(tag: string): number {
  let locale: WeekLocale;
  try {
    locale = new Intl.Locale(formatLocale(canonicalLocale(tag))) as WeekLocale;
  } catch {
    locale = new Intl.Locale('en') as WeekLocale;
  }
  try {
    const info = typeof locale.getWeekInfo === 'function' ? locale.getWeekInfo() : locale.weekInfo;
    if (info && Number.isInteger(info.firstDay)) return info.firstDay % 7;
  } catch {
    // an engine without week data: the tag's own keyword, else the table
  }
  const keyword = /-u(?:-[a-z0-9]{2,8})*?-fw-(sun|mon|tue|wed|thu|fri|sat)(?:-|$)/i.exec(locale.toString())?.[1];
  if (keyword !== undefined) return FIRST_DAY_KEYWORDS.indexOf(keyword.toLowerCase());
  const region = locale.region ?? locale.maximize().region;
  return (region === undefined ? undefined : FIRST_DAYS[region]) ?? 1;
}

/**
 * The locale for the words inside our messages: plurals, unit names ("2 days"), durations and lists
 * ("a, b and c") follow the messages' language, so an English text stays English for any tag. A tag of that language
 * keeps its own (`en-GB`, `de-AT`); for another one they take the messages' language with the tag's digits (`ar-EG`
 * writes "١ day").
 */
export function wordsLocale(tag: string): string {
  const formats = formatLocale(canonicalLocale(tag));
  const language = messageLanguage(formats);
  try {
    if (new Intl.Locale(formats).language === language) return formats;
    const { numberingSystem } = new Intl.NumberFormat(formats).resolvedOptions();
    return new Intl.Locale(language, { numberingSystem }).toString();
  } catch {
    return language;
  }
}

/**
 * A date format for `locale` in the Gregorian calendar, whatever the tag's own (`th-TH` counts Buddhist years, `ar-SA`
 * and `fa-IR` other calendars): the elements' days, weeks and months are Gregorian, as Bryntum's are.
 */
export function dateFormat(locale: string | undefined, options: Intl.DateTimeFormatOptions = {}): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat(locale, { ...options, calendar: 'gregory' });
}
