import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { safeNext, signInPath } from '../src/routing/next';

// The table pytest runs the backend's `safe_next` over too (`tests/test_paths.py`): the two rules can't drift apart.
const cases = JSON.parse(readFileSync(join(import.meta.dirname, 'next-cases.json'), 'utf8')) as [
  string | null,
  string,
][];

describe('safeNext', () => {
  it.each(cases)('%j → %j', (given, expected) => {
    expect(safeNext(given)).toBe(expected);
  });

  it('turns undefined into /', () => {
    expect(safeNext(undefined)).toBe('/');
  });
});

describe('signInPath', () => {
  it('names the page to come back to, unless it is the start page or not a path of the app', () => {
    expect(signInPath('/')).toBe('/sign-in');
    expect(signInPath('/o/a/w/b?view=list')).toBe('/sign-in?next=%2Fo%2Fa%2Fw%2Fb%3Fview%3Dlist');
    expect(signInPath('//evil.example')).toBe('/sign-in');
  });
});
