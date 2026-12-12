/**
 * Touch (M5 spec §16.2), on a phone-sized page with a touch screen: a tap on a booking (a bar, a calendar entry or a
 * list row) opens the form (or, for who
 * may only look, its read-only view), a tap on an empty spot does nothing, and Bryntum's own tap and hold opens the
 * booking menu or, held briefly and moved, drags the bar. docs/bryntum.md has which gesture does what in 8.0.2.
 */
import { type CDPSession, expect, type Locator, type Page, test } from '@playwright/test';
import {
  type Booking,
  booking,
  DAY,
  formField,
  open,
  openPage,
  rowId,
  sheet,
  sheetForm,
  THIS_WEEK,
  workspaceId,
} from './helpers';

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

/** Bryntum draws only the bars in view, and a phone shows about two days: this brings a booking's bar into view. */
async function shown(page: Page, item: Booking, resource: string): Promise<Locator> {
  await page.evaluate(async (id) => {
    const scheduler = (
      globalThis as unknown as { bryntum: { query(test: (widget: unknown) => boolean): unknown } }
    ).bryntum.query((widget) => (widget as { isScheduler?: boolean }).isScheduler === true) as {
      eventStore: { getById(id: string): unknown };
      scrollEventIntoView(record: unknown, options: object): Promise<void>;
    };
    await scheduler.scrollEventIntoView(scheduler.eventStore.getById(id), { animate: false, block: 'center' });
  }, item.id);
  const resourceId = await rowId(page, resource);
  const bar = page.locator(
    `os-timeline .b-sch-event-wrap[data-event-id="${item.id}"][data-resource-id="${resourceId}"]`,
  );
  await expect(bar).toBeVisible();
  return bar;
}

/**
 * Skips a test that holds or drags with a finger outside Chromium. Playwright's WebKit has a tap and nothing to keep a
 * finger down with, and touch events made by a script aren't the browser's own, so they'd prove nothing about Safari.
 */
function needsFinger(browserName: string): void {
  test.skip(browserName !== 'chromium', 'Playwright can hold a finger down only in Chromium (CDP)');
}

/** A finger on the screen, through the browser's own touch events (Chromium only: `needsFinger`). */
class Finger {
  private constructor(private readonly session: CDPSession) {}

  static async on(page: Page): Promise<Finger> {
    return new Finger(await page.context().newCDPSession(page));
  }

  async down(x: number, y: number): Promise<void> {
    await this.session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  }

  async move(x: number, y: number): Promise<void> {
    await this.session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
  }

  async up(): Promise<void> {
    await this.session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }
}

/**
 * Holds a finger at (x, y) until the element's booking menu shows, as a person waits for it, then lets go: the menu
 * stays open half a second later, over the element (not in the page's corner), with its entries.
 */
async function holdForMenu(page: Page, tag: string, x: number, y: number): Promise<void> {
  const menu = page.locator(`${tag} .b-menu`);
  const finger = await Finger.on(page);
  await finger.down(x, y);
  await expect(menu).toBeVisible(); // Bryntum's long press is 700 ms
  await finger.up();
  await page.waitForTimeout(500); // a menu that closes on its own has gone by then (it fades out in about 150 ms)
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem').first()).toBeVisible();
  const [shown, element] = await Promise.all([menu.boundingBox(), page.locator(tag).boundingBox()]);
  if (!shown || !element) throw new Error('no box');
  expect(shown.y + shown.height).toBeGreaterThan(element.y); // over the element, not at the page's top
  expect(shown.y).toBeLessThan(element.y + element.height);
  await expect(sheet(page, tag)).toHaveCount(0);
}

/** Where a finger goes on a bar: a little into it, so a short bar is hit too. */
async function spot(bar: Locator): Promise<{ x: number; y: number }> {
  const box = await bar.boundingBox();
  if (!box) throw new Error('the bar has no box');
  return { x: box.x + Math.min(6, box.width / 2), y: box.y + box.height / 2 };
}

test('done-when 18: a tap on a bar opens its booking in the sheet; for a viewer, read-only', async ({ page }) => {
  await open(page, THIS_WEEK);
  const imaging = await booking(page, 'Lab equipment', 'Cell imaging'); // Microscope 1, Tuesday 9:00 to 12:00
  const bar = await shown(page, imaging, 'Microscope 1');
  const { x, y } = await spot(bar);
  await page.touchscreen.tap(x, y);
  const form = sheetForm(page);
  await expect(form.locator('h2')).toBeVisible();
  await expect(formField(form, 'description')).toHaveValue('Cell imaging');
  await expect(formField(form, 'save')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);

  expect((await page.request.post('/demo/logout')).status()).toBe(204);
  await open(page, THIS_WEEK, 'Dana');
  const seen = await spot(await shown(page, imaging, 'Microscope 1'));
  await page.touchscreen.tap(seen.x, seen.y);
  const readOnly = sheetForm(page);
  await expect(readOnly.locator('.osf-buttons button:visible')).toHaveText(['Close']);
  await expect(formField(readOnly, 'description')).toHaveJSProperty('readOnly', true);
});

