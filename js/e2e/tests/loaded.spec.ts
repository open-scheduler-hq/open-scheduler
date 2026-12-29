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

for (const { tag, path, query, read } of VIEWS.slice(0, 2)) {
  test(`<${tag}> tells that it has the days it's back at, after others couldn't be read`, async ({ page }) => {
    await listen(page);
    await openPage(page, path, `locale=en&${query}`, 'Alice', tag);
    await expect.poll(() => news(page, tag)).toContain('os-loaded');
    const reads = (url: URL) => url.pathname.endsWith(read);
    await page.route(reads, (route) => route.abort());
    const show = (date: string) =>
      page.locator(tag).evaluate((element, day) => element.setAttribute('date', day), date);
    await show('2027-09-20');
    await expect.poll(() => news(page, tag)).toEqual(['os-error']);
    await show('2027-04-19');
    await expect.poll(() => news(page, tag)).toEqual(['os-loaded']);

    // What it has may be out of date once it couldn't be read again: looking around in it doesn't make up for that.
    await readAgain(page, tag);
    expect(await news(page, tag)).toEqual(['os-error']);
    await show('2027-04-20');
    await page.waitForTimeout(500);
    expect(await news(page, tag)).toEqual([]);
  });
}
