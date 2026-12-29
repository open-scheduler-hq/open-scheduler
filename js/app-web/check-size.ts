/**
 * How much script the app's first page takes: the main one with whatever the page always loads beside it, and the texts
 * of the person's language, the longer one counted. (Its styles, 2 KB, and its typeface, 48 KB, aren't.) The last step
 * of `pnpm build`, so it runs wherever the app is built, CI included, and fails the build when that is too much.
 *
 * What counts is the size as built. A person downloads less than a third of it, compressed; but the same build
 * compresses to 1 KB more or less from one system to the next, so a limit on that let it pass on one machine and not on
 * another. The compressed size is said beside it.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

/** In bytes: 354 KB compressed when it was set (1,173 KB as built), and room for about 20 KB more. */
export const LIMIT = 1_240_000;

export interface Asset {
  file: string;
  /** In bytes, as built. */
  size: number;
}

const kb = (bytes: number) => `${Math.ceil(bytes / 1000)} KB`;

/** The scripts `index.html` loads by itself: the main one, and those it can't start without. */
export function scriptsIn(html: string): string[] {
  const tags = html.match(/<(?:script|link)\b[^>]*>/g) ?? [];
  return tags
    .filter((tag) => /type="module"|rel="modulepreload"/.test(tag))
    .flatMap((tag) => /(?:src|href)="\/([^"]+)"/.exec(tag)?.[1] ?? []);
}

/** What is wrong with the size of `scripts` and the larger of `texts` together; null when it is within `limit`. */
export function tooBig(scripts: readonly Asset[], texts: readonly Asset[], limit: number = LIMIT): string | null {
  const [longest] = [...texts].sort((a, b) => b.size - a.size);
  const start = [...scripts, ...(longest ? [longest] : [])].sort((a, b) => b.size - a.size);
  const size = start.reduce((sum, asset) => sum + asset.size, 0);
  if (size <= limit) return null;
  const files = start.map((asset) => `${asset.file} (${kb(asset.size)})`).join(', ');
  return (
    `The app's first page is too big by ${kb(size - limit)}: ${kb(size)}, ${kb(limit)} allowed. It loads ${files}. ` +
    'What belongs to a page of its own comes later: docs/developers/web-app.md, "What comes later".'
  );
}

/** The size of `file`, and what a person downloads of it, for whoever reads the build's output. */
export function measured(file: string, content: Buffer): Asset & { compressed: number } {
  return { file, size: content.length, compressed: gzipSync(content).length };
}

/** Reads the build in `folder`, says its sizes, and gives what is wrong with them. */
export function checkBuild(folder: URL): string | null {
  const read = (file: string) => measured(file, readFileSync(new URL(file, folder)));
  const scripts = scriptsIn(readFileSync(new URL('index.html', folder), 'utf8')).map(read);
  if (scripts.length === 0) return 'index.html loads no script.';
  const names = readdirSync(new URL('assets/', folder));
  const texts = ['en', 'de'].map((language) => {
    const found = names.filter((name) => new RegExp(`^${language}-[\\w-]{8}\\.js$`).test(name));
    if (found.length !== 1) throw new Error(`not one script with the texts of ${language}: ${found.join(', ')}`);
    return read(`assets/${found[0]}`);
  });
  for (const { file, size, compressed } of [...scripts, ...texts])
    console.log(`${file}: ${kb(size)}, ${kb(compressed)} compressed`);
  return tooBig(scripts, texts);
}

// Not `import.meta.main`, which the first releases of Node 24 don't know: there the check would be left out unseen.
if (process.argv[1]?.endsWith('check-size.ts')) {
  const problem = checkBuild(
    new URL('../../python/open-scheduler-app/src/open_scheduler_app/web_dist/', import.meta.url),
  );
  if (problem) {
    console.error(problem);
    process.exitCode = 1;
  }
}
