/**
 * The installation as the other projects find it (part F plan, decision 19): Alice sets it up through the setup
 * screen (the owner and an instance admin, of the organization "Acme"); Bob joins Acme through an invitation, signing
 * up in a request context of his own.
 */
import { asPerson, invite, PEOPLE, SETUP_CODE, writeSeed } from './api';
import { expect, test } from './fixtures';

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
  await expect(page).toHaveURL(/\/o\/[^/]+$/);
  const organization = decodeURIComponent(new URL(page.url()).pathname.split('/')[2] ?? '');

  const alice = await asPerson(page);
  const bob = await invite(alice, organization, PEOPLE.bob);
  writeSeed({ organization, alice: alice.userId, bob });
});
