/**
 * End-to-end test of service mode (M6 spec §7 and §9, done-when 10 and 11): the Spring Boot example and the headless
 * engine, each built as its image and started by the example's compose file, in a real browser.
 *
 * The global setup (service-setup.ts) runs `docker compose up --build --wait` with the two on free ports, after a
 * `down -v` that clears what a run that died left; its teardown runs `down -v`. The images build the elements' bundle
 * and the app themselves, so nothing needs building first. `just e2e` leaves this project out: `just e2e-service`.
 */
import { defineConfig, devices } from '@playwright/test';
import { freePort } from './free-port';

// Playwright loads this file again in each worker process; the environment carries the ports over.
process.env.OS_SVC_APP_PORT ??= String(await freePort());
process.env.OS_SVC_ENGINE_PORT ??= String(await freePort());

export default defineConfig({
  testDir: 'tests-service',
  globalSetup: './service-setup.ts',
  // One engine and one database, and the tests book rooms: one at a time.
  workers: 1,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  timeout: 90_000,
  reporter: process.env.CI
    ? [['list'], ['html', { open: 'never', outputFolder: 'playwright-report-service' }]]
    : 'list',
  use: {
    ...devices['Desktop Chrome'],
    viewport: { width: 1400, height: 900 },
    // localhost, not 127.0.0.1: the engine's CORS origin and the tokens' issuer are the app's URL, compared exactly.
    baseURL: `http://localhost:${process.env.OS_SVC_APP_PORT}`,
    locale: 'en-US',
    timezoneId: 'UTC',
    trace: 'retain-on-failure',
  },
});
