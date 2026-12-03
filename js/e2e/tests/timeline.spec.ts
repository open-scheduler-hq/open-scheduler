/**
 * <os-timeline> in the demo host: the M1 flows on the sample data (helpers.ts). The workspaces keep Berlin time and
 * the timeline shows it, while the browser runs in UTC.
 */
import { expect, test } from '@playwright/test';
import {
  bar,
  booking,
  center,
  DAY,
  drag,
  HOUR,
  NEXT_WEEK,
  nextWrite,
  open,
  row,
  rowId,
  showWorkspace,
  THIS_WEEK,
  toast,
  treeRows,
  warning,
} from './helpers';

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
  // 13:00 in Berlin
  expect((await booking(page, 'Lab equipment', 'Live-cell time lapse')).start).toBe('2026-12-16T12:00:00Z');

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

test("Dana, who doesn't look at Vacation, sees Alice's vacation in Projects as a busy block", async ({ page }) => {
  await open(page, NEXT_WEEK, 'Dana');
  await showWorkspace(page, 'Projects', ['Alice', 'Bob', 'Chris']);
  const alice = await rowId(page, 'Alice');
  const busy = page.locator(`os-timeline .b-sch-event-wrap[data-resource-id="${alice}"][data-assignment-id^="busy:"]`);
  await expect(busy).toHaveText('Busy');
  await busy.hover();
  await expect(page.locator('os-timeline .b-sch-event-tooltip')).toHaveText('Booked in other workspaces: 100');
});

test('Alice sees her vacation in Projects as a read-only bar that names its workspace', async ({ page }) => {
  await open(page, NEXT_WEEK);
  await showWorkspace(page, 'Projects', ['Alice', 'Bob', 'Chris']);
  const alice = await rowId(page, 'Alice');
  const other = page
    .locator(`os-timeline .b-sch-event-wrap[data-resource-id="${alice}"]`)
    .filter({ has: page.locator('.os-other') });
  await expect(other).toHaveText('Vacation');
  await other.hover();
  await expect(page.locator('os-timeline .b-sch-event-tooltip')).toContainText('Workspace: Vacation');
  await other.click({ button: 'right' });
  await other.dblclick();
  await page.waitForTimeout(500); // what would open has had time to
  await expect(page.locator('os-timeline .b-menu')).toBeHidden();
  await expect(page.locator('os-timeline .b-event-editor')).toBeHidden();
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
  await expect(warning(page)).toHaveText(
    'Over capacity from Dec 17, 2026 12:00 AM to Dec 20, 2026 12:00 AM: 120 booked, 100 available.',
  );
  await expect.poll(async () => Math.round((await center(target)).x - before.x)).toBe(DAY);
  await expect(page.locator('#events li').first()).toContainText('os-booking-saved');
});
