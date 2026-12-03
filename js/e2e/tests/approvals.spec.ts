/**
 * Approvals in the demo host (M2 spec §5, §11): vacations need approval, which only Alice gives. Bob's request (three
 * weeks after the sample's Monday) waits for her; she approves or declines from a booking's menu, with an optional
 * comment. The other tests make their own bookings through the API, since later files use the sample's.
 */
import { expect, type Locator, type Page, test } from '@playwright/test';
import {
  type Booking,
  bar,
  booking,
  center,
  create,
  DAY,
  drag,
  nextWrite,
  open,
  showWorkspace,
  toast,
  VACATION_ROWS,
} from './helpers';

/** The week of Bob's request, Monday 2027-01-04 to Friday. */
const REQUEST_WEEK = 'locale=en&view=week&date=2027-01-04';
const NEXT_WEEK = 'locale=en&view=week&date=2027-01-11';

function menuItem(page: Page, name: string): Locator {
  return page.locator('os-timeline .b-menu').getByRole('menuitem', { name, exact: true });
}

function commentDialog(page: Page): Locator {
  return page.locator('os-timeline dialog.os-comment');
}

function status(page: Page, action: 'approve' | 'decline' | 'cancel') {
  return page.waitForResponse((response) => new URL(response.url()).pathname.endsWith(`/${action}`));
}

function eventOf(target: Locator): Locator {
  return target.locator('.b-sch-event');
}

test("Bob's request is hatched, and its tooltip says it waits for approval", async ({ page }) => {
  await open(page, REQUEST_WEEK);
  await showWorkspace(page, 'Vacation', VACATION_ROWS);
  const request = await booking(page, 'Vacation', 'Skiing');
  expect(request.status).toBe('requested');
  const target = await bar(page, request, 'Bob');
  await expect(eventOf(target)).toHaveClass(/os-pending/);
  await target.hover();
  await expect(page.locator('os-timeline .b-sch-event-tooltip')).toContainText('Waiting for approval');
});

test('Alice approves it from the menu with a comment: the bar turns solid, and the history says who did what', async ({
  page,
}) => {
  await open(page, REQUEST_WEEK);
  await showWorkspace(page, 'Vacation', VACATION_ROWS);
  const request = await booking(page, 'Vacation', 'Skiing');
  const target = await bar(page, request, 'Bob');
  await target.click({ button: 'right' });
  await expect(menuItem(page, 'Decline')).toBeVisible();
  await expect(menuItem(page, 'Cancel booking')).toBeVisible();
  await menuItem(page, 'Approve').click();

  const dialog = commentDialog(page);
  await expect(dialog.getByRole('heading')).toHaveText('Approve this booking?');
  await dialog.getByRole('textbox', { name: 'Comment' }).fill('Enjoy the snow!');
  const approved = status(page, 'approve');
  await dialog.getByRole('button', { name: 'Approve' }).click();
  expect((await approved).status()).toBe(200);
  await expect(dialog).toHaveCount(0);
  await expect(eventOf(target)).not.toHaveClass(/os-pending/);
  await expect(page.locator('#events li').first()).toContainText('os-booking-saved');

  const response = await page.request.get(`/scheduler/v1/bookings/${request.id}/history`);
  const history = (await response.json()) as { items: { status: string; user_id: string; comment: string | null }[] };
  expect(history.items.map((entry) => [entry.status, entry.user_id, entry.comment])).toEqual([
    ['requested', 'bob', null],
    ['confirmed', 'alice', 'Enjoy the snow!'],
  ]);
});

test('a request Alice declines from the menu leaves the timeline', async ({ page }) => {
  await open(page, REQUEST_WEEK);
  const request = await create(page, {
    workspace: 'Vacation',
    type: 'Vacation',
    resource: 'Chris',
    start: '2027-01-03T23:00:00Z', // Monday and Tuesday in Berlin
    end: '2027-01-05T23:00:00Z',
    description: 'Long weekend',
  });
  expect(request.status).toBe('requested');
  await showWorkspace(page, 'Vacation', VACATION_ROWS);
  const target = await bar(page, request, 'Chris');
  await target.click({ button: 'right' });
  await menuItem(page, 'Decline').click();
  const dialog = commentDialog(page);
  await expect(dialog.getByRole('heading')).toHaveText('Decline this booking?');
  await dialog.getByRole('textbox', { name: 'Comment' }).fill('Not this week, sorry.');
  const declined = status(page, 'decline');
  await dialog.getByRole('button', { name: 'Decline' }).click();
  expect((await declined).status()).toBe(200);
  await expect(target).toHaveCount(0);
});

test('signed in as Bob, his own request offers no Approve or Decline', async ({ page }) => {
  await open(page, NEXT_WEEK, 'Bob');
  const request = await create(page, {
    workspace: 'Vacation',
    type: 'Vacation',
    resource: 'Bob',
    start: '2027-01-12T23:00:00Z', // Wednesday and Thursday in Berlin
    end: '2027-01-14T23:00:00Z',
    description: 'Dentist',
  });
  await showWorkspace(page, 'Vacation', VACATION_ROWS);
  const target = await bar(page, request, 'Bob');
  await target.click({ button: 'right' });
  await expect(menuItem(page, 'Cancel booking')).toBeVisible(); // the timeline says what he may do (M3 spec §3.8)
  await expect(menuItem(page, 'Approve')).toBeHidden();
  await expect(menuItem(page, 'Decline')).toBeHidden();
  await page.keyboard.press('Escape');
});

