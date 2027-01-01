import { describe, expect, it } from 'vitest';
import de from '../src/i18n/de.json';
import en from '../src/i18n/en.json';
import { productsMessages } from './fake-api';

describe('the products plugin’s texts in the fake API', () => {
  it('include those written over several lines, joined', () => {
    const texts = productsMessages();
    expect(texts['products.already_out_of_service']).toBe(
      '{left, plural, =0 {This is already out of service in that time.} one {Only one piece is still in ' +
        'service in that time.} other {Only # pieces are still in service in that time.}}',
    );
    expect(texts['products.outage_over']).toBe('This is back in service already.');
  });
});

describe('the app’s own names of its built-in products', () => {
  // They stand where the plugin's texts can't be read, so they are the plugin's own, word for word.
  const NAMES =
    /^products\.((leave|equipment|planning|gantt)\.(name|description|page\.\w+)|permission\.\w+|\w+\.name)$/;

  it.each([
    ['en', en],
    ['de', de],
  ] as const)('are the plugin’s, all of them (%s)', (language, texts) => {
    const theirs = Object.entries(productsMessages(language)).filter(([code]) => NAMES.test(code));
    const ours = Object.entries(texts).filter(([code]) => code.startsWith('products.'));
    expect(theirs.length).toBeGreaterThan(20);
    expect(Object.fromEntries(ours)).toEqual(Object.fromEntries(theirs));
  });
});
