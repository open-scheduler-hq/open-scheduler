/**
 * AI workspace setup in the browser (M9 spec §1.4, done when 7 to 9). The organization uses the
 * instance's provider, the support servers' OpenAI-compatible stub (python/open-scheduler-app/tests/e2e_servers.py),
 * which answers the setup's turns from a queue. Alice describes the lab, reads the preview of what the AI wrote, and
 * creates it; a second setup whose three answers fail its checks shows the failure and downloads the draft; a
 * template file and an installed template show the same preview.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { asPerson, every, llmAnswers, PEOPLE, readSeed } from './api';
import { expect, test } from './fixtures';
import { signIn } from './session';
import { textsOf } from './texts';

const t = textsOf('en');
const STUB = (process.env.OS_APP_E2E_CONTROL ?? '').replace(/\/control$/, '/llm/v1');
const FIXTURE = fileURLToPath(new URL('../fixtures/ai/lab-template.json', import.meta.url));
const LAB = JSON.parse(readFileSync(FIXTURE, 'utf8')) as Record<string, unknown>;
const DESCRIPTION =
  'A lab with three microscopes; only trained people may book them, at least a day ahead, at most two weeks ahead; ' +
  'the lab head approves';

/** AI on for the organization, through the instance's provider: the stub. */
async function aiOn(page: Page, organization: string) {
  const alice = await asPerson(page);
  await alice.app('PUT', '/instance/ai', { provider: 'openai_compatible', model: 'stub-model', base_url: STUB });
  await alice.library('PUT', '/plugins/ai/settings', { mode: 'instance' }, organization);
}

async function describeIt(page: Page, organization: string) {
  await page.goto(`/o/${organization}/admin/advanced/workspaces/new`);
  await page.getByLabel(t('app.adminWorkspaces.from.describe'), { exact: true }).check();
  await page.getByLabel(t('app.describeIt.description'), { exact: true }).fill(DESCRIPTION);
  await page.getByRole('button', { name: t('app.describeIt.write'), exact: true }).click();
}

function preview(page: Page) {
  return page.getByRole('region', { name: t('app.preview.heading'), exact: true });
}

test.describe.configure({ mode: 'serial' });

test('Alice describes a lab, reads what the AI wrote, and creates it', async ({ page }) => {
  test.slow();
  const organization = readSeed().organization;
  await signIn(page, PEOPLE.alice, t);
  await aiOn(page, organization);
  await llmAnswers(page.request, [
    { template: LAB, summary: 'A lab with three microscopes, booked by trained people.' },
  ]);

  // Counted before the setup starts, so the setup's own checks (a dry run) count too.
  const labs = async () =>
    (await every<{ name: string }>(await asPerson(page), '/workspaces', organization)).filter((w) => w.name === 'Lab');
  const before = (await labs()).length;

  await describeIt(page, organization);
  await expect(page.getByText(t('app.describeIt.writtenByAi'), { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('A lab with three microscopes, booked by trained people.')).toBeVisible();
  const made = preview(page);
  await expect(made.getByText('Microscope: 3 resources', { exact: true })).toBeVisible();
  await expect(made.getByText(/Qualified users \(People and groups\)/)).toBeVisible();
  await expect(made.getByText('Booked 1 day to 14 days ahead', { exact: true })).toBeVisible();
  await expect(made.getByText('Approved in 1 stage', { exact: true })).toBeVisible();
  await expect(made.getByText('Only the people in Qualified users', { exact: true })).toBeVisible();

  expect((await labs()).length).toBe(before); // the setup and its preview made nothing
  await page.getByRole('button', { name: t('app.adminWorkspaces.create'), exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/o/${organization}/admin/advanced/workspaces/[0-9a-f-]{36}$`));
  expect((await labs()).length).toBe(before + 1); // "Create" made it, once
});

test('closed while the AI writes, the setup goes on, and is there when the dialog opens again', async ({ page }) => {
  test.slow();
  const organization = readSeed().organization;
  await signIn(page, PEOPLE.alice, t);
  await aiOn(page, organization);
  await llmAnswers(page.request, [{ template: LAB, summary: 'Three microscopes, again.' }]);
  const stopped: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'DELETE') stopped.push(request.url());
  });

  await describeIt(page, organization);
  const dialog = page.getByRole('dialog', { name: t('app.adminWorkspaces.new'), exact: true });
  await expect(dialog.getByRole('button', { name: t('app.describeIt.cancel'), exact: true })).toBeVisible();
  // The focus is on the line that says how far it is, inside the dialog, so Escape is heard; it asks nothing.
  await expect(dialog.getByRole('status')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`/o/${organization}/admin/advanced/workspaces$`));

  await page.getByRole('link', { name: t('app.adminWorkspaces.new'), exact: true }).click();
  await expect(dialog.getByText('Three microscopes, again.', { exact: true })).toBeVisible({ timeout: 30_000 });
  await page.reload();
  await expect(dialog.getByText('Three microscopes, again.', { exact: true })).toBeVisible();
  expect(stopped).toEqual([]);
  // It is written anew from the same description, and the one before goes.
  await dialog.getByRole('button', { name: t('app.describeIt.tryAgain'), exact: true }).click();
  await expect(dialog.getByLabel(t('app.describeIt.description'), { exact: true })).toHaveValue(DESCRIPTION);
  await expect.poll(() => stopped.length).toBe(1);
});

test('a setup whose answers keep failing its checks says so, and its draft downloads', async ({ page }) => {
  test.slow();
  const organization = readSeed().organization;
  await signIn(page, PEOPLE.alice, t);
  await aiOn(page, organization);
  const broken = { ...LAB, resources: [{ ref: 'm1', type: { $ref: 'nowhere' }, name: 'M' }], tree: [] };
  await llmAnswers(page.request, [{ template: broken, summary: 'A broken lab.' }]);

  await describeIt(page, organization);
  await expect(page.getByText(t('app.describeIt.failed'), { exact: true })).toBeVisible({ timeout: 45_000 });
  await expect(page.getByText(/ \(resources\.0\.type\)$/)).toBeVisible();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: t('app.describeIt.downloadDraft'), exact: true }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('template.json');
});

test('a template file and an installed template show what they make', async ({ page }) => {
  const organization = readSeed().organization;
  await signIn(page, PEOPLE.alice, t);
  await page.goto(`/o/${organization}/admin/advanced/workspaces/new`);
  await page.getByLabel(t('app.adminWorkspaces.from.file'), { exact: true }).check();
  await page.getByLabel(t('app.adminWorkspaces.file'), { exact: true }).setInputFiles(FIXTURE);
  await expect(preview(page).getByText('Microscope: 3 resources', { exact: true })).toBeVisible();

  await page.getByLabel(t('app.adminWorkspaces.from.installed'), { exact: true }).check();
  await expect(preview(page).getByRole('heading', { name: t('app.preview.bookingTypes') })).toBeVisible();
});
