import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const coreSource = fileURLToPath(new URL('../core/src/index.ts', import.meta.url));

/** The library build leaves Bryntum and our core to the host; only Bryntum's CSS and icon font are bundled. */
function external(id: string): boolean {
  if (id === '@open-scheduler/core') return true;
  return id.startsWith('@bryntum/') && !/\.(css|woff2)(\?.*)?$/.test(id);
}

export default defineConfig(({ mode }) => {
  const standalone = mode === 'standalone';
  return {
    // Tests and the standalone bundle use core's sources; the library build leaves core to the host.
    resolve: {
      alias: standalone || process.env.VITEST ? [{ find: '@open-scheduler/core', replacement: coreSource }] : [],
    },
    build: {
      // `index` never loads Bryntum Calendar, an optional peer dependency; `calendar/index` adds `<os-calendar>`. The
      // standalone file holds both, with one Bryntum.
      lib: {
        entry: (standalone
          ? { 'standalone/os-elements': 'src/standalone.ts' }
          : { index: 'src/index.ts', 'calendar/index': 'src/calendar/index.ts' }) as Record<string, string>,
        formats: ['es'],
        fileName: (_format, name) => `${name}.js`,
      },
      rollupOptions: standalone ? {} : { external },
      emptyOutDir: !standalone,
      // The standalone bundle is mostly Bryntum; its map would be 12 MB.
      sourcemap: !standalone,
      target: 'es2023',
    },
    test: {
      environment: 'node',
      env: { TZ: 'UTC' },
    },
  };
});
