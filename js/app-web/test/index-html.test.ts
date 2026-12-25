import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The content security policy allows no inline script or style (M7 spec §5.6): the page's two scripts are files.
describe('index.html', () => {
  // A path, not a URL: happy-dom's global URL isn't the one node:fs accepts.
  const html = readFileSync(join(import.meta.dirname, '..', 'index.html'), 'utf8');

  it('has two scripts, both files: the one that sets light or dark before anything is drawn, then the app', () => {
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
    expect(scripts.map((script) => /\bsrc="([^"]*)"/.exec(script[1] ?? '')?.[1])).toEqual([
      '/scheme.js',
      '/src/main.tsx',
    ]);
    for (const script of scripts) expect(script[2]?.trim()).toBe('');
    // In the head and blocking: a deferred one would run after the first paint.
    expect(html.indexOf('/scheme.js')).toBeLessThan(html.indexOf('</head>'));
    expect(scripts[0]?.[1]).not.toMatch(/\b(async|defer|type)\b/);
  });

  it('lets the page know where a phone’s own bar is: without `cover`, `safe-area-inset-bottom` is always 0', () => {
    expect(/<meta name="viewport" content="([^"]*)"/.exec(html)?.[1]).toBe(
      'width=device-width, initial-scale=1, viewport-fit=cover',
    );
  });

  it('has no style element and no style attribute', () => {
    expect(html).not.toMatch(/<style\b/i);
    expect(html).not.toMatch(/\sstyle=/i);
  });
});

// Every unknown top-level path answers the index, so without a file of its own `/robots.txt` would too:
// the build ships one that keeps search engines out of an instance's sign-in and public pages.
describe('robots.txt', () => {
  it('ships in public/, asking every crawler to stay out', () => {
    const robots = readFileSync(join(import.meta.dirname, '..', 'public', 'robots.txt'), 'utf8');
    expect(robots.split('\n').map((line) => line.trim())).toEqual(
      expect.arrayContaining(['User-agent: *', 'Disallow: /']),
    );
  });
});
