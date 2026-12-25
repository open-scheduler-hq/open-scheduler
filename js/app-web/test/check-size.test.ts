/** The check of the build's size (check-size.ts): what counts, and what it says when that is too much. */
import { describe, expect, it } from 'vitest';
import { LIMIT, scriptsIn, tooBig } from '../check-size';

const HTML = `<head>
  <script src="/scheme.js"></script>
  <script type="module" crossorigin src="/assets/index-Ab12Cd34.js"></script>
  <link rel="modulepreload" crossorigin href="/assets/shared-Ab12Cd34.js">
  <link rel="stylesheet" crossorigin href="/assets/index-Ab12Cd34.css">
</head>`;

const EN = { file: 'assets/en-1.js', size: 46_000 };
const DE = { file: 'assets/de-1.js', size: 52_000 };

describe('the size of the app’s first page', () => {
  it('counts the main script and those it can’t start without', () => {
    expect(scriptsIn(HTML)).toEqual(['assets/index-Ab12Cd34.js', 'assets/shared-Ab12Cd34.js']);
  });

  it('counts one language’s texts, the longer', () => {
    const main = { file: 'assets/index-1.js', size: LIMIT - DE.size };
    expect(tooBig([main], [EN, DE])).toBeNull();
    expect(tooBig([{ ...main, size: main.size + 1 }], [EN, DE])).toContain('too big');
  });

  it('names what is too big, the biggest first, and by how much', () => {
    const scripts = [
      { file: 'assets/shared-1.js', size: 10_000 },
      { file: 'assets/index-1.js', size: 559_000 },
    ];
    expect(tooBig(scripts, [EN, DE])).toBe(
      "The app's first page is too big by 61 KB: 621 KB compressed, 560 KB allowed. " +
        'It loads assets/index-1.js (559 KB), assets/de-1.js (52 KB), assets/shared-1.js (10 KB).',
    );
  });
});
