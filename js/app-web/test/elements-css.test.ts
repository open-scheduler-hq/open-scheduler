/**
 * The theme's values for our elements (theme/elements.css): only properties the library's guide names, and bars whose
 * names still read. How strong a bar may be is measured in js/elements/test/other-bars.test.ts.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const HERE = import.meta.dirname;
const css = readFileSync(join(HERE, '..', 'src', 'theme', 'elements.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const guide = readFileSync(join(HERE, '..', '..', '..', 'docs', 'getting-started.md'), 'utf8');

/** What `property` is set to, a percentage, in the order of the file: light, then dark. */
const shares = (property: string) =>
  [...css.matchAll(new RegExp(`${property}:\\s*(\\d+)%;`, 'g'))].map((match) => Number(match[1]));

describe('theme/elements.css', () => {
  it('sets only what the guide names', () => {
    const set = new Set([...css.matchAll(/(--os-[\w-]+)\s*:/g)].map((match) => match[1] ?? ''));
    expect(set.size).toBeGreaterThan(20);
    expect([...set].filter((name) => !guide.includes(`\`${name}\``))).toEqual([]);
  });

  it('leaves the ground to what an element lies on, so a form in a view’s sheet shows no box of its own', () => {
    expect([...css.matchAll(/--os-background:\s*([^;]+);/g)].map((match) => match[1])).toEqual(['transparent']);
  });

  it('keeps a bar’s name readable, at rest and under the pointer, light and dark', () => {
    const [light = 0, dark = 0] = shares('--os-bar-tint');
    const [hovered = 0] = shares('--os-bar-tint-hover'); // light takes the default: 16 points more
    expect(light + 16).toBeLessThanOrEqual(38);
    expect(dark).toBeGreaterThan(light); // on a dark page the same share is hardly seen
    expect(hovered).toBeGreaterThan(dark);
    expect(hovered).toBeLessThanOrEqual(38);
  });

  it('keeps another workspace’s bars quieter than the workspace’s own, and readable', () => {
    const own = shares('--os-bar-tint');
    const others = shares('--os-other-tint');
    expect(others).toHaveLength(own.length);
    others.forEach((share, at) => {
      expect(share).toBeLessThan(own[at] ?? 0);
      expect(share).toBeLessThanOrEqual(22);
    });
  });
});
