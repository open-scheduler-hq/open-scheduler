/**
 * `<os-list>` on the demo's list page (M5 spec §12; done-when 13): sorting, Grid's FilterBar, the column picker, and the
 * three filters at once. The sample's Lab equipment bookings lie in the weeks of 2026-12-14 and 2026-12-21; the
 * tests that make bookings make them on 2027-04-23 and in the week of 2027-05-10, after the other files' weeks.
 */
import { expect, type Locator, type Page, test } from '@playwright/test';
import { type Booking, closeWindows, create, items, openPage, workspaceId } from './helpers';

const LIST = '/demo/list';

test.afterEach(closeWindows);

function rows(page: Page): Locator {
  return page.locator('os-list .b-grid-row[data-id]');
}

function rowOf(page: Page, id: string): Locator {
  return page.locator(`os-list .b-grid-row[data-id="${id}"]`);
}

function header(page: Page, column: string): Locator {
  return page.locator(`os-list .b-grid-header[data-column-id="${column}"]`);
}

/** A column's FilterBar field. */
function filterField(page: Page, column: string): Locator {
  return header(page, column).locator('input');
}

/** The rows' ids, or one column's texts, top to bottom (Grid reuses its rows' elements, so their order in the DOM isn't). */
async function shown(page: Page, column?: string): Promise<string[]> {
  return rows(page).evaluateAll(
    (elements, id) =>
      elements
        .map((row) => ({
          index: Number((row as HTMLElement).dataset.index),
          value: id
            ? (row.querySelector(`.b-grid-cell[data-column-id="${id}"]`)?.textContent?.trim() ?? '')
            : ((row as HTMLElement).dataset.id ?? ''),
        }))
        .sort((a, b) => a.index - b.index)
        .map((row) => row.value),
    column,
  );
}

/** Opens the list on a workspace's window as `user`. */
async function openList(page: Page, workspace: string, window: string, user = 'Alice'): Promise<string> {
  await openPage(page, LIST, 'locale=en', user, 'os-list');
  const id = await workspaceId(page, workspace);
  await page.goto(`${LIST}?workspace=${id}&locale=en&${window}`);
  await expect(rows(page).first()).toBeVisible();
  return id;
}

test('done-when 13: sorting by Type, then by Start descending', async ({ page }) => {
  const lab = await openList(page, 'Lab equipment', 'from=2026-12-14&to=2026-12-27');
  await header(page, 'typeName').locator('.b-grid-header-text').click();
  await expect
    .poll(async () => {
      const types = await shown(page, 'typeName');
      return types.length > 1 && types.join('|') === [...types].sort((a, b) => a.localeCompare(b)).join('|');
    })
    .toBe(true);
  expect(new Set(await shown(page, 'typeName'))).toEqual(new Set(['Booking', 'Maintenance']));

  const starts = new Map(
    (await items<Booking>(page, `bookings?workspace_id=${lab}&from=2026-12-14T00:00:00Z&to=2026-12-28T00:00:00Z`)).map(
      (item) => [item.id, Date.parse(item.start)],
    ),
  );
  await header(page, 'start').locator('.b-grid-header-text').click();
  await header(page, 'start').locator('.b-grid-header-text').click();
  await expect
    .poll(async () => {
      const times = (await shown(page)).map((id) => starts.get(id) ?? Number.NaN);
      return times.length > 1 && times.every((time, index) => index === 0 || time <= (times[index - 1] ?? Number.NaN));
    })
    .toBe(true);
});

