/**
 * <os-timeline> in the demo host, with the sample data around Wednesday 2026-12-16 (examples/fastapi/README.md).
 * The week view draws a day as 100 px. Bookings are found through the API by their description, and their bars by
 * booking and resource.
 */
import { expect, type Locator, type Page, test } from '@playwright/test';

const DAY = 100;
const HOUR = DAY / 24;
const THIS_WEEK = 'locale=en&view=week&date=2026-12-14';
const NEXT_WEEK = 'locale=en&view=week&date=2026-12-21';

interface Booking {
  id: string;
  description: string | null;
  start: string;
  end: string;
  resources: { resource_id: string; amount: number | null }[];
  version: number;
}

interface Point {
  x: number;
  y: number;
}

/** Opens the page and signs in as Alice; the page keeps its state in the address. */
async function open(page: Page, query: string): Promise<void> {
  await page.goto(`/?${query}`);
  await page.getByRole('button', { name: 'Alice' }).click();
  await expect(treeRows(page).first()).toBeVisible();
}

async function showWorkspace(page: Page, name: string, rows: string[]): Promise<void> {
  await page.locator('#workspace').selectOption({ label: name });
  await expect(treeRows(page)).toHaveText(rows);
}

function treeRows(page: Page): Locator {
  return page.locator('os-timeline .b-grid-sub-grid-locked .b-grid-row');
}

/** A row's id: a resource's row has the resource's id. */
async function rowId(page: Page, name: string): Promise<string> {
  const id = await treeRows(page)
    .filter({ hasText: new RegExp(`^\\s*${name}\\s*$`) })
    .getAttribute('data-id');
  if (!id) throw new Error(`no row "${name}"`);
  return id;
}

async function row(page: Page, name: string): Promise<Locator> {
  return page.locator(`os-timeline .b-grid-sub-grid-normal .b-grid-row[data-id="${await rowId(page, name)}"]`);
}

/** A booking's bar on one resource's row. */
async function bar(page: Page, booking: Booking, resource: string): Promise<Locator> {
  const resourceId = await rowId(page, resource);
  return page.locator(`os-timeline .b-sch-event-wrap[data-event-id="${booking.id}"][data-resource-id="${resourceId}"]`);
}

/** A booking of the sample data, by its description. */
async function booking(page: Page, workspace: string, description: string): Promise<Booking> {
  const workspaces = (await (await page.request.get('/scheduler/v1/workspaces')).json()) as {
    items: { id: string; name: string }[];
  };
  const workspaceId = workspaces.items.find((item) => item.name === workspace)?.id;
  const window = 'from=2026-12-01T00:00:00Z&to=2027-01-31T00:00:00Z';
  const bookings = (await (
    await page.request.get(`/scheduler/v1/bookings?workspace_id=${workspaceId}&${window}`)
  ).json()) as { items: Booking[] };
  const found = bookings.items.find((item) => item.description === description);
  if (!found) throw new Error(`no booking "${description}" in ${workspace}`);
  return found;
}

async function center(locator: Locator): Promise<Point> {
  const box = await locator.boundingBox();
  if (!box) throw new Error('not on screen');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function drag(page: Page, from: Point, to: Point): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 8 });
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
}

function nextWrite(page: Page, method: 'POST' | 'PATCH') {
  return page.waitForResponse((response) => response.request().method() === method);
}

function toast(page: Page): Locator {
  return page.locator('os-timeline .os-toast-text');
}

test('signing in shows the Lab equipment tree', async ({ page }) => {
  await page.goto(`/?${THIS_WEEK}`);
  await expect(page.getByText('Demo login: not secure.')).toBeVisible();
  await page.getByRole('button', { name: 'Alice' }).click();
  await expect(page.locator('#who')).toHaveText('Signed in as Alice');
  await expect(page.locator('#workspace option:checked')).toHaveText('Lab equipment');
  await expect(treeRows(page)).toHaveText(['Erlangen', 'Lab A', 'Microscope 1', 'Microscope 2', 'Laptops']);
});

