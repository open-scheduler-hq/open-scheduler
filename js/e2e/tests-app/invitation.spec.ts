/**
 * An emailed invitation (M7 spec §5.2; part F plan, Task 16, Review Focus 5): Alice invites Dave; the email's link
 * opens the invitation page, which takes the code out of the address bar at once; Dave signs up there and lands in
 * Alice's organization; no request the page made carried the code.
 */
import { linkIn, mails, PEOPLE, readSeed, signedIn } from './api';
import { expect, test } from './fixtures';
import { textsOf } from './texts';

const t = textsOf('en');

test('Dave opens the emailed invitation, signs up there and lands in the organization', async ({ page }) => {
  const seed = readSeed();
  const alice = await signedIn(PEOPLE.alice);
  await alice.app('POST', '/organization/invitations', { email: PEOPLE.dave.email }, seed.organization);
  await expect.poll(async () => (await mails(page.request, PEOPLE.dave.email)).length, { timeout: 20_000 }).toBe(1);
  const [mail] = await mails(page.request, PEOPLE.dave.email);
  const link = linkIn(mail?.text ?? '', '/invitation');
  const code = new URL(link).hash.replace(/^#code=/, '');
  expect(code).not.toBe('');

  const urls: string[] = [];
  page.on('request', (request) => urls.push(request.url()));
  await page.goto(link);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(t('app.invitation.title'));
  await expect(page).toHaveURL(/\/invitation$/);
  expect(new URL(page.url()).hash).toBe('');
  await expect(page.getByText(t('app.invitation.for', { email: PEOPLE.dave.email }))).toBeVisible();

  // A new address starts on signing up, with the invited email filled in and fixed.
  await expect(page.getByLabel(t('app.signIn.email'))).toHaveValue(PEOPLE.dave.email);
  await expect(page.getByRole('button', { name: t('app.invitation.haveAccount'), exact: true })).toBeVisible();
  await page.getByLabel(t('app.signUp.name')).fill(PEOPLE.dave.name);
  await page.getByLabel(t('app.signIn.password'), { exact: true }).fill(PEOPLE.dave.password);
  await page.getByRole('button', { name: t('app.invitation.join'), exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/o/${seed.organization}$`));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(t('app.workspaces.title'));

  expect(urls.filter((url) => url.includes(code))).toEqual([]);
});
