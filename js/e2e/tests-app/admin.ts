/** Reaching the admin areas as a person does: the user menu's links, then a section's link (part G). */
import type { Locator, Page } from '@playwright/test';
import type { Person } from './api';
import { expect } from './fixtures';
import { navigation } from './session';
import type { textsOf } from './texts';

type Texts = ReturnType<typeof textsOf>;

/** Opens the user menu's `link` (`app.shell.administration` or `app.shell.instanceAdministration`). */
export async function openFromMenu(page: Page, who: Person, link: string, t: Texts): Promise<void> {
  const nav = await navigation(page, t);
  await nav.getByRole('button', { name: who.name, exact: true }).click();
  await nav.getByRole('link', { name: t(link), exact: true }).click();
}

/** Opens the admin area's section `label` (a text's key) from its side navigation (`area`: its name's key). */
export async function openSection(page: Page, area: string, label: string, t: Texts): Promise<void> {
  await page
    .getByRole('navigation', { name: t(area), exact: true })
    .getByRole('link', { name: t(label), exact: true })
    .click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(t(label));
}

/** Opens a row's folded actions, when they're folded. */
export async function openRowActions(row: Locator): Promise<void> {
  const fold = row.getByRole('button', { name: /^(Actions for|Aktionen für)/ });
  if ((await fold.count()) > 0 && (await fold.getAttribute('aria-expanded')) !== 'true') await fold.click();
}
