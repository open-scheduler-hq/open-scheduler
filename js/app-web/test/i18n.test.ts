import { parse } from '@formatjs/icu-messageformat-parser';
import type { Problem } from '@open-scheduler/core';
import { describe, expect, it } from 'vitest';
import { chooseLocale, createAppTranslator, inEveryLanguage } from '../src/i18n';
import de from '../src/i18n/de.json';
import en from '../src/i18n/en.json';
import { startTexts } from '../src/i18n/start';
import { textsIn } from '../src/i18n/texts';

type Element = ReturnType<typeof parse>[number];

/** The argument names a message uses, nested plurals and selects included. */
function argumentsOf(elements: Element[], into = new Set<string>()): Set<string> {
  for (const element of elements) {
    if ('value' in element && element.type !== 0 /* literal */ && typeof element.value === 'string') {
      into.add(element.value);
    }
    if ('options' in element) {
      for (const option of Object.values(element.options)) argumentsOf(option.value, into);
    }
    if ('children' in element) argumentsOf(element.children, into);
  }
  return into;
}

function problem(code: string, params: Record<string, unknown> = {}): Problem {
  return { status: 400, title: '', code, detail: 'the English detail', params };
}

describe('the message files', () => {
  it('name blocked periods and private details one way in German', () => {
    const values = Object.values(de as Record<string, string>);
    expect(values.filter((text) => /Sperrzeit/.test(text))).toEqual([]);
    expect(values.filter((text) => /Einzelheiten/.test(text))).toEqual([]);
  });

  it('say plainly in German what a button takes away and which days count', () => {
    const german = de as Record<string, string>;
    // "entfernen" read like deleting the person; the button takes away their admin rights.
    expect(german['app.users.removeAdmin']).toBe('Instanz-Administratorrechte entziehen');
    // "Werktag" includes Saturday in German: a holiday on Sunday would seem to move to Saturday.
    expect(german['app.calendars.observed']).toBe(
      'Auf einen Wochentag (Montag bis Freitag) verschieben, wenn er auf ein Wochenende fällt',
    );
    expect(Object.values(german).filter((text) => /Werktag/.test(text))).toEqual([]);
  });

  it('have the same keys', () => {
    expect(Object.keys(de).sort()).toEqual(Object.keys(en).sort());
    expect(textsIn('en')).toEqual(en);
    expect(textsIn('de')).toEqual(de);
  });

  it.each([
    ['en', en],
    ['de', de],
  ] as const)('say the same as the few texts that are there from the start (%s)', (language, texts) => {
    const all: Record<string, string> = texts;
    for (const [code, text] of Object.entries(startTexts[language])) expect(text, code).toBe(all[code]);
    expect(Object.keys(startTexts[language])).toEqual(Object.keys(startTexts.en));
  });

  it('address the reader in German as "Sie", as the library\'s texts and the emails do', () => {
    const informal = /\b(du|dich|dir|dein\w*|euch|euer|eure\w*)\b/i;
    const imperative =
      /(^|[.:!?]\s+)(Gib|Melde|Lade|Lege|Wähle|Bestätige|Öffne|Fordere|Versuche|Warte|Schau|Schicke|Bitte (?!um\b)\w+ dich|Entferne|Ändere|Verwende|Schalte|Starte|Widerrufe)\b/;
    const found = Object.entries(de as Record<string, string>).filter(
      ([, text]) => informal.test(text) || imperative.test(text),
    );
    expect(found).toEqual([]);
  });

  it.each(Object.keys(en))('%s parses in both, with the same arguments', (key) => {
    const english = argumentsOf(parse((en as Record<string, string>)[key] ?? ''));
    const german = argumentsOf(parse((de as Record<string, string>)[key] ?? ''));
    expect([...german].sort()).toEqual([...english].sort());
  });
});

describe('chooseLocale', () => {
  it("takes the person's locale, else the browser's first language, else English", () => {
    expect(chooseLocale(null, ['de-AT', 'en'])).toBe('de-AT');
    expect(chooseLocale('en-GB', ['de'])).toBe('en-GB');
    expect(chooseLocale(null, [])).toBe('en');
    expect(chooseLocale('', ['not a tag!'])).toBe('en');
  });
});

describe('inEveryLanguage', () => {
  it('gives a code’s text in each language, and none for a code without one', async () => {
    const inEvery = await inEveryLanguage();
    expect(inEvery('app.people.field.location')).toEqual([
      en['app.people.field.location'],
      de['app.people.field.location'],
    ]);
    expect(inEvery('app.people.field.none')).toEqual([]);
  });
});

describe('createAppTranslator', () => {
  it("translates the app's codes and still the library's", () => {
    const german = createAppTranslator('de');
    expect(german.formatProblem(problem('auth.invalid'))).toBe(de['auth.invalid']);
    expect(german.formatProblem(problem('booking.conflict'))).not.toBe('the English detail');
    expect(german.formatProblem(problem('booking.conflict'))).toBe(german.t('booking.conflict'));
    expect(createAppTranslator('en-GB').formatProblem(problem('auth.invalid'))).toBe(en['auth.invalid']);
  });

  it('fills a plural', () => {
    expect(createAppTranslator('en').formatProblem(problem('throttle.wait', { seconds: 1 }))).toContain('1 second,');
    expect(createAppTranslator('de').formatProblem(problem('throttle.wait', { seconds: 30 }))).toContain('30 Sekunden');
  });

  it("lets a plugin's text win over the app's", () => {
    const translator = createAppTranslator('en', undefined, [{ 'auth.invalid': 'A plugin says no.' }]);
    expect(translator.t('auth.invalid')).toBe('A plugin says no.');
  });
});
