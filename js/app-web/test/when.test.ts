import { createTranslator } from '@open-scheduler/core';
import { describe, expect, it } from 'vitest';
import de from '../src/i18n/de.json';
import en from '../src/i18n/en.json';
import { whenOf } from '../src/ui/when';

const BERLIN = { zone: 'Europe/Berlin', halves: true };
const reader = (tag: 'en' | 'de', zone = 'America/New_York') => ({
  t: createTranslator(tag, { messages: [tag === 'de' ? de : en] }).t,
  tag,
  zone,
});
const said = (start: string, end: string, days: Parameters<typeof whenOf>[3] = BERLIN, tag: 'en' | 'de' = 'en') =>
  whenOf(start, end, reader(tag), days).replace(/\s/g, ' ');

describe('when a booking of half days is', () => {
  it('says the halves in words, of the days of its own zone', () => {
    expect(said('2027-02-08T11:00:00Z', '2027-02-08T23:00:00Z')).toBe('Feb 8, 2027, the afternoon');
    expect(said('2027-02-07T23:00:00Z', '2027-02-08T11:00:00Z')).toBe('Feb 8, 2027, the morning');
    expect(said('2027-02-07T23:00:00Z', '2027-02-10T11:00:00Z')).toBe('Feb 8 – 10, 2027, to midday');
    expect(said('2027-02-08T11:00:00Z', '2027-02-10T23:00:00Z')).toBe('Feb 8 – 10, 2027, from midday');
    expect(said('2027-02-08T11:00:00Z', '2027-02-10T11:00:00Z')).toBe('Feb 8 – 10, 2027, from midday to midday');
    expect(said('2027-02-07T23:00:00Z', '2027-02-10T11:00:00Z', BERLIN, 'de')).toBe('08.–10.02.2027, bis mittags');
  });

  it('is only the days where they are whole, and over a clock change', () => {
    expect(said('2027-02-07T23:00:00Z', '2027-02-10T23:00:00Z')).toBe('Feb 8 – 10, 2027');
    // The clocks go forward on March 28 in Berlin.
    expect(said('2027-03-27T11:00:00Z', '2027-03-28T10:00:00Z')).toBe('Mar 27 – 28, 2027, from midday to midday');
    expect(said('2027-03-27T23:00:00Z', '2027-03-28T22:00:00Z')).toBe('Mar 28, 2027');
  });

  it('keeps its times where they aren’t halves of its days, and for a type of anything else', () => {
    expect(said('2027-02-08T09:30:00Z', '2027-02-08T23:00:00Z')).toBe('Feb 8, 2027, 4:30 AM – 6:00 PM');
    const days = { zone: 'Europe/Berlin', halves: false };
    expect(said('2027-02-08T11:00:00Z', '2027-02-08T23:00:00Z', days)).toBe('Feb 8, 2027, 6:00 AM – 6:00 PM');
    expect(said('2027-02-08T11:00:00Z', '2027-02-08T23:00:00Z', null)).toBe('Feb 8, 2027, 6:00 AM – 6:00 PM');
  });
});
