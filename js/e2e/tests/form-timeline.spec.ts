/**
 * A bar opens `<os-booking-form>` (M5 spec §6) on each kind of grid (M2 spec §10.4): a day type's form shows the first
 * and last day included and no times, and saves whole days; a half-day type's offers morning and afternoon; other
 * types' times go on the type's grid, so what the form shows is what the server takes. Each test makes its own booking
 * through the API, in a week after the sample's that no other test uses.
 */
import { expect, test } from '@playwright/test';
import {
  type Booking,
  bar,
  center,
  create,
  DAY,
  discardChanges,
  drag,
  formField,
  open,
  openForm,
  PROJECTS_ROWS,
  row,
  saveForm,
  sheet,
  sheetForm,
  showWorkspace,
  treeRows,
  VACATION_ROWS,
  when,
} from './helpers';

/** Monday 2027-01-18 to Sunday: after the sample's weeks, the approvals tests' weeks and the year-end closing. */
const LATER_WEEK = 'locale=en&view=week&date=2027-01-18';

function instants(booking: Booking): [string, string] {
  return [new Date(booking.start).toISOString(), new Date(booking.end).toISOString()];
}

test('an allocation, a day type, shows its first and last day and no times, and saves whole days', async ({ page }) => {
  await open(page, LATER_WEEK);
  const allocation = await create(page, {
    workspace: 'Projects',
    type: 'Allocation',
    resource: 'Bob',
    start: '2027-01-17T23:00:00Z', // Monday to Friday in Berlin
    end: '2027-01-22T23:00:00Z',
    description: 'Project Borealis',
  });
  await showWorkspace(page, 'Projects', PROJECTS_ROWS);
  const form = await openForm(page, await bar(page, allocation, 'Bob'));
  const [start, end] = [when(form, 'start'), when(form, 'end')];
  await expect(start.date).toHaveValue('01/18/2027');
  await expect(end.date).toHaveValue('01/22/2027'); // Friday: the last day included
  await expect(start.time).toHaveCount(0);
  await expect(end.time).toHaveCount(0);
  await expect(start.half).toHaveCount(0);

  await end.date.press('Shift+ArrowDown'); // a day earlier: Thursday
  await expect(end.date).toHaveValue('01/21/2027');
  const saved = await saveForm(form, 'PATCH');
  await expect(sheet(page)).toHaveCount(0);
  // Monday's midnight to the midnight after Thursday, in Berlin.
  expect(instants(saved)).toEqual(['2027-01-17T23:00:00.000Z', '2027-01-21T23:00:00.000Z']);
});

test("a lab booking's start goes on its 30-minute grid, and it saves what the form shows", async ({ page }) => {
  await open(page, LATER_WEEK);
  const imaging = await create(page, {
    workspace: 'Lab equipment',
    type: 'Booking',
    resource: 'Microscope 1',
    start: '2027-01-18T08:00:00Z', // Monday 9:00 to 11:00 in Berlin
    end: '2027-01-18T10:00:00Z',
    description: 'Imaging in January',
  });
  await page.reload(); // the lab is the workspace on show: load it again with the new booking
  await expect(treeRows(page).first()).toBeVisible();
  const form = await openForm(page, await bar(page, imaging, 'Microscope 1'));
  const start = when(form, 'start');
  await expect(start.hour).toHaveValue('09');
  await start.time.locator('.b-icon-angle-right').click(); // the field steps 15 minutes; the grid takes 9:30
  await expect(form.locator('.osf-time[data-edge="start"] .osf-clock bry-time input').nth(1)).toHaveValue('30');
  await expect(start.time.locator('bry-time')).toHaveAttribute('aria-label', /^Start /); // named for its row; the rest is Bryntum's
  await expect(when(form, 'end').hour).toHaveValue('11'); // the end stays
  const saved = await saveForm(form, 'PATCH');
  expect(instants(saved)).toEqual(['2027-01-18T08:30:00.000Z', '2027-01-18T10:00:00.000Z']);
});

test('a half-day vacation offers morning and afternoon, and saves an afternoon start at noon', async ({ page }) => {
  await open(page, LATER_WEEK);
  const vacation = await create(page, {
    workspace: 'Vacation',
    type: 'Vacation',
    resource: 'Chris',
    start: '2027-01-17T23:00:00Z', // Monday and Tuesday in Berlin
    end: '2027-01-19T23:00:00Z',
    description: 'Two quiet days',
  });
  await showWorkspace(page, 'Vacation', VACATION_ROWS);
  const form = await openForm(page, await bar(page, vacation, 'Chris'));
  const [start, end] = [when(form, 'start'), when(form, 'end')];
  await expect(start.date).toHaveValue('01/18/2027');
  await expect(start.half).toHaveValue('am');
  await expect(end.date).toHaveValue('01/19/2027'); // Tuesday, the whole of it
  await expect(end.half).toHaveValue('pm');
  await expect(start.time).toHaveCount(0);

  await start.half.selectOption('pm');
  const saved = await saveForm(form, 'PATCH');
  // Monday noon to the midnight after Tuesday, in Berlin.
  expect(instants(saved)).toEqual(['2027-01-18T11:00:00.000Z', '2027-01-19T23:00:00.000Z']);
  expect(saved.status).toBe('requested');
});

