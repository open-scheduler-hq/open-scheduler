/** The translator of the page, for every component under it; `<html lang>` follows its tag. */
import { browserZone, type DaysOf, type Messages, messageLanguage, type Translator } from '@open-scheduler/core';
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from 'react';
import { createAppTranslator } from './index';
import { textsIn } from './texts';

export interface I18n {
  t: Translator['t'];
  translator: Translator;
  tag: string;
  language: 'en' | 'de';
  /** Whether the app itself has a text for `code`: a code the server gave, which a newer server or a plugin may add. */
  known(code: string): boolean;
  /** The zone times show in: the person's, else the browser's. */
  zone: string;
  /** The plugins' texts over the app's: the translator's layers. */
  layers: readonly Messages[];
  /** What the nearest `WordsProvider` above says over them. */
  words: Messages;
  /** Sets them, once the plugins' UI modules are loaded. */
  setLayers(layers: readonly Messages[]): void;
}

const I18nContext = createContext<I18n | null>(null);

const NO_WORDS: Messages = {};

export function I18nProvider(props: {
  tag: string;
  timeZone?: string | undefined;
  layers?: readonly Messages[];
  children: ReactNode;
}) {
  const [layers, setLayers] = useState<readonly Messages[]>(props.layers ?? []);
  const { tag, timeZone } = props;
  const language = messageLanguage(tag);
  // Others once the language's script is here: whoever waits for it (localized.tsx) renders this again then.
  const texts = textsIn(language);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the translator reads `texts` itself
  const translator = useMemo(() => createAppTranslator(tag, timeZone, layers), [tag, timeZone, layers, texts]);
  const value = useMemo<I18n>(() => {
    const known = (code: string) => Object.hasOwn(texts, code);
    const zone = translator.timeZone ?? browserZone();
    return { t: translator.t, translator, tag, language, known, zone, layers, words: NO_WORDS, setLayers };
  }, [translator, tag, language, texts, layers]);
  useEffect(() => {
    document.documentElement.lang = tag;
  }, [tag]);
  return <I18nContext.Provider value={value}>{props.children}</I18nContext.Provider>;
}

export function useI18n(): I18n {
  const found = useContext(I18nContext);
  if (!found) throw new Error('useI18n needs an I18nProvider above it');
  return found;
}

/**
 * The translator under it says `messages` over everything else: a product's own words for the engine's (M10 spec §9), by
 * default those of the provider above. Given `timeZone`, it shows times in that zone (a product's own, M10 spec §6.3).
 * Given `days`, the ones that what it speaks of is booked in, a refusal's time reads as such days. The rest of the app
 * keeps its own. `layers` stays the plugins', and new ones (their texts read again) reach it without starting its
 * children anew. Give the same `messages` each time.
 */
export function WordsProvider(props: {
  messages?: Messages;
  timeZone?: string | undefined;
  days?: DaysOf | null;
  children: ReactNode;
}) {
  const outer = useI18n();
  const { messages = outer.words, timeZone } = props;
  const { zone: dayZone, halves = false } = props.days ?? {};
  const value = useMemo<I18n>(() => {
    const translator = createAppTranslator(
      outer.tag,
      timeZone ?? outer.translator.timeZone,
      [...outer.layers, messages],
      dayZone === undefined ? null : { zone: dayZone, halves },
    );
    const zone = timeZone === undefined ? outer.zone : (translator.timeZone ?? browserZone());
    return { ...outer, t: translator.t, translator, zone, words: messages };
  }, [outer, messages, timeZone, dayZone, halves]);
  return <I18nContext.Provider value={value}>{props.children}</I18nContext.Provider>;
}
