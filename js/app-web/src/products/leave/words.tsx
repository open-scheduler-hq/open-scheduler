/**
 * Leave's words (M10 spec §9): what the elements and the library say of bookings, types and resources, said of leave and
 * people. The texts are the app's, under `app.leave.words.<code>`, each for the code it replaces.
 */
import type { Messages, Registry } from '@open-scheduler/core';
import type { ReactNode } from 'react';
import { appMessages } from '../../i18n';
import { useI18n, WordsProvider } from '../../i18n/provider';

const PREFIX = 'app.leave.words.';

function wordsOf(language: 'en' | 'de'): Messages {
  return Object.fromEntries(
    Object.entries(appMessages[language])
      .filter(([key]) => key.startsWith(PREFIX))
      .map(([key, text]) => [key.slice(PREFIX.length), text]),
  );
}

const WORDS: Readonly<Record<'en' | 'de', Messages>> = { en: wordsOf('en'), de: wordsOf('de') };

/** The replaced codes with Leave's texts; the same object each time. */
export const leaveWords = (language: 'en' | 'de'): Messages => WORDS[language];

const LANGUAGES = ['en', 'de'] as const;
const forks = new WeakMap<Registry, Registry>();

/**
 * `base` with Leave's words after its own texts, for the elements a Leave page shows: everything else, also what is
 * added later, is `base`'s. One per `base`, so an element doesn't start over with each render.
 */
export function leaveRegistry(base: Registry): Registry {
  const found = forks.get(base);
  if (found) return found;
  const words = LANGUAGES.map((locale) => ({
    id: `app.leave.words.${locale}`,
    plugin: 'app',
    locale,
    entries: WORDS[locale],
  }));
  const fork: Registry = {
    use: (plugin) => base.use(plugin),
    add: (point, contribution) => base.add(point, contribution),
    list(point, active) {
      const listed = base.list(point, active);
      return point === 'messages' ? [...listed, ...(words as unknown as typeof listed)] : listed;
    },
    subscribe: (callback) => base.subscribe(callback),
    attempt: (contribution, run) => base.attempt(contribution, run),
  };
  forks.set(base, fork);
  return fork;
}

/** The app's own components under it speak of leave too. */
export function LeaveWords(props: { children: ReactNode }) {
  const { language } = useI18n();
  return <WordsProvider messages={leaveWords(language)}>{props.children}</WordsProvider>;
}
