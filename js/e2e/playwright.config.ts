/**
 * End-to-end tests: <os-timeline> in the FastAPI demo host (examples/fastapi), in Chromium (spec §8), and its touch and
 * phone tests also in WebKit as an iPhone (the `mobile-safari` project). What the elements look like is checked in
 * WebKit and Firefox too.
 *
 * The web server loads the sample data into a fresh SQLite file, around a fixed day, and serves it on a free port.
 * The sample's workspaces keep Berlin time, which the timeline shows; server and browser run in UTC (one test runs the
 * browser in New York), so positions and messages don't depend on the machine. The element's bundle must be built
 * first: `just e2e` does both. A second server, with data of its own, runs streams that restart every two seconds
 * for the project `restart` (tests/restart.spec.ts). A third serves the React example (examples/react, built by
 * `just e2e` too), which asks the first through its proxy (tests/react.spec.ts). A fourth is a plain page with
 * `<os-gantt>` (gantt-page), which needs no host: its tests (tests/gantt.spec.ts) run in all three browsers.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';
import { freePort } from './free-port';

/** The sample data's "today": its bookings lie in that week and the next. */
const TODAY = '2026-12-16';
const HOST_DIR = fileURLToPath(new URL('../../examples/fastapi/', import.meta.url));
const REACT_DIR = fileURLToPath(new URL('../../examples/react/', import.meta.url));

// Playwright loads this file again in each worker process; the environment carries the ports and database over.
process.env.OS_E2E_PORT ??= String(await freePort());
process.env.OS_E2E_RESTART_PORT ??= String(await freePort());
process.env.OS_E2E_REACT_PORT ??= String(await freePort());
process.env.OS_E2E_GANTT_PORT ??= String(await freePort());
if (!process.env.OS_E2E_DB) {
  const folder = mkdtempSync(join(tmpdir(), 'os-e2e-'));
  process.env.OS_E2E_DB = join(folder, 'e2e.db');
  process.on('exit', () => {
    try {
      rmSync(folder, { recursive: true, force: true });
    } catch {
      // still in use (Windows): the system cleans its temp folder
    }
  });
}
const port = process.env.OS_E2E_PORT;
const db = process.env.OS_E2E_DB;
const restartPort = process.env.OS_E2E_RESTART_PORT;
const reactPort = process.env.OS_E2E_REACT_PORT;
const ganttPort = process.env.OS_E2E_GANTT_PORT;
const restartDb = join(dirname(db), 'restart.db');
/** Seconds the `restart` project's streams run (tests/restart.spec.ts). */
const RESTART_MAX_AGE = 2;
const viewport = { width: 1400, height: 800 };
const browser = { ...devices['Desktop Chrome'], viewport };
/** What is checked in WebKit and Firefox too. */
const EVERYWHERE = /(look|gantt)\.spec\.ts$/;

function demoHost(database: string, onPort: string, options = '') {
  const inbox = `http://127.0.0.1:${onPort}/demo/inbox`; // the host's own, which its sample's webhook delivers to
  return {
    command: `uv run demo-seed --fresh --db "${database}" --today ${TODAY} --inbox-url ${inbox} && uv run demo-host --db "${database}" --port ${onPort}${options}`,
    cwd: HOST_DIR,
    env: { TZ: 'UTC' },
    url: `http://127.0.0.1:${onPort}/`,
    reuseExistingServer: false,
    timeout: 120_000,
  };
}

export default defineConfig({
  testDir: 'tests',
  // One server and one database for each project, and the tests change bookings: one at a time, in file order.
  workers: 1,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    locale: 'en-US',
    timezoneId: 'UTC',
    trace: 'retain-on-failure',
  },
  projects: [
    // What the elements look like, in each browser: first, on the sample data as it came.
    { name: 'webkit', testMatch: EVERYWHERE, use: { ...devices['Desktop Safari'], deviceScaleFactor: 1, viewport } },
    { name: 'firefox', testMatch: EVERYWHERE, use: { ...devices['Desktop Firefox'], viewport } },
    { name: 'chromium', testIgnore: /restart\.spec\.ts$/, use: browser },
    {
      name: 'restart',
      testMatch: /restart\.spec\.ts$/,
      use: { ...browser, baseURL: `http://127.0.0.1:${restartPort}` },
    },
    {
      // The touch tests and the phone-sized pages only: the other tests of phone.spec.ts narrow an element on a wide page.
      name: 'mobile-safari',
      testMatch: /(touch|phone)\.spec\.ts$/,
      grep: /touch\.spec\.ts|a phone-sized page/,
      use: devices['iPhone 15'],
    },
  ],
  webServer: [
    demoHost(db, port),
    demoHost(restartDb, restartPort, ` --stream-max-age ${RESTART_MAX_AGE}`),
    {
      command: `pnpm exec vite preview --host 127.0.0.1 --port ${reactPort} --strictPort`,
      cwd: REACT_DIR,
      env: { OS_DEMO_URL: `http://127.0.0.1:${port}` },
      url: `http://127.0.0.1:${reactPort}/`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: `pnpm exec vite build gantt-page && pnpm exec vite preview gantt-page --host 127.0.0.1 --port ${ganttPort} --strictPort`,
      url: `http://127.0.0.1:${ganttPort}/`,
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
