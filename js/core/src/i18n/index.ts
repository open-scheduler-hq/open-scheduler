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

function prepare(params: Params, path: Path, timeZone: string | undefined): Record<string, unknown> {
  const parts = path.map(String);
  const values: Record<string, unknown> = {
    path: parts.join('.'),
    field: parts.at(-1) ?? '',
    hasPath: parts.length > 0 ? 'yes' : 'no',
  };
  for (const [key, value] of Object.entries(params)) {
    if (typeof value === 'string' && TIMESTAMP.test(value)) {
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

  function t(code: string, params: Params = {}, path: Path = []): string {
    const known = Object.hasOwn(catalog, code) ? code : 'unknown';
    try {
      return String(compile(known).format(prepare(params, path, timeZone)));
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
