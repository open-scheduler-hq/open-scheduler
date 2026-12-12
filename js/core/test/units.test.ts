/** A resource type's capacity unit for a reader: their language, and the singular where the number takes it. */
import { describe, expect, it } from 'vitest';
import { unitLabel } from '../src/units';

const SEATS = {
  capacity_unit: 'seats',
  capacity_unit_texts: { en: { one: 'seat', other: 'seats' }, de: { one: 'Platz', other: 'Plätze' } },
};
const PIECES = {
  capacity_unit: 'units',
  capacity_unit_texts: { en: { one: 'unit', other: 'units' }, de: { one: null, other: 'Stück' } },
};

describe('unitLabel', () => {
  it('gives each reader their own language, from the longest tag down', () => {
    expect(['en', 'en-GB', 'de', 'de-AT', 'DE_ch'].map((locale) => unitLabel(SEATS, locale))).toEqual([
      'seats',
      'seats',
      'Plätze',
      'Plätze',
      'Plätze',
    ]);
    const austrian = { ...SEATS, capacity_unit_texts: { ...SEATS.capacity_unit_texts, de_AT: { other: 'Sessel' } } };
    expect([unitLabel(austrian, 'de-AT'), unitLabel(austrian, 'de')]).toEqual(['Sessel', 'Plätze']);
  });

  it('falls back to English, then to the one text there is', () => {
    expect(unitLabel(SEATS, 'fr')).toBe('seats');
    const german = { capacity_unit: 'Plätze', capacity_unit_texts: { de: { one: 'Platz', other: 'Plätze' } } };
    expect([unitLabel(german, 'en'), unitLabel(german, 'en', 1)]).toEqual(['Plätze', 'Platz']);
    expect(unitLabel({ capacity_unit: '%', capacity_unit_texts: {} }, 'de', 1)).toBe('%');
    expect(unitLabel({ capacity_unit: 'h/day' }, 'de')).toBe('h/day'); // an older engine's type
  });

  it('takes the singular by the plural rules of the text’s language', () => {
    expect([0, 0.5, 1, 1.5, 2].map((n) => unitLabel(SEATS, 'en', n))).toEqual([
      'seats',
      'seats',
      'seat',
      'seats',
      'seats',
    ]);
    const french = { capacity_unit: 'places', capacity_unit_texts: { fr: { one: 'place', other: 'places' } } };
    expect([0, 1, 1.5, 2].map((n) => unitLabel(french, 'fr', n))).toEqual(['place', 'place', 'place', 'places']);
    expect(unitLabel(french, 'de', 0)).toBe('place'); // French words, French rules
    expect([1, 5].map((n) => unitLabel(PIECES, 'de', n))).toEqual(['Stück', 'Stück']); // no singular of its own
  });
});
