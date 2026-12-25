/**
 * The app's message files, each a script of its own that comes when its language is needed (M11 spec §6): a person
 * downloads the texts they read, not the other language's too.
 */
import type { Messages } from '@open-scheduler/core';
import { type Area, areaOf } from '../routing/area';
import { startTexts } from './start';

export type Language = 'en' | 'de';

export const TEXTS: Readonly<Record<Language, Area<{ default: Messages }>>> = {
  en: areaOf(() => import('./en.json')),
  de: areaOf(() => import('./de.json')),
};

/** The app's texts in `language`: all of them once they are here, else the few a page needs until then. */
export function textsIn(language: Language): Messages {
  return TEXTS[language].here()?.default ?? startTexts[language];
}
