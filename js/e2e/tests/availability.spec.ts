/**
 * Availability in <os-timeline> (M2 spec §10, §12): shading and holiday names, the current time, snapping to each
 * type's grid, rule refusals and warnings, and display zones, on the sample data (helpers.ts) with the page's clock
 * fixed. The workspaces keep Berlin time; the browser runs in UTC, and in New York and in Berlin for the last tests.
 *
 * Playwright runs this file before timeline.spec.ts, on the same server. It changes only Chris's vacation and the
 * bookings it makes itself, none of which that file uses.
 */
import { expect, type Locator, type Page, test } from '@playwright/test';
import {
  bar,
  booking,
  box,
  center,
  create,
  DAY,
  drag,
  HOUR,
  NEXT_WEEK,
  nextWrite,
  open,
  row,
  showWorkspace,
  THIS_WEEK,
  toast,
  treeRows,
  VACATION_ROWS,
  warning,
} from './helpers';

/** Wednesday 2026-12-16, 10:30 in Berlin. */
const NOW = new Date('2026-12-16T09:30:00Z');

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(NOW);
});

/** Waits until one of `ranges` starts at `x` and is `width` wide, within a pixel. */
async function expectRange(ranges: Locator, x: number, width: number): Promise<void> {
  await expect
    .poll(
      async () => {
        const boxes = await ranges.evaluateAll((elements) =>
          elements.map((element) => {
            const rect = element.getBoundingClientRect();
            return { x: rect.x, width: rect.width };
          }),
        );
        return boxes.some((found) => Math.abs(found.x - x) < 1 && Math.abs(found.width - width) < 1);
      },
      { message: `a range from ${x} px, ${width} px wide` },
    )
    .toBe(true);
}

/** Bryntum's schedule tooltip, which shows a range's name under the time. */
function hoverText(page: Page): Locator {
  return page.locator('os-timeline .b-sch-schedule-tip');
}

function near(value: number, target: number): boolean {
  return Math.abs(value - target) < 1;
}

test('the lab is shaded at night and on holidays, and a holiday shows its name on hover', async ({ page }) => {
  await open(page, NEXT_WEEK);
  // Laptops, Tuesday 9:00 to 17:00: Tuesday's column starts 9 hours before it.
  const workshop = await booking(page, 'Lab equipment', 'Training workshop');
  const tuesday = (await box(await bar(page, workshop, 'Laptops'))).x - 9 * HOUR;
  const microscope = await row(page, 'Microscope 1');
  // Lab hours: closed from Monday 18:00 to Tuesday 8:00, from noon on Christmas Eve, and on Christmas Day.
  await expectRange(microscope.locator('.os-range-off'), tuesday - 6 * HOUR, 14 * HOUR);
  await expectRange(
    microscope.locator('.os-range-exception[title="Christmas Eve"]'),
    tuesday + 2 * DAY + 12 * HOUR,
    12 * HOUR,
  );
  await expectRange(microscope.locator('.os-range-holiday[title="Christmas Day"]'), tuesday + 3 * DAY, DAY);

  const y = (await center(microscope)).y;
  await page.mouse.move(tuesday + 3 * DAY + 12 * HOUR, y);
  await expect(hoverText(page)).toContainText('Christmas Day');
  await page.mouse.move(tuesday + 2 * DAY + 15 * HOUR, y);
  await expect(hoverText(page)).toContainText('Christmas Eve');

  await page.locator('#locale').selectOption('de');
  await expect(microscope.locator('.os-range-holiday[title="Erster Weihnachtstag"]')).toHaveCount(1);
});

test('a line marks the current time', async ({ page }) => {
  await open(page, THIS_WEEK);
  // Microscope 2, Thursday 8:00 to 18:00; now is Wednesday 10:30.
  const service = await booking(page, 'Lab equipment', 'Annual service');
  const thursday = (await box(await bar(page, service, 'Microscope 2'))).x - 8 * HOUR;
  const line = (await row(page, 'Microscope 1')).locator('.os-now');
  await expect(line).toHaveAttribute('title', 'Now');
  expect(near((await center(line)).x, thursday - DAY + 10.5 * HOUR)).toBe(true);
});

