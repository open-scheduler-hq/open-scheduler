/**
 * Bryntum's locale for a tag (M5 spec §15.1). Bryntum's texts follow one locale per page (its `LocaleManager` is
 * global, docs/bryntum.md): `De` for German tags; for every other tag, whose messages are English, `EnGb` where the
 * tag writes the day before the month (`en-GB`, `fr`, `ar-EG`), so typed dates keep the region's order, else `En`
 * (`en-US`, `ja`). Each element imports the `De` and
 * `EnGb` modules of its own package; the first day of the week is set by the element itself (`weekStartDay`), since
 * Bryntum's locales know only Sunday and Monday. `bryntum-locale.ts` applies it; this module stays free of Bryntum, so
 * it runs without a browser.
 */
import { dateFormat, formatLocale, messageLanguage } from '@open-scheduler/core';

export type BryntumLocale = 'De' | 'EnGb' | 'En';

/** A day of the year whose day and month differ, so the order shows. */
const SAMPLE = new Date(Date.UTC(2026, 11, 16));

export function bryntumLocale(tag: string): BryntumLocale {
  if (messageLanguage(tag) === 'de') return 'De';
  const formats = formatLocale(tag);
  try {
    const order = dateFormat(formats, { day: 'numeric', month: 'numeric', timeZone: 'UTC' })
      .formatToParts(SAMPLE)
      .map((part) => part.type)
      .filter((type) => type === 'day' || type === 'month');
    return order[0] === 'day' ? 'EnGb' : 'En';
  } catch {
    return 'En';
  }
}
