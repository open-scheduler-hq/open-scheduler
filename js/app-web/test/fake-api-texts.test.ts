import { describe, expect, it } from 'vitest';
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
