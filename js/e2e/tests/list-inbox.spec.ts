/**
 * The approvals inbox: `<os-list status="requested">` on the demo's approvals page, Vacation's requests for Alice to
 * decide (M5 spec §12.1; done-when 12). Bob asks in a window of his own; the tests make their requests after the other
 * files' weeks, in May 2027, and one a year out.
 */
import { expect, type Locator, type Page, test } from '@playwright/test';
import { type Booking, closeWindows, create, newPageWindow, openPage, workspaceId } from './helpers';

const APPROVALS = '/demo/approvals';
/** How soon a change shows in another window. */
const SOON = 2_000;

test.afterEach(closeWindows);

function rowOf(page: Page, id: string): Locator {
  return page.locator(`os-list .b-grid-row[data-id="${id}"]`);
}

/** Bob asks for days off, in his own window. */
async function ask(bob: Page, start: string, end: string, description: string): Promise<Booking> {
  const request = await create(bob, {
    workspace: 'Vacation',
    type: 'Vacation',
    resource: 'Bob',
    start,
    end,
    description,
  });
  expect(request.status).toBe('requested');
  return request;
}

test('done-when 12: Alice approves Bob’s request from its menu; the row leaves, and Chris’s list shows it confirmed', async ({
  page,
  browser,
}) => {
  const bob = await newPageWindow(browser, 'Bob', '/demo/list', 'locale=en', 'os-list');
  const request = await ask(bob, '2027-05-03T22:00:00Z', '2027-05-05T22:00:00Z', 'Inbox: Bob asks');
  await openPage(page, APPROVALS, 'locale=en', 'Alice', 'os-list');
  const row = rowOf(page, request.id);
  await expect(row).toBeVisible();
  // Requests at any date are no range to export: the toolbar keeps "Subscribe", not "Export CSV".
  await expect(page.locator('os-list').getByRole('button', { name: 'Subscribe' })).toBeVisible();
  await expect(page.locator('os-list').getByRole('button', { name: 'Export CSV' })).toHaveCount(0);

  const vacation = await workspaceId(page, 'Vacation');
  const chris = await newPageWindow(
    browser,
    'Chris',
    '/demo/list',
    `workspace=${vacation}&locale=en&from=2027-05-03&to=2027-05-09`,
    'os-list',
  );
  const status = rowOf(chris, request.id).locator('.b-grid-cell[data-column-id="status"]');
  await expect(status).toContainText('Requested');

  await row.locator('.b-grid-cell[data-column-id="resources"]').click({ button: 'right' });
  await page.locator('os-list').getByRole('menuitem', { name: 'Approve' }).click();
  const dialog = page.locator('os-list dialog.os-comment');
  await dialog.getByRole('button', { name: 'Approve' }).click();
  await expect(row).toHaveCount(0);
  await expect(status).toContainText('Confirmed', { timeout: SOON });
});

test('done-when 12: a request Bob makes shows in Alice’s inbox at once, and so does one a year out', async ({
  page,
  browser,
}) => {
  await openPage(page, APPROVALS, 'locale=en', 'Alice', 'os-list');
  const bob = await newPageWindow(browser, 'Bob', '/demo/list', 'locale=en', 'os-list');
  const soon = await ask(bob, '2027-05-10T22:00:00Z', '2027-05-12T22:00:00Z', 'Inbox: Bob asks again');
  await expect(rowOf(page, soon.id)).toBeVisible({ timeout: SOON });
  const later = await ask(bob, '2027-12-06T23:00:00Z', '2027-12-08T23:00:00Z', 'Inbox: Bob asks a year out');
  await expect(rowOf(page, later.id)).toBeVisible({ timeout: SOON });

  // Bob takes both back: they leave the inbox.
  for (const request of [soon, later]) {
    const cancelled = await bob.request.post(`/scheduler/v1/bookings/${request.id}/cancel`, { data: {} });
    expect(cancelled.status()).toBe(200);
    await expect(rowOf(page, request.id)).toHaveCount(0, { timeout: SOON });
  }
});
