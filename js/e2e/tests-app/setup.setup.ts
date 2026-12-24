/**
 * The installation as the other projects find it: Alice sets it up through the setup
 * screen (the owner and an instance admin, of the organization "Acme"), goes through the start page (M10 spec §8.1:
 * the company, the products, people), adding no product there, and gets the three sample workspaces through the API,
 * as the setup's samples step made them before M10; Bob joins Acme through an invitation, signing up in a request
 * context of his own.
 */

import { asPerson, invite, PEOPLE, SETUP_CODE, writeSeed } from './api';
import { choose } from './controls';
import { expect, test } from './fixtures';
import { PACK_IDS, PACKS, TEMPLATE_NAMES } from './templates';

/** Where the sample workspaces are: the browser's place (en-US, UTC) as the samples step filled it in. */
const PLACE: Record<string, string> = { time_zone: 'UTC', country: 'US' };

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

  // The start page: the company, then the products (the e2e plugin's, left for later), then people.
  await expect(page).toHaveURL(/\/o\/[^/]+\/start$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Set up your organization');
  await expect(page.getByRole('heading', { level: 2 })).toHaveText('Your company');
  await choose(page.getByLabel('Country (public holidays)'), { value: 'US' });
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByRole('heading', { level: 2 })).toHaveText('Products');
  // The test plugin's desk and board, Leave, Equipment & rooms, and Resource planning.
  await expect(page.getByRole('button', { name: 'Add', exact: true })).toHaveCount(5);
  await page.reload(); // resumes at the products: the company has its time zone
  await expect(page.getByRole('heading', { level: 2 })).toHaveText('Products');
  await page.getByRole('button', { name: 'Later', exact: true }).click();
  await expect(page.getByRole('heading', { level: 2 })).toHaveText('People');
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(page).toHaveURL(/\/o\/[^/]+$/);
  // Without products, the organization's page is its workspaces.
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Workspaces');
  const organization = decodeURIComponent(new URL(page.url()).pathname.split('/')[2] ?? '');

  const alice = await asPerson(page);
  const settings = await alice.app<{ country: string | null; time_zone: string | null }>(
    'GET',
    '/organization',
    undefined,
    organization,
  );
  expect([settings.country, settings.time_zone]).toEqual(['US', 'UTC']);

  // The sample workspaces: the three installed templates in English, with sample bookings.
  const templates = await alice.library<{ id: string; parameters: { key: string }[] }[]>(
    'GET',
    '/templates?locale=en',
    undefined,
    organization,
  );
  // In the order the templates are listed, as the samples step made them: the specs find the fields in that order.
  const packs = new Set(PACKS.map((pack) => PACK_IDS[pack]));
  const listed = templates.filter((item) => packs.has(item.id));
  expect(listed).toHaveLength(PACKS.length);
  for (const template of listed) {
    const parameters = Object.fromEntries(
      template.parameters.filter(({ key }) => key in PLACE).map(({ key }) => [key, PLACE[key]]),
    );
    await alice.library(
      'POST',
      '/templates/apply',
      { template: template.id, locale: 'en', samples: true, parameters },
      organization,
    );
  }
  await page.reload();
  for (const name of TEMPLATE_NAMES.en) {
    await expect(page.locator('.cards').getByRole('link', { name, exact: true })).toBeVisible();
  }

  const bob = await invite(alice, organization, PEOPLE.bob);
  writeSeed({ organization, alice: alice.userId, bob });
});
