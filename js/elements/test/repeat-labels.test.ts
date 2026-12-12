/**
 * The repeat section's texts and marks (M5 spec §7.2): "Every" agrees with the number and the unit, and a problem
 * marks only the input it's about.
 */
import { createTranslator } from '@open-scheduler/core';
import { describe, expect, it } from 'vitest';
import { everyTexts, invalidInput } from '../src/form/repeat-labels';

describe('everyTexts', () => {
  it.each([
    ['de', 'weekly', 1, 'Jede', 'Woche'],
    ['de', 'weekly', 2, 'Alle', 'Wochen'],
    ['de', 'daily', 1, 'Jeden', 'Tag'],
    ['de', 'daily', 3, 'Alle', 'Tage'],
    ['en', 'weekly', 1, 'Every', 'week'],
    ['en', 'daily', 2, 'Every', 'days'],
  ] as const)('%s, %s every %d: "%s … %s"', (locale, kind, interval, every, unit) => {
    const { t } = createTranslator(locale);
    expect(everyTexts(kind, interval, t)).toEqual({ every, unit });
  });

  it('reads a number being typed (not one yet) as one', () => {
    const { t } = createTranslator('de');
    expect(everyTexts('weekly', Number.NaN, t)).toEqual({ every: 'Jede', unit: 'Woche' });
  });
});

describe('invalidInput', () => {
  it.each([
    ['ui.form.repeat_interval', 'every'],
    ['ui.form.repeat_day', 'monthDay'],
    ['ui.form.repeat_count', 'count'],
    ['ui.form.repeat_rule_empty', 'rule'],
    ['ui.form.repeat_days', undefined],
    ['ui.form.repeat_until', undefined],
    [undefined, undefined],
  ] as const)('%s marks %s', (problem, input) => {
    expect(invalidInput(problem)).toBe(input);
  });
});
