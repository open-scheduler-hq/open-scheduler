/**
 * Streams that restart (M3 spec §6.5), against a demo host of its own whose streams end after two seconds instead of
 * 15 minutes (playwright.config.ts, project `restart`). After each `restart` the page loads its timeline again and goes
 * on after the load's `last_seq`: Chris's window keeps following and never shows "Offline", and a new booking Alice is
 * typing stays open, the load waiting until she's done. The host's data is its own, so the tests use the same week as
 * live.spec.ts.
 */
import { type Browser, type BrowserContext, expect, type Page, test } from '@playwright/test';
import {
  bar,
  box,
  center,
  closeWindows,
  create,
  DAY,
  discardChanges,
  formField,
  HOUR,
  newWindow,
  open,
  type Requests,
  requestsTo,
  row,
  sheet,
  sheetForm,
  showWorkspace,
  VACATION_ROWS,
} from './helpers';

/** Monday 2027-02-01 to Sunday. */
const WEEK = 'locale=en&view=week&date=2027-02-01';
/** How long the streams of this file's host run, in milliseconds (`--stream-max-age` in playwright.config.ts). */
const MAX_AGE = 2_000;
/** How soon a change shows in the other window. */
const SOON = 2_000;

test.afterEach(closeWindows);

async function window(
  browser: Browser,
  user: string,
  prepare?: (context: BrowserContext) => Promise<unknown>,
): Promise<Page> {
  const page = await newWindow(browser, user, WEEK, prepare);
  await showWorkspace(page, 'Vacation', VACATION_ROWS);
  return page;
}

/** From now on, notes whether the page's "Offline" mark ever shows; `offlineShown` answers. */
async function watchOffline(page: Page): Promise<void> {
  await page.evaluate(() => {
    const mark = document.querySelector('os-timeline')?.shadowRoot?.querySelector('.os-offline');
    if (!(mark instanceof HTMLElement)) throw new Error('no "Offline" mark');
    const seen = { shown: !mark.hidden };
    Object.assign(globalThis, { offlineSeen: seen });
    new MutationObserver(() => {
      if (!mark.hidden) seen.shown = true;
    }).observe(mark, { attributes: true, attributeFilter: ['hidden'] });
  });
}

function offlineShown(page: Page): Promise<boolean> {
  return page.evaluate(() => (globalThis as unknown as { offlineSeen: { shown: boolean } }).offlineSeen.shown);
}

test("Chris's window keeps following across restarts, and never shows Offline", async ({ page, browser }) => {
  await open(page, WEEK);
  let streams: Requests | undefined;
  const chris = await window(browser, 'Chris', async (context) => {
    streams = requestsTo(context, '/stream');
  });
  await watchOffline(chris);
  await expect.poll(() => streams?.sent, { timeout: 4 * MAX_AGE }).toBeGreaterThanOrEqual(3); // two restarts
  // After a restart it goes on after the timeline it loaded again, never from where the stream was.
  const after = (streams?.urls ?? []).slice(1).map((url) => url.searchParams.get('after'));
  expect(after.every((seq) => seq !== null && /^\d+$/.test(seq))).toBe(true);

  const away = await create(page, {
    workspace: 'Vacation',
    type: 'Vacation',
    resource: 'Alice',
    start: '2027-01-31T23:00:00Z', // Monday and Tuesday in Berlin
    end: '2027-02-02T23:00:00Z',
    description: 'Ski trip',
    status: 'confirmed',
  });
  await expect(await bar(chris, away, 'Alice')).toBeVisible({ timeout: SOON + MAX_AGE });
  expect(await offlineShown(chris)).toBe(false);
});

test('a new booking Alice is typing stays open through restarts, and the timeline loads once she is done', async ({
  page,
}) => {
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
  await description.fill('Typed across restarts');

  const loads = requestsTo(page.context(), '/timeline');
  const streams = requestsTo(page.context(), '/stream');
  await page.waitForTimeout(3 * MAX_AGE); // the stream restarted at least once
  await expect(form).toBeVisible();
  await expect(description).toHaveValue('Typed across restarts');
  expect(loads.sent).toBe(0); // the restart's load waits

  await formField(form, 'close').click();
  await discardChanges(page);
  await expect(sheet(page)).toHaveCount(0);
  await expect.poll(() => loads.sent, { timeout: SOON }).toBeGreaterThanOrEqual(1);
  await expect.poll(() => streams.sent, { timeout: SOON }).toBeGreaterThanOrEqual(1); // and the stream goes on
  expect(streams.urls[0]?.searchParams.get('after')).toMatch(/^\d+$/);
});
