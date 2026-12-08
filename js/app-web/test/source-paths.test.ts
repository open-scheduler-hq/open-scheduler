/**
 * The typecheck resolves the packages as the tests do, to their sources (review I1): CI types the app before it builds
 * anything, so an entry only the tests map would fail there while passing on a machine with old builds.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import config from '../vitest.config';

const here = (path: string) => resolve(join(import.meta.dirname, '..', path));

describe('the package entries', () => {
  it('map to the same sources in tsconfig.json as in vitest.config.ts', () => {
    const tsconfig = JSON.parse(readFileSync(here('tsconfig.json'), 'utf8')) as {
      compilerOptions: { paths: Record<string, string[]> };
    };
    const typed = Object.fromEntries(
      Object.entries(tsconfig.compilerOptions.paths).map(([name, [path]]) => [name, here(path ?? '')]),
    );
    const aliases = (config.resolve?.alias ?? []) as { find: string; replacement: string }[];
    const tested = Object.fromEntries(aliases.map((alias) => [alias.find, alias.replacement]));
    expect(typed).toEqual(tested);
  });
});
