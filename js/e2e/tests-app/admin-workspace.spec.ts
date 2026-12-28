/**
 * A workspace's admin sections in the browser (M7 spec §1.4 done-when 15): Alice
 * makes a workspace, a resource type with a custom field, a calendar with Germany's holidays and three resources on
 * it (one is Mia's), each in a dialog over its list; arranges them in the workspace's tree (a group with two, one at the
 * top, one moved there by dragging), makes a booking type that needs approval, a quota of 25 days a year per resource, a
 * blocked period, and
 * gives Mia the member role on the workspace's Assignments section. Mia books today on her row; the booking is
 * requested, and Alice's balances show for Mia's resource what the API answers. Mia's dry runs count the working days
 * around Christmas without its holidays, and one inside the blocked period is refused. Then Noah, an administrator of
 * one workspace only, opens Administration: only Workspaces, that workspace's sections, and not the members.
 */
import type { Page } from '@playwright/test';
import { closedSaying, openedOver, openFromMenu, openSection, wrappedHeaders } from './admin';
import { every, invite, PEOPLE, personFor, readSeed, signedIn } from './api';
import { bookToday } from './booking';
import { choicesOf, choose, expectDay, setDay } from './controls';
import { expect, test } from './fixtures';
import { signIn } from './session';
import { textsOf } from './texts';

const t = textsOf('en');
const AREA = 'app.admin.title';
const ZONE = 'Europe/Berlin';

interface Node {
  id: string;
  parent_id: string | null;
  resource_id: string | null;
  label: string | null;
  position: number;
}

function heading(page: Page) {
  return page.getByRole('heading', { level: 1 });
}

/** The workspace's administration, at its settings. */
async function expectSettingsOf(page: Page, workspace: string): Promise<void> {
  await expect(page.getByRole('navigation', { name: workspace, exact: true })).toBeVisible();
  await expect(heading(page)).toHaveText(t('app.workspaceAdmin.settings'));
}

/** Opens the workspace's section `label` from its own navigation (named after the workspace). */
async function openWorkspaceSection(page: Page, workspace: string, label: string): Promise<void> {
  await page
    .getByRole('navigation', { name: workspace, exact: true })
    .getByRole('link', { name: t(label) })
    .click();
  await expect(heading(page)).toHaveText(t(label));
}

/** Today in `zone`, as `YYYY-MM-DD`. */
function todayIn(zone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(new Date());
}

/** The first year from next year on whose December 25 falls on a Monday to Thursday. */
function christmasYear(): number {
  let year = new Date().getUTCFullYear() + 1;
  while (![1, 2, 3, 4].includes(new Date(Date.UTC(year, 11, 25)).getUTCDay())) year += 1;
  return year;
}

/** Berlin's midnight starting `day` (winter: UTC+1). */
function berlinMidnight(day: string): string {
  return `${day}T00:00:00+01:00`;
}

