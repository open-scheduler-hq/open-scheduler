/**
 * The timeline's tips: what stands beside the pointer over the empty schedule and beside a bar being drawn, moved or
 * resized, and the tip of a bar that has the focus.
 */
import { expect, type Locator, type Page, test } from '@playwright/test';
import {
  bar,
  booking,
  box,
  center,
  closeWindows,
  create,
  DAY,
  dayStart,
  drag,
  nextWrite,
  open,
  row,
  showWorkspace,
  stillCenter,
  THIS_WEEK,
  VACATION_ROWS,
} from './helpers';

test.afterAll(closeWindows);

/** A week in which nobody has anything. */
const QUIET_WEEK = 'locale=en&view=week&date=2027-02-08';

const tip = (page: Page, kind: string): Locator => page.locator(`os-timeline ${kind}`);
/** The times a tip names, from its top. */
const times = (shown: Locator): Locator => shown.locator('.b-sch-date-text, .b-sch-clock-text');

/** Presses at `from` and moves to `to`, still holding: the tip of what is being dragged stays to be read. */
async function hold(page: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 8 });
  await page.mouse.move(to.x, to.y, { steps: 8 });
}

test('over days, the tip names the day, and a time only at a half day’s noon', async ({ page }) => {
  await open(page, QUIET_WEEK);
  await showWorkspace(page, 'Vacation', VACATION_ROWS);
  const monday = await dayStart(page, 'Mo 08');
  const { y } = await center(await row(page, 'Bob'));
  const hover = times(tip(page, '.b-sch-schedule-tip'));
  await page.mouse.move(monday + 0.25 * DAY, y);
  await expect(hover).toHaveText('Feb 8, 2027');
  await page.mouse.move(monday + 0.75 * DAY, y);
  await expect(hover).toHaveText('Feb 8, 2027, 12:00 PM');
});

test('over hours, the tip still names the time', async ({ page }) => {
  await open(page, THIS_WEEK);
  const target = await center(await bar(page, await booking(page, 'Lab equipment', 'Cell imaging'), 'Microscope 1'));
  await page.mouse.move(target.x - DAY, target.y);
  await expect(times(tip(page, '.b-sch-schedule-tip'))).toHaveText(/^Dec 14, 2026 \d+(:\d\d)? AM$/);
});

test('drawing, moving and resizing whole days names them, the last one included', async ({ page }) => {
  await open(page, QUIET_WEEK);
  const trip = await create(page, {
    workspace: 'Vacation',
    type: 'Vacation',
    resource: 'Chris',
    start: '2027-02-07T23:00:00Z', // Monday in Berlin, to Wednesday noon
    end: '2027-02-10T11:00:00Z',
    description: 'A trip',
  });
  await showWorkspace(page, 'Vacation', VACATION_ROWS);
  const target = await bar(page, trip, 'Chris');
  const away = await box(target);
  const chris = await center(target);

  // Bob's row, Monday to Wednesday.
  const bob = await center(await row(page, 'Bob'));
  await hold(page, { x: away.x + 4, y: bob.y }, { x: away.x + 2.95 * DAY, y: bob.y });
  await expect(times(tip(page, '.b-sch-drag-create-tooltip'))).toHaveText('Feb 8 – 10, 2027');
  await page.keyboard.press('Escape');
  await page.mouse.up();

  // The tip of a bar being moved has no class of its own: it's the one that shows a start.
  const span = times(page.locator('os-timeline .b-tooltip:visible', { has: page.locator('.b-sch-tip-valid') }));
  await hold(page, chris, { x: chris.x + 0.5 * DAY, y: chris.y });
  await expect(span).toHaveText('Feb 8, 2027, 12:00 PM – Feb 10, 2027');
  await page.keyboard.press('Escape');
  await page.mouse.up();

  // An aborted move slides back: measured on its way, the bar's end is not where the pointer goes down.
  await expect.poll(async () => Math.round((await box(target)).x - away.x)).toBe(0);
  await target.hover(); // its handles show under the pointer
  const { x, width } = await box(target); // where it is now: the row may have scrolled
  await hold(page, { x: x + width - 3, y: chris.y }, { x: x + 3.95 * DAY, y: chris.y });
  const resized = tip(page, '.b-sch-event-resize-tip');
  await expect(times(resized)).toHaveText('Feb 8 – 11, 2027');
  // The longest one there is still stands inside its tip.
  await page.mouse.move(x + 3.5 * DAY, chris.y, { steps: 4 });
  await expect(times(resized)).toHaveText('Feb 8, 2027, 12:00 AM – Feb 11, 2027, 12:00 PM');
  const [around, inside] = [await box(resized), await box(times(resized))];
  expect(inside.x + inside.width).toBeLessThanOrEqual(around.x + around.width);
  await page.keyboard.press('Escape');
  await page.mouse.up();
});

test('a focused bar’s tip goes with the focus', async ({ page }) => {
  await open(page, THIS_WEEK);
  const target = await bar(page, await booking(page, 'Lab equipment', 'Cell imaging'), 'Microscope 1');
  const shown = page.locator('os-timeline .b-tooltip', { hasText: 'Cell imaging' });
  await page.keyboard.press('Tab'); // the keyboard is in use: a focus from now on shows
  await target.focus();
  await expect(shown).toBeVisible();
  await page.locator('#locale').focus();
  await expect(shown).toBeHidden();

  // Not while the pointer is on the bar: it's the pointer's tip then.
  await target.focus();
  await target.hover();
  await expect(shown).toBeVisible();
  await page.locator('#locale').focus();
  await page.waitForTimeout(400); // longer than a tip takes to go
  await expect(shown).toBeVisible();
});

test('a bar whose tip still fades is dropped on the row under it', async ({ page }) => {
  await open(page, 'locale=en&view=week&date=2027-06-28');
  const made = await create(page, {
    workspace: 'Lab equipment',
    type: 'Booking',
    resource: 'Microscope 2',
    start: '2027-06-30T06:00:00Z',
    end: '2027-06-30T14:00:00Z',
    description: 'Up one row',
  });
  await page.reload();
  const from = await stillCenter(page, await bar(page, made, 'Microscope 2'));
  await page.mouse.move(from.x, from.y);
  const shown = tip(page, '.b-sch-event-tooltip');
  await expect(shown).toBeVisible();
  await expect.poll(() => shown.evaluate((element) => element.getAnimations({ subtree: true }).length)).toBe(0);
  // The tip stands over the row above, and takes 0.3 s to go once the drag starts: the drop comes sooner.
  const above = await center(await row(page, 'Microscope 1'));
  const around = await box(shown);
  expect(above.y).toBeGreaterThan(around.y);
  expect(above.y).toBeLessThan(around.y + around.height);
  const moved = nextWrite(page, 'PATCH');
  await drag(page, from, { x: from.x, y: above.y });
  expect((await moved).status()).toBe(200);
  await expect(await bar(page, made, 'Microscope 1')).toHaveCount(1);
});
