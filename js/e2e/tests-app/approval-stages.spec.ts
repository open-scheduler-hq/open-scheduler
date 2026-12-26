/**
 * Approval in stages in the browser (M8 spec §3.1–§3.3), in English and in German.
 * Alice, the organization's admin, gives a type two stages in its editor: "Team lead", approved by the people a
 * resource's "Manager" field names, then "HR", by those who may approve bookings. The requester's row names the lead
 * as its manager. The lead sees "Waiting for: Team lead (1 of 2)" and approves; Alice sees "(2 of 2)" and approves.
 * Then the lead names Bob their substitute in the settings, by his email; Bob approves the next request at the lead's
 * stage, and its history says he did it for the lead.
 */
import type { Page } from '@playwright/test';
import { closedSaying, openedOver } from './admin';
import { addDays, invite, mondayIn, PEOPLE, type Person, personFor, readSeed, seedWorkspace, signedIn } from './api';
import { choicesOf, choose, expectChosen, setDay } from './controls';
import { expect, test, watch } from './fixtures';
import { signIn } from './session';
import { type Language, textsOf } from './texts';

/** Each project's requester and lead, so the two projects never share them. */
const CAST: Record<string, { requester: keyof typeof PEOPLE; lead: keyof typeof PEOPLE }> = {
  chromium: { requester: 'olga', lead: 'paul' },
  german: { requester: 'quinn', lead: 'rosa' },
};
const WEEKS: Record<string, number> = { chromium: 9, german: 10 };

function heading(page: Page) {
  return page.getByRole('heading', { level: 1 });
}

