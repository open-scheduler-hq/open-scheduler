/** What the agenda says beside an entry, for the day it stands under. */
import { describe, expect, it } from 'vitest';
import { agendaTime } from '../src/calendar/agenda';

const at = (day: number, hour = 0, minute = 0) => new Date(2026, 11, day, hour, minute);
const time = (date: Date, locale = 'en') => new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(date);
const range = (from: Date, to: Date, locale = 'en') =>
  new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).formatRange(from, to);

/** The texts of an entry from `start` to `end` under each of `days`. */
function said(start: Date, end: Date, days: readonly number[], more: { halves?: boolean; locale?: string } = {}) {
  const t = (code: string, params?: Readonly<Record<string, unknown>>) =>
    params ? `${code}(${Object.values(params).join()})` : code;
  const { halves = false, locale = 'en' } = more;
  return days.map((day) => agendaTime({ start, end, halves }, at(day), { t, locale }));
}

describe('agendaTime', () => {
  it('says all day for a day, and the last day of several, as the reader’s language writes it', () => {
    expect(said(at(24), at(25), [24])).toEqual(['ui.agenda.all_day']);
    expect(said(at(24), at(29), [24, 26, 28])).toEqual(Array(3).fill('ui.agenda.until(Dec 28)'));
    expect(said(at(24), at(29), [24], { locale: 'de' })).toEqual(['ui.agenda.until(28. Dez.)']);
  });

  it('says the times within a day, in the reader’s clock', () => {
    expect(said(at(24, 15), at(24, 16, 30), [24])).toEqual([range(at(24, 15), at(24, 16, 30))]);
    expect(said(at(24, 15), at(24, 16, 30), [24], { locale: 'de' })).toEqual([range(at(24, 15), at(24, 16, 30), 'de')]);
    expect(said(at(24, 15), at(24, 16, 30), [24])[0]?.replace(/\s/g, ' ')).toBe('3:00 – 4:30 PM');
  });

  it('says a midnight end as a time alone, without the two dates', () => {
    const plain = (locale: string) => said(at(24, 22), at(25), [24], { locale })[0]?.replace(/\s/g, ' ');
    expect(plain('en')).toBe('10:00 PM – 12:00 AM');
    expect(plain('de')).toBe('22:00 – 00:00');
  });

  it('says when it starts on the first day, when it ends on the last, and the last day between', () => {
    expect(said(at(24, 15), at(26, 9), [24, 25, 26])).toEqual([
      `ui.agenda.from(${time(at(24, 15))})`,
      'ui.agenda.until(Dec 26)',
      `ui.agenda.until(${time(at(26, 9))})`,
    ]);
    expect(said(at(24, 15), at(26), [24, 25])).toEqual([
      `ui.agenda.from(${time(at(24, 15))})`,
      'ui.agenda.until(Dec 25)',
    ]);
  });

  it('says which half of a day a type of half days takes', () => {
    const halves = { halves: true };
    expect(said(at(24), at(24, 12), [24], halves)).toEqual(['ui.form.morning']);
    expect(said(at(24, 12), at(25), [24], halves)).toEqual(['ui.form.afternoon']);
    expect(said(at(24, 12), at(26, 12), [24, 25, 26], halves)).toEqual([
      'ui.form.afternoon',
      'ui.agenda.until(Dec 26)',
      'ui.form.morning',
    ]);
    expect(said(at(24), at(25), [24], halves)).toEqual(['ui.agenda.all_day']);
  });
});
