/**
 * Views and navigation in `<os-timeline>`'s toolbar (M5 spec §10; done-when 10): the day view in hours, the year view
 * in days, Today, Back and Forward by the view's step, the period's title, and `os-view-change`, which the demo page
 * follows in its address.
 */
import { expect, type Locator, type Page, test } from '@playwright/test';
import { open, requestsTo, showWorkspace, VACATION_ROWS } from './helpers';

const DAY_MS = 86_400_000;

function control(page: Page, name: string): Locator {
  return page.locator(`os-timeline [name="${name}"]`);
}

function title(page: Page): Locator {
  return page.locator('os-timeline .os-period');
}

interface ViewChange {
  view: string;
  date: string;
  start: Date;
  end: Date;
  groupBy: string;
}

/** Keeps the details of the page's `os-view-change` events, from now on. */
async function listen(page: Page): Promise<void> {
  await page.evaluate(() => {
    const heard: unknown[] = [];
    (window as unknown as { views: unknown[] }).views = heard;
    document.addEventListener('os-view-change', (event) => heard.push((event as CustomEvent).detail));
  });
}

async function lastView(page: Page): Promise<ViewChange | undefined> {
  return page.evaluate(() => (window as unknown as { views: ViewChange[] }).views.at(-1));
}

test('done-when 10: Lab equipment’s day view shows hours; Back, Forward and Today move a day; the page hears it', async ({
  page,
}) => {
  await open(page, 'locale=en&view=day&date=2026-12-16');
  await listen(page);
  await expect(title(page)).toHaveText('Wednesday, December 16, 2026');
  await expect(control(page, 'view')).toHaveValue('day');
  const hours = page.locator('os-timeline .b-sch-header-time-axis-cell').filter({ hasText: /^\d{1,2} (AM|PM)$/ });
  await expect(hours.filter({ hasText: /^8 AM$/ })).toBeVisible();
  expect(await hours.count()).toBeGreaterThanOrEqual(12);

  await control(page, 'back').click();
  await expect(title(page)).toHaveText('Tuesday, December 15, 2026');
  await control(page, 'forward').click();
  await control(page, 'forward').click();
  await expect(title(page)).toHaveText('Thursday, December 17, 2026');
  await expect.poll(async () => (await lastView(page))?.date).toBe('2026-12-17');
  const change = await lastView(page);
  expect([change?.view, change?.groupBy]).toEqual(['day', 'tree']);
  // Thursday in Berlin, as instants.
  expect(change?.start.toISOString()).toBe('2026-12-16T23:00:00.000Z');
  // The demo page follows: a reload comes back to the same day.
  await expect(page).toHaveURL(/view=day&date=2026-12-17/);

  await control(page, 'today').click();
  const today = new Intl.DateTimeFormat('en', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'Europe/Berlin',
  }).format(new Date());
  await expect(title(page)).toHaveText(today);
});

test('the week and month views move by a week and a month, and the title follows, in either language', async ({
  page,
}) => {
  await open(page, 'locale=en&view=week&date=2026-12-16');
  await expect(title(page)).toHaveText('Week 51, 2026');
  await control(page, 'forward').click();
  await expect(title(page)).toHaveText('Week 52, 2026');
  await control(page, 'forward').click();
  await expect(title(page)).toHaveText('Week 53, 2026'); // Sunday 27 to Saturday 2 January: ISO week 53
  await control(page, 'view').selectOption('month');
  await expect(title(page)).toHaveText('December 2026');
  await control(page, 'forward').click();
  await expect(title(page)).toHaveText('January 2027');
  await page.locator('#locale').selectOption('de');
  await expect(title(page)).toHaveText('Januar 2027');
  await expect(control(page, 'today')).toHaveText('Heute');
});

test('done-when 10: Vacation’s year view shows twelve months in days, and no read asks for more than 400 days', async ({
  page,
}) => {
  const reads = requestsTo(page.context(), '/timeline');
  await open(page, 'locale=en&view=year&date=2026-12-16');
  await showWorkspace(page, 'Vacation', VACATION_ROWS);
  await expect(title(page)).toHaveText('2026');
  const cells = page.locator('os-timeline .b-sch-header-time-axis-cell');
  await expect(cells.filter({ hasText: /^[A-Z][a-z]{2} 2026$/ })).toHaveCount(12);
  // Day ticks: the lowest header row has one cell a day.
  const lowest = page.locator('os-timeline .b-sch-header-row').last().locator('.b-sch-header-time-axis-cell');
  await expect(lowest).toHaveCount(365);
  await control(page, 'back').click();
  await expect(title(page)).toHaveText('2025');
  await expect(cells.filter({ hasText: /^[A-Z][a-z]{2} 2025$/ })).toHaveCount(12);
  await control(page, 'forward').click();
  await control(page, 'forward').click();
  await expect(title(page)).toHaveText('2027');
  await expect.poll(() => reads.open).toBe(0);
  expect(reads.urls.length).toBeGreaterThan(0);
  for (const url of reads.urls) {
    const days =
      (Date.parse(url.searchParams.get('to') ?? '') - Date.parse(url.searchParams.get('from') ?? '')) / DAY_MS;
    expect(days, String(url)).toBeLessThanOrEqual(400);
  }
});

test('the year view keeps its day ticks at least 3 px wide in a narrow element, fits a wide one, and doesn’t scroll on', async ({
  page,
}) => {
  await open(page, 'locale=en&view=year&date=2026-12-16');
  const element = page.locator('os-timeline');
  const days = page.locator('os-timeline .b-sch-header-row').last().locator('.b-sch-header-time-axis-cell');
  const axis = page.locator('os-timeline .b-grid-sub-grid-normal');
  await element.evaluate((node) => {
    (node as HTMLElement).style.width = '300px';
  });
  await expect(title(page)).toHaveText('2026');
  await expect.poll(async () => (await days.first().boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(3);
  // It scrolls, and at its end it is still the one year: no infinite scroll.
  await axis.evaluate((node) => {
    node.scrollLeft = node.scrollWidth;
  });
  await expect(page.locator('os-timeline .b-sch-header-time-axis-cell').filter({ hasText: /^Dec 2026$/ })).toHaveCount(
    1,
  );
  await expect(page.locator('os-timeline .b-sch-header-time-axis-cell').filter({ hasText: /2027$/ })).toHaveCount(0);
  await expect(title(page)).toHaveText('2026');

  await element.evaluate((node) => {
    (node as HTMLElement).style.width = '4000px';
  });
  await page.setViewportSize({ width: 4200, height: 800 });
  await control(page, 'back').click(); // a new year takes the new width
  await expect(title(page)).toHaveText('2025');
  await expect.poll(async () => axis.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
});

test('in New York, Today is New York’s day, though the workspace keeps Berlin time', async ({ page }) => {
  // 23:30 on Wednesday in New York: Thursday already in Berlin.
  await page.clock.setFixedTime(new Date('2026-12-17T04:30:00Z'));
  await open(page, 'locale=en&view=day&date=2026-12-20');
  await page.locator('os-timeline').evaluate((node) => node.setAttribute('time-zone', 'America/New_York'));
  await control(page, 'today').click();
  await expect(title(page)).toHaveText('Wednesday, December 16, 2026');
});
