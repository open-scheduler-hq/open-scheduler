import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The content security policy allows no inline script or style (M7 spec §5.6): the page's one script is a file.
describe('index.html', () => {
  // A path, not a URL: happy-dom's global URL isn't the one node:fs accepts.
  const html = readFileSync(join(import.meta.dirname, '..', 'index.html'), 'utf8');

  it('has exactly one script, which is a file', () => {
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
    expect(scripts).toHaveLength(1);
    expect(scripts[0]?.[1]).toMatch(/\bsrc="\/src\/main\.tsx"/);
    expect(scripts[0]?.[2]?.trim()).toBe('');
  });

  it('has no style element and no style attribute', () => {
    expect(html).not.toMatch(/<style\b/i);
    expect(html).not.toMatch(/\sstyle=/i);
  });
});

// Every unknown top-level path answers the index, so without a file of its own `/robots.txt` would too (review M6):
// the build ships one that keeps search engines out of an instance's sign-in and public pages.
describe('robots.txt', () => {
  it('ships in public/, asking every crawler to stay out', () => {
    const robots = readFileSync(join(import.meta.dirname, '..', 'public', 'robots.txt'), 'utf8');
    expect(robots.split('\n').map((line) => line.trim())).toEqual(
      expect.arrayContaining(['User-agent: *', 'Disallow: /']),
    );
  });
});
