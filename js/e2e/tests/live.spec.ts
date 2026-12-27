/**
 * Live updates in the demo host (M3 spec §6): Alice and Chris have Vacation open, each in a browser of their own. What
 * Alice changes shows in Chris's window by itself, within two seconds: a sick leave she moves (to Chris, an "Absent"
 * block) and a request she approves. While Chris's stream is down he sees "Offline", and once it's back the changes
 * made meanwhile show; while his tab is hidden it lets the stream go, and catches up when it shows again. A load that
 * a change elsewhere asks for waits while Alice types a new booking. The tests make their own bookings, in the week of
 * 2027-02-01, since later files use the sample's.
 */
import { type Browser, type BrowserContext, expect, type Locator, type Page, test } from '@playwright/test';
import {
  bar,
  box,
  center,
  closeWindows,
  create,
  DAY,
  discardChanges,
  drag,
  formField,
  HOUR,
  newWindow,
  nextWrite,
  open,
  type Requests,
  requestsTo,
  row,
  rowId,
  sheet,
  sheetForm,
  showWorkspace,
  toast,
  VACATION_ROWS,
} from './helpers';

/** Monday 2027-02-01 to Sunday: after the other files' weeks. */
const WEEK = 'locale=en&view=week&date=2027-02-01';
/** How soon a change shows in the other window. */
const SOON = 2_000;
const STREAM = '**/stream*';

test.afterEach(closeWindows);

/** `user` in a browser of their own, with Vacation open on the week; `prepare` runs before the page opens. */
async function window(
  browser: Browser,
  user: string,
  prepare?: (context: BrowserContext) => Promise<unknown>,
): Promise<Page> {
  const page = await newWindow(browser, user, WEEK, prepare);
  await showWorkspace(page, 'Vacation', VACATION_ROWS);
  return page;
}

/** The "Absent" blocks on Bob's row: what Chris sees of the sick leaves there. */
async function absent(page: Page): Promise<Locator> {
  const bob = await rowId(page, 'Bob');
  return page
    .locator(`os-timeline .b-sch-event-wrap[data-resource-id="${bob}"]`)
    .filter({ has: page.locator('.os-private') });
}

function menuItem(page: Page, name: string): Locator {
  return page.locator('os-timeline .b-menu').getByRole('menuitem', { name, exact: true });
}

test('a sick leave Alice moves moves in Chris\'s window too, as his "Absent" block', async ({ page, browser }) => {
  await open(page, WEEK);
  const sick = await create(page, {
    workspace: 'Vacation',
    type: 'Sick leave',
    resource: 'Bob',
    start: '2027-01-31T23:00:00Z', // Monday in Berlin
    end: '2027-02-01T23:00:00Z',
    description: 'Migraine',
  });
  await showWorkspace(page, 'Vacation', VACATION_ROWS);
  const chris = await window(browser, 'Chris');
  const block = await absent(chris);
  await expect(block).toHaveText('Absent');
  const before = await box(block);

  const from = await center(await bar(page, sick, 'Bob'));
  const moved = nextWrite(page, 'PATCH');
  await drag(page, from, { x: from.x + DAY, y: from.y });
  expect((await moved).status()).toBe(200);
  await expect.poll(async () => (await box(block)).x - before.x, { timeout: SOON }).toBeCloseTo(DAY, 0);
});

