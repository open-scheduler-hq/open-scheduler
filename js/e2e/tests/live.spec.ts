/**
 * Live updates in the demo host (M3 spec §6): Alice and Chris have Vacation open, each in a browser of their own. What
 * Alice changes shows in Chris's window by itself, within two seconds: a sick leave she moves (to Chris, an "Absent"
 * block) and a request she approves. While Chris's stream is down he sees "Offline", and once it's back the changes
 * made meanwhile show. The tests make their own bookings, in the week of 2027-02-01, since later files use the
 * sample's.
 */
import { type Browser, type BrowserContext, expect, type Locator, type Page, test } from '@playwright/test';
import { bar, box, center, create, DAY, drag, nextWrite, open, rowId, showWorkspace, VACATION_ROWS } from './helpers';

/** Monday 2027-02-01 to Sunday: after the other files' weeks. */
const WEEK = 'locale=en&view=week&date=2027-02-01';
/** How soon a change shows in the other window. */
const SOON = 2_000;
const STREAM = '**/stream*';

const contexts: BrowserContext[] = [];

test.afterEach(async () => {
  for (const context of contexts.splice(0)) await context.close();
});

/** `user` in a browser of their own, with Vacation open on the week; `prepare` runs before the page opens. */
async function window(
  browser: Browser,
  user: string,
  prepare?: (context: BrowserContext) => Promise<unknown>,
): Promise<Page> {
  const { baseURL, locale, timezoneId, viewport } = test.info().project.use;
  const context = await browser.newContext({ baseURL, locale, timezoneId, viewport });
  contexts.push(context);
  await prepare?.(context);
  const page = await context.newPage();
  await open(page, WEEK, user);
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
