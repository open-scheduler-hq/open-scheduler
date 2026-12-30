/**
 * What the views ask before a booking moves (`confirm-moves`) or is deleted (M10 spec §6.3), and how a page refuses a
 * move before that (`os-move-booking`): the timeline, the calendar and the list. The bookings are of these tests alone: Lab equipment, in the weeks of 2027-06-14 and 2027-06-21.
 */
import { expect, type Locator, type Page, test } from '@playwright/test';
import {
  type Booking,
  bar,
  box,
  closeWindows,
  create,
  drag,
  HOUR,
  newWindow,
  nextWrite,
  open,
  openPage,
  row,
  stillCenter,
} from './helpers';

const WEEK = 'locale=en&view=week&date=2027-06-14';

/** Bob's booking of a microscope on a day of June 2027, from 10:00 to 12:00 in Berlin. */
async function bobs(page: Page, day: number, resource: string, description: string): Promise<Booking> {
  const at = (hour: number) => `2027-06-${day}T${String(hour).padStart(2, '0')}:00:00Z`;
  return create(page, {
    workspace: 'Lab equipment',
    type: 'Booking',
    resource,
    start: at(8),
    end: at(10),
    description,
  });
}

test.afterEach(closeWindows);

function question(page: Page, view: string): Locator {
  return page.locator(`${view} dialog.os-dialog`);
}

const lines = (dialog: Locator) => dialog.locator('.os-dialog-body p');
const answer = (dialog: Locator, name: string) => dialog.getByRole('button', { name, exact: true });

/** The writes to bookings the page sends from now on. */
function writes(page: Page): string[] {
  const sent: string[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'GET' && request.url().includes('/v1/bookings/')) sent.push(request.method());
  });
  return sent;
}

async function now(page: Page, id: string): Promise<Booking> {
  return (await (await page.request.get(`/scheduler/v1/bookings/${id}`)).json()) as Booking;
}

