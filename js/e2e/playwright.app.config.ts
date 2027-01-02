/**
 * End-to-end tests of the Open Scheduler app: the built web app served by
 * `open-scheduler app serve` on a fresh data folder (SQLite), with the support servers (an identity provider and an SMTP
 * server, python/open-scheduler-app/tests/e2e_servers.py). `just e2e-app` builds the web app first.
 *
 * The app is on 127.0.0.1 and the identity provider on localhost: another site, so the cookies' SameSite rules take
 * part in every sign-in through it. The `setup` project sets the installation up through its screen and seeds the
 * people (Alice, the owner; Bob); `chromium` runs every spec, `german` the main flow, the fields and rules across
 * resources (M8 part A), approval in stages (part B), quotas over time (part C), handover (part D) and the template
 * packs (part G, on their German workspaces), `phone` the main flow and the vacation pack, `mobile-safari` the main
 * flow and the phone-sized screens in WebKit, as an iPhone; all three also run People, Leave management and Equipment &
 * rooms (M10). Equipment's admin pages (equipment-admin.spec.ts), the rooms' timeline (equipment-rooms.spec.ts), the
 * timeline of every item (equipment-all-bookings.spec.ts), Resource planning (planning.spec.ts) and the products' other
 * runs (M10 spec §12: the first run with each product, HR's part of Leave, a leave type's own allowance, an overdue
 * loan, a booking link for people without an account, Describe it on Find & book) set their own screen and language:
 * `chromium` runs them in English on a desktop and in German on a phone, `mobile-safari` the phone; so do
 * equipment-snipe-it.spec.ts, moving over from Snipe-IT, and group-quotas.spec.ts, a limit per group, in `chromium`
 * alone; phone-header.spec.ts and phone-bar.spec.ts are a German phone in both. `firefox` runs ten files (M11):
 * policy.spec.ts, as the theme's styles are inserted by script and each browser reads the security policy its own way,
 * and nine that `mobile-safari` runs too: controls.spec.ts, the app's lists, days and times, mode.spec.ts, the switch
 * between light and dark, admin-pages.spec.ts, language.spec.ts and later-parts.spec.ts, the pages, the texts and the
 * details that load when they are needed, details.spec.ts and dialogs.spec.ts, what opens over a list, and Back,
 * plan-room.spec.ts, the height a plan has, and every-page.spec.ts, every page's contrast, names, order and width in
 * Chromium, the long forms in the other two. Gantt plans' ways through a plan (gantt-plan.spec.ts,
 * gantt-flows.spec.ts, gantt-together.spec.ts) run in `chromium`, `firefox` and `webkit`, a desktop Safari for them
 * alone, and so do plan-paste.spec.ts and plan-row-menu.spec.ts, as each browser has a clipboard of its own and lets a
 * page copy in its own way; those two run on the two phones too;
 * gantt-phone.spec.ts on the two phones; plan-templates.spec.ts in `chromium`, and how its pages fit on `phone`;
 * plan-settings.spec.ts, plan-views.spec.ts, plan-periods.spec.ts and plan-own-words.spec.ts, the one way through all of
 * them, set their own screen and language, in `chromium` alone.
 * The support servers' AI stub stands for an OpenAI-compatible provider (M9 part A).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';
import { freePort } from './free-port';

const APP_DIR = fileURLToPath(new URL('../../python/open-scheduler-app/', import.meta.url));

// Playwright loads this file again in each worker process; the environment carries the ports and folder over.
process.env.OS_APP_E2E_PORT ??= String(await freePort());
process.env.OS_APP_E2E_IDP_PORT ??= String(await freePort());
process.env.OS_APP_E2E_SMTP_PORT ??= String(await freePort());
if (!process.env.OS_APP_E2E_DATA) {
  const folder = mkdtempSync(join(tmpdir(), 'os-app-e2e-'));
  process.env.OS_APP_E2E_DATA = folder;
  process.on('exit', () => {
    try {
      rmSync(folder, { recursive: true, force: true });
    } catch {
      // a file the server still holds: the system's temporary folder is cleaned anyway
    }
  });
}
const port = process.env.OS_APP_E2E_PORT;
const idpPort = process.env.OS_APP_E2E_IDP_PORT;
const smtpPort = process.env.OS_APP_E2E_SMTP_PORT;
/** Where the tests reach the app, and the support servers' control (tests-app/api.ts). */
export const APP = `http://127.0.0.1:${port}`;
const ISSUER = `http://localhost:${idpPort}/idp`;
process.env.OS_APP_E2E_CONTROL = `http://127.0.0.1:${idpPort}/control`;

const desktop = { ...devices['Desktop Chrome'], viewport: { width: 1400, height: 800 } };
const MAIN_FLOW = /booking-approval\.spec\.ts/;
/** Gantt plans' ways through a plan on a desktop (M12 spec §12): these files set their own screen and language. */
const GANTT_FLOWS = /\/(gantt-(plan|flows|together)|plan-(paste|row-menu))\.spec\.ts$/;

