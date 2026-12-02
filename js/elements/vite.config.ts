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
      lib: {
        entry: 'src/index.ts',
        formats: ['es'],
        fileName: () => (standalone ? 'standalone/os-elements.js' : 'index.js'),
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