test("a booking Alice drags to another microscope moves there, saved, and in Bob's window too", async ({
  page,
  browser,
}) => {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await open(page, WEEK);
  const scan = await create(page, {
    workspace: 'Lab equipment',
    type: 'Booking',
    resource: 'Microscope 2',
    start: '2027-02-02T08:00:00Z', // Tuesday, 10:00 to 12:00 in Berlin
    end: '2027-02-02T10:00:00Z',
    description: 'Moved scan',
  });
  await page
    .locator('os-timeline')
    .evaluate((element) => (element as HTMLElement & { reload(): Promise<void> }).reload());
  const bob = await newWindow(browser, 'Bob', WEEK);
  await expect(await bar(bob, scan, 'Microscope 2')).toBeVisible();

  await page.evaluate(() => {
    const heard: string[] = [];
    (window as unknown as { heard: string[] }).heard = heard;
    for (const type of ['os-booking-saved', 'os-booking-rejected', 'os-error']) {
      document.addEventListener(type, () => heard.push(type));
    }
  });
  const from = await center(await bar(page, scan, 'Microscope 2'));
  const moved = nextWrite(page, 'PATCH');
  await drag(page, from, { x: from.x, y: (await center(await row(page, 'Microscope 1'))).y });
  expect((await moved).status()).toBe(200);
  // In Alice's window: saved, on its new row, with no message and no error.
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { heard: string[] }).heard))
    .toEqual(['os-booking-saved']);
  await expect(await bar(page, scan, 'Microscope 1')).toBeVisible();
  await expect(await bar(page, scan, 'Microscope 2')).toHaveCount(0);
  await expect(toast(page)).toHaveCount(0);
  expect(errors).toEqual([]);
  await expect(await bar(bob, scan, 'Microscope 1')).toBeVisible({ timeout: SOON });
  await expect(await bar(bob, scan, 'Microscope 2')).toHaveCount(0);

  // Changed elsewhere, Alice's bar follows, though its row kept its first id through the drag: onto both microscopes,
  // then back onto Microscope 2 alone.
  const onto = async (names: string[]) => {
    const resources = [];
    for (const name of names) resources.push({ resource_id: await rowId(page, name) });
    const changed = await page.request.patch(`/scheduler/v1/bookings/${scan.id}`, { data: { resources } });
    expect(changed.status(), await changed.text()).toBe(200);
  };
  await onto(['Microscope 1', 'Microscope 2']);
  await expect(await bar(page, scan, 'Microscope 2')).toBeVisible({ timeout: SOON });
  await expect(await bar(page, scan, 'Microscope 1')).toBeVisible();
  await onto(['Microscope 2']);
  await expect(await bar(page, scan, 'Microscope 1')).toHaveCount(0, { timeout: SOON });
  await expect(await bar(page, scan, 'Microscope 2')).toBeVisible();
  expect(errors).toEqual([]);
});

test("a request Alice approves shows approved in Chris's window", async ({ page, browser }) => {
  await open(page, WEEK);
  const request = await create(page, {
    workspace: 'Vacation',
    type: 'Vacation',
    resource: 'Bob',
    start: '2027-02-02T23:00:00Z', // Wednesday and Thursday in Berlin
    end: '2027-02-04T23:00:00Z',
    description: 'City trip',
  });
  expect(request.status).toBe('requested');
  await showWorkspace(page, 'Vacation', VACATION_ROWS);
  const chris = await window(browser, 'Chris');
  const seen = (await bar(chris, request, 'Bob')).locator('.b-sch-event');
  await expect(seen).toHaveClass(/os-pending/);

  await (await bar(page, request, 'Bob')).click({ button: 'right' });
  await menuItem(page, 'Approve').click();
  const approved = page.waitForResponse((response) => new URL(response.url()).pathname.endsWith('/approve'));
  await page.locator('os-timeline dialog.os-comment').getByRole('button', { name: 'Approve' }).click();
  expect((await approved).status()).toBe(200);
  await expect(seen).not.toHaveClass(/os-pending/, { timeout: SOON });
});

