/**
 * Quotas over time in the browser (M8 spec §4), in English and in German. Alice,
 * the organization's admin, gives a quota of 24 days a year per resource carry-over without expiry and pro-rating by a
 * row's first and last day employed. The person joined on 1 July last year and leaves on 30 June this year, so each
 * year gives them half: 12 of 24. Alice carries last year over now, including people added since (the row and the
 * quota are new), and previews the person's row on the balances screen. The person sees, on the workspace's page, their
 * allowance of 12 of 24, the 12 days carried over, and 24 days left.
 */
import type { Page } from '@playwright/test';
import { closedSaying, openedOver } from './admin';
import { invite, PEOPLE, type Person, personFor, readSeed, seedWorkspace, signedIn } from './api';
import { choose, setDay } from './controls';
import { expect, test, watch } from './fixtures';
import { signIn } from './session';
import { type Language, textsOf } from './texts';

/** Each project's person, so the two projects never share one. */
const CAST: Record<string, keyof typeof PEOPLE> = { chromium: 'sam', german: 'tara' };

function heading(page: Page) {
  return page.getByRole('heading', { level: 1 });
}

test('a pro-rated allowance and last year’s carry-over reach the person’s balances', async ({
  page,
  browser,
  locale,
  viewport,
  baseURL,
}, info) => {
  test.slow();
  const project = info.project.name;
  const run = info.retry + 1;
  const language: Language = locale?.startsWith('de') ? 'de' : 'en';
  const t = textsOf(language);
  const days = (amount: number) => `${amount} ${language === 'de' ? 'Tage' : 'days'}`;
  const seed = readSeed();
  const org = seed.organization;
  const who: Person = personFor(CAST[project] ?? 'sam', info.retry);
  const year = new Date().getUTCFullYear();

  // The workspace, the person as a member, and their row: of a type with two date fields.
  const alice = await signedIn(PEOPLE.alice);
  const team = await seedWorkspace(alice, org, `${project} over time ${run}`, null);
  const userId = await invite(alice, org, who);
  const roles = await alice.library<{ id: string; preset: string | null }[]>('POST', '/roles/presets', undefined, org);
  await alice.library(
    'POST',
    '/role-assignments',
    {
      role_id: roles.find((role) => role.preset === 'member')?.id ?? '',
      principal: { kind: 'user', id: userId },
      workspace_id: team.workspace.id,
    },
    org,
  );
  const staff = await alice.library<{ id: string }>(
    'POST',
    '/resource-types',
    {
      name: `Staff ${project} ${run}`,
      field_defs: [
        { key: 'joined', label: 'Joined', type: 'date' },
        { key: 'leaves', label: 'Leaves', type: 'date' },
      ],
    },
    org,
  );
  const row = await alice.library<{ id: string }>(
    'POST',
    '/resources',
    {
      resource_type_id: staff.id,
      name: who.name,
      user_id: userId,
      fields: { joined: `${year - 1}-07-01`, leaves: `${year}-06-30` },
    },
    org,
  );
  await alice.library('POST', `/workspaces/${team.workspace.id}/nodes`, { resource_id: row.id, position: 1 }, org);
  const quota = await alice.library<{ id: string }>(
    'POST',
    '/quotas',
    {
      workspace_id: team.workspace.id,
      name: `Leave ${project} ${run}`,
      booking_type_ids: [team.vacation],
      unit: 'days',
      per: 'resource',
      period: 'year',
      allowance: 24,
    },
    org,
  );

  // Alice turns carry-over (no expiry) and pro-rating on, in the quota's form over its page.
  await signIn(page, PEOPLE.alice, t);
  await page.goto(`/o/${org}/admin/advanced/workspaces/${team.workspace.id}/quotas/${quota.id}`);
  await expect(heading(page)).toHaveText(`Leave ${project} ${run}`);
  await page.getByRole('button', { name: t('app.quotas.edit'), exact: true }).click();
  const editor = await openedOver(page, t('app.editNamed', { name: `Leave ${project} ${run}` }));
  await editor.getByLabel(t('app.quotas.carryOver.on'), { exact: true }).check();
  await editor.getByLabel(t('app.quotas.proRate.on'), { exact: true }).check();
  await choose(editor.getByLabel(t('app.quotas.proRate.start'), { exact: true }), { value: 'joined' });
  await choose(editor.getByLabel(t('app.quotas.proRate.end'), { exact: true }), { value: 'leaves' });
  await editor.getByRole('button', { name: t('app.save'), exact: true }).click();
  await closedSaying(page, t('app.admin.saved'));
  const stored = await alice.library<{ carry_over: unknown; pro_rate: unknown }>(
    'GET',
    `/quotas/${quota.id}`,
    undefined,
    org,
  );
  expect(stored.carry_over).toEqual({ max: null, expires_after: null });
  expect(stored.pro_rate).toMatchObject({ start_field: 'joined', end_field: 'leaves', by: 'full_months' });

  // She carries last year over now, with the people added since: Alice's own row (24) and the person's (12).
  const carry = page.getByRole('region', { name: t('app.carryOver.title') });
  await setDay(carry.getByLabel(t('app.carryOver.period'), { exact: true }), `${year - 1}-06-01`);
  await carry.getByLabel(t('app.carryOver.force'), { exact: true }).check();
  await carry.getByRole('button', { name: t('app.carryOver.run'), exact: true }).click();
  await expect(carry.getByRole('status')).toHaveText(t('app.carryOver.done', { created: 2, updated: 0, unchanged: 0 }));

  // The balances screen, for the person alone: 12 of 24, the 12 carried over added.
  await choose(page.getByLabel(t('app.quotas.only'), { exact: true }), { value: row.id });
  const balances = page.getByRole('table', { name: t('app.quotas.balances') });
  await expect(balances.locator('tbody tr')).toHaveCount(1);
  await expect(balances.locator(`td[data-label="${t('app.quotas.balance.allowance')}"]`)).toHaveText(
    t('app.quotas.ofFull', { amount: '12', full: '24' }),
  );

  // The person, on their own device, sees it on the workspace's page.
  const theirs = await browser.newContext({ baseURL, locale, viewport });
  const their = await theirs.newPage();
  await watch(their);
  await signIn(their, who, t);
  await their.goto(`/o/${org}/w/${team.workspace.id}`);
  const card = their.locator('os-balances.own-balances');
  await expect(card.getByRole('heading', { level: 2 })).toHaveText(t('ui.balances.title'));
  await expect(card.getByText(t('ui.balances.allowance_of_full', { amount: days(12), full: days(24) }))).toBeVisible();
  await expect(card.getByText(t('ui.balances.granted', { amount: days(12) }))).toBeVisible();
  await expect(card.getByText(t('ui.balances.left', { amount: days(24) }))).toBeVisible();
  await theirs.close();
});
