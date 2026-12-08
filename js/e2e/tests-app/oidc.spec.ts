/**
 * Signing in through an identity provider (M7 spec §5.5; part F plan, Task 16), with the test provider on another
 * site (`localhost` while the app is on `127.0.0.1`): Carol signs up with "Sign in with Test ID" and lands on the
 * welcome page; when the provider refuses, the sign-in page says so.
 */
import { providerPerson } from './api';
import { expect, test } from './fixtures';
import { textsOf } from './texts';

const t = textsOf('en');
const PROVIDER = 'Test ID';

test('Carol signs up through her identity provider and lands on the welcome page', async ({ page }) => {
  await providerPerson(page.request, { subject: 'carol', email: 'carol@x.example', name: 'Carol' });
  await page.goto('/sign-in');
  await page.getByRole('link', { name: t('app.signIn.with', { provider: PROVIDER }), exact: true }).click();
  await expect(page).toHaveURL(/\/welcome$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(t('app.welcome.title', { name: 'Carol' }));
});

test('when the provider refuses, the sign-in page says so', async ({ page }) => {
  await providerPerson(page.request, { subject: 'dora', email: 'dora@x.example', name: 'Dora', deny: true });
  try {
    await page.goto('/sign-in');
    await page.getByRole('link', { name: t('app.signIn.with', { provider: PROVIDER }), exact: true }).click();
    await expect(page).toHaveURL(/\/sign-in\?/);
    const refusal = page
      .getByRole('status')
      .filter({ hasText: t('app.signIn.providerSaid', { reason: 'access_denied' }) });
    await expect(refusal).toBeVisible();
    await expect(refusal).toContainText(t('oidc.provider_error'));
  } finally {
    await providerPerson(page.request, { subject: 'dora', email: 'dora@x.example', name: 'Dora', deny: false });
  }
});
