/** Both message files at once, for tests of what they say; the app itself asks for one at a time (src/i18n/texts.ts). */
import type { Messages } from '@open-scheduler/core';
import de from '../src/i18n/de.json';
import en from '../src/i18n/en.json';

export const appMessages: Readonly<Record<'en' | 'de', Messages>> = { en, de };
