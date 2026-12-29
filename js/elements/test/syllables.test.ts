/**
 * Where a long name may break in a timeline's rows: at its syllables, never one or two letters before its end. Browsers
 * hyphenate only some languages, and some of them no word with a capital letter, so the element offers the places.
 */
import { describe, expect, it } from 'vitest';
import { LONG_ON_WIDE, syllables } from '../src/syllables';

const joined = (name: string) => syllables(name).join('-');

describe('the places where a name may break', () => {
  it.each([
    ['Engineering', 'Engi-neer-ing'],
    ['Administration', 'Admi-nis-tra-tion'],
    ['Development', 'Deve-lop-ment'],
    ['Featherstone', 'Fea-ther-stone'],
    ['Montgomery', 'Mont-go-mery'],
    ['Accounting', 'Accoun-ting'],
    ['Personalabteilung', 'Per-so-nal-ab-tei-lung'],
    ['Rechtsabteilung', 'Rechts-ab-tei-lung'],
    ['Finanzabteilung', 'Finanz-ab-tei-lung'],
    ['Softwareentwicklung', 'Soft-wa-re-ent-wick-lung'],
    ['Produktentwicklung', 'Pro-dukt-ent-wick-lung'],
    ['Geschäftsführung', 'Geschäfts-füh-rung'],
    ['Kundenbetreuung', 'Kun-den-be-treuung'],
    ['Entwicklung', 'Ent-wick-lung'],
    ['Öffentlichkeitsarbeit', 'Öffent-lich-keits-ar-beit'],
    ['Mitarbeitende', 'Mit-ar-bei-tende'],
    ['Buchhaltung', 'Buch-hal-tung'],
  ])('are the syllables of %s', (name, expected) => {
    expect(joined(name)).toBe(expected);
  });

  it('are in long words only, each by itself', () => {
    expect(syllables('Alice')).toEqual(['Alice']);
    expect(syllables('Vertrieb')).toEqual(['Vertrieb']);
    expect(joined('Bob Bauer')).toBe('Bob Bauer');
    expect(joined('Christopher Montgomery')).toBe('Chris-to-pher Mont-go-mery');
    expect(joined('Müller-Lüdenscheidt (2)')).toBe('Müller-Lüden-scheidt (2)');
  });

  it('are in a wide column only in a word longer than its line', () => {
    const wide = (name: string) => syllables(name, LONG_ON_WIDE);
    expect(wide('Öffentlichkeitsarbeit im Erdgeschoss')).toEqual(['Öffentlichkeitsarbeit im Erdgeschoss']);
    expect(wide('Labor Rasterelektronenmikroskopie').length).toBeGreaterThan(3);
    expect(wide('Labor Rasterelektronenmikroskopie')[0]).toBe('Labor Ras');
  });

  it('leave three letters or more on either side, and lose none', () => {
    for (const name of [
      'Administration',
      'Constantinopoulos',
      'Aaaaaaaaaaaa',
      'Schwarzenbacherin',
      'Оборудование',
      '設備管理部門の一覧表',
    ]) {
      const parts = syllables(name);
      expect(parts.join('')).toBe(name);
      for (const part of [parts[0], parts.at(-1)]) expect(part?.length, name).toBeGreaterThanOrEqual(3);
    }
  });
});
