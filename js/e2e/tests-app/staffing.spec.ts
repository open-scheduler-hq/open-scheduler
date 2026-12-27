/**
 * Staffing in the browser (M8 spec §7, done-when 8), in English and in German. Alice, the
 * organization's admin, makes a project type with a category, "May be tentative" and a 100-hour budget. Wendy (Xavier
 * in German) books it as tentative on the workspace's timeline: the bar is hatched, so is the calendar's entry, the
 * utilization strip shows its share, and a calendar feed says `STATUS:TENTATIVE`. Alice archives the type: the filter
 * panel no longer offers it, a new booking has no type to take, and the booking still shows.
 */
import { closedSaying, openedOver } from './admin';
import { addDays, invite, mondayIn, PEOPLE, type Person, personFor, readSeed, signedIn } from './api';
import { choose } from './controls';
import { expect, test, watch } from './fixtures';
import { signIn } from './session';
import { type Language, textsOf } from './texts';
import { barOf, drawDays, row, treeRows } from './timeline';

/** Each project's planner and week, so the two projects never share them. */
const CAST: Record<string, keyof typeof PEOPLE> = { chromium: 'wendy', german: 'xavier' };
const WEEKS: Record<string, number> = { chromium: 12, german: 13 };

interface Booking {
  id: string;
  tentative?: boolean;
}

