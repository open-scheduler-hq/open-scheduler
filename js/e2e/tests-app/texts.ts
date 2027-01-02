/**
 * The texts a person sees, from the message files the app and the elements show (js/app-web/src/i18n,
 * js/core/src/i18n), so one spec runs in English and in German. Only plain `{name}` placeholders are filled.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export type Language = 'en' | 'de';

function messages(folder: string, language: Language): Record<string, string> {
  const path = fileURLToPath(new URL(`../../${folder}/src/i18n/${language}.json`, import.meta.url));
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, string>;
}

const cache = new Map<Language, Record<string, string>>();

/** The text `key` has in `language`, with `params` put in its `{name}` placeholders. */
export function text(language: Language, key: string, params: Record<string, string | number> = {}): string {
  let found = cache.get(language);
  if (!found) {
    found = { ...messages('core', language), ...messages('app-web', language) };
    cache.set(language, found);
  }
  const message = found[key];
  if (message === undefined) throw new Error(`no ${language} text ${key}`);
  const words = key.startsWith('app.gantt.') ? found : {};
  return message.replace(/\{(\w+)\}/g, (all, name: string, at: number) => {
    if (name in params) return String(params[name]);
    // What a Gantt plan calls its tasks, groups and milestones: our words, for a plan without words of its own.
    const word = words[`app.gantt.word.${name}`];
    if (word === undefined) return all;
    return at === 0 ? word.charAt(0).toUpperCase() + word.slice(1) : word;
  });
}

/** `text` for one language. */
export function textsOf(language: Language) {
  return (key: string, params?: Record<string, string | number>) => text(language, key, params);
}
