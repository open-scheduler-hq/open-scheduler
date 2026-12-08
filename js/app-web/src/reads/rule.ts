/**
 * A series' rule in words where the app has the texts (daily, weekly on days, monthly on a day; a count or a last
 * date), else the rule itself (core's `repeatOf` reads it as the booking form does).
 */
import { repeatOf, type Translator, type Weekday } from '@open-scheduler/core';

const MONDAY = Date.UTC(2024, 0, 1); // a Monday
const ORDER: readonly Weekday[] = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];

function dayNames(days: readonly Weekday[], tag: string): string {
  const name = new Intl.DateTimeFormat(tag, { weekday: 'long', timeZone: 'UTC' });
  const names = days.map((day) => name.format(new Date(MONDAY + ORDER.indexOf(day) * 86_400_000)));
  return new Intl.ListFormat(tag, { type: 'conjunction' }).format(names);
}

export function ruleInWords(rule: string, start: string, zone: string, translator: Translator): string {
  const repeat = repeatOf(rule, new Date(start), zone);
  const { t, locale } = translator;
  let text: string;
  if (repeat.kind === 'daily') text = t('app.rule.daily', { interval: repeat.interval });
  else if (repeat.kind === 'weekly') {
    text = t('app.rule.weekly', { interval: repeat.interval, days: dayNames(repeat.days, locale) });
  } else if (repeat.kind === 'monthly') text = t('app.rule.monthly', { day: repeat.day });
  else return rule;
  const end = repeat.end;
  if ('count' in end) return t('app.rule.count', { text, count: end.count });
  const [year, month, day] = end.until.split('-').map(Number) as [number, number, number];
  const until = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(
    new Date(Date.UTC(year, month - 1, day)),
  );
  return t('app.rule.until', { text, date: until });
}