export default defineConfig({
  testDir: 'tests-app',
  // One installation, people shared between the specs: one test at a time.
  workers: 1,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never', outputFolder: 'playwright-report-app' }]] : 'list',
  use: {
    baseURL: APP,
    timezoneId: 'UTC',
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'setup', testMatch: /\.setup\.ts$/, retries: 0, use: { ...desktop, locale: 'en-US' } },
    { name: 'chromium', dependencies: ['setup'], use: { ...desktop, locale: 'en-US' } },
    {
      name: 'german',
      dependencies: ['setup'],
      testMatch: [
        MAIN_FLOW,
        /admin-fields-rules\.spec\.ts/,
        /approval-stages\.spec\.ts/,
        /quotas-over-time\.spec\.ts/,
        /handover\.spec\.ts/,
        /pictures\.spec\.ts/,
        /staffing\.spec\.ts/,
        /templates-.*\.spec\.ts/,
        /\/people\.spec\.ts$/,
        /\/leave\.spec\.ts$/,
        /\/equipment\.spec\.ts$/,
        /\/plan-room\.spec\.ts$/,
      ],
      use: { ...desktop, locale: 'de-DE' },
    },
    {
      name: 'phone',
      dependencies: ['setup'],
      testMatch: [
        MAIN_FLOW,
        /templates-vacation\.spec\.ts/,
        /shell\.spec\.ts/,
        /\/(people|leave|equipment|details|plan-room|plan-templates|plan-paste|plan-row-menu|gantt-phone)\.spec\.ts$/,
      ],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 740 },
        hasTouch: true,
        isMobile: true,
        locale: 'en-US',
      },
    },
    {
      name: 'mobile-safari',
      dependencies: ['setup'],
      testMatch: [
        MAIN_FLOW,
        /admin-phone\.spec\.ts/,
        /\/(admin-pages|details|dialogs|every-page|language|later-parts)\.spec\.ts$/,
        /feeds-panel\.spec\.ts/,
        /\/plan-room\.spec\.ts$/,
        /shell\.spec\.ts/,
        /\/controls\.spec\.ts$/,
        /\/(people|leave|equipment|equipment-admin|equipment-rooms|equipment-all-bookings|planning)\.spec\.ts$/,
        /\/(first-run|leave-hr|leave-own-allowance|equipment-overdue|equipment-visitors|equipment-describe)\.spec\.ts$/,
        /\/(phone-header|phone-bar|list-cards|mode|plan-paste|plan-row-menu|gantt-phone)\.spec\.ts$/,
      ],
      // Less motion: Playwright's WebKit takes a sheet still sliding in for one that stands still, and taps beside its
      // entry. The other projects keep the motion.
      use: { ...devices['iPhone 15'], locale: 'en-US', contextOptions: { reducedMotion: 'reduce' } },
    },
    {
      name: 'firefox',
      dependencies: ['setup'],
      testMatch: [
        /\/(policy|controls|details|dialogs|mode|every-page|plan-room)\.spec\.ts$/,
        // Scripts that come when they are needed: what a browser says of a missing one is its own.
        /\/(admin-pages|language|later-parts)\.spec\.ts$/,
        GANTT_FLOWS,
      ],
      use: { ...devices['Desktop Firefox'], viewport: { width: 1400, height: 800 }, locale: 'en-US' },
    },
    {
      name: 'webkit',
      dependencies: ['setup'],
      testMatch: [GANTT_FLOWS],
      use: { ...devices['Desktop Safari'], viewport: { width: 1400, height: 800 }, locale: 'en-US' },
    },
  ],
  webServer: [
    {
      command: `uv run python -m tests.e2e_servers --http-port ${idpPort} --smtp-port ${smtpPort}`,
      cwd: APP_DIR,
      url: `${process.env.OS_APP_E2E_CONTROL}/ready`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: 'uv run open-scheduler app serve',
      cwd: APP_DIR,
      env: {
        TZ: 'UTC',
        NO_PROXY: 'localhost,127.0.0.1',
        no_proxy: 'localhost,127.0.0.1',
        OPEN_SCHEDULER_DATA_DIR: process.env.OS_APP_E2E_DATA,
        // The e2e products (M10): a test plugin from the app's tests, on the path from its folder.
        OPEN_SCHEDULER_PLUGINS: 'tests.e2e_products:plugin',
        PYTHONPATH: '.',
        OPEN_SCHEDULER_LOG_LEVEL: 'warning',
        OPEN_SCHEDULER_HOST: '127.0.0.1',
        OPEN_SCHEDULER_PORT: port,
        OPEN_SCHEDULER_PUBLIC_URL: APP,
        OPEN_SCHEDULER_SETUP_CODE: 'E2E0-E2E0-E2E0-E2E0',
        OPEN_SCHEDULER_SMTP_HOST: '127.0.0.1',
        OPEN_SCHEDULER_SMTP_PORT: smtpPort,
        OPEN_SCHEDULER_SMTP_SECURITY: 'none',
        OPEN_SCHEDULER_SMTP_FROM: 'Open Scheduler <scheduler@x.example>',
        OPEN_SCHEDULER_THROTTLE_EMAILS: '100/1h',
        OPEN_SCHEDULER_THROTTLE_ACCOUNT_ADDRESS: '1000/15m',
        OPEN_SCHEDULER_THROTTLE_ACCOUNT: '1000/1h',
        OPEN_SCHEDULER_THROTTLE_ADDRESS: '1000/15m',
        OPEN_SCHEDULER_THROTTLE_SIGN_UPS: '1000/1h',
        // The AI stub (M9 part A) is on the loopback, under the support servers' `/llm/v1`.
        OPEN_SCHEDULER_AI_PRIVATE_NETWORKS: 'true',
        OPEN_SCHEDULER_OIDC_PROVIDERS: JSON.stringify([
          {
            slug: 'test-id',
            name: 'Test ID',
            issuer: ISSUER,
            client_id: 'open-scheduler',
            client_secret: 'client secret: 1%2',
            allow_sign_up: true,
          },
        ]),
      },
      url: `${APP}/api/app/v1/status`,
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