test('a booking drawn on a free row is created, with the type and its default amount', async ({ page }) => {
  await open(page, THIS_WEEK);
  const service = await booking(page, 'Lab equipment', 'Annual service'); // Microscope 2, Thursday 8:00 to 18:00
  const box = await (await bar(page, service, 'Microscope 2')).boundingBox();
  if (!box) throw new Error('no service bar');
  const friday = box.x - 8 * HOUR + DAY;
  const y = (await center(await row(page, 'Microscope 2'))).y;
  await drag(page, { x: friday + 9 * HOUR, y }, { x: friday + 13 * HOUR, y });

  const editor = page.locator('os-timeline .b-event-editor');
  await expect(editor).toBeVisible();
  await expect(editor.locator('.b-combo input')).toHaveValue('Booking');
  await expect(editor.locator('.b-number-field input')).toHaveValue('1');
  await editor.locator('textarea').fill('Drawn in the test');
  const created = nextWrite(page, 'POST');
  await editor.getByRole('button', { name: 'Save' }).click();
  expect((await created).status()).toBe(201);
  await expect(editor).toBeHidden();

  const saved = await booking(page, 'Lab equipment', 'Drawn in the test');
  expect([saved.start.slice(0, 10), saved.end.slice(0, 10)]).toEqual(['2026-12-18', '2026-12-18']); // Friday
  expect(saved.resources).toEqual([{ resource_id: await rowId(page, 'Microscope 2'), amount: 1 }]);
  await expect(await bar(page, saved, 'Microscope 2')).toBeVisible();
  await expect(page.locator('#events li').first()).toContainText('os-booking-saved');
});

test('a double click opens the editor on a resource row, and nothing on a group row', async ({ page }) => {
  await open(page, THIS_WEEK);
  const service = await booking(page, 'Lab equipment', 'Annual service'); // Microscope 2, Thursday 8:00 to 18:00
  const box = await (await bar(page, service, 'Microscope 2')).boundingBox();
  if (!box) throw new Error('no service bar');
  const saturdayNoon = box.x - 8 * HOUR + 2 * DAY + 12 * HOUR;
  const editor = page.locator('os-timeline .b-event-editor');

  await page.mouse.dblclick(saturdayNoon, (await center(await row(page, 'Lab A'))).y);
  await page.waitForTimeout(500); // the editor would be open by now
  await expect(editor).toBeHidden();
  const groupBars = page.locator(`os-timeline .b-sch-event-wrap[data-resource-id="${await rowId(page, 'Lab A')}"]`);
  await expect(groupBars).toHaveCount(0);

  await page.mouse.dblclick(saturdayNoon, (await center(await row(page, 'Microscope 2'))).y);
  await expect(editor).toBeVisible();
  await editor.getByRole('button', { name: 'Cancel' }).click();
  await expect(editor).toBeHidden();
});

test('a booking moved to a free time stays there', async ({ page }) => {
  await open(page, THIS_WEEK);
  const lapse = await booking(page, 'Lab equipment', 'Live-cell time lapse'); // Microscope 2, Tuesday 13:00 to 17:00
  const before = await center(await bar(page, lapse, 'Microscope 2'));
  const moved = nextWrite(page, 'PATCH');
  await drag(page, before, { x: before.x + DAY, y: before.y });
  expect((await moved).status()).toBe(200);
  expect((await booking(page, 'Lab equipment', 'Live-cell time lapse')).start).toBe('2026-12-16T13:00:00Z');

  await page.reload();
  await expect(treeRows(page).first()).toBeVisible();
  await expect
    .poll(async () => Math.round((await center(await bar(page, lapse, 'Microscope 2'))).x - before.x))
    .toBe(DAY);
});