test('rows that come or move live take their place in the sort', async ({ page }) => {
  await openPage(page, LIST, 'locale=en', 'Bob', 'os-list');
  const lab = await workspaceId(page, 'Lab equipment');
  const at = async (day: string, description: string) =>
    create(page, {
      workspace: 'Lab equipment',
      type: 'Booking',
      resource: 'Microscope 2',
      start: `2027-05-${day}T08:00:00Z`,
      end: `2027-05-${day}T09:00:00Z`,
      description,
    });
  const tuesday = await at('11', 'Sorted: Tuesday');
  const thursday = await at('13', 'Sorted: Thursday');
  await page.goto(`${LIST}?workspace=${lab}&locale=en&from=2027-05-10&to=2027-05-14`);
  await expect.poll(() => shown(page)).toEqual([tuesday.id, thursday.id]);

  const wednesday = await at('12', 'Sorted: Wednesday');
  await expect.poll(() => shown(page)).toEqual([tuesday.id, wednesday.id, thursday.id]);
  const moved = await page.request.patch(`/scheduler/v1/bookings/${tuesday.id}`, {
    data: { start: '2027-05-14T08:00:00Z', end: '2027-05-14T09:00:00Z' },
    headers: { 'If-Match': `"${tuesday.version}"` },
  });
  expect(moved.status()).toBe(200);
  await expect.poll(() => shown(page)).toEqual([wednesday.id, thursday.id, tuesday.id]);
});

test('done-when 13: the FilterBar’s “Microscope” on Resources keeps only the microscopes’ rows', async ({ page }) => {
  await openList(page, 'Lab equipment', 'from=2026-12-14&to=2026-12-27');
  const resources = () => page.locator('os-list .b-grid-row[data-id] .b-grid-cell[data-column-id="resources"]');
  await expect(resources().filter({ hasNotText: 'Microscope' }).first()).toBeVisible();
  const before = await rows(page).count();
  await filterField(page, 'resources').fill('Microscope');
  await expect(resources().filter({ hasNotText: 'Microscope' })).toHaveCount(0);
  await expect(rows(page).first()).toBeVisible();
  expect(await rows(page).count()).toBeLessThan(before);
});

test('done-when 13: the column picker shows the Ticket column in Projects, with the tickets', async ({ page }) => {
  await openList(page, 'Projects', 'from=2026-12-14&to=2026-12-20');
  await expect(page.locator('os-list .b-grid-header').filter({ hasText: /^Ticket$/ })).toHaveCount(0);
  await header(page, 'typeName').click({ button: 'right' });
  await page.locator('os-list').getByRole('menuitem', { name: 'Columns', exact: true }).hover();
  await page.locator('os-list').getByRole('menuitemcheckbox', { name: 'Ticket' }).click();
  await page.keyboard.press('Escape');
  await expect(page.locator('os-list .b-grid-header').filter({ hasText: /^Ticket$/ })).toBeVisible();
  await expect(
    page
      .locator('os-list .b-grid-row[data-id] .b-grid-cell')
      .filter({ hasText: /^APO-7$/ })
      .first(),
  ).toBeVisible();
});

