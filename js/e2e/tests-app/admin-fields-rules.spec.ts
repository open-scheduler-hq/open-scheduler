/**
 * Fields and rules across resources in the browser (M8 spec §2.1, §2.5), in English and in
 * German: Alice, the organization's admin, adds a "Qualified" people-and-groups field to a resource type and picks
 * herself on a microscope with the people picker; adds "Listed people only" on that field to the workspace's
 * "Instrument time"; books the microscope. Bob, who isn't listed, sees the microscope marked in the booking form and
 * his booking refused with the rule's sentence.
 */
import type { Page } from '@playwright/test';
import { openSection } from './admin';
import { addDays, every, mondayIn, PEOPLE, readSeed, seedWorkspace, signedIn } from './api';
import { choose, expectChosen } from './controls';
import { expect, test, watch } from './fixtures';
import { signIn } from './session';
import { type Language, textsOf } from './texts';
import { drawDays } from './timeline';

const AREA = 'app.admin.title';
/** Each project books its own week. */
const WEEKS: Record<string, number> = { chromium: 6, german: 7 };
/** `booking.not_allowed_user` with a resource's name (its ICU select isn't filled by `textsOf`). */
const REFUSED: Record<Language, (name: string) => string> = {
  en: (name) => `Only the people ${name} names may book it.`,
  de: (name) => `Nur die Personen, die bei ${name} eingetragen sind, dürfen es buchen.`,
};

function heading(page: Page) {
  return page.getByRole('heading', { level: 1 });
}

