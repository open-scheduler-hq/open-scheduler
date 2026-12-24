/**
 * How days and times are written in the pickers: the order and the signs of the person's place, from `Intl`, with the
 * words of the app's language. The system's own inputs, with a finger, do this by themselves.
 */
import { dateFormat, formatLocale, messageLanguage, weekStartDay } from '@open-scheduler/core';
import dayjs from 'dayjs';
import 'dayjs/locale/de';

/**
 * The place whose order a field takes: the person's own when their locale names one (`en-GB`) or isn't one of the app's
 * languages (`fr`); for a bare `en` or `de`, the browser's place in that language; else the language's own.
 */
export function fieldLocale(tag: string, browser: readonly string[]): string {
  const formats = formatLocale(tag);
  const language = messageLanguage(formats);
  if (formats.toLowerCase() !== language) return formats;
  return browser.find((item) => item.toLowerCase().startsWith(`${language}-`)) ?? language;
}

/** The parts of a day or time as `Intl` orders them, the signs between them without spaces and marks. */
function pattern(locale: string, options: Intl.DateTimeFormatOptions, tokens: Record<string, string>): string {
  const parts = dateFormat(locale, { ...options, numberingSystem: 'latn' }).formatToParts(Date.UTC(2027, 2, 4, 9, 5));
  let text = '';
  let sign = '';
  for (const part of parts) {
    const token = tokens[part.type];
    if (part.type === 'literal') sign = /[./-]/.exec(part.value)?.[0] ?? '/';
    else if (token) text += text ? `${sign}${token}` : token;
  }
  return text;
}

/** A day as `locale` writes it in numbers, always with two digits and the whole year: `DD.MM.YYYY`, `MM/DD/YYYY`. */
export function dayFormat(locale: string): string {
  return pattern(
    locale,
    { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'UTC' },
    { year: 'YYYY', month: 'MM', day: 'DD' },
  );
}

/** A time as `locale` writes it: with 24 hours (`HH:mm`), or with twelve and AM or PM (`hh:mm A`). */
export function timeFormat(locale: string): string {
  return dateFormat(locale, { hour: 'numeric' }).resolvedOptions().hour12 ? 'hh:mm A' : 'HH:mm';
}

/**
 * dayjs's name for the pickers' language: the app's words, with the week starting as it does at `locale`, and so
 * counted: weeks that start on Monday have the year's first Thursday in week 1 (ISO 8601), others its first day.
 */
export function pickerLocale(language: 'en' | 'de', locale: string): string {
  const weekStart = weekStartDay(locale);
  const name = `${language}-week-${weekStart}`;
  const words = dayjs.Ls[language];
  if (!dayjs.Ls[name] && words) {
    dayjs.locale({ ...words, name, weekStart, ...{ yearStart: weekStart === 1 ? 4 : 1 } }, undefined, true);
  }
  return dayjs.Ls[name] ? name : language;
}
