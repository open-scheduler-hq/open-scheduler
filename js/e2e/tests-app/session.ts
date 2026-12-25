/** Signing in through the app's own pages. */
import { expect, type Locator, type Page } from '@playwright/test';
import type { Person } from './api';
import type { textsOf } from './texts';

/** Signs `who` in on the sign-in page (`path`: `/sign-in` with its query), in the page's language. */
export async function signIn(page: Page, who: Person, t: ReturnType<typeof textsOf>, path = '/sign-in'): Promise<void> {
  await page.goto(path);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(t('app.signIn.title'));
  await page.getByLabel(t('app.signIn.email')).fill(who.email);
  await page.getByLabel(t('app.signIn.password'), { exact: true }).fill(who.password);
  await page.getByRole('button', { name: t('app.signIn.submit'), exact: true }).click();
  await expect(page).not.toHaveURL(/\/sign-in/);
}

/** The person's menu in the header, opened: its entries are `menuitem`s, the choices of light and dark among them. */
export async function personMenu(page: Page, name: string): Promise<Locator> {
  const button = page.getByRole('banner').getByRole('button', { name, exact: true });
  const menu = page.getByRole('menu', { name, exact: true });
  // It closes as the page changes, after a sign-in too: opened again then, as a person would.
  await expect(async () => {
    if (!(await menu.isVisible())) await button.click({ timeout: 1_000 });
    await expect(menu).toBeVisible({ timeout: 500 });
  }).toPass({ timeout: 15_000 });
  return menu;
}