test('with confirm-moves a dragged bar asks first: Escape puts it back, Enter moves it', async ({
  browser,
  page: his,
}) => {
  await open(his, WEEK, 'Bob');
  const made = await bobs(his, 16, 'Microscope 1', 'Asked: moved');
  const page = await newWindow(browser, 'Alice', WEEK);
  await page.locator('os-timeline').evaluate((element) => element.setAttribute('confirm-moves', ''));
  const sent = writes(page);
  const mine = await bar(page, made, 'Microscope 1');
  const from = await stillCenter(page, mine);
  await drag(page, from, { x: from.x + 3 * HOUR, y: from.y });
  const asked = question(page, 'os-timeline');
  await expect(asked.getByRole('heading')).toHaveText('Move this booking?');
  await expect(lines(asked)).toHaveText([
    'Booking',
    'Bob · Microscope 1',
    /^Before: Jun 16, 2027, 10:00 AM – 12:00 PM$/,
    /^After: Jun 16, 2027, 1:00 – 3:00 PM$/,
    'Bob will be told.',
  ]);
  await expect(answer(asked, 'Move')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(asked).toHaveCount(0);
  await expect.poll(async () => Math.round((await stillCenter(page, mine)).x - from.x)).toBe(0);
  expect([sent, (await now(page, made.id)).version]).toEqual([[], made.version]);

  // On another row this time.
  const other = await stillCenter(page, await row(page, 'Microscope 2'));
  await drag(page, from, { x: from.x + 3 * HOUR, y: other.y });
  await expect(lines(asked).nth(2)).toHaveText(/^Before: Microscope 1, Jun 16/);
  await expect(lines(asked).nth(3)).toHaveText(/^After: Microscope 2, Jun 16/);
  const moved = nextWrite(page, 'PATCH');
  await page.keyboard.press('Enter');
  expect((await moved).status()).toBe(200);
  await expect(asked).toHaveCount(0);
  await expect(await bar(page, made, 'Microscope 2')).toHaveCount(1);
  expect((await now(page, made.id)).start).toBe('2027-06-16T11:00:00Z');
});

test('a question goes once somebody else moves or deletes the booking, says why, and saves nothing over it', async ({
  browser,
  page: his,
}) => {
  await open(his, WEEK, 'Bob');
  const made = await bobs(his, 18, 'Microscope 1', 'Asked: changed meanwhile');
  const page = await newWindow(browser, 'Alice', WEEK);
  await page.locator('os-timeline').evaluate((element) => element.setAttribute('confirm-moves', ''));
  const sent = writes(page);
  const mine = await bar(page, made, 'Microscope 1');
  const from = await stillCenter(page, mine);
  await drag(page, from, { x: from.x - 3 * HOUR, y: from.y });
  const asked = question(page, 'os-timeline');
  await expect(lines(asked).nth(2)).toHaveText(/^Before: Jun 18, 2027, 10:00 AM – 12:00 PM$/);
  // Bob moves it to 14:00–16:00 while Alice reads: her bar goes there, not to where she had dropped it.
  const his2 = await his.request.patch(`/scheduler/v1/bookings/${made.id}`, {
    data: { start: '2027-06-18T12:00:00Z', end: '2027-06-18T14:00:00Z' },
    headers: { 'If-Match': `"${made.version}"` },
  });
  expect(his2.status(), await his2.text()).toBe(200);
  await expect(asked).toHaveCount(0);
  const said = page.locator('os-timeline .os-toast');
  await expect(said).toContainText('Someone else changed this booking in the meantime.');
  await expect.poll(async () => Math.round((await stillCenter(page, mine)).x - from.x)).toBe(Math.round(4 * HOUR));
  expect([sent, (await now(page, made.id)).start]).toEqual([[], '2027-06-18T12:00:00Z']);

  // The question again, about where it is now; this time he deletes the booking.
  const next = await stillCenter(page, mine);
  await drag(page, next, { x: next.x - 3 * HOUR, y: next.y });
  await expect(lines(asked).nth(2)).toHaveText(/^Before: Jun 18, 2027, 2:00 – 4:00 PM$/);
  expect((await his.request.delete(`/scheduler/v1/bookings/${made.id}`)).status()).toBe(204);
  await expect(asked).toHaveCount(0);
  await expect(
    said.filter({ hasText: 'Someone else cancelled, declined or deleted this booking in the meantime.' }),
  ).toBeVisible();
  await expect(mine).toHaveCount(0);
  expect(sent).toEqual([]);
});

test('with confirm-moves a pulled edge asks too, one’s own booking as well: it promises nobody a word', async ({
  page,
}) => {
  // A day fills the width: in a week, two hours are too narrow to have an edge to pull.
  await open(page, 'locale=en&view=day&date=2027-06-17', 'Bob');
  const made = await bobs(page, 17, 'Microscope 1', 'Asked: longer');
  await page.reload();
  await page.locator('os-timeline').evaluate((element) => element.setAttribute('confirm-moves', ''));
  const mine = await bar(page, made, 'Microscope 1');
  await stillCenter(page, mine);
  await mine.hover(); // its handles show under the pointer
  const before = await box(mine);
  const edge = { x: before.x + before.width - 3, y: before.y + before.height / 2 };
  await drag(page, edge, { x: edge.x + before.width, y: edge.y });
  const asked = question(page, 'os-timeline');
  await expect(lines(asked)).toHaveText([
    'Booking',
    'Bob · Microscope 1',
    /^Before: Jun 17, 2027, 10:00 AM – 12:00 PM$/,
    /^After: Jun 17, 2027, 10:00 AM – 2:00 PM$/,
  ]);
  await answer(asked, 'Cancel').click();
  await expect.poll(async () => Math.round((await box(mine)).width - before.width)).toBe(0);
  expect((await now(page, made.id)).version).toBe(made.version);
});

/** The page refuses every move `element` tells it of, until `data-lets` is set; what it was told, by `movesOf`. */
async function refuseMoves(element: Locator): Promise<void> {
  await element.evaluate((view: HTMLElement) => {
    const told: string[][] = [];
    Object.assign(view, { told });
    view.addEventListener('os-move-booking', (event) => {
      const { booking, start, end, fromResourceId = '', toResourceId = '' } = (event as CustomEvent).detail;
      told.push([booking.id, start.toISOString(), end.toISOString(), fromResourceId, toResourceId]);
      if (!('lets' in view.dataset)) event.preventDefault();
    });
  });
}

const movesOf = (element: Locator) =>
  element.evaluate((view) => (view as unknown as { told: string[][] }).told.splice(0));

test('a page refuses a drop on another row: nothing is asked or sent, and the bar goes back', async ({ page }) => {
  await open(page, WEEK, 'Bob');
  const made = await bobs(page, 15, 'Microscope 1', 'Refused by the page');
  await page.reload();
  const timeline = page.locator('os-timeline');
  await refuseMoves(timeline);
  const sent = writes(page);
  const mine = await bar(page, made, 'Microscope 1');
  const from = await stillCenter(page, mine);
  const other = await stillCenter(page, await row(page, 'Microscope 2'));
  const microscope1 = made.resources[0]?.resource_id ?? '';
  // Without `confirm-moves` and with it.
  for (const asks of [false, true]) {
    if (asks) await timeline.evaluate((element) => element.setAttribute('confirm-moves', ''));
    await drag(page, from, { x: from.x + 3 * HOUR, y: other.y });
    await expect
      .poll(() => movesOf(timeline))
      .toEqual([[made.id, '2027-06-15T11:00:00.000Z', '2027-06-15T13:00:00.000Z', microscope1, expect.any(String)]]);
    await expect.poll(async () => await stillCenter(page, mine)).toEqual(from);
    await expect(question(page, 'os-timeline')).toHaveCount(0);
    expect(sent).toEqual([]);
  }

  // One the page lets pass is asked about as before; within the row it is told no rows.
  await timeline.evaluate((element) => element.setAttribute('data-lets', ''));
  await drag(page, from, { x: from.x + 3 * HOUR, y: from.y });
  const moved = nextWrite(page, 'PATCH');
  await answer(question(page, 'os-timeline'), 'Move').click();
  expect((await moved).status()).toBe(200);
  expect(await movesOf(timeline)).toEqual([[made.id, '2027-06-15T11:00:00.000Z', '2027-06-15T13:00:00.000Z', '', '']]);
});

test('a page refuses a move in the calendar: the entry goes back', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 1400 }); // the whole day shows: nothing scrolls during a drag
  const week = 'locale=en&view=week&date=2027-06-21';
  await openPage(page, '/demo/calendar', week, 'Bob', 'os-calendar');
  const made = await bobs(page, 24, 'Microscope 1', 'Refused in the calendar');
  await page.reload();
  const mine = page.locator(`os-calendar .b-cal-event-wrap[data-event-id="${made.id}"]`);
  await expect(mine).toHaveCount(1);
  const calendar = page.locator('os-calendar');
  await refuseMoves(calendar);
  const sent = writes(page);
  const day = await box(page.locator('os-calendar .b-day-view-day-detail[data-date="2027-06-24"]'));
  const before = await box(mine);
  const from = { x: before.x + before.width / 2, y: before.y + before.height / 2 };
  await drag(page, from, { x: from.x, y: from.y + (2 * day.height) / 24 });
  await expect
    .poll(() => movesOf(calendar))
    .toEqual([[made.id, '2027-06-24T10:00:00.000Z', '2027-06-24T12:00:00.000Z', '', '']]);
  await expect(mine).toHaveAttribute('aria-label', /10 AM to 12 PM/);
  await expect.poll(async () => Math.round((await box(mine)).y - before.y)).toBe(0);
  expect([sent, (await now(page, made.id)).version]).toEqual([[], made.version]);
});

