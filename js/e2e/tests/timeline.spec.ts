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
  formField,
  HOUR,
  nextWrite,
  open,
  PROJECTS_ROWS,
  pick,
  row,
  rowId,
  saveForm,
  sheet,
  sheetForm,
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

test('a booking drawn on a free row opens the form, and Save creates it with the type and its default amount', async ({
  page,
}) => {
  await open(page, THIS_WEEK);
  const service = await booking(page, 'Lab equipment', 'Annual service'); // Microscope 2, Thursday 8:00 to 18:00
  const box = await (await bar(page, service, 'Microscope 2')).boundingBox();
  if (!box) throw new Error('no service bar');
  const friday = box.x - 8 * HOUR + DAY;
  const y = (await center(await row(page, 'Microscope 2'))).y;
  await drag(page, { x: friday + 9 * HOUR, y }, { x: friday + 13 * HOUR, y });

  const form = sheetForm(page);
  await expect(form.locator('h2')).toHaveText('New booking');
  await expect(form.locator('select[name="type"] option:checked')).toHaveText('Booking');
  await expect(pick(form, 'Microscope 2')).toBeChecked();
  await expect(formField(form, 'save')).toBeInViewport(); // the whole form fits in its sheet
  await formField(form, 'description').fill('Drawn in the test');
  await saveForm(form, 'POST');
  await expect(sheet(page)).toHaveCount(0);

  const saved = await booking(page, 'Lab equipment', 'Drawn in the test');
  expect([saved.start.slice(0, 10), saved.end.slice(0, 10)]).toEqual(['2026-12-18', '2026-12-18']); // Friday
  expect(saved.resources).toEqual([{ resource_id: await rowId(page, 'Microscope 2'), amount: 1 }]);
  await expect(await bar(page, saved, 'Microscope 2')).toBeVisible();
  await expect(page.locator('#events li').first()).toContainText('os-booking-saved');
  await expect(page.locator('os-timeline .b-sch-event-wrap[data-event-id^="_generated"]')).toHaveCount(0);
});

test('a drawn booking that is closed unsaved leaves the timeline, and nothing is sent', async ({ page }) => {
  await open(page, THIS_WEEK);
  const service = await booking(page, 'Lab equipment', 'Annual service');
  const box = await (await bar(page, service, 'Microscope 2')).boundingBox();
  if (!box) throw new Error('no service bar');
  const saturday = box.x - 8 * HOUR + 2 * DAY;
  const y = (await center(await row(page, 'Microscope 2'))).y;
  const drawn = page.locator('os-timeline .b-sch-event-wrap[data-event-id^="_generated"]');
  const sent: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (request.method() === 'POST' && !url.searchParams.has('dry_run')) sent.push(url.pathname);
  });
  await drag(page, { x: saturday + 9 * HOUR, y }, { x: saturday + 11 * HOUR, y });
  await expect(sheetForm(page).locator('h2')).toHaveText('New booking');
  await expect(drawn).toHaveCount(1); // the bar stays while the form is open
  await formField(sheetForm(page), 'close').click();
  await expect(sheet(page)).toHaveCount(0);
  await expect(drawn).toHaveCount(0);
  expect(sent).toEqual([]);
});

test('a double click opens the form on a resource row, for one step of the grid, and nothing on a group row', async ({
  page,
}) => {
  await open(page, THIS_WEEK);
  const service = await booking(page, 'Lab equipment', 'Annual service'); // Microscope 2, Thursday 8:00 to 18:00
  const box = await (await bar(page, service, 'Microscope 2')).boundingBox();
  if (!box) throw new Error('no service bar');
  const saturdayNoon = box.x - 8 * HOUR + 2 * DAY + 12 * HOUR;

  await page.mouse.dblclick(saturdayNoon, (await center(await row(page, 'Lab A'))).y);
  await page.waitForTimeout(500); // the form would be open by now
  await expect(sheet(page)).toHaveCount(0);
  const groupBars = page.locator(`os-timeline .b-sch-event-wrap[data-resource-id="${await rowId(page, 'Lab A')}"]`);
  await expect(groupBars).toHaveCount(0);

  // Half past: Bryntum puts a double-clicked booking's start on the hour before, a pixel either way.
  await page.mouse.dblclick(saturdayNoon + HOUR / 2, (await center(await row(page, 'Microscope 2'))).y);
  const form = sheetForm(page);
  await expect(form.locator('h2')).toHaveText('New booking');
  await expect(pick(form, 'Microscope 2')).toBeChecked();
  const clock = form.locator('.osf-clock bry-time input');
  await expect(clock).toHaveCount(4); // the hour and the minute, of the start and of the end
  await expect(clock.nth(0)).toHaveValue('12');
  await expect(clock.nth(1)).toHaveValue('00');
  await expect(clock.nth(2)).toHaveValue('12'); // one step of the type's 30-minute grid later
  await expect(clock.nth(3)).toHaveValue('30');
  await formField(form, 'close').click();
  await expect(sheet(page)).toHaveCount(0);
  await expect(page.locator('os-timeline .b-sch-event-wrap[data-event-id^="_generated"]')).toHaveCount(0);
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

test('a booking over capacity of a warn type is saved, with a warning', async ({ page }) => {
  await open(page, THIS_WEEK);
  await showWorkspace(page, 'Projects', PROJECTS_ROWS);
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
  // Back where the sample has it: later tests read Alice's week (her utilization among them).
  const moved = (await (await saved).json()) as { version: number };
  const back = await page.request.patch(`/scheduler/v1/bookings/${zephyr.id}`, {
    data: { start: zephyr.start, end: zephyr.end },
    headers: { 'If-Match': `"${moved.version}"` },
  });
  expect(back.status(), await back.text()).toBe(200);
});
