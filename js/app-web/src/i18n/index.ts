/**
 * The app's texts (spec §4.13): its problem codes as they are (`auth.invalid`) and its UI
 * under `app.`, over core's catalog (the library's codes and the elements' texts), with the plugins' texts on top.
 * Each language's come when they are needed (texts.ts).
 */
import {
  canonicalLocale,
  createTranslator,
  type DaysOf,
  type Messages,
  messageLanguage,
  type Translator,
} from '@open-scheduler/core';
import { type Language, TEXTS, textsIn } from './texts';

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

/** The page's tag for a person with `userLocale` (null: signed out, or none set), in this browser. */
export function pageTag(userLocale: string | null | undefined): string {
  return chooseLocale(userLocale, typeof navigator === 'undefined' ? [] : navigator.languages);
}

/** Asks for the app's texts for `tag`, unless they are here already. */
export async function bringTexts(tag: string): Promise<void> {
  const texts = TEXTS[messageLanguage(tag)];
  if (texts.here() === null) await texts.bring();
}

/**
 * What a code says in every language, for what somebody wrote in another one (a file's headers); nothing in a language
 * whose texts can't come now.
 */
export async function inEveryLanguage(): Promise<(code: string) => string[]> {
  const languages = Object.keys(TEXTS) as Language[];
  await Promise.all(languages.map((language) => bringTexts(language).catch(() => undefined)));
  return (code) => languages.flatMap((language) => textsIn(language)[code] ?? []);
}

/**
 * Core's translator for `tag` over the app's texts in its language, then `layers` (the plugins'). `days`: whose days
 * what it speaks of is booked in.
 */
export function createAppTranslator(
  tag: string,
  timeZone?: string,
  layers: readonly Messages[] = [],
  days?: DaysOf | null,
): Translator {
  return createTranslator(tag, {
    ...(timeZone ? { timeZone } : {}),
    ...(days ? { days } : {}),
    messages: [textsIn(messageLanguage(tag)), ...layers],
  });
}