test('a conflict snaps back with its message, in English and in German', async ({ page }) => {
  await open(page, THIS_WEEK);
  // Microscope 1, Tuesday 9:00 to 12:00; on Wednesday the microscope kit has it.
  const imaging = await booking(page, 'Lab equipment', 'Cell imaging');
  const target = await bar(page, imaging, 'Microscope 1');
  const before = await center(target);
  let refused = nextWrite(page, 'PATCH');
  await drag(page, before, { x: before.x + DAY, y: before.y });
  expect((await refused).status()).toBe(409);
  await expect(toast(page)).toHaveText(
    'Microscope 1 is already booked from Dec 16, 2026 9:00 AM to Dec 16, 2026 12:00 PM.',
  );
  await expect.poll(async () => Math.round((await center(target)).x - before.x)).toBe(0);
  await expect(page.locator('#events li').first()).toContainText('os-booking-rejected');
  expect((await booking(page, 'Lab equipment', 'Cell imaging')).version).toBe(imaging.version);

  await page.locator('os-timeline .os-toast-close').click();
  await page.locator('#locale').selectOption('de');
  await expect(page.locator('#who')).toHaveText('Angemeldet als Alice');
  // "Di" (Dienstag) is German only: Bryntum has drawn the time axis again.
  await expect(page.locator('os-timeline .b-sch-header-time-axis-cell', { hasText: /^Di\b/ }).first()).toBeVisible();
  const again = await center(target); // German weeks start on Monday, so the bar has moved on screen
  refused = nextWrite(page, 'PATCH');
  await drag(page, again, { x: again.x + DAY, y: again.y });
  expect((await refused).status()).toBe(409);
  await expect(toast(page)).toHaveText(
    /^Microscope 1 ist von 16\. Dez\. 2026 .+ bis 16\. Dez\. 2026 .+ bereits belegt\.$/,
  );
});

test('a drop on a resource the booking already has snaps back without asking the server', async ({ page }) => {
  await open(page, THIS_WEEK);
  const kit = await booking(page, 'Lab equipment', 'Microscope kit: Microscope 1 with 2 laptops');
  const laptops = await bar(page, kit, 'Laptops');
  const before = await center(laptops);
  const writes: string[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'GET') writes.push(`${request.method()} ${request.url()}`);
  });
  await drag(page, before, { x: before.x, y: (await center(await row(page, 'Microscope 1'))).y });
  await expect(toast(page)).toHaveText('This booking already includes that resource.');
  await expect.poll(async () => Math.round((await center(laptops)).y - before.y)).toBe(0);
  expect(writes).toEqual([]);
});

test("Projects shows Alice's vacation as a busy block, without its details", async ({ page }) => {
  await open(page, NEXT_WEEK);
  await showWorkspace(page, 'Projects', ['Alice', 'Bob', 'Chris']);
  const alice = await rowId(page, 'Alice');
  const busy = page.locator(`os-timeline .b-sch-event-wrap[data-resource-id="${alice}"][data-assignment-id^="busy:"]`);
  await expect(busy).toHaveText('Busy');
  await busy.hover();
  await expect(page.locator('os-timeline .b-sch-event-tooltip')).toHaveText('Booked in other workspaces: 100');
});

test('a booking over capacity of a warn type is saved, with a warning', async ({ page }) => {
  await open(page, THIS_WEEK);
  await showWorkspace(page, 'Projects', ['Alice', 'Bob', 'Chris']);
  // Alice at 60 % from Wednesday to Friday, on top of Project Apollo's 60 %.
  const zephyr = await booking(page, 'Projects', 'Project Zephyr');
  const target = await bar(page, zephyr, 'Alice');
  const before = await center(target);
  const saved = nextWrite(page, 'PATCH');
  await drag(page, before, { x: before.x + DAY, y: before.y });
  expect((await saved).status()).toBe(200);
  await expect(page.locator('os-timeline .os-toast-warning .os-toast-text')).toHaveText(
    'Over capacity from Dec 17, 2026 12:00 AM to Dec 20, 2026 12:00 AM: 120 booked, 100 available.',
  );
  await expect.poll(async () => Math.round((await center(target)).x - before.x)).toBe(DAY);
  await expect(page.locator('#events li').first()).toContainText('os-booking-saved');
});