test('Alice sets a workspace up on its sections, Mia books in it, and the quota counts Germany’s holidays', async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000);
  const retry = test.info().retry;
  const run = retry + 1;
  const organization = readSeed().organization;
  const alice = await signedIn(PEOPLE.alice);
  const mia = personFor('mia', retry);
  await invite(alice, organization, mia);
  const presets = await alice.library<{ id: string; name: string; preset: string | null }[]>(
    'POST',
    '/roles/presets',
    undefined,
    organization,
  );
  const member = presets.find((role) => role.preset === 'member');
  if (!member) throw new Error('no member preset');
  const workspaceName = `Leave planner ${run}`;
  const typeName = `Desk ${run}`;
  const calendarName = `Germany ${run}`;
  const [deskA, deskB, miaDesk] = [`Desk ${run}A`, `Desk ${run}B`, `${mia.name} desk ${run}`];
  const groupName = `Window side ${run}`;
  const leave = `Leave ${run}`;
  const quotaName = `Leave days ${run}`;
  const closing = `Closing ${run}`;
  const year = christmasYear();

  await signIn(page, PEOPLE.alice, t);
  await page.goto(`/o/${organization}/admin/organization`);

  // The workspace, in Berlin.
  await openSection(page, AREA, 'app.admin.workspaces', t);
  await page.getByRole('link', { name: t('app.adminWorkspaces.new'), exact: true }).click();
  await page.getByLabel(t('app.adminWorkspaces.name'), { exact: true }).fill(workspaceName);
  await choose(page.getByLabel(t('app.adminWorkspaces.timeZone'), { exact: true }), { value: ZONE });
  await page.getByRole('button', { name: t('app.adminWorkspaces.create'), exact: true }).click();
  await expectSettingsOf(page, workspaceName);
  const workspaceId = new URL(page.url()).pathname.split('/').at(-1) ?? '';

  // A resource type with a custom field, and a calendar with Germany's public holidays (Monday to Friday by default).
  await openSection(page, AREA, 'app.admin.resourceTypes', t);
  await page.getByRole('link', { name: t('app.resourceTypes.new'), exact: true }).click();
  const newType = await openedOver(page, t('app.resourceTypes.new'));
  await newType.getByLabel(t('app.resourceTypes.name'), { exact: true }).fill(typeName);
  await newType.getByRole('button', { name: t('app.fieldDefs.add'), exact: true }).click();
  await newType
    .getByRole('group', { name: t('app.fieldDefs.row', { n: 1 }) })
    .getByLabel(t('app.fieldDefs.label'), { exact: true })
    .fill('Room');
  await newType.getByRole('button', { name: t('app.resourceTypes.create'), exact: true }).click();
  await closedSaying(page, t('app.admin.added', { name: typeName }));
  await expect(page.getByRole('link', { name: typeName, exact: true })).toBeFocused();
  await openSection(page, AREA, 'app.admin.calendars', t);
  await page.getByRole('link', { name: t('app.calendars.new'), exact: true }).click();
  const newCalendar = await openedOver(page, t('app.calendars.new'));
  await newCalendar.getByLabel(t('app.calendars.name'), { exact: true }).fill(calendarName);
  await choose(newCalendar.getByLabel(t('app.calendars.timeZone'), { exact: true }), { value: ZONE });
  await newCalendar.getByRole('button', { name: t('app.calendars.addHolidays'), exact: true }).click();
  await choose(
    newCalendar
      .getByRole('group', { name: t('app.calendars.holidayRow', { n: 1 }) })
      .getByLabel(t('app.calendars.country'), { exact: true }),
    { value: 'DE' },
  );
  await newCalendar.getByRole('button', { name: t('app.calendars.create'), exact: true }).click();
  await closedSaying(page, t('app.admin.added', { name: calendarName }));

  // Three resources on that calendar; the third is Mia's.
  await openSection(page, AREA, 'app.admin.resources', t);
  for (const name of [deskA, deskB, miaDesk]) {
    await page.getByRole('link', { name: t('app.resources.new'), exact: true }).click();
    const form = await openedOver(page, t('app.resources.new'));
    await choose(form.getByLabel(t('app.resources.type'), { exact: true }), typeName);
    await form.getByLabel(t('app.resources.name'), { exact: true }).fill(name);
    await choose(form.getByLabel(t('app.resources.calendar'), { exact: true }), calendarName);
    if (name === miaDesk) {
      await form.getByRole('combobox', { name: t('app.resources.findPerson') }).fill(mia.name);
      await page.getByRole('option', { name: mia.name, exact: true }).click();
    }
    await form.getByRole('button', { name: t('app.resources.create'), exact: true }).click();
    await closedSaying(page, t('app.admin.added', { name }));
  }

  // The tree: two desks and a group at the top, the second desk added into the group, the first dragged before it.
  await page.goto(`/o/${organization}/admin/advanced/workspaces/${workspaceId}`);
  await expectSettingsOf(page, workspaceName);
  await openWorkspaceSection(page, workspaceName, 'app.workspaceAdmin.tree');
  const addResources = async (names: readonly string[], under?: string) => {
    await page.getByRole('button', { name: t('app.tree.addResources'), exact: true }).click();
    const form = await openedOver(page, t('app.tree.addResources'));
    if (under) await choose(form.getByLabel(t('app.tree.place'), { exact: true }), { value: under });
    for (const name of names) {
      await form.getByRole('combobox', { name: t('app.tree.findResource') }).fill(name);
      await page.getByRole('option', { name, exact: true }).click();
      await expect(form.getByRole('button', { name: t('app.tree.leaveOut', { name }), exact: true })).toBeVisible();
    }
    await form.getByRole('button', { name: t('app.tree.addIt'), exact: true }).click();
  };
  // Two at once, then a group, and one more in it.
  await addResources([deskA, miaDesk]);
  await closedSaying(page, 'Added 2 resources.');
  await page.getByRole('button', { name: t('app.tree.addGroup'), exact: true }).click();
  const addGroup = await openedOver(page, t('app.tree.addGroup'));
  await addGroup.getByLabel(t('app.tree.groupName'), { exact: true }).fill(groupName);
  // Back would leave the whole page here, as this dialog has no address: it asks first.
  await page.goBack();
  await expect(addGroup.getByText(t('app.discard.question'))).toBeVisible();
  await addGroup.getByRole('button', { name: t('app.discard.no'), exact: true }).click();
  await expect(addGroup.getByLabel(t('app.tree.groupName'), { exact: true })).toHaveValue(groupName);
  await addGroup.getByRole('button', { name: t('app.tree.addIt'), exact: true }).click();
  await closedSaying(page, t('app.admin.added', { name: groupName }));
  const added = await alice.library<Node[]>('GET', `/workspaces/${workspaceId}/nodes`, undefined, organization);
  await addResources([deskB], added.find((node) => node.label === groupName)?.id ?? '');
  await closedSaying(page, t('app.admin.added', { name: deskB }));
  const entry = (name: string) =>
    page.locator('.tree-entry', { has: page.locator('.tree-name', { hasText: new RegExp(`^${name}$`) }) });
  // In steps, as a hand does: starting the drag shows the drop targets and moves no entry, so the
  // place a hand aimed at before it pressed is still the place it drops on.
  const tops = () =>
    page.locator('.tree-entry').evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().top));
  await expect(page.locator('.tree-entry')).toHaveCount(4); // the last one added is drawn before measuring
  const before = await tops();
  await entry(deskA).locator('.tree-name').hover();
  await page.mouse.down();
  const box = await entry(deskA).locator('.tree-name').boundingBox();
  await page.mouse.move((box?.x ?? 0) + 10, (box?.y ?? 0) + 10, { steps: 3 });
  await expect(page.getByText(t('app.tree.atEnd'), { exact: true })).toBeVisible();
  await expect(page.getByText(t('app.tree.into', { name: groupName }), { exact: true })).toBeVisible();
  expect(await tops()).toEqual(before);
  await entry(deskB).locator('.tree-name').hover();
  await expect(entry(deskB)).toHaveClass(/drop-over/);
  await expect(page.locator('.drop-over')).toHaveCount(1);
  await page.mouse.up();
  await expect(page.getByText(t('app.tree.moved', { name: deskA }), { exact: true })).toBeVisible();
  const nodes = await alice.library<Node[]>('GET', `/workspaces/${workspaceId}/nodes`, undefined, organization);
  const resources = await every<{ id: string; name: string }>(alice, '/resources?limit=1000', organization);
  const idOf = (name: string) => resources.find((resource) => resource.name === name)?.id;
  const group = nodes.find((node) => node.label === groupName);
  const under = (parent: string | null) =>
    nodes
      .filter((node) => node.parent_id === parent)
      .sort((one, other) => one.position - other.position)
      .map((node) => node.label ?? node.resource_id);
  expect(under(null)).toEqual([idOf(miaDesk), groupName]);
  expect(under(group?.id ?? '')).toEqual([idOf(deskA), idOf(deskB)]);

  // A booking type that needs approval, in whole days.
  await openWorkspaceSection(page, workspaceName, 'app.workspaceAdmin.bookingTypes');
  await page.getByRole('link', { name: t('app.bookingTypes.new'), exact: true }).click();
  const newLeave = await openedOver(page, t('app.bookingTypes.new'));
  await newLeave.getByLabel(t('app.bookingTypes.name'), { exact: true }).fill(leave);
  await newLeave.getByLabel(t('app.bookingTypes.approval'), { exact: true }).check();
  await choose(newLeave.getByLabel(t('app.bookingTypes.granularity'), { exact: true }), { value: 'day' });
  await newLeave.getByRole('button', { name: t('app.bookingTypes.create'), exact: true }).click();
  await closedSaying(page, t('app.admin.added', { name: leave }));

  // A quota of 25 days a year for each resource, counting that type.
  await openWorkspaceSection(page, workspaceName, 'app.workspaceAdmin.quotas');
  await page.getByRole('link', { name: t('app.quotas.new'), exact: true }).click();
  const newQuota = await openedOver(page, t('app.quotas.new'));
  await newQuota.getByLabel(t('app.quotas.name'), { exact: true }).fill(quotaName);
  await newQuota
    .getByRole('group', { name: t('app.quotas.bookingTypes') })
    .getByLabel(leave, { exact: true })
    .check();
  await choose(newQuota.getByLabel(t('app.quotas.per'), { exact: true }), { value: 'resource' });
  await newQuota.getByLabel(t('app.quotas.allowance'), { exact: true }).fill('25');
  await newQuota.getByRole('button', { name: t('app.quotas.create'), exact: true }).click();
  await closedSaying(page, t('app.admin.added', { name: quotaName }));
  await page.getByRole('link', { name: quotaName, exact: true }).click();
  await expect(heading(page)).toHaveText(quotaName);
  const quotaId = new URL(page.url()).pathname.split('/').at(-1) ?? '';

  // A blocked period: five whole days in November of that year, for every type and entry.
  await openWorkspaceSection(page, workspaceName, 'app.workspaceAdmin.blockedPeriods');
  await page.getByRole('link', { name: t('app.blocked.new'), exact: true }).click();
  const newPeriod = await openedOver(page, t('app.blocked.new'));
  await newPeriod.getByLabel(t('app.blocked.name'), { exact: true }).fill(closing);
  await expect(newPeriod.getByLabel(t('app.blocked.allDay'), { exact: true })).toBeChecked();
  await setDay(newPeriod.getByLabel(t('app.blocked.firstDay'), { exact: true }), `${year}-11-06`);
  await setDay(newPeriod.getByLabel(t('app.blocked.lastDay'), { exact: true }), `${year}-11-10`);
  await newPeriod.getByRole('button', { name: t('app.blocked.create'), exact: true }).click();
  await closedSaying(page, t('app.admin.added', { name: closing }));
  // Opened again, the times follow the days when "All day" is unticked, and the days come back when it's ticked
  // (nothing saved): a browser blanks a reused input whose type changes.
  await page.getByRole('link', { name: closing, exact: true }).click();
  const period = await openedOver(page, t('app.editNamed', { name: closing }));
  await period.getByLabel(t('app.blocked.allDay'), { exact: true }).uncheck();
  await expectDay(period.getByLabel(t('app.blocked.start'), { exact: true }), `${year}-11-06T00:00`);
  await expectDay(period.getByLabel(t('app.blocked.end'), { exact: true }), `${year}-11-11T00:00`);
  await period.getByLabel(t('app.blocked.allDay'), { exact: true }).check();
  await expectDay(period.getByLabel(t('app.blocked.firstDay'), { exact: true }), `${year}-11-06`);
  await expectDay(period.getByLabel(t('app.blocked.lastDay'), { exact: true }), `${year}-11-10`);
  await period.getByRole('button', { name: t('app.cancel'), exact: true }).click();
  await period.getByRole('button', { name: t('app.discard.yes'), exact: true }).click();
  await expect(period).toHaveCount(0);

  // Mia gets the member role in this workspace.
  await openWorkspaceSection(page, workspaceName, 'app.workspaceAdmin.assignments');
  await page.getByRole('button', { name: t('app.assignments.add'), exact: true }).click();
  const give = page.getByRole('dialog', { name: t('app.assignments.add') });
  await expect(give.getByLabel(t('app.assignments.where'), { exact: true })).toHaveCount(0);
  await choose(give.getByLabel(t('app.assignments.role'), { exact: true }), member.name);
  await choose(give.getByLabel(t('app.assignments.who'), { exact: true }), { value: 'user' });
  await give.getByRole('combobox', { name: t('app.assignments.member'), exact: true }).fill(mia.name);
  await page.getByRole('option', { name: mia.name, exact: true }).click();
  await give.getByRole('button', { name: t('app.assignments.submit'), exact: true }).click();
  await expect(page.getByText(t('app.assignments.added'), { exact: true })).toBeVisible();
  const assignments = page.getByRole('table', { name: t('app.workspaceAdmin.assignments') });
  await expect(assignments.getByRole('row').filter({ hasText: mia.name })).toContainText(member.name);

  // Mia books today on her row: it needs approval.
  const miaContext = await browser.newContext({ locale: 'en-US', timezoneId: 'UTC' });
  try {
    const miaPage = await miaContext.newPage();
    await signIn(miaPage, mia, t);
    await miaPage.goto(`/o/${organization}/w/${workspaceId}?view=list`);
    const { booking } = await bookToday(miaPage, miaDesk);
    expect(booking.status).toBe('requested');
  } finally {
    await miaContext.close();
  }

  // Alice's balances show for Mia's desk what the API answers (0 on a weekend or a holiday).
  const today = todayIn(ZONE);
  const balances = await alice.library<{ items: { subject: string; requested: number }[] }>(
    'GET',
    `/quotas/${quotaId}/balances?date=${today}`,
    undefined,
    organization,
  );
  const requested = balances.items.find((balance) => balance.subject === idOf(miaDesk))?.requested;
  expect(requested).toBeDefined();
  await page.goto(`/o/${organization}/admin/advanced/workspaces/${workspaceId}/quotas/${quotaId}`);
  await expect(heading(page)).toHaveText(quotaName);
  await expectDay(page.getByLabel(t('app.quotas.on'), { exact: true }), today);
  // Every header of the balances on one line, never broken inside a word, and the numbers right-aligned.
  const balancesTable = page.getByRole('table', { name: t('app.quotas.balances') });
  expect(await wrappedHeaders(balancesTable)).toEqual([]);
  await expect(balancesTable.locator(`td[data-label="${t('app.quotas.balance.allowance')}"]`).first()).toHaveCSS(
    'text-align',
    'right',
  );
  const row = page.getByRole('row').filter({ has: page.getByRole('rowheader', { name: miaDesk, exact: true }) });
  await expect(row.locator(`td[data-label="${t('app.quotas.balance.requested')}"]`)).toHaveText(
    new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 }).format(requested ?? -1),
  );

  // Mia's dry runs: December 21 to 27 uses that range's weekdays other than Christmas and Boxing Day; a day in the
  // blocked period is refused.
  const asMia = await signedIn(mia);
  const weekdays = [21, 22, 23, 24, 25, 26, 27].filter(
    (day) => ![0, 6].includes(new Date(Date.UTC(year, 11, day)).getUTCDay()),
  );
  const working = weekdays.filter((day) => day !== 25 && day !== 26);
  expect(working.length).toBeLessThan(weekdays.length);
  const types = await every<{ id: string; name: string }>(
    alice,
    `/booking-types?workspace_id=${workspaceId}&limit=100`,
    organization,
  );
  const typeId = types.find((type) => type.name === leave)?.id;
  const dryRun = (first: string, after: string) =>
    asMia.libraryResponse(
      'POST',
      '/bookings?dry_run=true',
      {
        booking_type_id: typeId,
        start: berlinMidnight(first),
        end: berlinMidnight(after),
        resources: [{ resource_id: idOf(miaDesk) }],
      },
      organization,
    );
  const christmas = await dryRun(`${year}-12-21`, `${year}-12-28`);
  expect(christmas.status(), await christmas.text()).toBe(200);
  const usage = ((await christmas.json()) as { usage: { quota_id: string; amount: number }[] }).usage;
  expect(usage.filter((item) => item.quota_id === quotaId).map((item) => item.amount)).toEqual([working.length]);
  const blocked = await dryRun(`${year}-11-07`, `${year}-11-08`);
  expect(blocked.status(), await blocked.text()).toBe(422);
  const refusal = (await blocked.json()) as { errors: { code: string }[] };
  expect(refusal.errors.map((error) => error.code)).toContain('booking.blocked');
});

