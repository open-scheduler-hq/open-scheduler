import { describe, expect, it } from 'vitest';
import { daysText, dayText, lastDay } from '../src/days';

const at = (day: number, hour = 0, minute = 0) => new Date(2026, 11, day, hour, minute);

describe('lastDay', () => {
  it('read an end at midnight as the day before it', () => {
    expect(lastDay(at(24), at(25))).toEqual(at(24));
    expect(lastDay(at(24), at(27))).toEqual(at(26));
    expect(lastDay(at(24, 12), at(26, 12))).toEqual(at(26));
  });

  it('never give a last day before the first day', () => {
    expect(lastDay(at(24, 15), at(25))).toEqual(at(24));
  });
});

describe('dayText', () => {
  it('shows a midnight as its date, and any other time with it', () => {
    expect(dayText(at(24), 'en')).toBe(new Intl.DateTimeFormat('en', { dateStyle: 'medium' }).format(at(24)));
    expect(dayText(at(24, 12), 'de')).toBe(
      new Intl.DateTimeFormat('de', { dateStyle: 'medium', timeStyle: 'short' }).format(at(24, 12)),
    );
  });
});

describe('daysText', () => {
  const date = (locale: string) => new Intl.DateTimeFormat(locale, { dateStyle: 'medium' });
  const dateTime = (locale: string) => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });

  it('shows whole days as the dates they include', () => {
    expect(daysText(at(24), at(25), 'en')).toBe(date('en').format(at(24)));
    expect(daysText(at(24), at(27), 'en')).toBe(date('en').formatRange(at(24), at(26)));
    expect(daysText(at(24), at(25), 'de')).toBe(date('de').format(at(24)));
  });

  it('shows a time that isn’t midnight, and an end at midnight as the day before', () => {
    expect(daysText(at(24), at(24, 12), 'en')).toBe(dateTime('en').formatRange(at(24), at(24, 12)));
    expect(daysText(at(24, 12), at(26), 'de')).toBe(
      `${dateTime('de').format(at(24, 12))} – ${date('de').format(at(25))}`,
    );
  });
});
