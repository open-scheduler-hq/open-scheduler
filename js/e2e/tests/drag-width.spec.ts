/**
 * `<os-timeline>`'s width changes while the user holds a bar: a window made narrower, a phone turned, a side panel that
 * opens. The bar ends on the day under the pointer, or where it was; never on a day the user didn't point at.
 */
import { expect, type Locator, type Page, type Response, test } from '@playwright/test';
import {
  type Booking,
  bar,
  bookedByTheMinute,
  box,
  create,
  nextWrite,
  onScreen,
  open,
  type Point,
  row,
  sheetForm,
  showsAllOf,
  stillCenter,
} from './helpers';

const HEIGHT = 800;
const RESOURCE = 'Microscope 1';
/** Three days in a month's view, and three weeks in a year's: bars wide enough to take by an end. */
const DAYS = { start: '2026-12-08T08:00:00Z', end: '2026-12-11T08:00:00Z' };
const WEEKS = { start: '2026-11-02T08:00:00Z', end: '2026-11-23T08:00:00Z' };

/** What the page sent to change bookings, but for the form's checks. */
let writes: string[] = [];
let made: Booking | undefined;

test.beforeEach(async ({ page }) => {
  writes = [];
  page.on('request', (request) => {
    const { pathname, searchParams } = new URL(request.url());
    const write = request.method() !== 'GET' && pathname.startsWith('/scheduler/v1/bookings');
    if (write && !searchParams.has('dry_run')) writes.push(`${request.method()} ${request.postData()}`);
  });
  // On the 23rd the month opens far enough on to have the 30th, a week later, on screen: a new width would move it.
  await page.clock.setFixedTime(new Date('2026-12-23T10:00:00Z'));
});

test.afterEach(async ({ page }) => {
  if (made) expect((await page.request.delete(`/scheduler/v1/bookings/${made.id}`)).status()).toBe(204);
  made = undefined;
});

/** Scrolls on by 100 days: a year wider than its element (3 px a day) opens in January, with no bar of ours in it. */
async function scrollOn(page: Page): Promise<void> {
  await expect(axis(page)).toBeVisible();
  await page.waitForTimeout(600); // the view stands still
  await axis(page).evaluate((node) => {
    node.scrollLeft += 300;
  });
}

/** Opens `view` with a booking over `when` in it, and answers the booking's bar. */
async function openWith(
  page: Page,
  view: string,
  when: { start: string; end: string },
  show = async (_page: Page) => {},
): Promise<Locator> {
  await open(page, `locale=en&view=${view}`);
  made = await create(page, {
    workspace: 'Lab equipment',
    type: 'Maintenance',
    resource: RESOURCE,
    ...when,
    description: 'Held while the width changes',
  });
  await page.reload();
  await show(page);
  const target = await bar(page, made, RESOURCE);
  await expect(target).toBeVisible();
  await page.waitForTimeout(600); // the view stands still
  return target;
}

function axis(page: Page): Locator {
  return page.locator('os-timeline .b-grid-sub-grid-normal');
}

/** Presses at `from` and moves to `to`, and keeps the button down. */
async function hold(page: Page, from: Point, to: Point): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, to.y, { steps: 8 });
  await page.mouse.move(to.x, to.y, { steps: 8 });
}

/** Lets go of a bar, and answers the booking as the server saved it. */
async function drop(page: Page): Promise<Booking> {
  const written = nextWrite(page, 'PATCH');
  await page.mouse.up();
  return saved(await written);
}

async function saved(response: Response): Promise<Booking> {
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()) as Booking;
}

async function setWidth(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: HEIGHT });
  await page.waitForTimeout(600);
}

/** Where a bar can be taken to change its end. */
async function endOf(page: Page, target: Locator): Promise<Point> {
  const { y } = await stillCenter(page, target);
  const { x, width } = await box(target);
  return { x: x + width - 2, y };
}

