/**
 * End-to-end tests of the Django and Flask examples' pages (M6 spec §5 and §6; part C plan, decision 9): the page's own
 * script, in a real browser, against each example served as its README says (`uv run serve`, with debug on, over
 * plain http).
 *
 * The config starts both examples on free ports, each on a fresh SQLite file in a temp folder, with its tables made and
 * its sample (`seed`) loaded with one known password. The elements' standalone bundle must be built first:
 * `just e2e-examples` does both. `just e2e` leaves these projects out.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';
import { freePort } from './free-port';

const DJANGO_DIR = fileURLToPath(new URL('../../examples/django/', import.meta.url));
const FLASK_DIR = fileURLToPath(new URL('../../examples/flask/', import.meta.url));

// Playwright loads this file again in each worker process; the environment carries the ports and the folder over.
process.env.OS_EX_DJANGO_PORT ??= String(await freePort());
process.env.OS_EX_FLASK_PORT ??= String(await freePort());
process.env.OS_EX_PASSWORD ??= 'e2e-example-password'; // the one `seed` gives both users, which the tests sign in with
if (!process.env.OS_EX_DIR) {
  const folder = mkdtempSync(join(tmpdir(), 'os-examples-'));
  process.env.OS_EX_DIR = folder;
  process.on('exit', () => {
    try {
      rmSync(folder, { recursive: true, force: true });
    } catch {
      // still in use (Windows): the system cleans its temp folder
    }
  });
}
const folder = process.env.OS_EX_DIR;
const PASSWORD = process.env.OS_EX_PASSWORD;
const django = `http://127.0.0.1:${process.env.OS_EX_DJANGO_PORT}`;
const flask = `http://127.0.0.1:${process.env.OS_EX_FLASK_PORT}`;
const djangoDb = join(folder, 'django.sqlite3');
const flaskDb = join(folder, 'flask.sqlite3');
const browser = { ...devices['Desktop Chrome'], viewport: { width: 1400, height: 800 } };

export default defineConfig({
  testDir: 'tests-examples',
  // The tests sign in and change bookings: one at a time.
  workers: 1,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI
    ? [['list'], ['html', { open: 'never', outputFolder: 'playwright-report-examples' }]]
    : 'list',
  use: { locale: 'en-US', timezoneId: 'UTC', trace: 'retain-on-failure' },
  projects: [
    { name: 'django', use: { ...browser, baseURL: django } },
    { name: 'flask', use: { ...browser, baseURL: flask } },
  ],
  webServer: [
    {
      command: [
        'uv run manage.py migrate --verbosity 0',
        `uv run open-scheduler db upgrade --url "sqlite:///${djangoDb}"`,
        `uv run manage.py seed --password ${PASSWORD}`,
        `uv run serve --port ${process.env.OS_EX_DJANGO_PORT}`,
      ].join(' && '),
      cwd: DJANGO_DIR,
      env: { DJANGO_DEBUG: '1', DJANGO_SECRET_KEY: 'e2e-django-secret-key', EXAMPLE_DB: djangoDb },
      url: `${django}/accounts/login/`,
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: [
        'uv run flask --app scheduler_app init-db',
        `uv run flask --app scheduler_app seed --password ${PASSWORD}`,
        `uv run serve --port ${process.env.OS_EX_FLASK_PORT}`,
      ].join(' && '),
      cwd: FLASK_DIR,
      env: { FLASK_DEBUG: '1', FLASK_SECRET_KEY: 'e2e-flask-secret-key', EXAMPLE_DB: flaskDb },
      url: `${flask}/login`,
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
