import { version } from 'react';
import { expect, it } from 'vitest';

// The tests run twice (package.json): on React 19, and on React 18, the package's floor (vitest.react18.config.ts).
it('runs on the React its config names', () => {
  expect(version.split('.')[0]).toBe(process.env.REACT_MAJOR);
});
