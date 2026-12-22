/**
 * The second factor in the browser (M7 spec §5.3): Frank turns it on in his settings with a code
 * from his authenticator app, saves his recovery codes, signs out, and signs in again with his password and a code; a
 * wrong code says so.
 */
import { invite, linkIn, mails, PEOPLE, readSeed, signedIn } from './api';
import { expect, test } from './fixtures';
import { navigation } from './session';
import { textsOf } from './texts';
import { codeAt, stepAt } from './totp';

const t = textsOf('en');

test('Frank turns the second factor on, and signs in with his password and a code', async ({ page }) => {
  const seed = readSeed();
  const alice = await signedIn(PEOPLE.alice);
  await invite(alice, seed.organization, PEOPLE.frank);
  // A handed invitation link doesn't confirm his address, and a second factor needs it confirmed: he opens the link
  // we email him, signed in.
  const frank = await signedIn(PEOPLE.frank);
  if (!(await frank.app<{ email_verified: boolean }>('GET', '/me')).email_verified) {
    const before = (await mails(frank.request, PEOPLE.frank.email)).length;
    await frank.app('POST', '/me/verify-email');
    await expect
      .poll(async () => (await mails(frank.request, PEOPLE.frank.email)).length, { timeout: 20_000 })
      .toBe(before + 1);
    const link = linkIn((await mails(frank.request, PEOPLE.frank.email)).at(-1)?.text ?? '', '/verify-email');
    await frank.app('POST', '/auth/verify-email', { code: new URL(link).hash.replace(/^#code=/, '') });
  }
  await frank.request.dispose();

  await page.goto('/sign-in?next=/settings/second-factor');
  await page.getByLabel(t('app.signIn.email')).fill(PEOPLE.frank.email);
  await page.getByLabel(t('app.signIn.password'), { exact: true }).fill(PEOPLE.frank.password);
  await page.getByRole('button', { name: t('app.signIn.submit'), exact: true }).click();
  await expect(page).toHaveURL(/\/settings\/second-factor$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(t('app.settings.secondFactor'));
  await expect(page.getByText(t('app.totp.offText'))).toBeVisible();

  // He sets it up: the page shows a QR code and the secret, which his app (here: totp.ts) reads.
  await page.getByRole('button', { name: t('app.totp.setUp'), exact: true }).click();
  await expect(page.getByRole('img', { name: t('app.totp.qr') })).toBeVisible();
  const secret = (await page.locator('code.secret').textContent()) ?? '';
  expect(secret.replace(/\s/g, '')).toMatch(/^[A-Z2-7]{16,}=*$/);
  const enrolled = stepAt();
  await page.getByLabel(t('app.secondFactor.code')).fill(codeAt(secret, enrolled));
  await page.getByRole('button', { name: t('app.totp.turnOn'), exact: true }).click();

  // His recovery codes show once; he saves them.
  await expect(page.getByText(t('app.totp.codesText'))).toBeVisible();
  await expect(page.locator('.recovery-codes .codes code')).toHaveCount(10);
  await page.getByRole('button', { name: t('app.totp.saved'), exact: true }).click();
  await expect(page.getByText(t('app.totp.onText'))).toBeVisible();

  // He signs out, then in: his password, then a code from his app.
  const nav = await navigation(page, t);
  await nav.getByRole('button', { name: PEOPLE.frank.name, exact: true }).click();
  await nav.getByRole('button', { name: t('app.shell.signOut'), exact: true }).click();
  await expect(page).toHaveURL(/\/sign-in/);
  await page.getByLabel(t('app.signIn.email')).fill(PEOPLE.frank.email);
  await page.getByLabel(t('app.signIn.password'), { exact: true }).fill(PEOPLE.frank.password);
  await page.getByRole('button', { name: t('app.signIn.submit'), exact: true }).click();
  await expect(page).toHaveURL(/\/sign-in\/second-factor/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(t('app.secondFactor.title'));

  // A code his app never showed is refused with its text; the next step's code (the enrolment's is spent) signs in.
  const near = new Set([-1, 0, 1, 2].map((offset) => codeAt(secret, enrolled + offset)));
  const wrong = ['000000', '111111', '222222', '333333', '444444'].find((code) => !near.has(code)) ?? '555555';
  const code = page.getByLabel(t('app.secondFactor.code'));
  await code.fill(wrong);
  await page.getByRole('button', { name: t('app.secondFactor.submit'), exact: true }).click();
  await expect(page.getByText(t('second_factor.invalid'))).toBeVisible();
  await code.fill(codeAt(secret, enrolled + 1));
  await page.getByRole('button', { name: t('app.secondFactor.submit'), exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/o/${seed.organization}$`));
});