test('Delete in a bar’s menu asks first and names the booking; with deletable off it isn’t there', async ({
  browser,
  page: his,
}) => {
  await open(his, WEEK, 'Bob');
  const made = await bobs(his, 18, 'Microscope 1', 'Asked: deleted');
  const page = await newWindow(browser, 'Alice', WEEK);
  const sent = writes(page);
  const mine = await bar(page, made, 'Microscope 1');
  await stillCenter(page, mine);
  const item = page.locator('os-timeline .b-menu-item', { hasText: /^\s*Delete\s*$/ });
  await mine.click({ button: 'right' });
  await item.click();
  const asked = question(page, 'os-timeline');
  await expect(asked.getByRole('heading')).toHaveText('Delete this booking?');
  await expect(lines(asked)).toHaveText([
    'Booking',
    'Bob · Microscope 1',
    /^Jun 18, 2027, 10:00 AM – 12:00 PM$/,
    'Bob will be told.',
  ]);
  await answer(asked, 'Back').click();
  await expect(asked).toHaveCount(0);
  await expect(mine).toHaveCount(1);
  expect(sent).toEqual([]);

  await page.locator('os-timeline').evaluate((element) => element.setAttribute('deletable', 'off'));
  await mine.click({ button: 'right' });
  await expect(page.locator('os-timeline .b-menu-item', { hasText: 'Cancel booking' })).toBeVisible();
  await expect(item).toBeHidden();
  await page.keyboard.press('Escape');

  await page.locator('os-timeline').evaluate((element) => element.removeAttribute('deletable'));
  await mine.click({ button: 'right' });
  await item.click();
  await answer(asked, 'Delete').click();
  await expect(mine).toHaveCount(0);
  expect((await page.request.get(`/scheduler/v1/bookings/${made.id}`)).status()).toBe(404);
});