test('Alice lists who may use a microscope; Bob is refused and told why', async ({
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
  const alice = await signedIn(PEOPLE.alice);
  const team = await seedWorkspace(alice, org, `${project} rules ${run}`, seed.bob);
  const typeName = `Instrument ${project} ${run}`;
  const microscope = `Microscope ${project} ${run}`;

  // A resource type with a people-and-groups field.
  await signIn(page, PEOPLE.alice, t);
  await page.goto(`/o/${org}/admin/organization`);
  await openSection(page, AREA, 'app.admin.resourceTypes', t);
  await page.getByRole('link', { name: t('app.resourceTypes.new'), exact: true }).click();
  await expect(heading(page)).toHaveText(t('app.resourceTypes.new'));
  await page.getByLabel(t('app.resourceTypes.name'), { exact: true }).fill(typeName);
  await page.getByRole('button', { name: t('app.fieldDefs.add'), exact: true }).click();
  const field = page.getByRole('group', { name: t('app.fieldDefs.row', { n: 1 }) });
  await field.getByLabel(t('app.fieldDefs.label'), { exact: true }).fill('Qualified');
  await choose(field.getByLabel(t('app.fieldDefs.type'), { exact: true }), { value: 'principals' });
  await page.getByRole('button', { name: t('app.resourceTypes.create'), exact: true }).click();
  await expect(heading(page)).toHaveText(typeName);

  // A microscope of that type, with Alice found by name in the people picker.
  await openSection(page, AREA, 'app.admin.resources', t);
  await page.getByRole('link', { name: t('app.resources.new'), exact: true }).click();
  await expect(heading(page)).toHaveText(t('app.resources.new'));
  await choose(page.getByLabel(t('app.resources.type'), { exact: true }), typeName);
  await page.getByLabel(t('app.resources.name'), { exact: true }).fill(microscope);
  const picker = page.locator('.custom-fields .osf-principals');
  await picker.locator('.osf-principals-search').fill(PEOPLE.alice.name);
  await picker.locator('.osf-principals-results').getByRole('button', { name: PEOPLE.alice.name, exact: true }).click();
  await expect(picker.locator('.osf-chip-name')).toHaveText([PEOPLE.alice.name]);
  await page.getByRole('button', { name: t('app.resources.create'), exact: true }).click();
  await expect(heading(page)).toHaveText(microscope);
  const resources = await every<{ id: string; name: string; fields: Record<string, unknown> }>(
    alice,
    '/resources?limit=1000',
    org,
  );
  const made = resources.find((resource) => resource.name === microscope);
  expect(made?.fields).toEqual({ qualified: [{ kind: 'user', id: alice.userId }] });
  const microscopeId = made?.id ?? '';

  // The microscope on the workspace's tree, and a type to book it with.
  await alice.library(
    'POST',
    `/workspaces/${team.workspace.id}/nodes`,
    { resource_id: microscopeId, position: 2 },
    org,
  );
  const instrumentTime = await alice.library<{ id: string; name: string }>(
    'POST',
    '/booking-types',
    {
      workspace_id: team.workspace.id,
      name: 'Instrument time',
      approval: 'none',
      granularity: 'day',
      color: '#0d9488',
    },
    org,
  );

  // "Listed people only" on Qualified, added on the type's page.
  await page.goto(`/o/${org}/admin/advanced/workspaces/${team.workspace.id}/booking-types/${instrumentTime.id}`);
  await expect(heading(page)).toHaveText(instrumentTime.name);
  await choose(page.getByLabel(t('app.rules.newRule'), { exact: true }), { value: 'allowed_users' });
  await page.getByRole('button', { name: t('app.rules.add'), exact: true }).click();
  const rule = page.getByRole('group', {
    name: t('app.rules.row', { n: 1, kind: t('app.rules.kind.allowed_users') }),
  });
  await expectChosen(rule.getByLabel(t('app.rules.allowedField'), { exact: true }), { value: 'qualified' });
  await page.getByRole('button', { name: t('app.save'), exact: true }).click();
  await expect(page.getByText(t('app.admin.saved'))).toBeVisible();
  const stored = await alice.library<{ rules: unknown[] }>(
    'GET',
    `/booking-types/${instrumentTime.id}`,
    undefined,
    org,
  );
  expect(stored.rules).toEqual([
    // `resource_ids` empty: the type's own rule, for every resource it books (M10 spec §3.7).
    { kind: 'allowed_users', field: 'qualified', if_empty: 'anyone', on_violation: 'reject', resource_ids: [] },
  ]);

  // Alice is listed: she books it.
  const monday = mondayIn(WEEKS[project] ?? 8);
  const [tuesday, wednesday, thursday] = [addDays(monday, 1), addDays(monday, 2), addDays(monday, 3)];
  const booked = await alice.libraryResponse(
    'POST',
    '/bookings',
    {
      booking_type_id: instrumentTime.id,
      start: `${monday}T00:00:00Z`,
      end: `${tuesday}T00:00:00Z`,
      resources: [{ resource_id: microscopeId }],
    },
    org,
  );
  expect(booked.status(), await booked.text()).toBe(201);

  // Bob isn't: the form marks the microscope, never turning it off, and his booking is refused with the reason.
  const bobs = await browser.newContext({ baseURL, locale, viewport });
  const bob = await bobs.newPage();
  await watch(bob);
  await signIn(bob, PEOPLE.bob, t);
  await bob.goto(`/o/${org}/w/${team.workspace.id}?view=timeline&scale=week&date=${wednesday}`);
  await drawDays(bob, microscope, wednesday, thursday);
  const form = bob.locator('os-timeline dialog.os-sheet os-booking-form');
  await expect(form.locator('h2')).toHaveText(t('ui.form.new_title'));
  await form.locator('select[name="type"]').selectOption({ label: instrumentTime.name });
  const option = form.locator('.osf-option').filter({ hasText: microscope });
  await expect(option.locator('.osf-refused')).toHaveText(t('ui.form.refused_reject'));
  await expect(option.locator('input')).toBeEnabled();
  await expect(option.locator('input')).toBeChecked();
  const written = bob.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/v1/bookings' &&
      !new URL(response.url()).searchParams.has('dry_run'),
  );
  await form.locator('[name="save"]').click();
  const response = await written;
  expect(response.status(), await response.text()).toBe(422);
  await expect(form.getByText(REFUSED[language](microscope))).toBeVisible();
  await bobs.close();
});
