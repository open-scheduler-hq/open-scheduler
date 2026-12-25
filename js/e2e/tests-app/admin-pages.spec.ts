/**
 * The administration's pages come when they are opened (js/app-web/src/admin/pages.ts). While a page's script comes the
 * frame and the menu stand; without a connection, and in a tab left open while the server was updated, the page says
 * that it couldn't be loaded, and "Try again" brings it once that is possible. Browsers differ in what they keep of a
 * script that failed, so each of them runs this.
 */
import type { Page } from '@playwright/test';
import { openFromMenu } from './admin';
import { PEOPLE } from './api';
import { expect, test } from './fixtures';
import { signIn } from './session';
import { textsOf } from './texts';

const t = textsOf('en');
/** The scripts of the organization's and of the instance's pages, as the build names them. */
const ORGANIZATION = /\/assets\/organization-[^/]*\.js$/;
const INSTANCE = /\/assets\/instance-[^/]*\.js$/;

const menu = (page: Page, area: string) => page.getByRole('navigation', { name: t(area), exact: true });
const heading = (page: Page, text: string) => page.getByRole('heading', { level: 1, name: t(text), exact: true });

/** The page says that it couldn't be loaded, inside the frame, with the focus on its heading, and says it once. */
async function saysSo(page: Page, area: string): Promise<void> {
  await expect(heading(page, 'app.notLoaded.title')).toBeFocused();
  await expect(page.getByRole('main').getByRole('alert')).toHaveText(t('app.notLoaded.text'));
  await expect(page.getByRole('banner')).toBeVisible();
  await expect(menu(page, area).getByRole('link').first()).toBeVisible();
  await expect(page.getByText(t('app.newVersion.text'))).toHaveCount(0);
}

test('the frame and the menu stand while a page’s script comes, and its heading takes the focus', async ({ page }) => {
  let arrive = () => {};
  const held = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  await page.route(ORGANIZATION, async (route) => {
    await held;
    await route.continue();
  });
  await signIn(page, PEOPLE.alice, t);
  await openFromMenu(page, PEOPLE.alice, 'app.shell.administration', t);
  await expect(menu(page, 'app.admin.title').getByRole('link')).toHaveCount(14);
  await expect(page.getByRole('main')).toHaveCount(1);
  await expect(page.getByRole('main')).toContainText(t('app.loading'));
  await expect(page.getByRole('banner')).toBeVisible();
  arrive();
  await expect(heading(page, 'app.admin.organization')).toBeFocused();
});

test('without a connection the page says so, and "Try again" opens it once there is one', async ({ page, context }) => {
  await signIn(page, PEOPLE.alice, t);
  await expect(heading(page, 'app.workspaces.title')).toBeVisible();
  const entry = page.getByRole('banner').getByRole('button', { name: PEOPLE.alice.name, exact: true });
  await entry.click();
  await context.setOffline(true);
  await page.getByRole('menuitem', { name: t('app.shell.instanceAdministration'), exact: true }).click();
  await saysSo(page, 'app.instance.title');
  await page.getByRole('button', { name: t('app.retry'), exact: true }).click();
  await saysSo(page, 'app.instance.title'); // still none: said again, never an empty page

  await context.setOffline(false);
  await page.getByRole('button', { name: t('app.retry'), exact: true }).click();
  await expect(heading(page, 'app.instance.settings')).toBeFocused();
  await expect(page).toHaveURL(/\/admin\/settings$/);
});

test('in a tab older than the server, "Try again" loads the new version', async ({ page }) => {
  // What the server answers for a file only the version before had (web/static.py).
  let updated = true;
  await page.route(INSTANCE, (route) =>
    updated ? route.fulfill({ status: 404, contentType: 'text/plain', body: 'Not Found' }) : route.continue(),
  );
  await signIn(page, PEOPLE.alice, t);
  await openFromMenu(page, PEOPLE.alice, 'app.shell.instanceAdministration', t);
  await saysSo(page, 'app.instance.title');

  let loads = 0;
  page.on('load', () => {
    loads += 1;
  });
  // The files stay missing: the app is loaded anew once, by the button alone, and then says it again.
  await page.getByRole('button', { name: t('app.retry'), exact: true }).click();
  await expect.poll(() => loads).toBe(1);
  await saysSo(page, 'app.instance.title');
  expect(loads).toBe(1);

  updated = false;
  await page.getByRole('button', { name: t('app.retry'), exact: true }).click();
  await expect(heading(page, 'app.instance.settings')).toBeFocused();
});
