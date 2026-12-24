/**
 * AI's settings in the browser: Alice sets the instance's provider to the support servers'
 * OpenAI-compatible stub (python/open-scheduler-app/tests/e2e_servers.py, under `/llm/v1`) on Instance → AI, and its
 * "Test" answers; as the organization's admin she then chooses "Use the instance's" on Organization → AI, whose "Test"
 * answers too, and the organization's AI status turns on. The app runs with `OPEN_SCHEDULER_AI_PRIVATE_NETWORKS=true`,
 * since the stub is on the loopback.
 */

import { openFromMenu, openSection } from './admin';
import { asPerson, llmAnswers, PEOPLE, readSeed } from './api';
import { choose } from './controls';
import { expect, test } from './fixtures';
import { signIn } from './session';
import { textsOf } from './texts';

const t = textsOf('en');
const STUB = (process.env.OS_APP_E2E_CONTROL ?? '').replace(/\/control$/, '/llm/v1');
const MODEL = 'stub-model';

test("Alice sets the instance's provider, tests it, and her organization uses it", async ({ page }) => {
  test.slow();
  const organization = readSeed().organization;
  await signIn(page, PEOPLE.alice, t);
  await llmAnswers(page.request, [{ ok: true }]); // the provider test's answer, whatever ran before

  await openFromMenu(page, PEOPLE.alice, 'app.shell.instanceAdministration', t);
  await openSection(page, 'app.instance.title', 'app.instance.ai', t);
  await choose(page.getByLabel(t('app.ai.provider'), { exact: true }), { value: 'openai_compatible' });
  await page.getByLabel(t('app.ai.model'), { exact: true }).fill(MODEL);
  await page.getByLabel(t('app.ai.baseUrl'), { exact: true }).fill(STUB);
  await page.getByRole('button', { name: t('app.save'), exact: true }).click();
  await expect(page.getByRole('status')).toHaveText(t('app.admin.saved'));
  await page.getByRole('button', { name: t('app.ai.test'), exact: true }).click();
  await expect(page.getByText(/The provider answered in .* ms \(model stub-model\)\./)).toBeVisible();

  await page.goto(`/o/${organization}/admin/organization`);
  await openSection(page, 'app.admin.title', 'app.admin.ai', t);
  await choose(page.getByLabel(t('app.ai.mode'), { exact: true }), { value: 'instance' });
  await page.getByRole('button', { name: t('app.save'), exact: true }).click();
  await expect(page.getByRole('status')).toHaveText(t('app.admin.saved'));
  await expect(page.getByText(/^Requests use .*, model stub-model \(the instance's key\)\.$/)).toBeVisible();
  await page.getByRole('button', { name: t('app.ai.test'), exact: true }).click();
  await expect(page.getByText(/The provider answered in .* ms \(model stub-model\)\./)).toBeVisible();

  const status = await (await asPerson(page)).library<{ setup: boolean; booking: boolean }>(
    'GET',
    '/plugins/ai/status',
    undefined,
    organization,
  );
  expect(status).toMatchObject({ setup: true, booking: true });
});
