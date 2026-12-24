/** The app's style sheets as one text, for tests of what they say. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const STYLES = join(import.meta.dirname, '..', 'src', 'styles');

/** What `index.css` imports, in its order: each file's path, and the layer it goes into (null: none). */
export function appImports(): { path: string; layer: string | null }[] {
  const index = readFileSync(join(STYLES, 'index.css'), 'utf8');
  return [...index.matchAll(/@import\s+"([^"]+)"(?:\s+layer\((\w+)\))?\s*;/g)].map(([, path = '', layer]) => ({
    path: join(STYLES, path),
    layer: layer ?? null,
  }));
}

/** Every style file's text in the order `index.css` imports them; the layers aren't kept (happy-dom knows none). */
export function appCss(): string {
  return appImports()
    .map(({ path }) => readFileSync(path, 'utf8'))
    .join('\n');
}
