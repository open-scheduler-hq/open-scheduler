import { defineConfig } from 'vite';

/** The plain page of tests/gantt.spec.ts: `<os-gantt>` as an app of its own bundles it from the package. */
export default defineConfig({
  root: import.meta.dirname,
  // Bryntum is most of it.
  build: { chunkSizeWarningLimit: 4000, target: 'es2023', cssTarget: ['chrome123', 'firefox120', 'safari17.5'] },
});