test('the calendar asks the same before an entry moves, and nothing deletes one with deletable off', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 1400 }); // the whole day shows: nothing scrolls during a drag
  const week = 'locale=en&view=week&date=2027-06-21';
  await openPage(page, '/demo/calendar', week, 'Bob', 'os-calendar');
  const made = await bobs(page, 22, 'Microscope 1', 'Asked: in the calendar');
  await page.reload();
  const mine = page.locator(`os-calendar .b-cal-event-wrap[data-event-id="${made.id}"]`);
  await expect(mine).toHaveCount(1);
  const element = page.locator('os-calendar');
  await element.evaluate((tag) => {
    tag.setAttribute('confirm-moves', '');
    tag.setAttribute('deletable', 'off');
  });
  const sent = writes(page);
  const day = await box(page.locator('os-calendar .b-day-view-day-detail[data-date="2027-06-22"]'));
  const hour = day.height / 24;
  const before = await box(mine);
  const from = { x: before.x + before.width / 2, y: before.y + before.height / 2 };
  await drag(page, from, { x: from.x, y: from.y + 2 * hour });
  const asked = question(page, 'os-calendar');
  await expect(lines(asked)).toHaveText([
    'Booking',
    'Bob · Microscope 1',
    /^Before: Jun 22, 2027, 10:00 AM – 12:00 PM$/,
    /^After: Jun 22, 2027, 12:00 – 2:00 PM$/,
  ]);
  await page.keyboard.press('Escape');
  await expect(asked).toHaveCount(0);
  await expect(mine).toHaveAttribute('aria-label', /10 AM to 12 PM/);
  await expect.poll(async () => Math.round((await box(mine)).y - before.y)).toBe(0);

  await mine.click();
  await page.keyboard.press('Delete');
  await mine.click({ button: 'right' });
  await expect(page.locator('os-calendar .b-menu-item', { hasText: 'Cancel booking' })).toBeVisible();
  await expect(page.locator('os-calendar .b-menu-item', { hasText: /^\s*Delete\s*$/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(asked).toHaveCount(0);
  expect(sent).toEqual([]);

  await drag(page, from, { x: from.x, y: from.y + 2 * hour });
  const moved = nextWrite(page, 'PATCH');
  await page.keyboard.press('Enter');
  expect((await moved).status()).toBe(200);
  await expect(mine).toHaveAttribute('aria-label', /12 PM to 2 PM/);
});

test('Delete in the list’s menu asks first', async ({ page }) => {
  await open(page, WEEK, 'Bob');
  const made = await bobs(page, 23, 'Microscope 1', 'Asked: in the list');
  await page.goto(`/demo/list?workspace=${made.workspace_id}&locale=en&from=2027-06-21&to=2027-06-27`);
  const mine = page.locator(`os-list .b-grid-row[data-id="${made.id}"]`);
  const remove = async (choice: string) => {
    await mine.first().click({ button: 'right' });
    await page.locator('os-list .b-menu-item', { hasText: /^\s*Delete\s*$/ }).click();
    const asked = question(page, 'os-list');
    await expect(lines(asked).nth(1)).toHaveText('Bob · Microscope 1');
    await answer(asked, choice).click();
    await expect(asked).toHaveCount(0);
  };
  await remove('Back');
  await expect(mine).not.toHaveCount(0);
  await remove('Delete');
  await expect(mine).toHaveCount(0);
});
