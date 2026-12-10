/**
 * The installation as the other projects find it (part F plan, decision 19): Alice sets it up through the setup
 * screen (the owner and an instance admin, of the organization "Acme") and starts with the three sample workspaces
 * (M8 part G decision 19); Bob joins Acme through an invitation, signing up in a request context of his own.
 */
import { asPerson, invite, PEOPLE, SETUP_CODE, writeSeed } from './api';
import { expect, test } from './fixtures';
import { TEMPLATE_NAMES } from './templates';

test('Alice sets the installation up through its screen, and Bob joins her organization', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/setup$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Set up Open Scheduler');
  await page.getByLabel('Setup code').fill(SETUP_CODE);
  await page.getByLabel('Your name').fill(PEOPLE.alice.name);
  await page.getByLabel('Email').fill(PEOPLE.alice.email);
  await page.getByLabel('Password', { exact: true }).fill(PEOPLE.alice.password);
  await page.getByLabel('Name of your organization').fill('Acme');
  await page.getByRole('button', { name: 'Set up' }).click();

  // The sample workspaces: the three installed templates, ticked, with sample bookings.
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Start with the sample workspaces');
  for (const name of TEMPLATE_NAMES.en) await expect(page.getByLabel(name, { exact: true })).toBeChecked();
  await expect(page.getByLabel('Include sample bookings', { exact: true })).toBeChecked();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  for (const name of TEMPLATE_NAMES.en) {
    await expect(page.getByText(`${name}: done`, { exact: true })).toBeVisible({ timeout: 30_000 });
  }
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page).toHaveURL(/\/o\/[^/]+$/);
  for (const name of TEMPLATE_NAMES.en) {
    await expect(page.locator('.cards').getByRole('link', { name, exact: true })).toBeVisible();
  }
  const organization = decodeURIComponent(new URL(page.url()).pathname.split('/')[2] ?? '');

  const alice = await asPerson(page);
  const bob = await invite(alice, organization, PEOPLE.bob);
  writeSeed({ organization, alice: alice.userId, bob });
});