test('while his stream is down Chris sees "Offline", and once it is back, what changed meanwhile', async ({
  page,
  browser,
}) => {
  await open(page, WEEK);
  const chris = await window(browser, 'Chris', (context) =>
    context.route(STREAM, (route) => route.abort('internetdisconnected')),
  );
  const offline = chris.locator('os-timeline .os-offline');
  await expect(offline).toBeVisible();
  await expect(offline).toHaveText('Offline');
  await expect(offline).toHaveAttribute('title', 'Changes made elsewhere show once the connection is back.');
  const blocks = await absent(chris);
  const shown = await blocks.count();

  await create(page, {
    workspace: 'Vacation',
    type: 'Sick leave',
    resource: 'Bob',
    start: '2027-02-04T23:00:00Z', // Friday in Berlin
    end: '2027-02-05T23:00:00Z',
    description: 'Dentist',
  });
  await chris.context().unroute(STREAM);
  await expect(offline).toBeHidden({ timeout: 10_000 }); // the next try, after a wait of a few seconds at most
  await expect(blocks).toHaveCount(shown + 1, { timeout: SOON });
});

test("while Chris's tab is hidden it lets the stream go, and once it shows, what changed meanwhile", async ({
  page,
  browser,
}) => {
  await open(page, WEEK);
  let streams: Requests | undefined;
  const chris = await window(browser, 'Chris', async (context) => {
    streams = requestsTo(context, '/stream');
  });
  await expect.poll(() => streams?.open, { timeout: SOON }).toBe(1);
  await hide(chris, true);
  await expect.poll(() => streams?.open, { timeout: SOON }).toBe(0); // six per host over HTTP/1.1: a hidden tab lets go
  const away = await create(page, {
    workspace: 'Vacation',
    type: 'Vacation',
    resource: 'Alice',
    start: '2027-01-31T23:00:00Z', // Monday and Tuesday in Berlin
    end: '2027-02-02T23:00:00Z',
    description: 'Ski trip',
    status: 'confirmed',
  });
  const shown = await bar(chris, away, 'Alice');
  await chris.waitForTimeout(SOON); // it would show by now
  await expect(shown).toHaveCount(0);
  await expect(chris.locator('os-timeline .os-offline')).toBeHidden(); // hidden on purpose, not offline

  await hide(chris, false);
  await expect(shown).toBeVisible({ timeout: SOON });
});

test('a change elsewhere leaves a new booking Alice is typing alone, and loads once she is done', async ({ page }) => {
  await open(page, WEEK);
  const thursday = await create(page, {
    workspace: 'Vacation',
    type: 'Vacation',
    resource: 'Alice',
    start: '2027-02-03T23:00:00Z', // Thursday in Berlin
    end: '2027-02-04T23:00:00Z',
    description: 'Day off',
    status: 'confirmed',
  });
  await showWorkspace(page, 'Vacation', VACATION_ROWS);
  const tuesdayNoon = (await box(await bar(page, thursday, 'Alice'))).x - 2 * DAY + 12 * HOUR;
  const form = sheetForm(page);
  await page.mouse.dblclick(tuesdayNoon, (await center(await row(page, 'Chris'))).y);
  await expect(form.locator('h2')).toBeVisible();
  const description = formField(form, 'description');
  await description.fill('Typed before the change');

  const loads = requestsTo(page.context(), '/timeline');
  // A calendar made elsewhere asks every open timeline to load again: its working time may be any row's.
  const made = await page.request.post('/scheduler/v1/calendars', {
    data: { name: 'Made elsewhere', time_zone: 'Europe/Berlin' },
  });
  expect(made.status(), await made.text()).toBe(201);
  await page.waitForTimeout(SOON); // the load would have replaced the drawn bar by now
  await expect(form).toBeVisible();
  await expect(description).toHaveValue('Typed before the change');
  expect(loads.sent).toBe(0);

  await formField(form, 'close').click();
  await discardChanges(page);
  await expect(sheet(page)).toHaveCount(0);
  await expect.poll(() => loads.sent, { timeout: SOON }).toBe(1); // the load that waited
});

/** Hides the page's tab, or shows it again, as switching tabs does: the browser in a test never hides it itself. */
async function hide(page: Page, hidden: boolean): Promise<void> {
  await page.evaluate((hide) => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => (hide ? 'hidden' : 'visible'),
    });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hide });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
}
