// The files a published package needs from the repository's top folder (`prepack` copies them in, `postpack` removes
// them, so there's no copy to drift): `LICENSE` always, and `THIRD_PARTY_NOTICES.md` when the package's `files` lists
// it (`@open-scheduler/elements`, which bundles Bryntum's styles and Font Awesome's font).
//   node ../pack-files.mjs          copy them into the current package
//   node ../pack-files.mjs --clean  remove them again
import { copyFileSync, readFileSync, rmSync } from 'node:fs';

const top = new URL('../', import.meta.url);
const manifest = JSON.parse(readFileSync('package.json', 'utf8'));
const names = ['LICENSE', ...['THIRD_PARTY_NOTICES.md'].filter((name) => manifest.files?.includes(name))];
for (const name of names) {
  if (process.argv.includes('--clean')) rmSync(name, { force: true });
  else copyFileSync(new URL(name, top), name);
}
