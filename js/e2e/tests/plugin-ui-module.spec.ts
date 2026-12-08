/**
 * Plugins' UI modules and settings panels (M7 spec §3.1–3.2, done-when 3). The demo plugin names its browser half
 * (examples/fastapi/src/demo_host/ui.js) in `ui_module()`; the API serves it under `/scheduler/v1/plugins/demo/`, and
 * each page loads it with core's `loadPluginUi` after sign-in. The settings page mounts the panels of one scope.
 */
import { expect, type Page, type Request, test } from '@playwright/test';
import { bar, booking, open, PROJECTS_ROWS, showWorkspace, THIS_WEEK } from './helpers';

const MODULE = /\/scheduler\/v1\/plugins\/demo\/ui\.js\?v=[0-9a-f]{16}$/;

function moduleRequests(page: Page): Request[] {
  const seen: Request[] = [];
  page.on('request', (request) => {
    if (MODULE.test(request.url())) seen.push(request);
  });
  return seen;
}

test('the timeline loads the demo plugin’s module from the API, and shows what only it adds', async ({ page }) => {
  const requests = moduleRequests(page);
  await open(page, THIS_WEEK);
  expect(requests).toHaveLength(1);
  await showWorkspace(page, 'Projects', PROJECTS_ROWS);
  const target = await bar(page, await booking(page, 'Projects', 'Website redesign'), 'Chris');
  await expect(target.locator('.os-bar-extra')).toHaveText('WEB-42');
});

test('signing out and in as someone else loads the module no second time', async ({ page }) => {
  const requests = moduleRequests(page);
  await open(page, THIS_WEEK);
  await page.locator('#sign-out').click();
  await page.getByRole('button', { name: 'Bob' }).click();
  await expect(page.locator('#who')).toHaveText('Signed in as Bob');
  expect(requests).toHaveLength(1);
});

test('a module that fails to load leaves the page working, with a warning', async ({ page }) => {
  const warnings: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'warning') warnings.push(message.text());
  });
  await page.route(MODULE, (route) =>
    route.fulfill({ status: 200, contentType: 'text/javascript', body: 'export default {' }),
  );
  await open(page, THIS_WEEK);
  await showWorkspace(page, 'Projects', PROJECTS_ROWS);
  const target = await bar(page, await booking(page, 'Projects', 'Website redesign'), 'Chris');
  await expect(target).toBeVisible();
  await expect(target.locator('.os-bar-extra')).toHaveCount(0);
  expect(warnings.some((text) => text.includes("The UI module of the plugin demo couldn't be loaded"))).toBe(true);
});

test('the settings page mounts the organization’s panels, and a change of scope unmounts them', async ({ page }) => {
  await page.goto('/demo/settings?locale=en');
  await page.getByRole('button', { name: 'Alice', exact: true }).click();
  const panel = page.locator('[data-panel="demo-ui.tickets"]');
  await expect(panel.getByRole('heading')).toHaveText('Tickets');
  await expect(panel).toContainText('A ticket field takes tickets such as ABC-123');
  const body = await panel.locator('div').elementHandle();
  // The user's own settings have the built-in `ics` plugin's calendar feeds (M7 part F), and not the tickets.
  await page.locator('#scope').selectOption('user');
  await expect(panel).toHaveCount(0);
  await expect(page.locator('[data-panel="ics.feeds"]').getByRole('heading')).toHaveText('Calendar feeds');
  expect(await body?.evaluate((element) => element.childElementCount)).toBe(0);
  await page.locator('#scope').selectOption('tenant');
  await page.locator('#locale').selectOption('de');
  await expect(panel.getByRole('heading')).toHaveText('Tickets');
  await expect(panel).toContainText('Ein Ticketfeld nimmt Tickets wie ABC-123');
});

test('without UI plugins the settings page has no panels', async ({ page }) => {
  await page.goto('/demo/settings?locale=en&ui-plugins=off');
  await page.getByRole('button', { name: 'Alice', exact: true }).click();
  await expect(page.locator('#message')).toHaveText('No plugin adds settings here.');
  await expect(page.locator('.panel')).toHaveCount(0);
});
