/**
 * `<os-timeline>` in a week whose days are wide (`--os-day-width`), as Equipment & rooms shows its rooms: an hour can
 * be taken, moved, made longer and drawn, and the week opens on today, or on the day it's asked for, on a phone too,
 * whose rows have less room than one such day. A bar too narrow for its name says it to the pointer and the keyboard.
 */
import { expect, type Locator, type Page, test } from '@playwright/test';
import {
  type Booking,
  bar,
  booked,
  box,
  create,
  drag,
  dressedFrom,
  nextWrite,
  onScreen,
  open,
  showsAllOf,
  stillCenter,
  treeRows,
} from './helpers';

const WIDE = { '--os-day-width': '288px', '--os-bar-reach': '24px' };
const HOUR = 12;
const RESOURCE = 'Microscope 1';
const PHONE = { width: 390, height: 844 };
const TURNED = { width: 844, height: 390 };

const axis = (page: Page) => page.locator('os-timeline .b-grid-sub-grid-normal');
const control = (page: Page, name: string) => page.locator(`os-timeline [name="${name}"]`);

/** The first moment on screen, once the view stands still. */
async function opensOn(page: Page, first: string): Promise<void> {
  await expect.poll(async () => (await onScreen(page))[0]).toBe(first);
  await page.waitForTimeout(600);
  expect((await onScreen(page))[0]).toBe(first);
}

test('an hour of a wide week is moved, made longer and drawn by the hour', async ({ page }) => {
  await dressedFrom(page, WIDE);
  await open(page, 'locale=en&view=week&date=2027-01-12');
  const made = await create(page, {
    workspace: 'Lab equipment',
    type: 'Maintenance',
    resource: RESOURCE,
    start: '2027-01-12T09:00:00Z',
    end: '2027-01-12T10:00:00Z',
    description: 'An hour',
  });
  await page.reload();
  const target = await bar(page, made, RESOURCE);
  await expect(target).toBeVisible();
  expect((await box(target)).width).toBeCloseTo(HOUR, 1);
  const patched = async (change: () => Promise<void>): Promise<string[]> => {
    const written = nextWrite(page, 'PATCH');
    await change();
    const { start, end } = (await (await written).json()) as Booking;
    return [start, end].map((at) => new Date(at).toISOString().slice(0, 16));
  };
  try {
    const from = await stillCenter(page, target);
    expect(await patched(() => drag(page, from, { x: from.x + 2 * HOUR, y: from.y }))).toEqual([
      '2027-01-12T11:00',
      '2027-01-12T12:00',
    ]);
    const { y } = await stillCenter(page, target);
    const { x, width } = await box(target);
    const end = { x: x + width - 1, y };
    expect(await patched(() => drag(page, end, { x: end.x + 3 * HOUR, y }))).toEqual([
      '2027-01-12T11:00',
      '2027-01-12T15:00',
    ]);
    // Drawn from an hour after its end on, for two hours.
    await stillCenter(page, target);
    const after = (await box(target)).x + 5 * HOUR;
    await page.evaluate(() => {
      document.addEventListener('os-new-booking', (event) => {
        const { start, end } = (event as CustomEvent<{ start: Date; end: Date }>).detail;
        Object.assign(window, { drawn: [start, end].map((at) => at.toISOString().slice(0, 16)) });
      });
    });
    await drag(page, { x: after, y }, { x: after + 2 * HOUR, y });
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { drawn?: string[] }).drawn))
      .toEqual(['2027-01-12T16:00', '2027-01-12T18:00']);
  } finally {
    expect((await page.request.delete(`/scheduler/v1/bookings/${made.id}`)).status()).toBe(204);
  }
});

test('a wide week opens on today and the days after it, or on the day it’s asked for, and scrolls to the rest', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date('2026-12-18T10:00:00Z')); // a Friday
  await dressedFrom(page, WIDE);
  await open(page, 'locale=en&view=week');
  await showsAllOf(page, '2026-12-18');
  await opensOn(page, '2026-12-18 00:00'); // three days fit
  await control(page, 'forward').click();
  await opensOn(page, '2026-12-20 00:00');
  await control(page, 'back').click();
  await opensOn(page, '2026-12-13 00:00');
  await control(page, 'today').click();
  await opensOn(page, '2026-12-18 00:00');
  await page.goto('/?locale=en&view=week&date=2026-12-24');
  await expect(treeRows(page).first()).toBeVisible();
  await showsAllOf(page, '2026-12-24');
  await opensOn(page, '2026-12-24 00:00');
  // The rest of the week, and the next, are a scroll away.
  await axis(page).evaluate((node) => {
    node.scrollLeft += 4 * 288;
  });
  await opensOn(page, '2026-12-28 00:00');
  // The user scrolled on: another width leaves them there.
  await page.setViewportSize({ width: 1000, height: 800 });
  await opensOn(page, '2026-12-28 00:00');
});