test('an administrator of one workspace sees only Workspaces, that workspace’s sections, and not the members', async ({
  page,
}) => {
  test.slow();
  const retry = test.info().retry;
  const organization = readSeed().organization;
  const alice = await signedIn(PEOPLE.alice);
  const noah = personFor('noah', retry);
  const noahId = await invite(alice, organization, noah);
  const workspace = await alice.library<{ id: string; name: string }>(
    'POST',
    '/workspaces',
    { name: `Noah’s lab ${retry + 1}`, time_zone: ZONE },
    organization,
  );
  const presets = await alice.library<{ id: string; preset: string | null }[]>(
    'POST',
    '/roles/presets',
    undefined,
    organization,
  );
  const admin = presets.find((role) => role.preset === 'admin');
  if (!admin) throw new Error('no admin preset');
  await alice.library(
    'POST',
    '/role-assignments',
    { role_id: admin.id, principal: { kind: 'user', id: noahId }, workspace_id: workspace.id },
    organization,
  );

  await signIn(page, noah, t);
  await openFromMenu(page, noah, 'app.shell.administration', t);
  await expect(heading(page)).toHaveText(t('app.admin.workspaces'));
  const area = page.getByRole('navigation', { name: t(AREA), exact: true });
  await expect(area.getByRole('link')).toHaveText([t('app.admin.workspaces')]);
  await page.getByRole('main').getByRole('link', { name: workspace.name, exact: true }).click();
  await expectSettingsOf(page, workspace.name);
  for (const label of [
    'app.workspaceAdmin.tree',
    'app.workspaceAdmin.bookingTypes',
    'app.workspaceAdmin.quotas',
    'app.workspaceAdmin.blockedPeriods',
    'app.workspaceAdmin.assignments',
    'app.workspaceAdmin.data',
    'app.workspaceAdmin.settings',
  ]) {
    await openWorkspaceSection(page, workspace.name, label);
    if (label === 'app.workspaceAdmin.assignments') {
      await page.getByRole('button', { name: t('app.assignments.add'), exact: true }).click();
      const giving = page.getByRole('dialog', { name: t('app.assignments.add') });
      const who = giving.getByLabel(t('app.assignments.who'), { exact: true });
      expect(await choicesOf(who)).toEqual([t('app.assignments.kindUser'), t('app.names.everyone')]);
      await giving.getByRole('button', { name: t('app.cancel'), exact: true }).click();
      await expect(giving).toBeHidden();
    }
    if (label === 'app.workspaceAdmin.data') {
      await expect(page.getByRole('form', { name: t('app.data.bookings') })).toBeVisible();
      await expect(page.getByLabel(t('app.data.workspace'), { exact: true })).toHaveCount(0);
    }
  }
  await page.goto(`/o/${organization}/admin/members`);
  await expect(page.getByText(t('app.admin.onlyAdmins'), { exact: true })).toBeVisible();
});