test('a tentative allocation is hatched, counted apart and fed as tentative; an archived type takes no new ones', async ({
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
  const org = readSeed().organization;
  const who: Person = personFor(CAST[project] ?? 'wendy', info.retry);
  const monday = mondayIn(WEEKS[project] ?? 12);
  const [tuesday, wednesday] = [addDays(monday, 1), addDays(monday, 2)];
  const typeName = `Apollo ${project} ${run}`;

  // The workspace with its utilization strip, the planner's row, and the planner as a member.
  const alice = await signedIn(PEOPLE.alice);
  const workspace = await alice.library<{ id: string }>(
    'POST',
    '/workspaces',
    { name: `Projects ${project} ${run}`, time_zone: 'UTC', views: { utilization: 'percent' } },
    org,
  );
  const kind = await alice.library<{ id: string }>('POST', '/resource-types', { name: `Staff ${project} ${run}` }, org);
  const userId = await invite(alice, org, who);
  const person = await alice.library<{ id: string }>(
    'POST',
    '/resources',
    { resource_type_id: kind.id, name: who.name, capacity: 100, user_id: userId },
    org,
  );
  await alice.library('POST', `/workspaces/${workspace.id}/nodes`, { resource_id: person.id, position: 0 }, org);
  const roles = await alice.library<{ id: string; preset: string | null }[]>('POST', '/roles/presets', undefined, org);
  await alice.library(
    'POST',
    '/role-assignments',
    {
      role_id: roles.find((role) => role.preset === 'member')?.id ?? '',
      principal: { kind: 'user', id: userId },
      workspace_id: workspace.id,
    },
    org,
  );

  // Alice makes the project type in its editor: a category, "May be tentative", whole days at 50 %.
  await signIn(page, PEOPLE.alice, t);
  await page.goto(`/o/${org}/admin/advanced/workspaces/${workspace.id}/booking-types/new`);
  const editor = await openedOver(page, t('app.bookingTypes.new'));
  await editor.getByLabel(t('app.bookingTypes.name'), { exact: true }).fill(typeName);
  await editor.getByLabel(t('app.bookingTypes.tentative'), { exact: true }).check();
  await editor.getByLabel(t('app.bookingTypes.category'), { exact: true }).fill('Client work');
  await editor.getByLabel(t('app.bookingTypes.amount'), { exact: true }).fill('50');
  await choose(editor.getByLabel(t('app.bookingTypes.granularity'), { exact: true }), { value: 'day' });
  await editor.getByRole('button', { name: t('app.bookingTypes.create'), exact: true }).click();
  await closedSaying(page, t('app.admin.added', { name: typeName }));
  const madeType = page.getByRole('link', { name: typeName, exact: true });
  const typeId = (await madeType.getAttribute('href'))?.split('/').at(-1) ?? '';
  const stored = await alice.library<{ tentative: boolean; category: string | null }>(
    'GET',
    `/booking-types/${typeId}`,
    undefined,
    org,
  );
  expect([stored.tentative, stored.category]).toEqual([true, 'Client work']);

  // Its budget from its row: 100 hours, and opened again all of them left.
  const openBudget = async () => {
    const typeRow = page.getByRole('row').filter({ has: madeType });
    await typeRow.getByRole('button', { name: t('app.budget.title'), exact: true }).click();
    return openedOver(page, t('app.budget.of', { type: typeName }));
  };
  const newBudget = await openBudget();
  await newBudget.getByLabel(t('app.budget.hours'), { exact: true }).fill('100');
  await newBudget.getByRole('button', { name: t('app.budget.save'), exact: true }).click();
  await closedSaying(page, t('app.budget.saved', { type: typeName }));
  const budget = await openBudget();
  await expect(budget.getByRole('button', { name: t('app.budget.remove'), exact: true })).toBeVisible();
  await expect(budget).toContainText(/100\s*h/);
  await budget.getByRole('button', { name: t('app.cancel'), exact: true }).click();
  await expect(budget).toHaveCount(0);

  // The planner, on their own device, pencils themselves in on Tuesday and Wednesday.
  const theirs = await browser.newContext({ baseURL, locale, viewport });
  const their = await theirs.newPage();
  await watch(their);
  await signIn(their, who, t);
  await their.goto(`/o/${org}/w/${workspace.id}?view=timeline&scale=week&date=${tuesday}`);
  await expect(treeRows(their)).toHaveText([who.name]);
  await drawDays(their, who.name, tuesday, wednesday);
  const form = their.locator('os-timeline dialog.os-sheet os-booking-form');
  await expect(form.locator('h2')).toHaveText(t('ui.form.new_title'));
  await form.locator('[name="tentative"]').check();
  const written = their.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/v1/bookings' &&
      !new URL(response.url()).searchParams.has('dry_run'),
  );
  await form.locator('[name="save"]').click();
  const response = await written;
  expect(response.status(), await response.text()).toBe(201);
  const booking = (await response.json()) as Booking;
  expect(booking.tentative).toBe(true);
  await expect(barOf(their, booking.id)).toHaveClass(/os-tentative/);
  await expect((await row(their, who.name)).locator('.os-utilization .os-u-tentative').first()).toBeVisible();

  // The calendar view hatches it too.
  await their.goto(`/o/${org}/w/${workspace.id}?view=calendar&scale=week&date=${tuesday}`);
  await expect(their.locator(`os-calendar .b-cal-event-wrap[data-event-id="${booking.id}"]`).first()).toHaveClass(
    /os-tentative/,
  );
  // Whose bookings it shows stays over a reload: the address has them.
  await their.locator('os-calendar [name="resources"]').click();
  await their.locator('os-calendar .os-resource-picker').getByLabel(who.name, { exact: true }).check();
  await expect(their).toHaveURL(/[?&]resources=[0-9a-f-]{36}(&|$)/);
  await their.reload();
  await expect(their.locator('os-calendar [name="resources"]')).toContainText('(1)');
  await expect(their).toHaveURL(/[?&]resources=[0-9a-f-]{36}(&|$)/);

  // A calendar feed of the workspace says it's tentative.
  const planner = await signedIn(who);
  const feed = await planner.library<{ path: string }>(
    'POST',
    '/plugins/ics/feeds',
    { name: `Staffing ${project} ${run}`, workspace_ids: [workspace.id] },
    org,
  );
  const ics = await their.request.get(`/api${feed.path}`);
  expect(ics.status()).toBe(200);
  expect(await ics.text()).toContain('STATUS:TENTATIVE');

  // Alice archives the type.
  await madeType.click();
  const archiving = await openedOver(page, t('app.editNamed', { name: typeName }));
  await archiving.getByLabel(t('app.bookingTypes.archived'), { exact: true }).check();
  await archiving.getByRole('button', { name: t('app.save'), exact: true }).click();
  await closedSaying(page, t('app.admin.saved'));

  // The planner's booking still shows; the filter panel doesn't offer the type; a new booking has none to take.
  await their.goto(`/o/${org}/w/${workspace.id}?view=timeline&scale=week&date=${tuesday}`);
  await expect(barOf(their, booking.id)).toBeVisible();
  await their.locator('os-timeline [name="filter"]').click();
  await expect(their.locator('os-timeline .os-filter-panel')).toBeVisible();
  await expect(their.locator('os-timeline [name="filter-type"]')).toHaveCount(0);
  await expect(their.locator('os-timeline [name="filter-archived"]')).toHaveCount(1);
  await their.keyboard.press('Escape');
  await their.getByRole('button', { name: t('app.workspace.newBooking'), exact: true }).click();
  await expect(their.getByText(t('ui.form.noOpenType'))).toBeVisible();
  await theirs.close();
});
