/** The translator of the page, for every component under it; `<html lang>` follows its tag. */
import { browserZone, type Messages, messageLanguage, type Translator } from '@open-scheduler/core';
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from 'react';
import { createAppTranslator } from './index';

export interface I18n {
  t: Translator['t'];
  translator: Translator;
  tag: string;
  language: 'en' | 'de';
  /** The zone times show in: the person's, else the browser's. */
  zone: string;
  /** The plugins' texts over the app's: the translator's layers. */
  layers: readonly Messages[];
  /** Sets them, once the plugins' UI modules are loaded. */
  setLayers(layers: readonly Messages[]): void;
}

const I18nContext = createContext<I18n | null>(null);

export function I18nProvider(props: {
  tag: string;
  timeZone?: string | undefined;
  layers?: readonly Messages[];
  children: ReactNode;
}) {
  const [layers, setLayers] = useState<readonly Messages[]>(props.layers ?? []);
  const { tag, timeZone } = props;
  const value = useMemo<I18n>(() => {
    const translator = createAppTranslator(tag, timeZone, layers);
    const zone = translator.timeZone ?? browserZone();
    return { t: translator.t, translator, tag, language: messageLanguage(tag), zone, layers, setLayers };
  }, [tag, timeZone, layers]);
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
