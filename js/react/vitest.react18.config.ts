import { fileURLToPath } from 'node:url';
import { defineConfig, mergeConfig } from 'vitest/config';
import base from './vitest.config';

const react18 = (path: string) => fileURLToPath(new URL(`./react18/node_modules/${path}`, import.meta.url));

// The same tests on React 18 (the package's floor): `react` and `react-dom` come from ./react18, for our sources and
// the tests alike; react-dom 18 finds the same React 18 from there.
export default mergeConfig(
  base,
  defineConfig({
    resolve: {
      alias: [
        { find: /^react$/, replacement: react18('react/index.js') },
        { find: /^react-dom\/(client|server)$/, replacement: react18('react-dom/$1.js') },
      ],
    },
    test: { name: 'react 18', env: { REACT_MAJOR: '18' } },
  }),
);