test.describe('in a month, the view waits for the user to let go', () => {
  test('a dragged bar lands on the day under the pointer', async ({ page }) => {
    const target = await openWith(page, 'month', DAYS);
    const at = await stillCenter(page, target);
    const [first] = await onScreen(page);
    await hold(page, at, { x: at.x + 80, y: at.y }); // two days
    await setWidth(page, 900);
    expect((await onScreen(page))[0]).toBe(first);
    await page.mouse.move(at.x + 120, at.y, { steps: 4 }); // and a third
    const moved = await drop(page);
    expect([moved.start, moved.end].map(Date.parse)).toEqual(
      ['2026-12-11T08:00:00Z', '2026-12-14T08:00:00Z'].map(Date.parse),
    );
    // The bar just dropped stays in sight, on a page that gets lower too; the next new width brings today back, as ever.
    await page.waitForTimeout(600);
    expect((await onScreen(page))[0]).toBe(first);
    await page.setViewportSize({ width: 900, height: HEIGHT - 80 });
    await page.waitForTimeout(600);
    expect((await onScreen(page))[0]).toBe(first);
    await setWidth(page, 880);
    await showsAllOf(page, '2026-12-23');
  });

  test('a resized bar ends on the day under the pointer', async ({ page }) => {
    const target = await openWith(page, 'month', DAYS);
    const at = await endOf(page, target);
    const [first] = await onScreen(page);
    await hold(page, at, { x: at.x + 40, y: at.y });
    await setWidth(page, 900);
    expect((await onScreen(page))[0]).toBe(first);
    await page.mouse.move(at.x + 80, at.y, { steps: 4 });
    const resized = await drop(page);
    expect(Date.parse(resized.start)).toBe(Date.parse(DAYS.start));
    expect(resized.end.slice(0, 10)).toBe('2026-12-13');
  });

  test('a booking being drawn covers the days under the pointer', async ({ page }) => {
    const target = await openWith(page, 'month', DAYS);
    const { x, width } = await box(target);
    const y = (await stillCenter(page, await row(page, RESOURCE))).y;
    const [first] = await onScreen(page);
    const from = x + width + 40;
    await hold(page, { x: from, y }, { x: from + 40, y });
    await setWidth(page, 900);
    expect((await onScreen(page))[0]).toBe(first);
    await page.mouse.move(from + 80, y, { steps: 4 });
    await page.mouse.up();
    const form = sheetForm(page);
    await expect(form.locator('h2')).toHaveText('New booking');
    await expect(form.locator('.osf-time[data-edge="start"] .osf-date input')).toHaveValue(/12\/12\/2026/);
    await expect(form.locator('.osf-time[data-edge="end"] .osf-date input')).toHaveValue(/12\/14\/2026/);
  });
});

