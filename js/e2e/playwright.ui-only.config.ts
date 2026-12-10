/**
 * End-to-end test of UI-only mode (M6 spec §4.3 and §9, done-when 6): the page of examples/plain-html, served by the
 * example's own server.mjs, shows <os-timeline> against the engine (`open-scheduler serve`) on another origin, with
 * tokens the example's server signs.
 *
 * The config makes a key pair in a temp folder, and starts the engine on a fresh SQLite file and the example, each on a
 * free port; the example applies its lab.json once the engine is ready. Tokens last 8 seconds and the engine allows no
 * leeway, so the page's stream ends with its token and goes on with a new one. The elements' standalone bundle must
 * be built first: `just e2e-ui-only` does both. `just e2e` leaves this project out.
 */
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';
import { freePort } from './free-port';

const PYTHON_DIR = fileURLToPath(new URL('../../python/', import.meta.url));
const EXAMPLE_DIR = fileURLToPath(new URL('../../examples/plain-html/', import.meta.url));
const ISSUER = 'https://example.test/plain-html';
const AUDIENCE = 'open-scheduler';

// Playwright loads this file again in each worker process; the environment carries the ports and the folder over.
process.env.OS_UI_ENGINE_PORT ??= String(await freePort());
process.env.OS_UI_PAGE_PORT ??= String(await freePort());
if (!process.env.OS_UI_DIR) {
  const folder = mkdtempSync(join(tmpdir(), 'os-ui-only-'));
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  writeFileSync(join(folder, 'private.pem'), privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  writeFileSync(join(folder, 'public.pem'), publicKey.export({ type: 'spki', format: 'pem' }));
  process.env.OS_UI_DIR = folder;
  process.on('exit', () => {
    try {
      rmSync(folder, { recursive: true, force: true });
    } catch {
      // still in use (Windows): the system cleans its temp folder
    }
  });
}
const folder = process.env.OS_UI_DIR;
const engine = `http://127.0.0.1:${process.env.OS_UI_ENGINE_PORT}`;
const page = `http://127.0.0.1:${process.env.OS_UI_PAGE_PORT}`;
const publicKey = readFileSync(join(folder, 'public.pem'), 'utf8');

export default defineConfig({
  testDir: 'tests-ui-only',
  // One engine and one database, and the test changes bookings: one at a time.
  workers: 1,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI
    ? [['list'], ['html', { open: 'never', outputFolder: 'playwright-report-ui-only' }]]
    : 'list',
  use: {
    ...devices['Desktop Chrome'],
    viewport: { width: 1400, height: 800 },
    baseURL: page,
    locale: 'en-US',
    timezoneId: 'UTC',
    trace: 'retain-on-failure',
  },
  webServer: [
    {
      command: `uv run open-scheduler serve --host 127.0.0.1 --port ${process.env.OS_UI_ENGINE_PORT}`,
      cwd: PYTHON_DIR,
      env: {
        OPEN_SCHEDULER_DATABASE_URL: `sqlite:///${join(folder, 'engine.db')}`,
        OPEN_SCHEDULER_JWT_ISSUER: ISSUER,
        OPEN_SCHEDULER_JWT_AUDIENCE: AUDIENCE,
        OPEN_SCHEDULER_JWT_PUBLIC_KEYS: publicKey,
        OPEN_SCHEDULER_JWT_LEEWAY: '0s',
        OPEN_SCHEDULER_ROLE_MAP: '{"scheduler-admins": "owner", "*": "member"}',
        OPEN_SCHEDULER_CORS_ORIGINS: page,
        // pictures (M8 part E): kept in the temp folder
        OPEN_SCHEDULER_FILES: 'local',
        OPEN_SCHEDULER_FILES_DIR: join(folder, 'files'),
      },
      url: `${engine}/readyz`,
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: 'node server.mjs',
      cwd: EXAMPLE_DIR,
      env: {
        ENGINE_URL: engine,
        PORT: String(process.env.OS_UI_PAGE_PORT),
        KEY_FILE: join(folder, 'private.pem'),
        ISSUER,
        AUDIENCE,
        TOKEN_SECONDS: '8',
      },
      url: `${page}/`,
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