test('Edit in the menu opens the form too, and Escape closes it without saving', async ({ page }) => {
  await open(page, LATER_WEEK);
  const imaging = await create(page, {
    workspace: 'Lab equipment',
    type: 'Booking',
    resource: 'Microscope 2',
    start: '2027-01-19T08:00:00Z', // Tuesday 9:00 to 10:00 in Berlin
    end: '2027-01-19T09:00:00Z',
    description: 'Opened from the menu',
  });
  await page.reload();
  await expect(treeRows(page).first()).toBeVisible();
  const target = await bar(page, imaging, 'Microscope 2');
  await target.click({ button: 'right' });
  await page.locator('os-timeline .b-menu').getByRole('menuitem', { name: 'Edit', exact: true }).click();
  const form = sheet(page).locator('os-booking-form');
  await expect(formField(form, 'description')).toHaveValue('Opened from the menu');
  await formField(form, 'description').fill('Not saved');
  await page.keyboard.press('Escape');
  await discardChanges(page);
  await expect(sheet(page)).toHaveCount(0);
  const reread = await page.request.get(`/scheduler/v1/bookings/${imaging.id}`);
  expect(((await reread.json()) as Booking).description).toBe('Opened from the menu');
});

test('in the dialog, Escape closes an open date picker and not the form, and Enter in the search saves nothing', async ({
  page,
}) => {
  await open(page, LATER_WEEK);
  const session = await create(page, {
    workspace: 'Lab equipment',
    type: 'Booking',
    resource: 'Microscope 2',
    start: '2027-01-20T08:00:00Z', // Wednesday 9:00 to 10:00 in Berlin
    end: '2027-01-20T09:00:00Z',
    description: 'Keys only',
  });
  await page.reload();
  await expect(treeRows(page).first()).toBeVisible();
  const form = await openForm(page, await bar(page, session, 'Microscope 2'));
  await formField(form, 'description').fill('Typed, not saved');
  const writes: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (['POST', 'PATCH'].includes(request.method()) && !url.searchParams.has('dry_run')) writes.push(url.pathname);
  });

  const start = when(form, 'start');
  await start.date.focus();
  await start.date.press('ArrowDown'); // the calendar opens from the keyboard
  const field = form.locator('.osf-time[data-edge="start"] .osf-date');
  await expect(field).toHaveClass(/\bb-open\b/);
  await page.keyboard.press('Escape');
  await expect(field).not.toHaveClass(/\bb-open\b/);
  await expect(sheet(page)).toHaveCount(1); // the form stays, with what was typed
  await expect(formField(form, 'description')).toHaveValue('Typed, not saved');

  const search = form.getByRole('searchbox');
  await search.fill('Micro');
  await search.press('Enter');
  await page.waitForTimeout(500); // a save would have gone out by now
  expect(writes).toEqual([]);
  await expect(sheet(page)).toHaveCount(1);
  await expect(formField(form, 'description')).toHaveValue('Typed, not saved');
});

test('Enter on a focused bar opens its form', async ({ page }) => {
  await open(page, LATER_WEEK);
  const session = await create(page, {
    workspace: 'Lab equipment',
    type: 'Booking',
    resource: 'Microscope 1',
    start: '2027-01-21T08:00:00Z', // Thursday 9:00 to 10:00 in Berlin
    end: '2027-01-21T09:00:00Z',
    description: 'Opened from the keyboard',
  });
  await page.reload();
  await expect(treeRows(page).first()).toBeVisible();
  await (await bar(page, session, 'Microscope 1')).click(); // selects it and gives it the focus
  await expect(sheet(page)).toHaveCount(0);
  await page.keyboard.press('Enter');
  const form = sheetForm(page);
  await expect(formField(form, 'description')).toHaveValue('Opened from the keyboard');
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);
});

test('a booking drawn where the first type is for a few only starts with the next, in the form and on the bar', async ({
  page,
}) => {
  let types: { id: string; name: string }[] = [];
  await page.route('**/timeline?*', async (route) => {
    const response = await route.fetch();
    const read: { booking_types: { id: string; name: string; rules: object[] }[] } = await response.json();
    const rule = { kind: 'allowed_users', field: 'staff', if_empty: 'nobody', on_violation: 'reject' };
    for (const type of read.booking_types.slice(0, 1)) type.rules = [rule];
    types = read.booking_types;
    await route.fulfill({ response, json: read });
  });
  await page.route('**/allowed-resources?*', async (route) => {
    const response = await page.request.get(
      route
        .request()
        .url()
        .replace(/allowed-resources.*/, 'nodes'),
    );
    const nodes: { resource_id: string | null }[] = await response.json();
    const refused = nodes
      .filter((node) => node.resource_id)
      .map((node) => ({ resource_id: node.resource_id, rule_index: 0, reject: true, overridable: true }));
    await route.fulfill({ json: { refused } });
  });
  await open(page, 'locale=en&view=week&date=2027-01-25');
  const at = await center(await row(page, 'Microscope 2'));
  await drag(page, at, { x: at.x + DAY, y: at.y });
  const form = sheetForm(page);
  const second = types[1]?.name ?? '';
  expect(second).not.toBe('');
  await expect(form.locator('select[name="type"] option:checked')).toHaveText(second);
  await expect(form.getByText('not allowed for this person')).toHaveCount(0);
  await expect(page.locator('os-timeline .b-sch-event-wrap[data-event-id^="_generated"]')).toContainText(second);
});
