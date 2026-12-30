/**
 * Each view tells its page when it has read what it shows (`os-loaded`): at first, whenever it reads again, and when
 * the reader is back at days it has after a read of others failed. A read that fails is an `os-error` alone. So a page
 * that says the failure itself knows when it's over.
 */
import { expect, type Page, type Route, test } from '@playwright/test';
import { closeWindows, openPage } from './helpers';

const VIEWS = [
  { tag: 'os-timeline', path: '/', query: 'view=week&date=2027-04-19', read: '/timeline' },
  { tag: 'os-calendar', path: '/demo/calendar', query: 'view=week&date=2027-04-19', read: '/timeline' },
  { tag: 'os-list', path: '/demo/list', query: '', read: '/timeline' },
  { tag: 'os-balances', path: '/demo/balances', query: 'date=2026-02-01', read: '/balances' },
] as const;

test.afterEach(closeWindows);

/** Keeps what the elements tell of their reads, from the first on. */
const listen = (page: Page) =>
  page.addInitScript(() => {
    const told: string[] = [];
    Object.assign(window, { told });
    for (const type of ['os-loaded', 'os-error']) {
      document.addEventListener(type, (event) => told.push(`${(event.target as Element).localName} ${type}`));
    }
  });

/** What `tag` told since the last look. */
const news = (page: Page, tag: string) =>
  page.evaluate((name) => {
    const { told } = window as unknown as { told: string[] };
    return told.splice(0).flatMap((one) => (one.startsWith(`${name} `) ? [one.slice(name.length + 1)] : []));
  }, tag);

const readAgain = (page: Page, tag: string) =>
  page.locator(tag).evaluate((element) => (element as HTMLElement & { reload(): Promise<void> }).reload());

for (const { tag, path, query, read } of VIEWS) {
  test(`<${tag}> tells of each read that worked, and of one that failed only that`, async ({ page }) => {
    await listen(page);
    await openPage(page, path, `locale=en&${query}`, 'Alice', tag);
    const first: string[] = [];
    await expect.poll(async () => first.push(...(await news(page, tag)))).toBeGreaterThan(0);
    expect(new Set(first)).toEqual(new Set(['os-loaded']));

    const reads = (url: URL) => url.pathname.endsWith(read);
    const refuse = (route: Route) => route.abort();
    await page.route(reads, refuse);
    await readAgain(page, tag);
    expect(await news(page, tag)).toEqual(['os-error']);

    await page.unroute(reads, refuse);
    await readAgain(page, tag);
    expect(await news(page, tag)).toEqual(['os-loaded']);
  });
}

// A day, for it's read with the two around it: a step to the next one reads nothing, and yet a read there would be of a
// day more. So this doesn't depend on how many days a screen shows, nor on when a slow one knows.
for (const { tag, path, read } of VIEWS.slice(0, 2)) {
  test(`<${tag}> tells that it has the days it's back at, after others couldn't be read`, async ({ page }) => {
    await listen(page);
    await openPage(page, path, 'locale=en&view=day&date=2027-04-19', 'Alice', tag);
    await expect.poll(() => news(page, tag)).toContain('os-loaded');
    const reads = (url: URL) => url.pathname.endsWith(read);
    await page.route(reads, (route) => route.abort());
    const show = (date: string) =>
      page.locator(tag).evaluate((element, day) => element.setAttribute('date', day), date);
    // A slow screen tells how many days it shows after the first try, and so tries again: a failure more.
    const last = async () => (await news(page, tag)).at(-1);
    await show('2027-09-20');
    await expect.poll(last).toBe('os-error');
    await show('2027-04-19');
    await expect.poll(last).toBe('os-loaded');

    // What it has may be out of date once it couldn't be read again: looking around in it doesn't make up for that.
    const look = async (date: string) => {
      await show(date);
      await page.waitForTimeout(500);
      expect(await news(page, tag)).not.toContain('os-loaded');
    };
    await look('2027-04-20');
    await readAgain(page, tag);
    expect(await news(page, tag)).toEqual(['os-error']);
    await look('2027-04-19');
    // Nor does coming back from days that couldn't be read either.
    await show('2027-09-20');
    await expect.poll(last).toBe('os-error');
    await look('2027-04-19');
  });
}

test('<os-timeline> doesn’t take back that the utilization couldn’t be read before it can, or its strip is off', async ({
  page,
}) => {
  const tag = 'os-timeline';
  await listen(page);
  await openPage(page, '/', 'locale=en&view=week&date=2027-04-19', 'Alice', tag);
  await expect.poll(() => news(page, tag)).toContain('os-loaded');
  const reads = (url: URL) => url.pathname.endsWith('/utilization');
  const refuse = (route: Route) => route.abort();
  await page.route(reads, refuse);
  const strip = (mode: string) =>
    page.locator(tag).evaluate((element, value) => element.setAttribute('utilization', value), mode);
  const all: string[] = [];
  const told = async () => all.push(...(await news(page, tag))) && all.at(-1);
  await strip('percent');
  await expect.poll(told, { timeout: 10_000 }).toBe('os-error');
  // The bookings are read again, which works, and the utilization again, which doesn't.
  all.length = 0;
  await readAgain(page, tag);
  await expect.poll(told, { timeout: 10_000 }).toBe('os-error');
  expect(all).toEqual(['os-error']);
  await strip('off');
  await expect.poll(told).toBe('os-loaded');

  await strip('percent');
  await expect.poll(told, { timeout: 10_000 }).toBe('os-error');
  await page.unroute(reads, refuse);
  all.length = 0;
  await readAgain(page, tag);
  await expect.poll(told).toBe('os-loaded');
  expect(all).toEqual(['os-loaded']);
});