test('a lab booking dragged into the night snaps back, saying when the lab is closed', async ({ page }) => {
  await open(page, THIS_WEEK);
  const imaging = await booking(page, 'Lab equipment', 'Cell imaging'); // Microscope 1, Tuesday 9:00 to 12:00
  const target = await bar(page, imaging, 'Microscope 1');
  const before = await center(target);
  const refused = nextWrite(page, 'PATCH');
  await drag(page, before, { x: before.x + 10 * HOUR, y: before.y });
  expect((await refused).status()).toBe(422);
  await expect(toast(page)).toHaveText('Microscope 1 isn’t available (Dec 15, 2026, 7:00 – 10:00 PM).');
  await expect.poll(async () => Math.round((await center(target)).x - before.x)).toBe(0);
  expect((await booking(page, 'Lab equipment', 'Cell imaging')).version).toBe(imaging.version);
});

test('a second vacation over the same days snaps back with the reason', async ({ page }) => {
  await open(page, NEXT_WEEK);
  await showWorkspace(page, 'Vacation', VACATION_ROWS);
  // Chris, Monday to Wednesday noon, dropped on Alice, who is on vacation all week.
  const moving = await booking(page, 'Vacation', 'Moving house');
  const target = await bar(page, moving, 'Chris');
  const before = await center(target);
  const refused = nextWrite(page, 'PATCH');
  await drag(page, before, { x: before.x, y: (await center(await row(page, 'Alice'))).y });
  expect((await refused).status()).toBe(422);
  await expect(toast(page)).toHaveText(
    'Alice already has a booking of this kind (Dec 21, 2026, 12:00 AM – Dec 23, 2026, 12:00 PM).',
  );
  await expect.poll(async () => Math.round((await center(target)).y - before.y)).toBe(0);
});

test('a vacation dragged by most of a day lands on the next half day', async ({ page }) => {
  await open(page, NEXT_WEEK);
  await showWorkspace(page, 'Vacation', VACATION_ROWS);
  const moving = await booking(page, 'Vacation', 'Moving house'); // Chris, Monday to Wednesday noon
  const target = await bar(page, moving, 'Chris');
  const before = await center(target);
  const saved = nextWrite(page, 'PATCH');
  await drag(page, before, { x: before.x + 0.6 * DAY, y: before.y }); // 14.4 hours
  const response = await saved;
  expect(response.status()).toBe(200);
  const moved = (await response.json()) as { start: string; end: string };
  expect([moved.start, moved.end]).toEqual(['2026-12-21T11:00:00Z', '2026-12-23T23:00:00Z']); // Monday noon to Thursday
  await expect.poll(async () => Math.round((await center(target)).x - before.x)).toBe(DAY / 2);
});

test('a vacation dropped into the year-end closing is saved, with a warning', async ({ page }) => {
  await open(page, 'locale=en&view=week&date=2026-12-27');
  const sunday = await create(page, {
    workspace: 'Vacation',
    type: 'Vacation',
    resource: 'Bob',
    start: '2026-12-26T23:00:00Z', // Sunday 2026-12-27 in Berlin, the day before the closing
    end: '2026-12-27T23:00:00Z',
    description: 'Before the closing',
  });
  await showWorkspace(page, 'Vacation', VACATION_ROWS);
  const target = await bar(page, sunday, 'Bob');
  const before = await box(target);
  const bob = await row(page, 'Bob');
  await expectRange(bob.locator('.os-range-blocked[title="Year-end closing"]'), before.x + DAY, 4 * DAY);
  await page.mouse.move(before.x + 2.5 * DAY, (await center(bob)).y);
  await expect(hoverText(page)).toContainText('Blocked: Year-end closing');

  const saved = nextWrite(page, 'PATCH');
  const from = await center(target);
  await drag(page, from, { x: from.x + DAY, y: from.y });
  expect((await saved).status()).toBe(200);
  await expect(warning(page)).toHaveText('“Year-end closing” blocks bookings (Dec 28 – 31, 2026).');
  await expect.poll(async () => Math.round((await box(target)).x - before.x)).toBe(DAY);
  expect((await booking(page, 'Vacation', 'Before the closing')).start).toBe('2026-12-27T23:00:00Z');
});

