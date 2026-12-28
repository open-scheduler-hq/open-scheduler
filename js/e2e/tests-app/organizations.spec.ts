/**
 * Organizations in the browser: two tabs on two organizations each act in their
 * own; a member removed while her page is open lands on the welcome page at her next step; and a sign-in's `next`
 * that points at another site lands on the app's start page instead.
 */

import { invite, PEOPLE, readSeed, seedWorkspace, signedIn } from './api';
import { bookToday, ORGANIZATION_HEADER } from './booking';
import { expect, problems, test, watch } from './fixtures';
import { personMenu, signIn } from './session';
import { textsOf } from './texts';

const t = textsOf('en');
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
  const first = await bookToday(page, 'Alice');
  const other = await bookToday(second, 'Alice');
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
  for (const [tab, organization, id] of [
    [page, 'Acme', acme],
    [second, 'Beta', beta],
  ] as const) {
    const name = t('app.shell.switchOrganization', { organization });
    await tab.bringToFront();
    await tab.getByRole('banner').getByRole('button', { name, exact: true }).click();
    const here = tab.getByRole('menu', { name }).locator('[aria-current="true"]');
    await expect(here).toHaveAttribute('href', `/o/${id}`);
    await tab.keyboard.press('Escape');
    await expect(tab.getByRole('menu')).toHaveCount(0);
  }

  // The first tab's account page, reached inside it, is still in the first tab's organization, as is what it reads: the
  // server's current one is the second tab's now.
  const sent: { path: string; organization: string | undefined }[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/api/v1/')) sent.push({ path, organization: request.headers()[ORGANIZATION_HEADER] });
  });
  const menu = await personMenu(page, 'Alice');
  await menu.getByRole('menuitem', { name: t('app.shell.account') }).click();
  await expect(page).toHaveURL(/\/settings\/profile$/);
  const links = page.getByRole('navigation', { name: t('app.nav.label') }).getByRole('link');
  await expect(links.first()).toBeVisible();
  const led = await links.evaluateAll((all) => all.map((link) => link.getAttribute('href')));
  expect(led.filter((href) => !href?.startsWith(`/o/${acme}/`))).toEqual([]);
  await links.and(page.locator(`[href*="${inAcme.workspace.id}"]`)).click(); // a second try has two of its name
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(inAcme.workspace.name);
  expect(sent.length).toBeGreaterThan(0);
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
  const menu = await personMenu(page, PEOPLE.erin.name); // the user menu (M10 spec §2.4)
  await menu.getByRole('menuitem', { name: t('app.shell.myBookings'), exact: true }).click();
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