test.describe('in a year, whose days share the width, they keep theirs until the user lets go', () => {
  /** The year fits its element again, from its first day on. */
  async function fits(page: Page): Promise<void> {
    await expect
      .poll(async () => {
        const [from, to] = (await onScreen(page)).map((at) => Date.parse(`${at.replace(' ', 'T')}Z`) / 86_400_000);
        const opens = Math.abs((from ?? 0) - Date.parse('2026-01-01') / 86_400_000);
        return [Math.round(opens), Math.round((to ?? 0) - (from ?? 0))];
      })
      .toEqual([0, 365]);
  }

  for (const to of [1400, 1800, 1390, 1399]) {
    test(`a dragged bar lands on the day under the pointer, at ${to} px`, async ({ page }) => {
      const target = await openWith(page, 'year', WEEKS);
      const at = await stillCenter(page, target);
      const week = ((await box(axis(page))).width / 365) * 7;
      await hold(page, at, { x: at.x + week / 2, y: at.y });
      if (to !== 1400) await setWidth(page, to);
      await page.mouse.move(at.x + week, at.y, { steps: 4 });
      const moved = await drop(page);
      expect([moved.start, moved.end].map(Date.parse)).toEqual(
        ['2026-11-08T23:00:00Z', '2026-11-29T23:00:00Z'].map(Date.parse), // midnights in Berlin
      );
      await page.waitForTimeout(600);
      await fits(page);
    });
  }

  test('and the next drag is as any other', async ({ page }) => {
    const target = await openWith(page, 'year', WEEKS);
    const from = await stillCenter(page, target);
    const day = async () => (await box(axis(page))).width / 365;
    await hold(page, from, { x: from.x + 7 * (await day()), y: from.y });
    await setWidth(page, 1800);
    expect((await drop(page)).start.slice(0, 10)).toBe('2026-11-08');
    await page.waitForTimeout(600);
    await fits(page);
    const at = await stillCenter(page, target);
    await hold(page, at, { x: at.x - 7 * (await day()), y: at.y });
    expect((await drop(page)).start.slice(0, 10)).toBe('2026-11-01');
  });

  test('a resized bar ends on the day under the pointer', async ({ page }) => {
    await page.setViewportSize({ width: 1800, height: HEIGHT });
    const target = await openWith(page, 'year', WEEKS);
    const at = await endOf(page, target);
    await hold(page, at, { x: at.x - 20, y: at.y });
    await setWidth(page, 1700);
    await page.mouse.move(at.x - 24, at.y, { steps: 4 });
    const resized = await drop(page);
    expect(Date.parse(resized.start)).toBe(Date.parse(WEEKS.start));
    expect(resized.end.slice(0, 10)).toBe('2026-11-16');
  });

  test('a booking being drawn covers the days under the pointer', async ({ page }) => {
    const target = await openWith(page, 'year', WEEKS);
    const { x } = await box(target);
    const { y } = await stillCenter(page, target);
    await hold(page, { x: x - 198.5, y }, { x: x - 150, y }); // about noon: a day is 3 px wide
    await setWidth(page, 1800);
    await page.mouse.move(x - 100, y, { steps: 4 });
    await page.mouse.up();
    const form = sheetForm(page);
    await expect(form.locator('h2')).toHaveText('New booking');
    await expect(form.locator('.osf-time[data-edge="start"] .osf-date input')).toHaveValue(/8\/28\/2026/);
    await expect(form.locator('.osf-time[data-edge="end"] .osf-date input')).toHaveValue(/9\/30\/2026/);
  });

  for (const to of [1185, 1000, 1300]) {
    test(`a year wider than its element, scrolled on, leaves a drag alone, at ${to} px`, async ({ page }) => {
      await page.setViewportSize({ width: 1200, height: HEIGHT });
      const target = await openWith(page, 'year', WEEKS, scrollOn);
      const at = await stillCenter(page, target);
      const [first] = await onScreen(page);
      await hold(page, at, { x: at.x + 10, y: at.y });
      await setWidth(page, to);
      expect((await onScreen(page))[0]).toBe(first);
      await page.mouse.move(at.x + 21, at.y, { steps: 4 }); // a week, of 3 px a day
      const moved = await drop(page);
      expect(moved.start.slice(0, 10)).toBe('2026-11-08'); // midnight on the 9th in Berlin
    });
  }

  test('while a bar booked by the minute is held, too, and after', async ({ page }) => {
    await bookedByTheMinute(page);
    const target = await openWith(page, 'year', WEEKS);
    const drawn = () => axis(page).evaluate((node) => node.scrollWidth);
    const before = await drawn();
    const at = await stillCenter(page, target);
    await axis(page).evaluate((node) => {
      const widths: number[] = [];
      Object.assign(window, { widths });
      const look = () => {
        widths.push(node.scrollWidth);
        requestAnimationFrame(look);
      };
      look();
    });
    const widest = () => page.evaluate(() => Math.max(...(window as unknown as { widths: number[] }).widths));
    await hold(page, at, { x: at.x + 10, y: at.y });
    await setWidth(page, 1500);
    expect(await drawn()).toBe(before);
    await drop(page);
    await page.waitForTimeout(600);
    await fits(page);
    expect(await widest()).toBeLessThan(before * 1.2); // nor for a moment
  });
});

test.describe('where a new width moves the days under the pointer, the bar goes back', () => {
  /** Nothing was sent, and the bar is where a fresh page puts it. */
  async function wentBack(page: Page, target: Locator): Promise<void> {
    await page.mouse.up();
    await page.waitForTimeout(600);
    expect(writes).toEqual([]);
    const { x, width } = await box(target);
    await page.reload();
    await expect(target).toBeVisible();
    await page.waitForTimeout(600);
    const fresh = await box(target);
    expect(Math.abs(fresh.x - x), `${x} for ${fresh.x}`).toBeLessThan(1);
    expect(Math.abs(fresh.width - width), `${width} for ${fresh.width}`).toBeLessThan(1);
  }

  test('a bar dragged in a year as only the timeline gets narrower', async ({ page }) => {
    await page.setViewportSize({ width: 1800, height: HEIGHT });
    const target = await openWith(page, 'year', WEEKS);
    const at = await stillCenter(page, target);
    await hold(page, at, { x: at.x + 30, y: at.y });
    await page.locator('os-timeline').evaluate((node) => {
      node.style.width = '1500px'; // as when a panel opens beside it
    });
    await page.mouse.move(at.x + 40, at.y);
    await page.mouse.up();
    await page.waitForTimeout(600);
    await page.locator('os-timeline').evaluate((node) => node.removeAttribute('style'));
    await wentBack(page, target);
  });

  test('a bar dragged as the timeline itself moves on the page', async ({ page }) => {
    const target = await openWith(page, 'month', DAYS);
    const at = await stillCenter(page, target);
    await hold(page, at, { x: at.x + 40, y: at.y });
    await page.locator('os-timeline').evaluate((node) => {
      node.style.position = 'relative';
      node.style.left = '100px'; // as wide as before
    });
    await page.mouse.move(at.x + 80, at.y, { steps: 4 });
    await page.mouse.up();
    await page.waitForTimeout(600);
    await page.locator('os-timeline').evaluate((node) => node.removeAttribute('style'));
    await wentBack(page, target);
  });

  test('a bar dragged as the name column gets its narrow width', async ({ page }) => {
    await page.setViewportSize({ width: 700, height: HEIGHT });
    await page.clock.setFixedTime(new Date('2026-12-08T10:00:00Z'));
    const target = await openWith(page, 'week', { start: '2026-12-07T08:00:00Z', end: '2026-12-09T08:00:00Z' });
    const { x } = await box(target);
    const { y } = await stillCenter(page, target);
    await hold(page, { x: x + 20, y }, { x: x + 50, y });
    await setWidth(page, 560); // the days start 140 px further left
    await page.mouse.move(x + 60, y, { steps: 4 });
    await wentBack(page, target);
  });
});

