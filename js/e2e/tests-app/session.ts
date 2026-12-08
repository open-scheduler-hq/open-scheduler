/** Signing in through the app's own pages. */
import { expect, type Page } from '@playwright/test';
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

/** The header's navigation: on a narrow screen behind "Menu", opened first. */
export async function navigation(page: Page, t: ReturnType<typeof textsOf>) {
  const menu = page.getByRole('button', { name: t('app.shell.menu'), exact: true });
  if ((await menu.count()) > 0 && (await menu.getAttribute('aria-expanded')) !== 'true') await menu.click();
  return page.getByRole('navigation', { name: t('app.shell.navigation') });
}
