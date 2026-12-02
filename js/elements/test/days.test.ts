import { describe, expect, it } from 'vitest';
import { daysFields, daysText, endAfter, lastDay, refitFields, spanFromFields } from '../src/days';

const at = (day: number, hour = 0, minute = 0) => new Date(2026, 11, day, hour, minute);

describe('lastDay and endAfter', () => {
  it('read an end at midnight as the day before it', () => {
    expect(lastDay(at(24), at(25))).toEqual(at(24));
    expect(lastDay(at(24), at(27))).toEqual(at(26));
    expect(lastDay(at(24, 12), at(26, 12))).toEqual(at(26));
    expect(endAfter(at(26))).toEqual(at(27));
    expect(endAfter(at(26, 15))).toEqual(at(27));
  });

  it('never give a last day before the first day', () => {
    expect(lastDay(at(24, 15), at(25))).toEqual(at(24));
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

describe('editor fields of a day type', () => {
  it('show the last day included, and mean whole days', () => {
    const span = { start: at(24), end: at(27) };
    const fields = daysFields(span);
    expect(fields).toEqual({ start: at(24), end: at(26) });
    expect(spanFromFields(fields, true, { fields, span })).toEqual(span);
    expect(spanFromFields({ start: at(23), end: at(26) }, true, { fields, span })).toEqual({
      start: at(23),
      end: at(27),
    });
  });

  it('keep a time the user left as it opened, even one off the grid', () => {
    const span = { start: at(24, 15), end: at(25, 15) };
    const fields = daysFields(span);
    expect(fields).toEqual({ start: at(24, 15), end: at(25) });
    expect(spanFromFields(fields, true, { fields, span })).toEqual(span);
    expect(spanFromFields({ start: fields.start, end: at(26) }, true, { fields, span })).toEqual({
      start: at(24, 15),
      end: at(27),
    });
  });

  it('never show an end before the start', () => {
    expect(daysFields({ start: at(24, 15), end: at(25) })).toEqual({ start: at(24, 15), end: at(24, 15) });
  });

  it('make whole days of a new booking', () => {
    expect(spanFromFields({ start: at(24, 9), end: at(24, 17) }, true)).toEqual({ start: at(24), end: at(25) });
    expect(spanFromFields({ start: at(24, 9), end: at(24, 17) }, false)).toEqual({ start: at(24, 9), end: at(24, 17) });
  });

  it('switch between the last day included and the end itself when the type changes', () => {
    expect(refitFields({ start: at(24, 9), end: at(24, 17) }, false, true)).toEqual({ start: at(24), end: at(24) });
    expect(refitFields({ start: at(24), end: at(26) }, true, false)).toEqual({ start: at(24), end: at(27) });
    const same = { start: at(24, 9), end: at(24, 17) };
    expect(refitFields(same, false, false)).toEqual(same);
    expect(refitFields(same, true, true)).toEqual(same);
  });
});
