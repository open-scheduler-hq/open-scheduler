/**
 * The organization's admin screens in the browser (M7 spec §1.4 done-when 14): Alice invites
 * Hank from the Members page, adds the preset roles, puts Hank in a new group and gives the group a role in a
 * workspace, all through the screens; Hank then books in it. Ivy, who holds only `tenant.admin`, can't put herself in
 * a group whose role gives more.
 */

import { openFromMenu, openSection } from './admin';
import {
  asPerson,
  e2ePersonType,
  invite,
  linkIn,
  mails,
  PEOPLE,
  personFor,
  readSeed,
  seedWorkspace,
  signedIn,
} from './api';
import { bookToday } from './booking';
import { choose } from './controls';
import { expect, test, watch } from './fixtures';
import { measured } from './look';
import { tagOf } from './products';
import { signIn } from './session';
import { textsOf } from './texts';

const t = textsOf('en');

test('Alice invites Hank, gives his group a role, and Hank books', async ({ page, browser }) => {
  test.slow();
  const retry = test.info().retry;
  const hank = personFor('hank', retry);
  const organization = readSeed().organization;
  const alice = await signedIn(PEOPLE.alice);
  const team = await seedWorkspace(alice, organization, `admin ${retry + 1}`, null, { approval: 'none' });
  const before = (await mails(page.request, hank.email)).length;

  await signIn(page, PEOPLE.alice, t);
  await openFromMenu(page, PEOPLE.alice, 'app.shell.administration', t);
  await expect(page).toHaveURL(new RegExp(`/o/${organization}/admin/organization$`));

  // Members: the invitation is emailed; Hank signs up through its link, in a browser of his own.
  await openSection(page, 'app.admin.title', 'app.admin.members', t);
  await page.getByRole('button', { name: t('app.invitations.new'), exact: true }).click();
  const inviting = page.getByRole('dialog', { name: t('app.invitations.new') });
  await inviting.getByLabel(t('app.invitations.email'), { exact: true }).fill(hank.email);
  await inviting.getByRole('button', { name: t('app.invitations.invite'), exact: true }).click();
  await expect(inviting).toBeHidden();
  await expect(page.getByText(t('app.invitations.emailed', { email: hank.email }))).toBeVisible();
  await expect.poll(async () => (await mails(page.request, hank.email)).length, { timeout: 20_000 }).toBe(before + 1);
  const link = linkIn((await mails(page.request, hank.email)).at(-1)?.text ?? '', '/invitation');
  const hankContext = await browser.newContext({ locale: 'en-US', timezoneId: 'UTC' });
  const hankPage = await hankContext.newPage();
  await watch(hankPage);
  await hankPage.goto(link);
  await hankPage.getByLabel(t('app.signUp.name')).fill(hank.name);
  await hankPage.getByLabel(t('app.signIn.password'), { exact: true }).fill(hank.password);
  await hankPage.getByRole('button', { name: t('app.invitation.join'), exact: true }).click();
  await expect(hankPage).toHaveURL(new RegExp(`/o/${organization}$`));

  // His row in the workspace, through the API (the workspace screens are part H's).
  const hankId = (await signedIn(hank)).userId;
  const person = await e2ePersonType(alice, organization);
  const resource = await alice.library<{ id: string }>(
    'POST',
    '/resources',
    { resource_type_id: person.id, name: hank.name, user_id: hankId },
    organization,
  );
  await alice.library(
    'POST',
    `/workspaces/${team.workspace.id}/nodes`,
    { resource_id: resource.id, position: 1 },
    organization,
  );

  // Roles: the presets are there.
  await openSection(page, 'app.admin.title', 'app.admin.roles', t);
  await page.getByRole('button', { name: t('app.roles.presets'), exact: true }).click();
  await expect(
    page.getByRole('table', { name: t('app.admin.roles') }).getByRole('link', { name: 'Member', exact: true }),
  ).toBeVisible();

  // Groups: a new one, Hank in it through the picker, and the member preset in the workspace.
  const crew = `Crew ${retry + 1}`;
  await openSection(page, 'app.admin.title', 'app.admin.groups', t);
  await page.getByRole('button', { name: t('app.groups.new'), exact: true }).click();
  await page.getByLabel(t('app.groups.name'), { exact: true }).fill(crew);
  await page.getByRole('button', { name: t('app.groups.create'), exact: true }).click();
  // The list stays, with the new group in it and the focus on it.
  await expect(page.getByText(t('app.groups.created', { name: crew }))).toBeVisible();
  const made = page.getByRole('link', { name: crew, exact: true });
  await expect(made).toBeFocused();
  await expect(made).toBeInViewport();
  await made.click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(crew);
  await page.getByRole('button', { name: t('app.groups.addMembers'), exact: true }).click();
  const adding = page.getByRole('dialog', { name: t('app.groups.addMembers') });
  const finder = adding.getByRole('combobox');
  await finder.fill(hank.name);
  const option = page.getByRole('option', { name: hank.name, exact: true });
  await expect(option).toBeVisible();
  // The list opens below the whole field, so its label, what is typed and the line under it stay in sight.
  const field = await finder.locator('xpath=ancestor::*[contains(@class, "field")][1]').boundingBox();
  const list = await page.getByRole('listbox').boundingBox();
  expect(list?.y).toBeGreaterThanOrEqual((field?.y ?? 0) + (field?.height ?? 0) - 1);
  await option.click();
  await adding.getByRole('button', { name: t('app.assignments.submit'), exact: true }).click();
  await expect(page.getByRole('list', { name: t('app.groups.membersOf') })).toContainText(hank.name);
  await page.getByRole('button', { name: t('app.groups.giveRole'), exact: true }).click();
  const give = page.getByRole('dialog', { name: t('app.groups.giveRole') });
  await choose(give.getByLabel(t('app.assignments.role'), { exact: true }), 'Member');
  await choose(give.getByLabel(t('app.assignments.where'), { exact: true }), team.workspace.name);
  await give.getByRole('button', { name: t('app.assignments.submit'), exact: true }).click();
  const roles = page.getByRole('table', { name: t('app.groups.rolesOf') });
  await expect(roles.getByRole('row').filter({ hasText: team.workspace.name })).toContainText('Member');

  // Hank books today in the workspace.
  await hankPage.goto(`${new URL(page.url()).origin}/o/${organization}/w/${team.workspace.id}?view=list`);
  await expect(hankPage.getByRole('heading', { level: 1 })).toHaveText(team.workspace.name);
  const { booking } = await bookToday(hankPage, hank.name);
  expect(booking.workspace_id).toBe(team.workspace.id);
  await hankContext.close();
});

