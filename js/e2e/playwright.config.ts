/**
 * End-to-end tests: <os-timeline> in the FastAPI demo host (examples/fastapi), in Chromium (spec §8).
 *
 * The web server loads the sample data into a fresh SQLite file, around a fixed day, and serves it on a free port.
 * The sample's workspaces keep Berlin time, which the timeline shows; server and browser run in UTC (one test runs the
 * browser in New York), so positions and messages don't depend on the machine. The element's bundle must be built
 * first: `just e2e` does both.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

/** The sample data's "today": its bookings lie in that week and the next. */
const TODAY = '2026-12-16';
const HOST_DIR = fileURLToPath(new URL('../../examples/fastapi/', import.meta.url));

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() =>
        typeof address === 'object' && address ? resolve(address.port) : reject(new Error('no port')),
      );
    });
  });
}

// Playwright loads this file again in each worker process; the environment carries the port and database over.
process.env.OS_E2E_PORT ??= String(await freePort());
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

export default defineConfig({
  testDir: 'tests',
  // One server and one database, and the tests change bookings: one at a time, in file order.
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
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1400, height: 800 } } }],
  webServer: {
    command: `uv run demo-seed --fresh --db "${db}" --today ${TODAY} && uv run demo-host --db "${db}" --port ${port}`,
    cwd: HOST_DIR,
    env: { TZ: 'UTC' },
    url: `http://127.0.0.1:${port}/`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
