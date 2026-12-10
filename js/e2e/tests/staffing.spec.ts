/**
 * Staffing in `<os-timeline>` (M8 spec §7; part F). The demo's Projects workspace pencils Chris in at 80 % on the
 * website redesign from Monday to Wednesday of the sample's week: a tentative allocation, drawn hatched, its share
 * marked in Chris's utilization, hidden by "Hide tentative", and made firm in the form.
 */
import { expect, type Locator, type Page, test } from '@playwright/test';
import {
  type Booking,
  bar,
  booking,
  center,
  closeWindows,
  dayStart,
  drag,
  formField,
  HOUR,
  items,
  open,
  openForm,
  openPage,
  PROJECTS_ROWS,
  resourceId,
  row,
  saveForm,
  sheet,
  showWorkspace,
  stripCell,
  THIS_WEEK,
  workspaceId,
} from './helpers';

/** A quiet week far from the sample's, for the bookings the tests make. */
const QUIET_WEEK = 'locale=en&view=week&date=2027-03-08';

test.afterEach(closeWindows);

function control(page: Page, name: string): Locator {
  return page.locator(`os-timeline [name="${name}"]`);
}

test('the tentative allocation is hatched, marked in the strip, and "Hide tentative" hides it', async ({ page }) => {
  await open(page, THIS_WEEK);
  await showWorkspace(page, 'Projects', PROJECTS_ROWS);
  const redesign = await booking(page, 'Projects', 'Website redesign');
  expect(redesign.tentative).toBe(true);
  const hatched = await bar(page, redesign, 'Chris');
  await expect(hatched.locator('.b-sch-event')).toHaveClass(/os-tentative/);
  await expect(await stripCell(page, 'Chris', '2026-12-14')).toHaveAttribute('data-tentative', /.+/);
  await expect((await stripCell(page, 'Chris', '2026-12-14')).locator('.os-u-tentative')).toHaveCount(1);
  // The cell's percentage paints above the band (review M2): the band sits under the text in the cell's own stack.
  // (Measured on screen: the text's darkest pixel went from rgb(154 154 154) to rgb(31 31 31).)
  const stack = await (await stripCell(page, 'Chris', '2026-12-14')).evaluate((cell) => {
    const band = cell.querySelector('.os-u-tentative');
    return band ? [getComputedStyle(cell).isolation, Number(getComputedStyle(band).zIndex) < 0] : [];
  });
  expect(stack).toEqual(['isolate', true]);
  // Alice's allocations are firm: no band.
  await expect((await stripCell(page, 'Alice', '2026-12-14')).locator('.os-u-tentative')).toHaveCount(0);

  await hatched.hover();
  await expect(page.locator('os-timeline .b-tooltip').first()).toContainText('Tentative');
  await page.mouse.move(0, 0);

  // The panel groups the types under their categories (M8 spec §7.2): Projects' one type, Allocation, is client work.
  await control(page, 'filter').click();
  await expect(page.locator('os-timeline .os-filter-category > legend')).toHaveText(['Client work']);
  await control(page, 'filter-tentative').check();
  await expect(hatched).toHaveCount(0);
  await control(page, 'filter-clear').click();
  await expect(await bar(page, redesign, 'Chris')).toBeVisible();
});

