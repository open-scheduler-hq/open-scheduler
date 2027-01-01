import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const coreSource = fileURLToPath(new URL('../core/src/index.ts', import.meta.url));

/** The library build leaves Bryntum and our core to the host; only Bryntum's CSS and icon font are bundled. */
function external(id: string): boolean {
  if (id === '@open-scheduler/core') return true;
  return id.startsWith('@bryntum/') && !/\.(css|woff2)(\?.*)?$/.test(id);
}

/**
 * The standalone file is mostly Bryntum: its first lines name the licenses it carries; the texts are in the package's
 * THIRD_PARTY_NOTICES.md (`scripts/third_party_notices.py`).
 */
const standaloneBanner = `/*!
 * @open-scheduler/elements, standalone. MIT License (see LICENSE).
 * Bundles Bryntum Scheduler, Grid, Calendar and Core Community (MIT License, Copyright (c) Bryntum AB),
 * Font Awesome Free's solid font (SIL OFL 1.1; icons CC BY 4.0, https://fontawesome.com) and the dependencies of
 * @open-scheduler/core: their notices and license texts are in THIRD_PARTY_NOTICES.md.
 */`;

export default defineConfig(({ mode }) => {
  const standalone = mode === 'standalone';
  return {
    // Tests and the standalone bundle use core's sources; the library build leaves core to the host.
    resolve: {
      alias: standalone || process.env.VITEST ? [{ find: '@open-scheduler/core', replacement: coreSource }] : [],
    },
    build: {
      // `index` never loads Bryntum Calendar, an optional peer dependency; `calendar/index` adds `<os-calendar>`.
      // `gantt/index` is `<os-gantt>` alone, on Bryntum Gantt, just as optional. `plugins` is the built-in UI plugins
      // alone, without Bryntum; `fields` the form's field editors, without either. The standalone file holds the first
      // two, with one Bryntum, and no Gantt.
      lib: {
        entry: (standalone
          ? { 'standalone/os-elements': 'src/standalone.ts' }
          : {
              index: 'src/index.ts',
              'calendar/index': 'src/calendar/index.ts',
              'gantt/index': 'src/gantt/index.ts',
              plugins: 'src/plugins.ts',
              fields: 'src/fields.ts',
            }) as Record<string, string>,
        formats: ['es'],
        fileName: (_format, name) => `${name}.js`,
      },
      rollupOptions: standalone ? { output: { banner: standaloneBanner } } : { external },
      emptyOutDir: !standalone,
      // The standalone bundle is mostly Bryntum; its map would be 12 MB.
      sourcemap: !standalone,
      target: 'es2023',
      // Browsers with `light-dark()`, which Bryntum's `svalbard.css` and our colors use (M5 spec §16.3). For older
      // targets Lightning CSS rewrites it into a polyfill that needs a literal `color-scheme`; ours comes from the
      // theme through `var()`, so the polyfill would show both colors at once (docs/bryntum.md).
      cssTarget: ['chrome123', 'edge123', 'firefox120', 'safari17.5'],
    },
    test: {
      environment: 'node',
      env: { TZ: 'UTC' },
      // The themes' files as their text (theme.test.ts); other CSS stays empty in tests.
      css: { include: [/svalbard/] },
    },
  };
});
