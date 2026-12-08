/**
 * A forgotten password (M7 spec §5.1; part F plan, Task 16): Grace asks for a link, opens it from the email, sets a
 * new password and is signed in; she signs out and in with it; the link, used again or reloaded, says it has ended.
 */
import { invite, linkIn, mails, PEOPLE, readSeed, signedIn } from './api';
import { expect, test } from './fixtures';
import { navigation, signIn } from './session';
import { textsOf } from './texts';

const t = textsOf('en');

test('Grace resets her password through the emailed link and signs in with the new one', async ({ page }) => {
  const seed = readSeed();
  const alice = await signedIn(PEOPLE.alice);
  await invite(alice, seed.organization, PEOPLE.grace);
  const before = (await mails(page.request, PEOPLE.grace.email)).length;

  await page.goto('/sign-in');
  await page.getByRole('link', { name: t('app.signIn.forgot'), exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(t('app.forgot.title'));
  await page.getByLabel(t('app.signIn.email')).fill(PEOPLE.grace.email);
  await page.getByRole('button', { name: t('app.forgot.submit'), exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: t('app.forgot.sent') })).toBeVisible();

  await expect
    .poll(async () => (await mails(page.request, PEOPLE.grace.email)).length, { timeout: 20_000 })
    .toBe(before + 1);
  const mail = (await mails(page.request, PEOPLE.grace.email)).at(-1);
  const link = linkIn(mail?.text ?? '', '/reset-password');

  const renewed = { ...PEOPLE.grace, password: 'Grace has a brand new password 2027' };
  await page.goto(link);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(t('app.reset.title'));
  expect(new URL(page.url()).hash).toBe('');
  await page.getByLabel(t('app.reset.password'), { exact: true }).fill(renewed.password);
  await page.getByRole('button', { name: t('app.reset.submit'), exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/o/${seed.organization}$`));

  // She signs out and in with the new password.
  const nav = await navigation(page, t);
  await nav.getByRole('button', { name: PEOPLE.grace.name, exact: true }).click();
  await nav.getByRole('button', { name: t('app.shell.signOut'), exact: true }).click();
  await expect(page).toHaveURL(/\/sign-in/);
  await signIn(page, renewed, t);
  await expect(page).toHaveURL(new RegExp(`/o/${seed.organization}$`));

  // The link, opened again, has ended: its code is refused when sent, and a reload of the page has no code at all.
  await page.goto(link);
  await page.getByLabel(t('app.reset.password'), { exact: true }).fill('Someone else tries this link 2027');
  await page.getByRole('button', { name: t('app.reset.submit'), exact: true }).click();
  await expect(page.getByText(t('app.emailed.ended'))).toBeVisible();
  await page.reload();
  await expect(page.getByText(t('app.emailed.ended'))).toBeVisible();
  await expect(page.getByLabel(t('app.reset.password'), { exact: true })).toHaveCount(0);
});
