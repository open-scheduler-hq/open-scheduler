import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const source = (path: string) => fileURLToPath(new URL(path, import.meta.url));

// The packages resolve to their sources, so the tests run before anything is built (CI tests before it builds).
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: [
      { find: '@open-scheduler/core', replacement: source('../core/src/index.ts') },
      { find: '@open-scheduler/elements/calendar', replacement: source('../elements/src/calendar/index.ts') },
      { find: '@open-scheduler/elements/gantt', replacement: source('../elements/src/gantt/index.ts') },
      { find: '@open-scheduler/elements/plugins', replacement: source('../elements/src/plugins.ts') },
      { find: '@open-scheduler/elements/fields', replacement: source('../elements/src/fields.ts') },
      { find: '@open-scheduler/elements', replacement: source('../elements/src/index.ts') },
      { find: '@open-scheduler/react/calendar', replacement: source('../react/src/calendar.ts') },
      { find: '@open-scheduler/react/gantt', replacement: source('../react/src/gantt.ts') },
      { find: '@open-scheduler/react', replacement: source('../react/src/index.ts') },
    ],
  },
  test: {
    environment: 'happy-dom',
    setupFiles: ['test/setup.ts'],
    // A form filled in key by key, with its lists and calendars, takes seconds on a busy machine: five are too few.
    testTimeout: 15_000,
  },
});