test('a bar already dropped stays, though the width changes before the server answered', async ({ page }) => {
  const target = await openWith(page, 'year', WEEKS);
  const at = await stillCenter(page, target);
  await page.route('**/scheduler/v1/bookings/*', async (route) => {
    if (route.request().method() === 'PATCH') await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.continue();
  });
  const week = ((await box(axis(page))).width / 365) * 7;
  await hold(page, at, { x: at.x + week, y: at.y });
  const written = nextWrite(page, 'PATCH');
  await page.mouse.up();
  await setWidth(page, 1800);
  const moved = await saved(await written);
  expect(moved.start.slice(0, 10)).toBe('2026-11-08'); // midnight on the 9th in Berlin
  await page.waitForTimeout(600);
  const { x, width } = await box(target);
  await page.reload();
  await expect(target).toBeVisible();
  await page.waitForTimeout(600);
  const fresh = await box(target);
  expect(Math.abs(fresh.x - x), `${x} for ${fresh.x}`).toBeLessThan(1);
  expect(Math.abs(fresh.width - width), `${width} for ${fresh.width}`).toBeLessThan(1);
});

test('a page scrolled sideways leaves a drag alone', async ({ page }) => {
  const target = await openWith(page, 'month', DAYS);
  await page.evaluate(() => {
    document.body.style.width = '3000px'; // so that the page scrolls
    (document.querySelector('os-timeline') as HTMLElement).style.width = '1385px';
  });
  await page.waitForTimeout(600);
  const at = await stillCenter(page, target);
  await hold(page, at, { x: at.x + 30, y: at.y });
  await page.evaluate(() => window.scrollBy(100, 0));
  expect(await page.evaluate(() => window.scrollX)).toBe(100);
  await page.mouse.move(at.x + 40, at.y);
  const moved = await drop(page);
  // A day by the pointer, and two and a half by the page: where the bar was drawn.
  expect(moved.start).toBe('2026-12-11T20:00:00Z');
});

test('a bar let go right after the timeline moved on the page lands on the days it showed', async ({ page }) => {
  const target = await openWith(page, 'month', DAYS);
  const at = await stillCenter(page, target);
  await hold(page, at, { x: at.x + 80, y: at.y });
  await page.locator('os-timeline').evaluate((node) => {
    node.style.position = 'relative';
    node.style.left = '100px';
  });
  const moved = await drop(page);
  expect(moved.start).toBe('2026-12-10T08:00:00Z');
});

test('a new height leaves a drag in a year alone', async ({ page }) => {
  const target = await openWith(page, 'year', WEEKS);
  const at = await stillCenter(page, target);
  await hold(page, at, { x: at.x + 10, y: at.y });
  await page.setViewportSize({ width: 1400, height: 600 });
  await page.waitForTimeout(600);
  const week = ((await box(axis(page))).width / 365) * 7;
  await page.mouse.move(at.x + week, at.y, { steps: 4 });
  const moved = await drop(page);
  expect(moved.start.slice(0, 10)).toBe('2026-11-08'); // midnight on the 9th in Berlin
});

test('a new width that moves no day leaves the drag alone', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-08T10:00:00Z'));
  const target = await openWith(page, 'week', DAYS);
  const at = await stillCenter(page, target);
  await hold(page, at, { x: at.x + 50, y: at.y });
  await setWidth(page, 1385); // as when a scrollbar takes its place beside the rows
  await page.mouse.move(at.x + 100, at.y, { steps: 4 }); // a day
  const moved = await drop(page);
  expect(Date.parse(moved.start)).toBe(Date.parse('2026-12-09T08:00:00Z'));
});
