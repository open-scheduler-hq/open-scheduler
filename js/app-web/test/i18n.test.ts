import { parse } from '@formatjs/icu-messageformat-parser';
import type { Problem } from '@open-scheduler/core';
import { describe, expect, it } from 'vitest';
import { appMessages, chooseLocale, createAppTranslator } from '../src/i18n';
import de from '../src/i18n/de.json';
import en from '../src/i18n/en.json';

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
  it('have the same keys', () => {
    expect(Object.keys(de).sort()).toEqual(Object.keys(en).sort());
    expect(appMessages.en).toBe(en);
    expect(appMessages.de).toBe(de);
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
