/**
 * Handover in the demo (M8 part D): the Loans workspace hands its loans over (`handover: "staff"`; Bob is
 * `approver` there) and its strip says the units left (`views.utilization: "left"`). Two loaner laptops overlap on the
 * sample's Tuesday afternoon. By the real clock, the seed lent a tablet that ended yesterday and was never returned
 * (overdue), and one from the seeding hour on for two days, not yet out.
 */
import { expect, type Locator, type Page, test } from '@playwright/test';
import {
  type Booking,
  bar,
  booking,
  closeWindows,
  create,
  formField,
  items,
  open,
  openForm,
  PROJECTS_ROWS,
  showWorkspace,
  stripCell,
  THIS_WEEK,
  workspaceId,
} from './helpers';

const LOANS_ROWS = ['Loaner laptops', 'Tablets'];

test.afterEach(closeWindows);

/** Today's week as the demo's address writes it: the loans by the clock lie around it. */
function thisWeek(): string {
  return weekOf(Date.now());
}

/** The week that holds yesterday, where the late loan ended: on a Sunday, not today's week, which starts with it. */
function yesterdaysWeek(): string {
  return weekOf(Date.now() - 86_400_000);
}

function weekOf(time: number): string {
  return `locale=en&view=week&date=${new Date(time).toISOString().slice(0, 10)}`;
}

/** A loan by its description, from a window around now (the seed lends by the clock). */
async function loan(page: Page, description: string): Promise<Booking> {
  const day = 86_400_000;
  const [from, to] = [new Date(Date.now() - 10 * day), new Date(Date.now() + 10 * day)];
  const window = `from=${from.toISOString()}&to=${to.toISOString()}`;
  const found = (
    await items<Booking>(page, `bookings?workspace_id=${await workspaceId(page, 'Loans')}&${window}`)
  ).find((item) => item.description === description);
  if (!found) throw new Error(`no loan "${description}"`);
  return found;
}

function menuItem(page: Page, name: string): Locator {
  return page.locator('os-timeline .b-menu').getByRole('menuitem', { name, exact: true });
}

function answer(page: Page, action: 'check-out' | 'return') {
  return page.waitForResponse((response) => new URL(response.url()).pathname.endsWith(`/${action}`));
}

test('Bob checks a tablet out from the menu, and takes it back', async ({ page }) => {
  await open(page, thisWeek(), 'Bob');
  await showWorkspace(page, 'Loans', LOANS_ROWS);
  const visit = await loan(page, 'Site visit');
  const target = await bar(page, visit, 'Tablets');
  await target.click({ button: 'right' });
  await expect(menuItem(page, 'Return')).toHaveCount(0);
  const out = answer(page, 'check-out');
  await menuItem(page, 'Check out').click();
  expect((await out).status()).toBe(200);
  await expect(target.locator('.b-sch-event')).toHaveClass(/os-checked-out/);

  await target.click({ button: 'right' });
  await expect(menuItem(page, 'Check out')).toHaveCount(0);
  const back = answer(page, 'return');
  await menuItem(page, 'Return').click();
  expect((await back).status()).toBe(200);
  await expect(target.locator('.b-sch-event')).not.toHaveClass(/os-checked-out/);
  const after = await loan(page, 'Site visit');
  expect([after.checked_out_by, after.returned_by, after.end]).toEqual(['bob', 'bob', visit.end]); // no release
});

test('the overdue tablet shows its tail up to now, and the list’s Overdue finds it', async ({ page }) => {
  await open(page, yesterdaysWeek(), 'Alice');
  await showWorkspace(page, 'Loans', LOANS_ROWS);
  const talk = await loan(page, 'Conference talk');
  expect(talk.overdue).toBe(true);
  const tablets = page.locator('os-timeline .b-grid-sub-grid-normal .b-grid-row').filter({
    has: page.locator('.os-overdue-tail'),
  });
  const tail = tablets.locator('.os-overdue-tail');
  await expect(tail).toHaveCount(1);
  await expect(tail).toHaveAttribute('title', /^Overdue since /);
  expect((await tail.boundingBox())?.width ?? 0).toBeGreaterThan(10);
  await expect((await bar(page, talk, 'Tablets')).locator('.b-sch-event')).toHaveClass(/os-overdue/);

  const id = await workspaceId(page, 'Loans'); // signed in already: the list page opens as Alice
  // Overdue reads every late loan, whatever window the address names, with no navigation, as the inbox does: the loan
  // ended yesterday, and the window is two months out.
  const [from, to] = [60, 67].map((days) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10));
  await page.goto(`/demo/list?workspace=${id}&locale=en&from=${from}&to=${to}&status=overdue`);
  const rows = page.locator('os-list .b-grid-row[data-id]');
  await expect(rows).toHaveCount(1);
  await expect(page.locator('os-list .os-period')).toHaveText('Overdue loans');
  await expect(page.locator('os-list').getByRole('button', { name: 'Back' })).toBeHidden();
  await expect(rows.first().locator('.b-grid-cell[data-column-id="handover"]')).toHaveText('Overdue');
  await expect(rows.first()).toContainText('Tablets');
});

