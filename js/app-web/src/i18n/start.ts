/**
 * What the app may have to say before a language's texts are here (texts.ts): that it is loading, that they couldn't
 * come, and the switch between light and dark on that page. Word for word the message files' (test/texts.test.tsx).
 */
import type { Messages } from '@open-scheduler/core';

export const startTexts: Readonly<Record<'en' | 'de', Messages>> = {
  en: {
    'app.loading': 'Loading…',
    'app.mode.dark': 'Dark',
    'app.mode.label': 'Appearance',
    'app.mode.light': 'Light',
    'app.mode.system': 'Auto',
    'app.notLoaded.text': 'There may be no connection, or the app was updated in the meantime.',
    'app.notLoaded.title': 'This page couldn’t be loaded',
    'app.retry': 'Try again',
  },
  de: {
    'app.loading': 'Wird geladen …',
    'app.mode.dark': 'Dunkel',
    'app.mode.label': 'Darstellung',
    'app.mode.light': 'Hell',
    'app.mode.system': 'Automatisch',
    'app.notLoaded.text': 'Vielleicht besteht keine Verbindung, oder die App wurde inzwischen aktualisiert.',
    'app.notLoaded.title': 'Diese Seite konnte nicht geladen werden',
    'app.retry': 'Noch einmal versuchen',
  },
};
