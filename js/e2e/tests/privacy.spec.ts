/**
 * Privacy in the demo host (M3 spec §4). Bob's sick day is a private "Sick leave" in Vacation, labelled "Absent", with a
 * private note. Chris, a member there who may not see private data, sees an "Absent" block on Bob's row and can't read
 * the booking over the API; Alice, who may, sees the type and the description, and the note over the API
 * (`<os-timeline>` doesn't show custom fields). In Projects, Chris sees Alice's vacation as a read-only bar that names
 * the Vacation workspace, and Bob's sick day as busy shading; Dana, who doesn't look at Vacation, sees Alice's
 * vacation as busy shading too.
 */
import { expect, type Locator, type Page, test } from '@playwright/test';
import {
  bar,
  booking,
  NEXT_WEEK,
  open,
  PROJECTS_ROWS,
  rowId,
  showWorkspace,
  THIS_WEEK,
  VACATION_ROWS,
} from './helpers';

function tooltip(page: Page): Locator {
  return page.locator('os-timeline .b-sch-event-tooltip');
}

/** The bars on a row that have `selector` inside, such as `.os-private`. */
async function barsWith(page: Page, name: string, selector: string): Promise<Locator> {
  const resource = await rowId(page, name);
  return page
    .locator(`os-timeline .b-sch-event-wrap[data-resource-id="${resource}"]`)
    .filter({ has: page.locator(selector) });
}

/** The busy shading on a row: the load of bookings the user may not view. */
async function busy(page: Page, name: string): Promise<Locator> {
  const resource = await rowId(page, name);
  return page.locator(`os-timeline .b-sch-event-wrap[data-resource-id="${resource}"][data-assignment-id^="busy:"]`);
}

/** Sets a custom property on `<os-timeline>`, as a host page's stylesheet would. */
async function restyle(page: Page, property: string, value: string): Promise<void> {
  await page
    .locator('os-timeline')
    .evaluate((element, { name, to }) => (element as HTMLElement).style.setProperty(name, to), {
      name: property,
      to: value,
    });
}

/** Opens neither the form nor the menu: the bar is inert. */
async function expectInert(page: Page, target: Locator): Promise<void> {
  await target.click({ button: 'right' });
  await target.dblclick();
  await page.waitForTimeout(500); // what would open has had time to
  await expect(page.locator('os-timeline .b-menu')).toBeHidden();
  await expect(page.locator('os-timeline dialog.os-sheet')).toHaveCount(0);
}

test('Chris sees Bob\'s sick day as an "Absent" block, which he can neither open nor read', async ({ page }) => {
  await open(page, THIS_WEEK); // as Alice, who may find the booking
  const sick = await booking(page, 'Vacation', 'Flu');
  expect((await page.request.post('/demo/logout')).status()).toBe(204);
  await open(page, THIS_WEEK, 'Chris');
  await showWorkspace(page, 'Vacation', VACATION_ROWS);
  const block = await barsWith(page, 'Bob', '.os-private');
  await expect(block).toHaveText('Absent');
  await block.hover();
  await expect(tooltip(page)).toContainText('Absent');
  await expect(tooltip(page)).not.toContainText(/Sick|Flu/);
  await expectInert(page, block);
  await restyle(page, '--os-private-color', 'rgb(1, 2, 3)');
  await expect(block.locator('.b-sch-event')).toHaveCSS('background-color', 'rgb(1, 2, 3)');
  const read = await page.request.get(`/scheduler/v1/bookings/${sick.id}`);
  expect(read.status()).toBe(403);
  expect(await read.text()).not.toMatch(/Flu|note/i);
});

test("Alice sees Bob's sick leave with its description, and its note over the API", async ({ page }) => {
  await open(page, THIS_WEEK);
  await showWorkspace(page, 'Vacation', VACATION_ROWS);
  const sick = await booking(page, 'Vacation', 'Flu');
  const read = await page.request.get(`/scheduler/v1/bookings/${sick.id}`);
  expect(((await read.json()) as { fields: unknown }).fields).toEqual({ note: "Doctor's note on file" });
  const target = await bar(page, sick, 'Bob');
  await expect(target).toHaveText('Sick leave');
  await target.hover();
  await expect(tooltip(page)).toContainText('Flu');
});

test("in Projects, Chris sees Alice's vacation as a read-only bar that names its workspace", async ({ page }) => {
  await open(page, NEXT_WEEK, 'Chris');
  await showWorkspace(page, 'Projects', PROJECTS_ROWS);
  const other = await barsWith(page, 'Alice', '.os-other');
  await expect(other).toHaveText('Vacation');
  await other.hover();
  await expect(tooltip(page)).toContainText('Workspace: Vacation');
  await expectInert(page, other);
  // Only the fill fades, so the text keeps its contrast; hosts set both.
  const bar = other.locator('.b-sch-event');
  await restyle(page, '--os-other-opacity', '0.25');
  await expect(bar).toHaveCSS('background-color', /\/ 0\.25\)$/);
  await expect(bar).toHaveCSS('opacity', '1');
  await restyle(page, '--os-other-text-color', 'rgb(1, 2, 3)');
  await expect(bar).toHaveCSS('color', 'rgb(1, 2, 3)');
});

test("in Projects, Chris sees Bob's sick day only as busy shading", async ({ page }) => {
  await open(page, THIS_WEEK, 'Chris');
  await showWorkspace(page, 'Projects', PROJECTS_ROWS);
  const shading = await busy(page, 'Bob');
  await expect(shading).toHaveText('Busy');
  await shading.hover();
  await expect(tooltip(page)).toHaveText('Booked in other workspaces: 100');
});

test("Dana, who doesn't look at Vacation, sees Alice's vacation in Projects as busy shading", async ({ page }) => {
  await open(page, NEXT_WEEK, 'Dana');
  await showWorkspace(page, 'Projects', PROJECTS_ROWS);
  const shading = await busy(page, 'Alice');
  await expect(shading).toHaveText('Busy');
  await shading.hover();
  await expect(tooltip(page)).toHaveText('Booked in other workspaces: 100');
});
