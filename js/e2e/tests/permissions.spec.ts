/**
 * Permissions in the demo host (M3 spec §3, §9): its hooks answer with the ready-made model, `decide()`. Alice owns the
 * tenant. Bob and Chris, as the group `staff`, are members in Vacation; Bob is also a member in Lab equipment and
 * On-call; Chris and Dana are viewers in Lab equipment and Projects; everyone may view On-call. The people's rows are
 * linked to their users, so a booking on Bob's row is his own.
 */
import { expect, type Locator, type Page, test } from '@playwright/test';
import {
  bar,
  booking,
  center,
  create,
  DAY,
  drag,
  HOUR,
  open,
  row,
  showWorkspace,
  THIS_WEEK,
  toast,
  VACATION_ROWS,
} from './helpers';

/** Monday 2027-01-25 to Sunday: a week no other test books in. */
const FAR_WEEK = 'locale=en&view=week&date=2027-01-25';

function editor(page: Page): Locator {
  return page.locator('os-timeline .b-event-editor');
}

function menuItem(page: Page, name: string): Locator {
  return page.locator('os-timeline .b-menu').getByRole('menuitem', { name, exact: true });
}

/** Counts the writes the page sends to the API from now on. */
function writes(page: Page): { count: number } {
  const seen = { count: 0 };
  page.on('request', (request) => {
    if (request.method() !== 'GET' && new URL(request.url()).pathname.startsWith('/scheduler/')) seen.count += 1;
  });
  return seen;
}

test('Dana sees no Vacation workspace', async ({ page }) => {
  await open(page, THIS_WEEK, 'Dana');
  await expect(page.locator('#workspace option')).toHaveText(['Lab equipment', 'Projects', 'On-call', 'Meeting rooms']); // everyone is a member of Meeting rooms
});

test('on Projects, Dana can neither move a bar nor draw a booking', async ({ page }) => {
  await open(page, THIS_WEEK, 'Dana');
  await showWorkspace(page, 'Projects', ['Alice', 'Bob', 'Chris']);
  const redesign = await booking(page, 'Projects', 'Website redesign'); // Chris, Monday to Wednesday
  const target = await bar(page, redesign, 'Chris');
  await expect(target).toHaveClass(/b-read-only/);
  const sent = writes(page);
  const before = await target.boundingBox();
  const from = await center(target);
  await drag(page, from, { x: from.x + DAY, y: from.y });
  await page.waitForTimeout(500); // a drop would have been sent by now
  expect(await target.boundingBox()).toEqual(before);

  const y = (await center(await row(page, 'Chris'))).y;
  const friday = (before?.x ?? 0) + 4 * DAY;
  await drag(page, { x: friday + 9 * HOUR, y }, { x: friday + 13 * HOUR, y });
  await page.mouse.dblclick(friday + DAY + 12 * HOUR, y); // Saturday noon
  await page.waitForTimeout(500); // the editor would be open by now
  await expect(editor(page)).toBeHidden();
  expect(sent.count).toBe(0);
});

test("Bob drags his vacation onto Alice's row: it snaps back with the permission message", async ({ page }) => {
  await open(page, FAR_WEEK, 'Bob');
  const trip = await create(page, {
    workspace: 'Vacation',
    type: 'Vacation',
    resource: 'Bob',
    start: '2027-01-24T23:00:00Z', // Monday and Tuesday in Berlin
    end: '2027-01-26T23:00:00Z',
    description: 'City trip',
  });
  expect(trip.status).toBe('requested'); // his own, through the group staff
  await showWorkspace(page, 'Vacation', VACATION_ROWS);
  const target = await bar(page, trip, 'Bob');
  const from = await center(target);
  const refused = page.waitForResponse((response) => response.request().method() === 'PATCH');
  await drag(page, from, { x: from.x, y: (await center(await row(page, 'Alice'))).y });
  expect((await refused).status()).toBe(403);
  await expect(toast(page)).toHaveText('You don’t have permission to do that.');
  await expect(target).toBeVisible();
  await expect(await bar(page, trip, 'Alice')).toHaveCount(0);
});

test('Approve and Decline show for Alice and not for Bob', async ({ page }) => {
  await open(page, FAR_WEEK, 'Bob');
  const request = await create(page, {
    workspace: 'Vacation',
    type: 'Vacation',
    resource: 'Bob',
    start: '2027-01-26T23:00:00Z', // Wednesday and Thursday in Berlin
    end: '2027-01-28T23:00:00Z',
    description: 'Long weekend',
  });
  await showWorkspace(page, 'Vacation', VACATION_ROWS);
  await (await bar(page, request, 'Bob')).click({ button: 'right' });
  await expect(menuItem(page, 'Cancel booking')).toBeVisible(); // the timeline says what he may do (M3 spec §3.8)
  await expect(menuItem(page, 'Approve')).toBeHidden();
  await expect(menuItem(page, 'Decline')).toBeHidden();
  await page.keyboard.press('Escape');

  await page.locator('#sign-out').click();
  await page.getByRole('button', { name: 'Alice' }).click();
  await showWorkspace(page, 'Vacation', VACATION_ROWS);
  await (await bar(page, request, 'Bob')).click({ button: 'right' });
  await expect(menuItem(page, 'Approve')).toBeVisible();
  await expect(menuItem(page, 'Decline')).toBeVisible();
  await page.keyboard.press('Escape');
});