test('the form shows "Tentative" for an allocation, and unticking it makes the booking firm', async ({ page }) => {
  await open(page, QUIET_WEEK);
  const workspace = await workspaceId(page, 'Projects');
  const types = await items<{ id: string; name: string }>(page, `booking-types?workspace_id=${workspace}`);
  const allocation = types.find((type) => type.name === 'Allocation');
  if (!allocation) throw new Error('no Allocation type');
  const response = await page.request.post('/scheduler/v1/bookings', {
    data: {
      booking_type_id: allocation.id,
      start: '2027-03-07T23:00:00Z', // Monday to Wednesday in Berlin
      end: '2027-03-10T23:00:00Z',
      resources: [{ resource_id: await resourceId(page, 'Chris') }],
      description: 'Pencilled in',
      tentative: true,
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  const pencilled = (await response.json()) as Booking;
  await showWorkspace(page, 'Projects', PROJECTS_ROWS);
  const target = await bar(page, pencilled, 'Chris');
  await expect(target.locator('.b-sch-event')).toHaveClass(/os-tentative/);

  const form = await openForm(page, target);
  await expect(formField(form, 'tentative')).toBeChecked();
  await formField(form, 'tentative').uncheck();
  const saved = await saveForm(form, 'PATCH');
  await expect(sheet(page)).toHaveCount(0);
  expect(saved.tentative).toBe(false);
  await expect((await bar(page, pencilled, 'Chris')).locator('.b-sch-event')).not.toHaveClass(/os-tentative/);
});

test('the calendar hatches the tentative allocation, and the list marks its row', async ({ page }) => {
  await openPage(page, '/demo/calendar', 'locale=en', 'Alice', 'os-calendar');
  const projects = await workspaceId(page, 'Projects');
  const redesign = await booking(page, 'Projects', 'Website redesign');
  const chris = await resourceId(page, 'Chris');
  await page.goto(`/demo/calendar?workspace=${projects}&locale=en&view=week&date=2026-12-14&resources=${chris}`);
  const entry = page.locator(`os-calendar .b-cal-event-wrap[data-event-id="${redesign.id}"]`).first();
  await expect(entry).toHaveClass(/os-tentative/);

  await page.goto(`/demo/list?workspace=${projects}&locale=en&from=2026-12-14&to=2026-12-20`);
  const listed = page.locator(`os-list .b-grid-row[data-id="${redesign.id}"]`).first();
  await expect(listed).toHaveClass(/os-tentative/);
  await expect(listed.locator('.os-tentative-mark')).toHaveText('Tentative');
});

test('the list clears the hatch when the booking is made firm (review I2)', async ({ page }) => {
  await openPage(page, '/demo/list', 'locale=en', 'Alice', 'os-list');
  const projects = await workspaceId(page, 'Projects');
  const allocation = (await items<{ id: string; name: string }>(page, `booking-types?workspace_id=${projects}`)).find(
    (type) => type.name === 'Allocation',
  );
  if (!allocation) throw new Error('no Allocation type');
  const created = await page.request.post('/scheduler/v1/bookings', {
    data: {
      booking_type_id: allocation.id,
      start: '2027-03-14T23:00:00Z',
      end: '2027-03-15T23:00:00Z',
      resources: [{ resource_id: await resourceId(page, 'Chris') }],
      description: 'Pencilled in, then firm',
      tentative: true,
    },
  });
  expect(created.status(), await created.text()).toBe(201);
  const pencilled = (await created.json()) as Booking;
  await page.goto(`/demo/list?workspace=${projects}&locale=en&from=2027-03-15&to=2027-03-15`);
  const listed = page.locator(`os-list .b-grid-row[data-id="${pencilled.id}"]`).first();
  await expect(listed).toHaveClass(/os-tentative/);
  const firm = await page.request.patch(`/scheduler/v1/bookings/${pencilled.id}`, {
    data: { tentative: false },
    headers: { 'If-Match': `"${pencilled.version}"` },
  });
  expect(firm.status(), await firm.text()).toBe(200);
  await expect(listed.locator('.os-tentative-mark')).toHaveCount(0); // the live update arrived
  await expect(listed).not.toHaveClass(/os-tentative/);
});

test('with every type archived, drawing on the timeline says so in a sheet that closes (review I3)', async ({
  page,
}) => {
  await open(page, QUIET_WEEK);
  const api = page.request;
  const made = await api.post('/scheduler/v1/workspaces', { data: { name: 'Z archived', time_zone: 'UTC' } });
  expect(made.status(), await made.text()).toBe(201);
  const workspace = (await made.json()) as { id: string };
  const laptops = (await items<{ name: string; resource_type_id: string }>(page, 'resources?limit=100')).find(
    (resource) => resource.name === 'Laptops',
  );
  if (!laptops) throw new Error('no Laptops');
  const kit = (await (
    await api.post('/scheduler/v1/resources', {
      data: { resource_type_id: laptops.resource_type_id, name: 'Retired kit', capacity: 1 },
    })
  ).json()) as { id: string };
  try {
    await api.post(`/scheduler/v1/workspaces/${workspace.id}/nodes`, { data: { resource_id: kit.id } });
    const type = await api.post('/scheduler/v1/booking-types', {
      data: { workspace_id: workspace.id, name: 'Old project', archived: true },
    });
    expect(type.status(), await type.text()).toBe(201);
    await page.reload();
    await showWorkspace(page, 'Z archived', ['Retired kit']);
    const wednesday = await dayStart(page, 'We 10');
    const y = (await center(await row(page, 'Retired kit'))).y;
    await drag(page, { x: wednesday + 10 * HOUR, y }, { x: wednesday + 12 * HOUR, y });
    const form = sheet(page).locator('os-booking-form');
    await expect(form.getByText('Every booking type here is archived', { exact: false })).toBeVisible();
    await form.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(sheet(page)).toHaveCount(0);
  } finally {
    await api.delete(`/scheduler/v1/workspaces/${workspace.id}`);
    await api.delete(`/scheduler/v1/resources/${kit.id}`);
  }
});