test('done-when 18: a tap on an empty spot opens nothing and draws nothing', async ({ page }) => {
  await open(page, THIS_WEEK);
  const bars = page.locator('os-timeline .b-sch-event-wrap');
  const before = await bars.count();
  const laptops = await page.locator('os-timeline .b-grid-sub-grid-normal .b-grid-row').last().boundingBox();
  if (!laptops) throw new Error('no row');
  await page.touchscreen.tap(laptops.x + laptops.width - 12, laptops.y + laptops.height / 2);
  await page.waitForTimeout(600); // a double tap's time: nothing may come of it either
  await expect(sheet(page)).toHaveCount(0);
  await expect(page.locator('os-timeline .b-menu')).toHaveCount(0);
  expect(await bars.count()).toBe(before);
});

test('done-when 18: holding a bar opens the booking menu, which stays open after the finger lifts', async ({
  page,
  browserName,
}) => {
  needsFinger(browserName);
  await open(page, THIS_WEEK);
  const imaging = await booking(page, 'Lab equipment', 'Cell imaging');
  const { x, y } = await spot(await shown(page, imaging, 'Microscope 1'));
  await holdForMenu(page, 'os-timeline', x, y);
});

test('done-when 18: a short hold, then a move of a day, drags the bar and saves the move', async ({
  page,
  browserName,
}) => {
  needsFinger(browserName);
  await open(page, THIS_WEEK);
  const lapse = await booking(page, 'Lab equipment', 'Live-cell time lapse'); // Microscope 2, an afternoon
  const from = await spot(await shown(page, lapse, 'Microscope 2'));
  const finger = await Finger.on(page);
  const moved = page.waitForResponse(
    (response) => response.request().method() === 'PATCH' && response.url().includes(`/bookings/${lapse.id}`),
  );
  await finger.down(from.x, from.y);
  await page.waitForTimeout(300); // Bryntum starts a touch drag after 200 ms
  for (let step = 1; step <= 10; step++) await finger.move(from.x - (DAY * step) / 10, from.y);
  await finger.up();
  const response = await moved;
  expect(response.status()).toBe(200);
  const saved = (await response.json()) as Booking;
  expect(Date.parse(saved.start)).toBe(Date.parse(lapse.start) - 24 * 3_600_000);

  // Put back, for the tests after this one.
  const back = await page.request.patch(`/scheduler/v1/bookings/${lapse.id}`, {
    data: { start: lapse.start, end: lapse.end },
    headers: { 'If-Match': `"${saved.version}"` },
  });
  expect(back.status()).toBe(200);
});

test('done-when 18: in the calendar, a tap on an entry opens its booking in the sheet', async ({ page }) => {
  await openPage(page, '/demo/calendar', 'locale=en&view=day&date=2026-12-15', 'Alice', 'os-calendar');
  const imaging = await booking(page, 'Lab equipment', 'Cell imaging');
  const entry = page.locator(`os-calendar .b-cal-event-wrap[data-event-id="${imaging.id}"]`).first();
  await expect(entry).toBeVisible();
  await entry.scrollIntoViewIfNeeded();
  await entry.tap();
  const form = sheetForm(page, 'os-calendar');
  await expect(form.locator('h2')).toBeVisible();
  await expect(formField(form, 'description')).toHaveValue('Cell imaging');
});

test('done-when 18: in the calendar, holding an entry opens the booking menu, which stays open', async ({
  page,
  browserName,
}) => {
  needsFinger(browserName);
  await openPage(page, '/demo/calendar', 'locale=en&view=day&date=2026-12-15', 'Alice', 'os-calendar');
  const imaging = await booking(page, 'Lab equipment', 'Cell imaging');
  const entry = page.locator(`os-calendar .b-cal-event-wrap[data-event-id="${imaging.id}"]`).first();
  await expect(entry).toBeVisible();
  await entry.scrollIntoViewIfNeeded();
  const box = await entry.boundingBox();
  if (!box) throw new Error('no entry');
  await holdForMenu(page, 'os-calendar', box.x + box.width / 2, box.y + Math.min(10, box.height / 2));
});

test('done-when 18: in the list, a tap on a row opens its booking in the sheet', async ({ page }) => {
  await openPage(page, '/demo/list', 'locale=en', 'Alice', 'os-list');
  const lab = await workspaceId(page, 'Lab equipment');
  await page.goto(`/demo/list?workspace=${lab}&locale=en&from=2026-12-14&to=2026-12-27`);
  const imaging = await booking(page, 'Lab equipment', 'Cell imaging');
  const cell = page.locator(`os-list .b-grid-row[data-id="${imaging.id}"] .b-grid-cell`).first();
  await expect(cell).toBeVisible();
  await cell.tap();
  const form = sheetForm(page, 'os-list');
  await expect(form.locator('h2')).toBeVisible();
  await expect(formField(form, 'description')).toHaveValue('Cell imaging');
});

test('done-when 18: in the list, holding a row opens the booking menu, which stays open', async ({
  page,
  browserName,
}) => {
  needsFinger(browserName);
  await openPage(page, '/demo/list', 'locale=en', 'Alice', 'os-list');
  const lab = await workspaceId(page, 'Lab equipment');
  await page.goto(`/demo/list?workspace=${lab}&locale=en&from=2026-12-14&to=2026-12-27`);
  const imaging = await booking(page, 'Lab equipment', 'Cell imaging');
  const cell = page.locator(`os-list .b-grid-row[data-id="${imaging.id}"] .b-grid-cell`).first();
  await expect(cell).toBeVisible();
  const box = await cell.boundingBox();
  if (!box) throw new Error('no row');
  await holdForMenu(page, 'os-list', box.x + box.width / 2, box.y + box.height / 2);
});
