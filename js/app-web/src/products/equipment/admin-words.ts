/**
 * The engine's words, which Equipment's pages never say (M10 spec §9): they say item, category, site, booking and loan
 * (Gegenstand, Kategorie, Standort, Buchung, Ausleihe). For the pages' tests.
 */

/** Each language's engine words, the longer before a shorter one they start with. */
const ENGINE_WORDS: Readonly<Record<'en' | 'de', readonly string[]>> = {
  en: ['workspace', 'resource', 'booking[\\s-]+type'],
  de: ['arbeitsbereich', 'ressourcentyp', 'ressource', 'buchungsart', 'buchungstyp'],
};

/** What a page in each language mustn't say: a German page neither its own words nor English ones left in it. */
const LOOKED_FOR: Readonly<Record<'en' | 'de', readonly string[]>> = {
  en: ENGINE_WORDS.en,
  de: [...ENGINE_WORDS.de, ...ENGINE_WORDS.en],
};

const PATTERNS = Object.fromEntries(
  Object.entries(LOOKED_FOR).map(([language, words]) => [
    language,
    // At a word's start (no letter or digit before), any case, to the end of its word: "Resources", "Buchungsarten".
    new RegExp(`(?<![\\p{L}\\p{N}])(?:${words.join('|')})\\p{L}*`, 'giu'),
  ]),
) as Record<'en' | 'de', RegExp>;

/** The engine's words `text` says in `language` (in German, English ones too), as it writes them, in order. */
export function forbiddenIn(text: string, language: 'en' | 'de'): string[] {
  return [...text.matchAll(PATTERNS[language])].map((match) => match[0]);
}
