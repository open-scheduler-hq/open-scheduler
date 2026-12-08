/**
 * Organizations in the browser (part F plan, Review Focus 1, 2 and 4): two tabs on two organizations each act in their
 * own; a member removed while her page is open lands on the welcome page at her next step; and a sign-in's `next`
 * that points at another site lands on the app's start page instead.
 */
import type { Page } from '@playwright/test';
import { invite, PEOPLE, readSeed, seedWorkspace, signedIn } from './api';
import { expect, problems, test, watch } from './fixtures';
import { navigation, signIn } from './session';
import { textsOf } from './texts';

const t = textsOf('en');
const ORGANIZATION_HEADER = 'x-open-scheduler-organization';

interface Booking {
  id: string;
  status: string;
  workspace_id: string;
}

/** Books today for Alice through "New booking" on `page`'s workspace page; answers the booking and the request's organization. */
async function bookToday(page: Page): Promise<{ booking: Booking; organization: string | undefined }> {
  await page.getByRole('button', { name: t('app.workspace.newBooking'), exact: true }).click();
  const form = page.getByRole('dialog').locator('os-booking-form');
  await expect(form.locator('h2')).toHaveText(t('ui.form.new_title'));
  await form
    .locator('.osf-option')
    .filter({ hasText: /^\s*Alice\s*$/ })
    .locator('input')
    .check();
  const written = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/v1/bookings' &&
      !new URL(response.url()).searchParams.has('dry_run'),
  );
  await form.locator('[name="save"]').click();
  const response = await written;
  expect(response.status(), await response.text()).toBe(201);
  return {
    booking: (await response.json()) as Booking,
    organization: (await response.request().allHeaders())[ORGANIZATION_HEADER],
  };
}

test('two tabs on two organizations each book in their own', async ({ page }) => {
  const seed = readSeed();
  const acme = seed.organization;
  const alice = await signedIn(PEOPLE.alice);
  const beta = (await alice.app<{ id: string }>('POST', '/organizations', { name: 'Beta' })).id;
  const inAcme = await seedWorkspace(alice, acme, 'two tabs', seed.bob);
  const inBeta = await seedWorkspace(alice, beta, 'beta', null);

  await signIn(page, PEOPLE.alice, t);
  const second = await page.context().newPage();
  await watch(second);
  await page.goto(`/o/${acme}/w/${inAcme.workspace.id}?view=list`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(inAcme.workspace.name);
  await second.goto(`/o/${beta}/w/${inBeta.workspace.id}?view=list`);
  await expect(second.getByRole('heading', { level: 1 })).toHaveText(inBeta.workspace.name);

  // The first tab acts after the second one opened another organization: each still names its own.
  const first = await bookToday(page);
  const other = await bookToday(second);
  expect(first.organization).toBe(acme);
  expect(first.booking.workspace_id).toBe(inAcme.workspace.id);
  expect(other.organization).toBe(beta);
  expect(other.booking.workspace_id).toBe(inBeta.workspace.id);
  // Each organization holds only its own booking.
  const read = (organization: string, id: string) =>
    alice.request.get(`/api/v1/bookings/${id}`, { headers: { [ORGANIZATION_HEADER]: organization } });
  expect((await read(acme, first.booking.id)).status()).toBe(200);
  expect((await read(beta, first.booking.id)).status()).toBe(404);
  expect((await read(beta, other.booking.id)).status()).toBe(200);
  expect((await read(acme, other.booking.id)).status()).toBe(404);

  // Both header menus still name the organization of their own tab.
  await expect((await navigation(page, t)).getByRole('combobox', { name: t('app.shell.organization') })).toHaveValue(
    acme,
  );
  await expect((await navigation(second, t)).getByRole('combobox', { name: t('app.shell.organization') })).toHaveValue(
    beta,
  );

  // The first tab's account page, reached inside it, still reads the first tab's organization (review I2): the server's
  // current one is the second tab's now.
  const sent: { path: string; organization: string | undefined }[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/api/v1/')) sent.push({ path, organization: request.headers()[ORGANIZATION_HEADER] });
  });
  const menus = await navigation(page, t);
  await menus.getByRole('button', { name: 'Alice', exact: true }).click();
  await menus.getByRole('link', { name: t('app.shell.account') }).click();
  await expect(page).toHaveURL(/\/settings\/profile$/);
  await menus.getByRole('button', { name: t('app.shell.workspaces') }).click();
  await expect(menus.getByRole('link', { name: inAcme.workspace.name, exact: true })).toBeVisible();
  await expect(menus.getByRole('link', { name: inBeta.workspace.name, exact: true })).toHaveCount(0);
  expect(sent.map((request) => request.path)).toContain('/api/v1/workspaces');
  expect(sent.filter((request) => request.organization !== acme)).toEqual([]);
  expect(problems(second)).toEqual([]);
  await second.close();
});

test('a member removed while her page is open lands on the welcome page at her next step', async ({ page }) => {
  const seed = readSeed();
  const acme = seed.organization;
  const alice = await signedIn(PEOPLE.alice);
  const erin = await invite(alice, acme, PEOPLE.erin);

  await signIn(page, PEOPLE.erin, t);
  await expect(page).toHaveURL(new RegExp(`/o/${acme}$`));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(t('app.workspaces.title'));

  await alice.app('DELETE', `/organization/members/${erin}`, undefined, acme);
  await (await navigation(page, t)).getByRole('link', { name: t('app.shell.myBookings'), exact: true }).click();
  await expect(page).toHaveURL(/\/welcome$/);
  await expect(page.getByText(t('app.welcome.none'))).toBeVisible();
});

test('a sign-in whose "next" points at another site lands on the start page', async ({ page, baseURL }) => {
  const elsewhere: string[] = [];
  page.on('request', (request) => {
    if (!request.url().startsWith(`${baseURL}/`)) elsewhere.push(request.url());
  });
  await signIn(page, PEOPLE.alice, t, '/sign-in?next=//evil.example/steal');
  await expect(page).toHaveURL(new RegExp(`^${baseURL?.replace(/[.]/g, '\\.')}/o/[^/]+$`));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(t('app.workspaces.title'));
  expect(elsewhere).toEqual([]);
});
