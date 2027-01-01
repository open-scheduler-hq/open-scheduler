import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const source = (path: string) => fileURLToPath(new URL(path, import.meta.url));

// The tests mock the elements: an alias lets them resolve before elements is built (CI tests before it builds).
export default defineConfig({
  resolve: {
    alias: [
      { find: '@open-scheduler/elements/calendar', replacement: source('../elements/src/calendar/index.ts') },
      { find: '@open-scheduler/elements/gantt', replacement: source('../elements/src/gantt/index.ts') },
      { find: '@open-scheduler/elements', replacement: source('../elements/src/index.ts') },
    ],
  },
  test: { environment: 'node', env: { REACT_MAJOR: '19' } },
});
