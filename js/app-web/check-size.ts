/**
 * How much script a person downloads before the app's first page shows, compressed: the main one with whatever the page
 * always loads beside it, and the texts of their language, the longer one counted. (Its styles, 2 KB, and its typeface,
 * 48 KB, aren't.) The last step of `pnpm build`, so it runs wherever the app is built, CI included, and fails the build
 * when that is more than M11's plan allows.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

/** In bytes, compressed. */
export const LIMIT = 560_000;

export interface Asset {
  file: string;
  /** In bytes, compressed. */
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
  return `The app's first page is too big by ${kb(size - limit)}: ${kb(size)} compressed, ${kb(limit)} allowed. It loads ${files}.`;
}

/** Reads the build in `folder`, says its sizes, and gives what is wrong with them. */
export function checkBuild(folder: URL): string | null {
  const measured = (file: string): Asset => ({ file, size: gzipSync(readFileSync(new URL(file, folder))).length });
  const scripts = scriptsIn(readFileSync(new URL('index.html', folder), 'utf8')).map(measured);
  if (scripts.length === 0) return 'index.html loads no script.';
  const names = readdirSync(new URL('assets/', folder));
  const texts = ['en', 'de'].map((language) => {
    const found = names.filter((name) => new RegExp(`^${language}-[\\w-]{8}\\.js$`).test(name));
    if (found.length !== 1) throw new Error(`not one script with the texts of ${language}: ${found.join(', ')}`);
    return measured(`assets/${found[0]}`);
  });
  for (const { file, size } of [...scripts, ...texts]) console.log(`${file}: ${kb(size)} compressed`);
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
