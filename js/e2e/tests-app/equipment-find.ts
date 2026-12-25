/** Find & book's form as the tests use it: on a narrow window its days, site and switch are in a sheet. */
import { expect, type Page } from '@playwright/test';
import type { textsOf } from './texts';

type T = ReturnType<typeof textsOf>;

/** Whether the form has the sheet, once the page is there. */
export async function hasSheet(page: Page, t: T): Promise<boolean> {
  await expect(page.getByLabel(t('app.equipment.find.name'), { exact: true })).toBeVisible();
  // Also while a dialog is open over it.
  const filters = { name: t('app.equipment.find.filters'), exact: true, includeHidden: true };
  return page.getByRole('button', filters).isVisible();
}

/** Does `act` where the days and the switch are: on the page itself, or in the sheet, which closes again. */
export async function inFilters(page: Page, t: T, act: () => Promise<void>): Promise<void> {
  const sheet = await hasSheet(page, t);
  if (sheet) {
    await page.getByRole('button', { name: t('app.equipment.find.filters'), exact: true }).click();
    await expect(page.getByRole('dialog', { name: t('app.equipment.find.search'), exact: true })).toBeVisible();
  }
  await act();
  if (sheet) {
    await page.getByRole('button', { name: t('app.equipment.find.show'), exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }
}
