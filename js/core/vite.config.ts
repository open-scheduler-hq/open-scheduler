import { defineConfig } from 'vitest/config';

export default defineConfig({
  build: {
    lib: { entry: 'src/index.ts', formats: ['es'], fileName: 'index' },
    rollupOptions: { external: ['openapi-fetch', 'intl-messageformat', /^@bryntum\//] },
    sourcemap: true,
    target: 'es2023',
  },
  test: {
    environment: 'node',
    // Messages show times in the browser's time zone; tests pin it.
    env: { TZ: 'UTC' },
  },
});