test('on a phone, whose rows have less room than a day, a wide week opens on today and keeps it as it’s turned', async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  await page.clock.setFixedTime(new Date('2026-12-18T10:00:00Z'));
  await dressedFrom(page, WIDE);
  await open(page, 'locale=en&view=week');
  expect((await box(axis(page))).width).toBeLessThan(288);
  await opensOn(page, '2026-12-18 00:00');
  await page.setViewportSize(TURNED);
  await showsAllOf(page, '2026-12-18');
  await page.setViewportSize(PHONE);
  await opensOn(page, '2026-12-18 00:00');
  await page.goto('/?locale=en&view=week&date=2026-12-24');
  await expect(treeRows(page).first()).toBeVisible();
  await opensOn(page, '2026-12-24 00:00');
  // Scrolled on by two days, it stays there.
  await axis(page).evaluate((node) => {
    node.scrollLeft += 2 * 288;
  });
  await opensOn(page, '2026-12-26 00:00');
  await page.setViewportSize(TURNED);
  await opensOn(page, '2026-12-26 00:00');
});

/** The bar a key went to last, by the last digit of its booking's id. */
const focused = (page: Page) =>
  page
    .locator('os-timeline')
    .evaluate((element) => (element.shadowRoot?.activeElement as HTMLElement | null)?.dataset.eventId?.slice(-1));

test('a bar too narrow for its name says it under the pointer and once a key goes to it', async ({ page }) => {
  await booked(page, [
    ['2026-12-15T09:00:00Z', '2026-12-15T10:00:00Z'],
    ['2026-12-16T09:00:00Z', '2026-12-16T09:30:00Z'],
  ]);
  await dressedFrom(page, WIDE);
  await open(page, 'locale=en&view=week&date=2026-12-15');
  const at = (index: number): Locator => page.locator(`os-timeline .b-sch-event-wrap[data-event-id$="${index}"]`);
  const tip = page.locator('os-timeline .b-sch-event-tooltip');
  const { x, y } = await stillCenter(page, at(0));
  await expect(tip).toHaveCount(0);
  const says = async (index: number, day: string) => {
    await expect(tip).toContainText((await at(index).locator('.os-bar-name').textContent()) || 'no name');
    await expect(tip).toContainText(day);
  };
  await page.mouse.move(x + 9, y); // beside the bar, on its own ground
  await says(0, 'Dec 15, 2026, 10:00');
  await page.mouse.move(5, 5);
  await expect(tip).toBeHidden();
  // Down the names to the row, then Right goes to its first booking, and from there to the next.
  const row = await at(0).getAttribute('data-resource-id');
  await page.locator('os-timeline .b-grid-header').first().focus();
  await expect(async () => {
    await page.keyboard.press('ArrowDown');
    expect(await page.locator('os-timeline .b-grid-row:has(.b-tree-cell:focus)').getAttribute('data-id')).toBe(row);
  }).toPass({ intervals: [100], timeout: 10_000 });
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => focused(page)).toBe('0');
  await says(0, 'Dec 15, 2026, 10:00');
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => focused(page)).toBe('1');
  await says(1, 'Dec 16, 2026, 10:00');
  await page.keyboard.press('Escape');
  await expect(tip).toBeHidden();
});

test('bars of one length look alike wherever they are, those as wide as the pointer’s reach too', async ({ page }) => {
  // Two hours each, 24 px: where a bar starts, its width comes out a millionth of a pixel more or less.
  const days = [14, 15, 16, 17, 18];
  const starts = days.flatMap((day) => [7, 11, 15].map((hour) => Date.UTC(2026, 11, day, hour)));
  const iso = (time: number) => new Date(time).toISOString();
  await booked(
    page,
    starts.map((start) => [iso(start), iso(start + 2 * 3_600_000)] as const),
  );
  await dressedFrom(page, WIDE);
  await page.setViewportSize({ width: 2400, height: 800 });
  await open(page, 'locale=en&view=week&date=2026-12-14');
  const bars = page.locator('os-timeline .b-sch-event-wrap:not(.b-released)');
  await expect(bars).toHaveCount(starts.length);
  await page.waitForTimeout(600); // the view stands still
  const drawn = await bars.evaluateAll((found) =>
    found.map((bar) => `${Math.round(bar.getBoundingClientRect().width)} ${bar.classList.contains('os-slim')}`),
  );
  expect([...new Set(drawn)]).toEqual(['24 true']);
});
