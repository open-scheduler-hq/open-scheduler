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
    // Messages and Bryntum's Dates use the process's time zone; tests pin it to UTC, unless TZ is set (`test:zones`).
    env: { TZ: process.env.TZ ?? 'UTC' },
  },
});