test('an Approve the server refuses, from a timeline loaded before the permission went, is refused with its message and the bar stays hatched', async ({
  page,
}) => {
  // The timeline offers Approve, as if Bob still had the permission when it loaded; the server has the last word.
  await page.route('**/timeline?*', async (route) => {
    const response = await route.fetch();
    const view = (await response.json()) as { allowed: Record<string, string[]> };
    for (const [id, actions] of Object.entries(view.allowed)) view.allowed[id] = [...new Set([...actions, 'approve'])];
    await route.fulfill({ response, json: view });
  });
  await open(page, NEXT_WEEK, 'Bob');
  const request = await create(page, {
    workspace: 'Vacation',
    type: 'Vacation',
    resource: 'Bob',
    start: '2027-01-10T23:00:00Z', // Monday and Tuesday in Berlin
    end: '2027-01-12T23:00:00Z',
    description: 'Errands',
  });
  await showWorkspace(page, 'Vacation', VACATION_ROWS);
  const target = await bar(page, request, 'Bob');
  await target.click({ button: 'right' });
  await menuItem(page, 'Approve').click();
  const refused = status(page, 'approve');
  await commentDialog(page).getByRole('button', { name: 'Approve' }).click();
  expect((await refused).status()).toBe(403);
  await expect(toast(page)).toHaveText('You don’t have permission to do that.');
  await expect(eventOf(target)).toHaveClass(/os-pending/);
});

test('a confirmed vacation dragged to other days waits for approval again, and is drawn pending', async ({ page }) => {
  await open(page, NEXT_WEEK);
  const trip = await create(page, {
    workspace: 'Vacation',
    type: 'Vacation',
    resource: 'Alice',
    start: '2027-01-12T23:00:00Z', // Wednesday and Thursday in Berlin
    end: '2027-01-14T23:00:00Z',
    description: 'Ski trip',
    status: 'confirmed',
  });
  await showWorkspace(page, 'Vacation', VACATION_ROWS);
  const target = await bar(page, trip, 'Alice');
  await expect(eventOf(target)).not.toHaveClass(/os-pending/);

  const from = await center(target);
  const written = nextWrite(page, 'PATCH');
  await drag(page, from, { x: from.x + DAY, y: from.y }); // a day later: Thursday and Friday
  const response = await written;
  expect(response.status()).toBe(200);
  const moved = (await response.json()) as Booking;
  expect([new Date(moved.start).toISOString(), moved.status]).toEqual(['2027-01-13T23:00:00.000Z', 'requested']);
  await expect(eventOf(target)).toHaveClass(/os-pending/);
  // Bryntum turns its tooltip off for 200 ms after a drop (docs/bryntum.md): leave the bar and come back until it shows.
  await expect(async () => {
    await page.mouse.move(0, 0);
    await target.hover();
    const tooltip = page.locator('os-timeline .b-sch-event-tooltip');
    await expect(tooltip).toContainText('Waiting for approval', { timeout: 1000 });
  }).toPass();
  await target.click({ button: 'right' });
  await expect(menuItem(page, 'Approve')).toBeVisible(); // the bar's record has the new status, not only its class
  await page.keyboard.press('Escape');
});

test('a confirmed booking offers only Cancel; Back sends nothing, and a cancelled one leaves the timeline', async ({
  page,
}) => {
  await open(page, REQUEST_WEEK);
  const confirmed = await create(page, {
    workspace: 'Vacation',
    type: 'Vacation',
    resource: 'Alice',
    start: '2027-01-03T23:00:00Z',
    end: '2027-01-05T23:00:00Z',
    description: 'Conference',
    status: 'confirmed',
  });
  expect(confirmed.status).toBe('confirmed');
  await showWorkspace(page, 'Vacation', VACATION_ROWS);
  const target = await bar(page, confirmed, 'Alice');
  await expect(eventOf(target)).not.toHaveClass(/os-pending/);

  await target.click({ button: 'right' });
  await expect(menuItem(page, 'Approve')).toBeHidden();
  await expect(menuItem(page, 'Decline')).toBeHidden();
  await menuItem(page, 'Cancel booking').click();
  const dialog = commentDialog(page);
  await expect(dialog.getByRole('heading')).toHaveText('Cancel this booking?');
  let sent = false;
  page.on('request', (request) => {
    if (request.url().endsWith('/cancel')) sent = true;
  });
  await dialog.getByRole('button', { name: 'Back' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(target).toBeVisible();
  expect(sent).toBe(false);

  await target.click({ button: 'right' });
  await menuItem(page, 'Cancel booking').click();
  const cancelled = status(page, 'cancel');
  await commentDialog(page).getByRole('button', { name: 'Cancel booking' }).click();
  expect((await cancelled).status()).toBe(200);
  await expect(target).toHaveCount(0);
});