test('the time-zone attribute shows the bookings at another zone’s times', async ({ page }) => {
  await open(page, THIS_WEEK);
  const imaging = await booking(page, 'Lab equipment', 'Cell imaging'); // Tuesday 9:00 in Berlin, 13:30 in Kolkata
  const target = await bar(page, imaging, 'Microscope 1');
  const before = await center(target);
  await page.locator('#zone').selectOption('Asia/Kolkata');
  await expect(page.locator('os-timeline')).toHaveAttribute('time-zone', 'Asia/Kolkata');
  await expect.poll(async () => near((await center(target)).x - before.x, 4.5 * HOUR)).toBe(true);
});

test.describe('in a browser in New York', () => {
  test.use({ timezoneId: 'America/New_York' });

  test('bookings around Berlin’s clock change show Berlin’s times, and drops send them', async ({ page }) => {
    // Berlin's clocks go back an hour at 3:00 on Sunday 2026-10-25; New York's a week later.
    await open(page, 'locale=en&view=week&date=2026-10-25');
    const night = await create(page, {
      workspace: 'Lab equipment',
      type: 'Maintenance',
      resource: 'Microscope 2',
      start: '2026-10-24T22:00:00Z', // Sunday 0:00 to 6:00 in Berlin: 7 hours pass
      end: '2026-10-25T05:00:00Z',
      description: 'Over the clock change',
    });
    const morning = await create(page, {
      workspace: 'Lab equipment',
      type: 'Booking',
      resource: 'Microscope 1',
      start: '2026-10-26T08:00:00Z', // Monday 9:00 to 12:00 in Berlin
      end: '2026-10-26T11:00:00Z',
      description: 'The Monday after',
    });
    await page.reload();
    await expect(treeRows(page).first()).toBeVisible();

    const sunday = (await box(await bar(page, morning, 'Microscope 1'))).x - DAY - 9 * HOUR;
    const shown = await box(await bar(page, night, 'Microscope 2'));
    expect(near(shown.x, sunday)).toBe(true); // midnight
    expect(near(shown.width, 6 * HOUR)).toBe(true); // six hours on Berlin's clock

    let moved = nextWrite(page, 'PATCH');
    let from = await center(await bar(page, night, 'Microscope 2'));
    await drag(page, from, { x: from.x + DAY, y: from.y });
    let times = (await (await moved).json()) as { start: string; end: string };
    expect([times.start, times.end]).toEqual(['2026-10-25T23:00:00Z', '2026-10-26T05:00:00Z']); // Monday 0:00 to 6:00

    moved = nextWrite(page, 'PATCH');
    from = await center(await bar(page, morning, 'Microscope 1'));
    await drag(page, from, { x: from.x + DAY + 1.5 * HOUR, y: from.y });
    times = (await (await moved).json()) as { start: string; end: string };
    expect([times.start, times.end]).toEqual(['2026-10-27T09:30:00Z', '2026-10-27T12:30:00Z']); // Tuesday 10:30
  });
});

test.describe('in a browser in Berlin', () => {
  test.use({ timezoneId: 'Europe/Berlin' });

  test('a bar dragged out of the clock change’s night keeps its times of day, and its tip says them', async ({
    page,
  }) => {
    await open(page, 'locale=en&view=week&date=2026-10-25');
    const night = await create(page, {
      workspace: 'Lab equipment',
      type: 'Maintenance', // at any hour
      resource: 'Laptops',
      start: '2026-10-24T23:00:00Z', // Sunday 1:00 to 5:00 in Berlin: 5 hours pass
      end: '2026-10-25T04:00:00Z',
      description: 'Laptops over the clock change',
    });
    await page.reload();
    await expect(treeRows(page).first()).toBeVisible();

    const from = await center(await bar(page, night, 'Laptops'));
    const moved = nextWrite(page, 'PATCH');
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 2 * DAY, from.y, { steps: 12 });
    const tip = page.locator('.b-sch-tip-valid');
    await expect(tip.locator('.b-sch-tooltip-start-date')).toHaveText(/Oct 27.* 1:00 AM|Oct 27.* 1 AM/);
    await expect(tip.locator('.b-sch-tooltip-end-date')).toHaveText(/ 5:00 AM| 5 AM/);
    await page.mouse.up();
    const times = (await (await moved).json()) as { start: string; end: string };
    expect([times.start, times.end]).toEqual(['2026-10-27T00:00:00Z', '2026-10-27T04:00:00Z']); // Tuesday 1:00 to 5:00
  });
});