test('a request passes the lead, then HR; a substitute approves for the lead', async ({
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
  const seed = readSeed();
  const org = seed.organization;
  const cast = CAST[project] ?? { requester: 'olga', lead: 'paul' };
  const requester: Person = personFor(cast.requester, info.retry);
  const lead: Person = personFor(cast.lead, info.retry);

  // The workspace, its people and their roles, the requester's row naming the lead as its manager.
  const alice = await signedIn(PEOPLE.alice);
  const team = await seedWorkspace(alice, org, `${project} stages ${run}`, null);
  const requesterId = await invite(alice, org, requester);
  const leadId = await invite(alice, org, lead);
  const roles = await alice.library<{ id: string; preset: string | null }[]>('POST', '/roles/presets', undefined, org);
  const role = (preset: string) => roles.find((item) => item.preset === preset)?.id ?? '';
  for (const [user, preset] of [
    [requesterId, 'member'],
    [leadId, 'viewer'],
    [seed.bob, 'viewer'],
  ] as const) {
    await alice.library(
      'POST',
      '/role-assignments',
      { role_id: role(preset), principal: { kind: 'user', id: user }, workspace_id: team.workspace.id },
      org,
    );
  }
  const staff = await alice.library<{ id: string }>(
    'POST',
    '/resource-types',
    {
      name: `Staff ${project} ${run}`,
      field_defs: [{ key: 'manager', label: 'Manager', type: 'principals' }],
    },
    org,
  );
  const row = await alice.library<{ id: string }>(
    'POST',
    '/resources',
    {
      resource_type_id: staff.id,
      name: requester.name,
      user_id: requesterId,
      fields: { manager: [{ kind: 'user', id: leadId }] },
    },
    org,
  );
  await alice.library('POST', `/workspaces/${team.workspace.id}/nodes`, { resource_id: row.id, position: 1 }, org);

  // Alice gives Vacation its two stages in the type's editor.
  await signIn(page, PEOPLE.alice, t);
  await page.goto(`/o/${org}/admin/advanced/workspaces/${team.workspace.id}/booking-types/${team.vacation}`);
  const editor = await openedOver(page, t('app.editNamed', { name: 'Vacation' }));
  await editor.getByRole('button', { name: t('app.stages.add'), exact: true }).click();
  const first = editor.getByRole('group', { name: t('app.stages.stage', { index: 1 }) });
  await first.getByLabel(t('app.stages.name'), { exact: true }).fill('Team lead');
  await choose(first.getByLabel(t('app.stages.by'), { exact: true }), { value: 'field' });
  await expect.poll(() => choicesOf(first.getByLabel(t('app.stages.field'), { exact: true }))).toContain('Manager');
  await choose(first.getByLabel(t('app.stages.field'), { exact: true }), { value: 'manager' });
  await editor.getByRole('button', { name: t('app.stages.add'), exact: true }).click();
  const second = editor.getByRole('group', { name: t('app.stages.stage', { index: 2 }) });
  await second.getByLabel(t('app.stages.name'), { exact: true }).fill('HR');
  await expectChosen(second.getByLabel(t('app.stages.permission'), { exact: true }), { value: 'booking.approve' });
  await editor.getByRole('button', { name: t('app.save'), exact: true }).click();
  await closedSaying(page, t('app.admin.saved'));
  const stored = await alice.library<{ approval_stages: unknown[] }>(
    'GET',
    `/booking-types/${team.vacation}`,
    undefined,
    org,
  );
  expect(stored.approval_stages).toEqual([
    { key: 'team_lead', label: 'Team lead', approvers: { field: 'manager' } },
    { key: 'hr', label: 'HR', approvers: { permission: 'booking.approve' } },
  ]);

  // The requester asks for two days.
  const asker = await signedIn(requester);
  const monday = mondayIn(WEEKS[project] ?? 11);
  const ask = (from: string, days: number) =>
    asker.library<{ id: string; status: string; approval_stage: string | null }>(
      'POST',
      '/bookings',
      {
        booking_type_id: team.vacation,
        start: `${from}T00:00:00Z`,
        end: `${addDays(from, days)}T00:00:00Z`,
        resources: [{ resource_id: row.id }],
      },
      org,
    );
  const asked = await ask(monday, 2);
  expect([asked.status, asked.approval_stage]).toEqual(['requested', 'team_lead']);

  const decisionOf = (on: Page) => on.locator('li.decision').filter({ hasText: team.workspace.name });
  const approve = async (on: Page, waiting: string) => {
    await on.goto(`/o/${org}/approvals`);
    await expect(heading(on)).toHaveText(t('app.approvals.title'));
    const decision = decisionOf(on);
    await expect(decision.getByText(waiting, { exact: true })).toBeVisible();
    await decision.getByRole('button', { name: t('app.approvals.approve'), exact: true }).click();
    await expect(decisionOf(on)).toHaveCount(0);
  };

  // The lead approves the first stage on their own device.
  const leads = await browser.newContext({ baseURL, locale, viewport });
  const leadPage = await leads.newPage();
  await watch(leadPage);
  await signIn(leadPage, lead, t);
  await approve(leadPage, t('app.approvals.waiting', { stage: 'Team lead', index: 1, count: 2 }));

  // Alice approves the second: it's confirmed.
  await approve(page, t('app.approvals.waiting', { stage: 'HR', index: 2, count: 2 }));
  const confirmed = await alice.library<{ status: string }>('GET', `/bookings/${asked.id}`, undefined, org);
  expect(confirmed.status).toBe('confirmed');

  // The lead names Bob their stand-in, by email, as he has no row to pick from: in every workspace, for a week.
  const today = new Date().toISOString().slice(0, 10);
  await leadPage.goto(`/o/${org}/settings/substitutes`);
  await expect(heading(leadPage)).toHaveText(t('app.settings.substitutes'));
  await leadPage.getByRole('button', { name: t('app.substitutes.add'), exact: true }).click();
  await leadPage.getByRole('button', { name: t('app.substitutes.byEmail'), exact: true }).click();
  await leadPage.getByLabel(t('app.substitutes.email'), { exact: true }).fill(PEOPLE.bob.email);
  await setDay(leadPage.getByLabel(t('app.substitutes.start'), { exact: true }), today);
  await setDay(leadPage.getByLabel(t('app.substitutes.end'), { exact: true }), addDays(today, 7));
  await leadPage.getByRole('button', { name: t('app.save'), exact: true }).click();
  await expect(
    leadPage.getByText(t('app.substitutes.row', { substitute: PEOPLE.bob.name, user: lead.name }), { exact: true }),
  ).toBeVisible();
  await leads.close();

  // Bob approves the next request at the lead's stage, for the lead; its history says so.
  const next = await ask(addDays(monday, 3), 1);
  const bobs = await browser.newContext({ baseURL, locale, viewport });
  const bobPage = await bobs.newPage();
  await watch(bobPage);
  await signIn(bobPage, PEOPLE.bob, t);
  await approve(bobPage, t('app.approvals.waiting', { stage: 'Team lead', index: 1, count: 2 }));
  await bobs.close();
  await page.goto(`/o/${org}/bookings/${next.id}`);
  const said = `${t('app.history.stage_approved', { who: PEOPLE.bob.name, stage: 'Team lead' })} ${t(
    'app.history.on_behalf_of',
    { name: lead.name },
  )}`;
  await expect(page.getByRole('region', { name: t('app.history.title') }).getByText(said)).toBeVisible();
});
