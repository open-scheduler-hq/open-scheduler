/**
 * The instance's admin screens in the browser: Alice gives Judy a reset link from the Users
 * page, which Judy uses in her own browser; Alice disables Ken, whose sign-in is then refused, and deletes him from
 * the row's folded menu; she makes an organization for an email owner, whose link shows once; and the Email section
 * shows the environment's server, read-only, whose test email arrives.
 */
import type { Page } from '@playwright/test';
import { openFromMenu, openSection, rowMenuEntry } from './admin';
import { invite, mails, newPerson, PEOPLE, personFor, readSeed, signedIn } from './api';
import { choose } from './controls';
import { expect, test, watch } from './fixtures';
import { signIn } from './session';
import { textsOf } from './texts';

const t = textsOf('en');
const AREA = 'app.instance.title';

async function openInstance(page: Page, section: string): Promise<void> {
  await signIn(page, PEOPLE.alice, t);
  await openFromMenu(page, PEOPLE.alice, 'app.shell.instanceAdministration', t);
  await expect(page).toHaveURL(/\/admin\/settings$/);
  await openSection(page, AREA, section, t);
}

/** The users page's row of `email`, found through the search box. */
async function userRow(page: Page, name: string, email: string) {
  // Wait for the search's own answer: the unfiltered list shows the row too, and the answer arriving later redraws the
  // list, which folds a row's open menu mid-step (it raced: Delete, then its question, left the page).
  const searched = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname.endsWith('/v1/instance/users') &&
      new URL(response.url()).searchParams.get('q') === name,
  );
  await page.getByRole('searchbox', { name: t('app.users.search') }).fill(name);
  await searched;
  const row = page
    .getByRole('table', { name: t('app.instance.users') })
    .getByRole('row')
    .filter({ hasText: email });
  await expect(row).toHaveCount(1);
  return row;
}

test('Alice gives Judy a reset link, which Judy uses in her own browser', async ({ page, browser }) => {
  test.slow();
  const judy = personFor('judy', test.info().retry);
  await invite(await signedIn(PEOPLE.alice), readSeed().organization, judy);

  await openInstance(page, 'app.instance.users');
  const row = await userRow(page, judy.name, judy.email);
  await (await rowMenuEntry(row, t('app.users.resetLinkButton'))).click();
  const field = page.getByLabel(t('app.users.resetLink', { email: judy.email }), { exact: true });
  const link = await field.inputValue();
  expect(link).toContain('/reset-password#code=');
  expect(page.url()).not.toContain('code=');

  const judyContext = await browser.newContext({ locale: 'en-US', timezoneId: 'UTC' });
  const judyPage = await judyContext.newPage();
  await watch(judyPage);
  await judyPage.goto(link);
  await expect(judyPage.getByRole('heading', { level: 1 })).toHaveText(t('app.reset.title'));
  const renewed = { ...judy, password: `${judy.name} has a new password 2027` };
  await judyPage.getByLabel(t('app.reset.password'), { exact: true }).fill(renewed.password);
  await judyPage.getByRole('button', { name: t('app.reset.submit'), exact: true }).click();
  await expect(judyPage).not.toHaveURL(/reset-password/);
  await (await signedIn(renewed)).request.dispose();
  await judyContext.close();
});

test('Alice disables Ken, whose sign-in is then refused, then deletes him', async ({ page }) => {
  const ken = personFor('ken', test.info().retry);
  await invite(await signedIn(PEOPLE.alice), readSeed().organization, ken);

  await openInstance(page, 'app.instance.users');
  const row = await userRow(page, ken.name, ken.email);
  await (await rowMenuEntry(row, t('app.users.disable'))).click();
  await expect(row).toContainText(t('app.members.disabled'));

  const request = await newPerson();
  const refused = await request.post('/api/app/v1/auth/login', { data: { email: ken.email, password: ken.password } });
  expect(refused.ok()).toBe(false);
  await request.dispose();

  // Deleting him through the row's menu: its question stays in the open menu.
  // The row redraws after Disable, which closes its menu, so open it until Delete shows (it raced under load).
  await expect(async () => {
    const remove = await rowMenuEntry(row, t('app.users.delete'));
    await expect(remove).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 20_000 });
  await (await rowMenuEntry(row, t('app.users.delete'))).click();
  await (await rowMenuEntry(row, t('app.users.deleteConfirm', { name: ken.name }))).click();
  await expect(page.getByText(t('app.users.deleted', { name: ken.name }))).toBeVisible();
  await expect(row).toHaveCount(0);
});

test('Alice makes an organization for an email owner, whose link shows once', async ({ page }) => {
  const retry = test.info().retry;
  const name = `Gamma ${retry + 1}`;
  const owner = `gamma${retry + 1}@x.example`;

  await openInstance(page, 'app.instance.organizations');
  await page.getByRole('button', { name: t('app.organizations.new'), exact: true }).click();
  const form = page.getByRole('dialog', { name: t('app.organizations.new') });
  await form.getByLabel(t('app.organizations.name'), { exact: true }).fill(name);
  await choose(form.getByLabel(t('app.owner.label'), { exact: true }), { value: 'email' });
  await form.getByLabel(t('app.owner.emailLabel'), { exact: true }).fill(owner);
  await form.getByRole('button', { name: t('app.organizations.create'), exact: true }).click();
  await expect(page.getByText(t('app.organizations.created', { name }))).toBeVisible();
  // The dialog has gone; the page has the link, with the focus on it.
  await expect(form).toBeHidden();
  const field = page.getByLabel(t('app.organizations.ownerLink', { email: owner }), { exact: true });
  await expect(field).toBeFocused();
  expect(await field.inputValue()).toContain('/invitation#code=');
  expect(page.url()).not.toContain('code=');
  await page.getByRole('searchbox', { name: t('app.organizations.search') }).fill(name);
  await expect(page.getByRole('table', { name: t('app.instance.organizations') })).toContainText(name);
});

test("the Email section shows the environment's server read-only, and its test email arrives", async ({ page }) => {
  const before = (await mails(page.request, PEOPLE.alice.email)).length;
  await openInstance(page, 'app.instance.email');
  await expect(page.getByText(t('app.email.environment'))).toBeVisible();
  await expect(page.getByLabel(t('app.email.host'), { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: t('app.email.remove'), exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: t('app.email.test'), exact: true }).click();
  await expect(page.getByText(t('app.email.tested', { to: PEOPLE.alice.email }))).toBeVisible();
  await expect
    .poll(async () => (await mails(page.request, PEOPLE.alice.email)).length, { timeout: 20_000 })
    .toBe(before + 1);
});