test('the strip says how many loaner laptops are left: 3 of 5 on the busy Tuesday', async ({ page }) => {
  await open(page, THIS_WEEK, 'Alice');
  await showWorkspace(page, 'Loans', LOANS_ROWS);
  await expect(await stripCell(page, 'Loaner laptops', '2026-12-15')).toHaveText('3 of 5');
  await expect(await stripCell(page, 'Loaner laptops', '2026-12-16')).toHaveText('5 of 5');
});

test('the form counts laptops in the reader’s language: 1 unit, 2 units, 2 Stück', async ({ page }) => {
  await open(page, THIS_WEEK, 'Alice');
  await showWorkspace(page, 'Loans', LOANS_ROWS);
  const trip = await booking(page, 'Loans', 'Field trip');
  const form = await openForm(page, await bar(page, trip, 'Loaner laptops'));
  const unit = form.locator('.osf-unit');
  await expect(formField(form, 'amount')).toHaveValue('1');
  await expect(unit).toHaveText('unit');
  await formField(form, 'amount').fill('2');
  await expect(unit).toHaveText('units');

  await page.goto(`/?${THIS_WEEK.replace('locale=en', 'locale=de')}`); // signed in already
  await showWorkspace(page, 'Loans', LOANS_ROWS);
  const german = await openForm(page, await bar(page, trip, 'Loaner laptops'));
  await expect(german.locator('.osf-unit')).toHaveText('Stück');
});

test('`utilization="left"` on people falls back to percent, without errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await open(page, `${THIS_WEEK}&utilization=left`, 'Alice');
  await showWorkspace(page, 'Projects', PROJECTS_ROWS);
  await expect(await stripCell(page, 'Alice', '2026-12-16')).toHaveText('120%');
  expect(errors).toEqual([]);
});

test('the booking form asks for a handover comment, and says the unsaved changes go', async ({ page }) => {
  await open(page, thisWeek(), 'Alice');
  // A loan of its own, out from this hour for a day: returning the seed's overdue one would take it from the tests that
  // look for it.
  const hour = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  const day = await create(page, {
    workspace: 'Loans',
    type: 'Loan',
    resource: 'Tablets',
    start: new Date(hour).toISOString(),
    end: new Date(hour + 86_400_000).toISOString(),
    description: 'Open day',
  });
  expect((await page.request.post(`/scheduler/v1/bookings/${day.id}/check-out`, { data: {} })).status()).toBe(200);
  await showWorkspace(page, 'Loans', LOANS_ROWS);
  const form = await openForm(page, await bar(page, day, 'Tablets'));
  const dialog = form.locator('dialog.os-comment');
  await formField(form, 'description').fill('Open day, Berlin');
  await formField(form, 'return').click();
  await expect(dialog.locator('h2')).toHaveText('Take this booking back?');
  await expect(dialog.locator('.os-comment-note')).toHaveText('Your unsaved changes will be discarded.');
  await dialog.getByRole('button', { name: 'Back' }).click();
  await expect(dialog).toHaveCount(0);

  await formField(form, 'return').click();
  await dialog.locator('textarea').fill('Returned with a scratch');
  const back = answer(page, 'return');
  await dialog.getByRole('button', { name: 'Return' }).click();
  const response = await back;
  expect(response.status()).toBe(200);
  expect(response.request().postDataJSON()).toEqual({ comment: 'Returned with a scratch' });
});
