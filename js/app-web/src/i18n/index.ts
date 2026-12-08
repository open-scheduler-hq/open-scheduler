/**
 * The app's texts (spec §4.13; part F plan, decision 5): its problem codes as they are (`auth.invalid`) and its UI
 * under `app.`, over core's catalog (the library's codes and the elements' texts), with the plugins' texts on top.
 */
import {
  canonicalLocale,
  createTranslator,
  type Messages,
  messageLanguage,
  type Translator,
} from '@open-scheduler/core';
import de from './de.json';
import en from './en.json';

export const appMessages: Readonly<Record<'en' | 'de', Messages>> = { en, de };

/** The person's locale when set, else the browser's first language, else English: a canonical BCP 47 tag. */
export function chooseLocale(userLocale: string | null | undefined, browser: readonly string[]): string {
  for (const candidate of [userLocale, browser[0]]) {
    if (!candidate?.trim()) continue;
    try {
      const [tag] = Intl.getCanonicalLocales(candidate.trim().replaceAll('_', '-'));
      if (tag) return tag;
    } catch {
      // not a tag: the next one
    }
  }
  return canonicalLocale(null);
}

/** Core's translator for `tag` over the app's texts in its language, then `layers` (the plugins'). */
export function createAppTranslator(tag: string, timeZone?: string, layers: readonly Messages[] = []): Translator {
  return createTranslator(tag, {
    ...(timeZone ? { timeZone } : {}),
    messages: [appMessages[messageLanguage(tag)], ...layers],
  });
}
