/**
 * A page with a form of its own opens bookings itself: `<os-timeline>` and `<os-calendar>` ask it with
 * `os-open-booking` before they open their form, and tell it of a mouse's click with `os-booking-click`, which opens
 * nothing by itself. `openBooking(id)` opens the element's form without a question.
 */
import { expect, type Page, test } from '@playwright/test';
import {
  type Booking,
  bar,
  booking,
  box,
  create,
  DAY,
  drag,
  HOUR,
  nextWrite,
  open,
  openPage,
  sheet,
  sheetForm,
  stillCenter,
  THIS_WEEK,
} from './helpers';

interface Told {
  type: string;
  id: string;
  mayUpdate: boolean;
}

/** Keeps what the elements tell the page of a booking opened or clicked; `takes`: the page opens it itself. */
async function listen(page: Page, takes: boolean): Promise<void> {
  await page.evaluate((prevent) => {
    const told: object[] = [];
    Object.assign(window, { told });
    for (const type of ['os-open-booking', 'os-booking-click'] as const) {
      document.addEventListener(type, (event) => {
        const { booking, allowed } = (event as CustomEvent<{ booking: Booking; allowed: string[] }>).detail;
        told.push({ type, id: booking.id, mayUpdate: allowed.includes('update') });
        if (prevent && type === 'os-open-booking') event.preventDefault();
      });
    }
  }, takes);
}

const told = (page: Page) => page.evaluate(() => (window as unknown as { told: Told[] }).told);
const openIt = (page: Page, tag: string, id: string) =>
  page
    .locator(tag)
    .evaluate((element, of) => (element as unknown as { openBooking(id: string): void }).openBooking(of), id);

/** What a click, a double click and the page's own wish do to `imaging`, which the page has at `target`. */
async function opened(page: Page, tag: string, imaging: Booking, target: ReturnType<Page['locator']>): Promise<void> {
  const click = { type: 'os-booking-click', id: imaging.id, mayUpdate: true };
  await listen(page, true);
  await target.click();
  await expect.poll(() => told(page)).toEqual([click]);
  await page.waitForTimeout(600); // a double click's time: nothing opens by itself
  await expect(sheet(page, tag)).toHaveCount(0);

  await target.dblclick();
  await expect.poll(async () => (await told(page)).at(-1)).toEqual({ ...click, type: 'os-open-booking' });
  await expect(sheet(page, tag)).toHaveCount(0); // the page took it

  const before = (await told(page)).length;
  await openIt(page, tag, imaging.id);
  await expect(sheetForm(page, tag).locator('h2')).toBeVisible();
  expect(await told(page)).toHaveLength(before); // the page's own wish: it isn't asked
  await page.keyboard.press('Escape');
  await expect(sheet(page, tag)).toHaveCount(0);
}

test('on the timeline: a click tells the page, and a double click asks it first', async ({ page }) => {
  await open(page, THIS_WEEK);
  const imaging = await booking(page, 'Lab equipment', 'Cell imaging');
  await opened(page, 'os-timeline', imaging, await bar(page, imaging, 'Microscope 1'));
});

test('on the calendar: a click tells the page, and a double click asks it first', async ({ page }) => {
  await openPage(page, '/demo/calendar', 'locale=en&view=day&date=2026-12-15', 'Alice', 'os-calendar');
  const imaging = await booking(page, 'Lab equipment', 'Cell imaging');
  const entry = page.locator(`os-calendar .b-cal-event-wrap[data-event-id="${imaging.id}"]`).first();
  await expect(entry).toBeVisible();
  await opened(page, 'os-calendar', imaging, entry);
});

test('moving a bar, and making it longer, is no click', async ({ page }) => {
  await open(page, 'locale=en&view=week&date=2027-01-12');
  const made = await create(page, {
    workspace: 'Lab equipment',
    type: 'Maintenance',
    resource: 'Microscope 1',
    start: '2027-01-12T09:00:00Z',
    end: '2027-01-12T21:00:00Z',
    description: 'A day',
  });
  try {
    await page.reload();
    const target = await bar(page, made, 'Microscope 1');
    await expect(target).toBeVisible();
    await listen(page, false);
    const from = await stillCenter(page, target);
    const moved = nextWrite(page, 'PATCH');
    await drag(page, from, { x: from.x + DAY, y: from.y });
    expect((await moved).status()).toBe(200);
    const { y } = await stillCenter(page, target);
    const { x, width } = await box(target);
    const longer = nextWrite(page, 'PATCH');
    await drag(page, { x: x + width - 1, y }, { x: x + width + 6 * HOUR, y });
    expect((await longer).status()).toBe(200);
    await stillCenter(page, target);
    expect(await told(page)).toEqual([]);
    await target.click(); // it still tells of one
    await expect.poll(async () => (await told(page)).map(({ type }) => type)).toEqual(['os-booking-click']);
  } finally {
    expect((await page.request.delete(`/scheduler/v1/bookings/${made.id}`)).status()).toBe(204);
  }
});

test('moving an entry of the calendar is no click', async ({ page }) => {
  await openPage(page, '/demo/calendar', 'locale=en&view=day&date=2027-01-12', 'Alice', 'os-calendar');
  const made = await create(page, {
    workspace: 'Lab equipment',
    type: 'Maintenance',
    resource: 'Microscope 1',
    start: '2027-01-12T09:00:00Z',
    end: '2027-01-12T11:00:00Z',
    description: 'Two hours',
  });
  try {
    await page.reload();
    const entry = page.locator(`os-calendar .b-cal-event-wrap[data-event-id="${made.id}"]`).first();
    await expect(entry).toBeVisible();
    await listen(page, false);
    const from = await stillCenter(page, entry);
    const moved = nextWrite(page, 'PATCH');
    await drag(page, from, { x: from.x, y: from.y + 60 });
    expect((await moved).status()).toBe(200);
    await stillCenter(page, entry);
    expect(await told(page)).toEqual([]);
  } finally {
    expect((await page.request.delete(`/scheduler/v1/bookings/${made.id}`)).status()).toBe(204);
  }
});