test('a row shows only while the FilterBar, the Filter and the status all keep it; a change it missed shows when it does', async ({
  page,
}) => {
  await openPage(page, LIST, 'locale=en', 'Bob', 'os-list');
  const lab = await workspaceId(page, 'Lab equipment');
  const kept = await create(page, {
    workspace: 'Lab equipment',
    type: 'Booking',
    resource: 'Microscope 2',
    start: '2027-04-23T08:00:00Z',
    end: '2027-04-23T09:00:00Z',
    description: 'Three filters: kept',
  });
  const laptop = await create(page, {
    workspace: 'Lab equipment',
    type: 'Booking',
    resource: 'Laptops',
    start: '2027-04-23T08:00:00Z',
    end: '2027-04-23T09:00:00Z',
    description: 'Three filters: a laptop',
  });
  const other = await create(page, {
    workspace: 'Lab equipment',
    type: 'Booking',
    resource: 'Microscope 2',
    start: '2027-04-23T11:00:00Z',
    end: '2027-04-23T12:00:00Z',
    description: 'Something else',
  });
  await page.goto(`${LIST}?workspace=${lab}&locale=en&from=2027-04-23&to=2027-04-23&status=confirmed`);
  await expect(rowOf(page, kept.id)).toBeVisible();
  await expect(rowOf(page, laptop.id)).toBeVisible();
  await expect(rowOf(page, other.id)).toBeVisible();

  await page.locator('os-list [name="filter"]').click();
  await page.locator('os-list [name="filter-text"]').fill('Three filters');
  await page.keyboard.press('Escape');
  await expect(rowOf(page, other.id)).toHaveCount(0);
  await filterField(page, 'resources').fill('Microscope');
  await expect(rowOf(page, laptop.id)).toHaveCount(0);
  await expect(rowOf(page, kept.id)).toBeVisible();

  // The laptop's booking moves to noon while the FilterBar hides it; the status filter would hide a cancelled one.
  const moved = await page.request.patch(`/scheduler/v1/bookings/${laptop.id}`, {
    data: { start: '2027-04-23T10:00:00Z', end: '2027-04-23T11:00:00Z' },
    headers: { 'If-Match': `"${laptop.version}"` },
  });
  expect(moved.status()).toBe(200);
  const cancelled = await page.request.post(`/scheduler/v1/bookings/${kept.id}/cancel`, { data: {} });
  expect(cancelled.status()).toBe(200);
  await expect(rowOf(page, kept.id)).toHaveCount(0);

  await filterField(page, 'resources').fill('');
  await expect(rowOf(page, laptop.id).locator('.b-grid-cell[data-column-id="start"]')).toContainText('12:00');
  await expect(rowOf(page, other.id)).toHaveCount(0);
  await expect(rowOf(page, kept.id)).toHaveCount(0);
});

test('on a wide page every column has room: a request says whom it waits for, uncut, and else in “…”', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1700, height: 800 });
  await openPage(page, LIST, 'locale=en', 'Bob', 'os-list');
  const request = await create(page, {
    workspace: 'Vacation',
    type: 'Vacation',
    resource: 'Bob',
    start: '2027-05-16T22:00:00Z',
    end: '2027-05-18T22:00:00Z',
    description: 'List: a wide page',
  });
  expect(request.status).toBe('requested');
  // The demo has no approval in stages: the answer gives the type two.
  await page.route('**/timeline?*', async (route) => {
    const response = await route.fetch();
    const read = await response.json();
    for (const type of read.booking_types)
      type.approval_stages = [
        { key: 'lead', label: 'Team "lead"' },
        { key: 'hr', label: 'Human resources' },
      ];
    await route.fulfill({ response, json: read });
  });
  const vacation = await workspaceId(page, 'Vacation');
  await page.goto(`${LIST}?workspace=${vacation}&locale=en&from=2027-05-17&to=2027-05-23`);
  const cells = rowOf(page, request.id).locator('.b-grid-cell');
  await expect(cells.first()).toContainText('Waiting for: Team "lead" (1 of 2)');
  const cut = () =>
    cells.evaluateAll((all) =>
      all.filter((cell) => cell.scrollWidth > cell.clientWidth).map((cell) => cell.textContent?.trim()),
    );
  const width = (column: string) =>
    header(page, column).evaluate((one) => Math.round(one.getBoundingClientRect().width));
  await expect.poll(cut).toEqual([]);
  // Narrower, the columns keep the widths their texts need most, and the names get what is left.
  await page.setViewportSize({ width: 1000, height: 800 });
  await expect.poll(() => width('status')).toBe(150);
  expect(await width('start')).toBe(180);
  // What a cell has no room for ends in "…", and is there to read under the pointer.
  const status = cells.first().locator('.os-cell-text');
  await expect(status).toHaveAttribute('title', 'Requested · Waiting for: Team "lead" (1 of 2)');
  const dots = await status.evaluate((text) => [
    text.scrollWidth > text.clientWidth,
    getComputedStyle(text).textOverflow,
    (text.closest('.b-grid-cell')?.scrollWidth ?? 0) <= (text.closest('.b-grid-cell')?.clientWidth ?? 0),
  ]);
  expect(dots).toEqual([true, 'ellipsis', true]);
});
