import { beforeEach, describe, expect, it } from 'vitest';
import { captureFragmentCode, takeCapturedCode } from '../src/routing/fragment';

function at(url: string) {
  window.history.replaceState(null, '', url);
}

describe('an emailed code in the fragment', () => {
  beforeEach(() => {
    at('/');
    captureFragmentCode();
    takeCapturedCode();
  });

  it('is taken out of the address bar without a new history entry, and given once', () => {
    at('/reset-password?lang=de#code=ABCD-1234&x=1');
    const length = window.history.length;
    captureFragmentCode();
    expect(window.location.pathname).toBe('/reset-password');
    expect(window.location.search).toBe('?lang=de');
    expect(window.location.hash).toBe('');
    expect(window.location.href).not.toContain('ABCD');
    expect(window.history.length).toBe(length);
    expect(takeCapturedCode()).toBe('ABCD-1234');
    expect(takeCapturedCode()).toBeNull();
  });

  it('is nothing when there is no fragment, or an empty code', () => {
    at('/reset-password');
    captureFragmentCode();
    expect(takeCapturedCode()).toBeNull();
    at('/reset-password#code=');
    captureFragmentCode();
    expect(takeCapturedCode()).toBeNull();
    expect(window.location.hash).toBe('');
  });

  it('leaves a fragment without a code alone', () => {
    at('/o/a#section');
    captureFragmentCode();
    expect(takeCapturedCode()).toBeNull();
    expect(window.location.hash).toBe('#section');
  });
});