test("Ivy, who holds only tenant.admin, can't put herself in a group that gives more", async ({ page }) => {
  test.slow();
  const retry = test.info().retry;
  const ivy = personFor('ivy', retry);
  const organization = readSeed().organization;
  const alice = await signedIn(PEOPLE.alice);
  const ivyId = await invite(alice, organization, ivy);
  const peopleAdmin = await alice.library<{ id: string }>(
    'POST',
    '/roles',
    { name: `People admin ${retry + 1}`, permissions: ['tenant.admin'] },
    organization,
  );
  await alice.library(
    'POST',
    '/role-assignments',
    { role_id: peopleAdmin.id, principal: { kind: 'user', id: ivyId }, workspace_id: null },
    organization,
  );
  const presets = await alice.library<{ id: string; preset: string | null }[]>(
    'POST',
    '/roles/presets',
    undefined,
    organization,
  );
  const approver = presets.find((role) => role.preset === 'approver');
  if (!approver) throw new Error('no approver preset');
  const group = await alice.app<{ id: string; name: string }>(
    'POST',
    '/organization/groups',
    { name: `Approvers ${retry + 1}` },
    organization,
  );
  await alice.library(
    'POST',
    '/role-assignments',
    { role_id: approver.id, principal: { kind: 'group', id: group.id }, workspace_id: null },
    organization,
  );

  await signIn(page, ivy, t);
  await page.goto(`/o/${organization}/admin/groups/${group.id}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(group.name);
  await page.getByRole('button', { name: t('app.groups.addMembers'), exact: true }).click();
  const adding = page.getByRole('dialog', { name: t('app.groups.addMembers') });
  await adding.getByRole('combobox').fill(ivy.name);
  await page.getByRole('option', { name: ivy.name, exact: true }).click();
  await adding.getByRole('button', { name: t('app.assignments.submit'), exact: true }).click();
  await expect(adding.getByRole('alert')).toContainText(t('app.admin.giveOnlyYours'));
  const groups = await alice.app<{ items: { id: string; member_ids: string[] }[] }>(
    'GET',
    '/organization/groups',
    undefined,
    organization,
  );
  expect(groups.items.find((item) => item.id === group.id)?.member_ids).toEqual([]);
});

test('the invitations fit beside the administration’s navigation, also with roles in the whole organization', async ({
  page,
}, info) => {
  await signIn(page, PEOPLE.alice, t);
  const alice = await asPerson(page);
  const { id } = await alice.app<{ id: string }>('POST', '/organizations', { name: `Invited ${tagOf('en', info)}` });
  const roles = await alice.library<{ id: string }[]>('POST', '/roles/presets', undefined, id);
  await alice.app(
    'POST',
    '/organization/invitations',
    {
      email: 'a.rather.long.address@subsidiary.company.example',
      roles: roles.slice(0, 2).map((role) => ({ role_id: role.id, workspace_id: null })),
    },
    id,
  );
  await measured(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/o/${id}/admin/members`);
  await expect(page.getByRole('table', { name: t('app.invitations.title') }).getByRole('listitem')).toHaveCount(2);
  expect(await page.evaluate(() => window.__osLook.squeezed())).toEqual([]);
});
