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
  /** The whole period, and what of it (and around it) is on screen. */
  start: Date;
  end: Date;
  visibleStart: Date;
  visibleEnd: Date;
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
  expect(change?.end.toISOString()).toBe('2026-12-17T23:00:00.000Z');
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

test('a page that copies os-view-change into view and date keeps the user where they scrolled', async ({ page }) => {
  await open(page, 'locale=en&view=week&date=2026-12-14');
  await listen(page);
  await page.locator('os-timeline').evaluate((element) => {
    element.addEventListener('os-view-change', (event) => {
      const { view, date } = (event as CustomEvent<{ view: string; date: string }>).detail;
      element.setAttribute('view', view);
      element.setAttribute('date', date);
    });
  });
  const visibleStart = () =>
    page.evaluate(() => {
      const bryntum = (globalThis as unknown as { bryntum: { query(test: (widget: unknown) => boolean): unknown } })
        .bryntum;
      const scheduler = bryntum.query((widget) => (widget as { isScheduler?: boolean }).isScheduler === true) as {
        visibleDateRange: { startDate: Date };
      };
      return scheduler.visibleDateRange.startDate.getTime();
    });
  await page.waitForTimeout(600); // the first render's report, which is no change, comes 200 ms after the load
  const first = await visibleStart();
  await page.locator('os-timeline .b-grid-sub-grid-normal').evaluate((node) => {
    node.scrollLeft += 300; // three days on
  });
  await expect.poll(visibleStart).not.toBe(first);
  const scrolled = await visibleStart();
  await expect.poll(async () => (await lastView(page))?.date).toBe('2026-12-16');
  await page.waitForTimeout(600); // a second report would come 200 ms after a move
  expect(await visibleStart()).toBe(scrolled);
  expect(await page.evaluate(() => (window as unknown as { views: unknown[] }).views.length)).toBe(1);
});

test('os-view-change names the whole period and what is on screen, after a move and after a scroll alike', async ({
  page,
}) => {
  await open(page, 'locale=en&view=month&date=2026-12-16'); // a month is wider than the page
  await listen(page);
  const told = async () => {
    const change = await lastView(page);
    return change && [change.date, change.start.toISOString(), change.end.toISOString()];
  };
  const january = ['2026-12-31T23:00:00.000Z', '2027-01-31T23:00:00.000Z']; // in Berlin
  await control(page, 'forward').click();
  await expect.poll(told).toEqual(['2027-01-01', ...january]);
  const moved = await lastView(page);
  if (!moved) throw new Error('no os-view-change');
  expect(moved.visibleStart.toISOString()).toBe(january[0]);
  expect(moved.visibleEnd.getTime()).toBeGreaterThan(moved.visibleStart.getTime());
  expect(moved.visibleEnd.getTime()).toBeLessThan(moved.end.getTime()); // the month's end is off screen

  const reads = requestsTo(page.context(), '/timeline');
  await page.locator('os-timeline .b-grid-sub-grid-normal').evaluate((node) => {
    node.scrollLeft += 300;
  });
  await expect.poll(async () => (await lastView(page))?.date).not.toBe('2027-01-01');
  const scrolled = await lastView(page);
  if (!scrolled) throw new Error('no os-view-change');
  expect([scrolled.start.toISOString(), scrolled.end.toISOString()]).toEqual(january);
  const days = (later: Date, earlier: Date) => (later.getTime() - earlier.getTime()) / DAY_MS;
  expect(days(scrolled.visibleStart, moved.visibleStart)).toBeGreaterThan(1);
  expect(days(scrolled.visibleEnd, scrolled.visibleStart)).toBeCloseTo(days(moved.visibleEnd, moved.visibleStart), 1);

  // Scrolled into the next month, past what was loaded: the bars there are read, and the period is that month.
  await page.locator('os-timeline .b-grid-sub-grid-normal').evaluate((node) => {
    node.scrollLeft += 5000;
  });
  await expect.poll(async () => reads.sent).toBeGreaterThan(0);
  await expect.poll(() => reads.open).toBe(0);
  await expect.poll(async () => (await lastView(page))?.start.getTime() ?? 0).toBeGreaterThan(moved.start.getTime());
  const later = await lastView(page);
  if (!later) throw new Error('no os-view-change');
  const read = reads.urls.at(-1);
  expect(Date.parse(read?.searchParams.get('from') ?? '')).toBeLessThanOrEqual(later.visibleStart.getTime());
  expect(Date.parse(read?.searchParams.get('to') ?? '')).toBeGreaterThanOrEqual(later.visibleEnd.getTime());
});

test('in a narrow year view, the period is the year and the visible range the months on screen', async ({ page }) => {
  await open(page, 'locale=en&view=year&date=2026-12-16');
  await page.locator('os-timeline').evaluate((node) => {
    (node as HTMLElement).style.width = '300px';
  });
  const axis = page.locator('os-timeline .b-grid-sub-grid-normal');
  await expect.poll(() => axis.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeGreaterThan(400);
  await page.waitForTimeout(600); // the first render's report, which is no change, comes 200 ms after the load
  await listen(page);
  await axis.evaluate((node) => {
    node.scrollLeft += 400;
  });
  await expect
    .poll(async () => (await lastView(page))?.visibleStart.getTime() ?? 0)
    .toBeGreaterThan(Date.parse('2026-02-01T00:00:00Z'));
  const change = await lastView(page);
  expect([change?.date, change?.start.toISOString(), change?.end.toISOString()]).toEqual([
    '2026-01-01',
    '2025-12-31T23:00:00.000Z',
    '2026-12-31T23:00:00.000Z',
  ]);
  expect(change?.visibleEnd.getTime()).toBeLessThan(Date.parse('2026-12-31T23:00:00Z'));
});

test('the week and month views move by a week and a month, and the title follows, in either language', async ({
  page,
}) => {
  await open(page, 'locale=en&view=week&date=2026-12-16');
  await expect(title(page)).toHaveText('Week 50, 2026');
  // The title numbers the week as the time axis's header does, from the locale's first day of the week.
  const headerWeek = page.locator('os-timeline .b-sch-header-time-axis-cell').filter({ hasText: /w\.\s?50\b/ });
  await expect(headerWeek.first()).toBeVisible();
  await control(page, 'forward').click();
  await expect(title(page)).toHaveText('Week 51, 2026');
  await control(page, 'forward').click();
  await expect(title(page)).toHaveText('Week 52, 2026'); // Sunday 27 December to Saturday 2 January
  await page.locator('#locale').selectOption('de');
  await expect(title(page)).toHaveText('Woche 53, 2026'); // Monday 28 December to Sunday 3 January: ISO week 53
  await expect(control(page, 'today')).toHaveText('Heute');
  await control(page, 'view').selectOption('month');
  await expect(title(page)).toHaveText('Dezember 2026');
  await control(page, 'forward').click();
  await expect(title(page)).toHaveText('Januar 2027');
  await page.locator('#locale').selectOption('en');
  await expect(title(page)).toHaveText('January 2027');
});

test('Month, Year, then Month again comes back to the month it left, in the year shown', async ({ page }) => {
  await open(page, 'locale=en&view=month&date=2026-06-15');
  await expect(title(page)).toHaveText('June 2026');
  await control(page, 'view').selectOption('year');
  await expect(title(page)).toHaveText('2026');
  await control(page, 'view').selectOption('month');
  await expect(title(page)).toHaveText('June 2026');
  // Another year shown, which today isn't in either: its start.
  await control(page, 'view').selectOption('year');
  await control(page, 'back').click();
  await expect(title(page)).toHaveText('2025');
  await control(page, 'view').selectOption('month');
  await expect(title(page)).toHaveText('January 2025');
});

test('from a year opened by the page or by Today, Month shows the month of that day, not one left long before', async ({
  page,
}) => {
  await open(page, 'locale=en&view=month&date=2026-06-15');
  await expect(title(page)).toHaveText('June 2026');
  await control(page, 'view').selectOption('year');
  await control(page, 'today').click();
  await control(page, 'view').selectOption('month');
  const month = { year: 'numeric', month: 'long', timeZone: 'Europe/Berlin' } as const;
  await expect(title(page)).toHaveText(new Intl.DateTimeFormat('en', month).format(new Date()));
  await page.locator('os-timeline').evaluate((element) => {
    element.setAttribute('view', 'year');
    element.setAttribute('date', '2026-09-20');
  });
  await expect(title(page)).toHaveText('2026');
  await control(page, 'view').selectOption('month');
  await expect(title(page)).toHaveText('September 2026');
});

test('Month from the year scrolls again when Bryntum’s shifting axis lands it a month early', async ({ page }) => {
  await open(page, 'locale=en&view=year&date=2026-09-20');
  await expect(title(page)).toHaveText('2026');
  // What a shift of the time axis does to a scroll on its way, now and then, when a month follows the year at once.
  await page.evaluate(() => {
    interface Scheduler {
      scrollToDate(date: Date, options?: object): Promise<void>;
    }
    const { bryntum } = window as unknown as { bryntum: { query(type: string): Scheduler } };
    const scheduler = bryntum.query('scheduler');
    const scroll = scheduler.scrollToDate.bind(scheduler);
    let early = true;
    scheduler.scrollToDate = (date, options) => {
      const ours = date.getTime() === new Date(2026, 8, 1).getTime(); // Bryntum scrolls by itself too
      const to = ours && early ? new Date(2026, 7, 17) : date;
      if (ours) early = false;
      return scroll(to, options);
    };
  });
  // On a slow machine Bryntum is still shifting when the first scroll ends, and the second one didn't move either.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await control(page, 'view').selectOption('month');
  await page.waitForTimeout(600); // what's on screen says the title, once the scroll ended
  await expect(title(page)).toHaveText('September 2026');
});

test('a month picked on a page whose view is day loads with a month’s margin, so a small scroll reads nothing', async ({
  page,
}) => {
  const reads = requestsTo(page.context(), '/timeline');
  await open(page, 'locale=en&view=day&date=2026-12-16');
  await control(page, 'view').selectOption('month');
  await expect(title(page)).toHaveText('December 2026');
  await expect.poll(() => reads.open).toBe(0);
  const last = reads.urls.at(-1);
  // A month's margin is 31 days on each side: the read starts in October, not two days before December.
  expect(Date.parse(last?.searchParams.get('from') ?? '')).toBeLessThan(Date.parse('2026-11-01T00:00:00Z'));
  const sent = reads.sent;
  await page.locator('os-timeline .b-grid-sub-grid-normal').evaluate((node) => {
    node.scrollLeft += 300;
  });
  await page.waitForTimeout(600); // a load would start 200 ms after the range changed
  expect(reads.sent).toBe(sent);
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

test('the year view fits its element as it widens and narrows, and below 3 px a day it scrolls, without scrolling on', async ({
  page,
}) => {
  await open(page, 'locale=en&view=month&date=2026-12-16');
  const element = page.locator('os-timeline');
  const days = page.locator('os-timeline .b-sch-header-row').last().locator('.b-sch-header-time-axis-cell');
  const axis = page.locator('os-timeline .b-grid-sub-grid-normal');
  const overflow = () => axis.evaluate((node) => node.scrollWidth - node.clientWidth);
  const width = async (pixels: number | null) => {
    if (pixels) await page.setViewportSize({ width: Math.max(1400, pixels + 200), height: 800 });
    await element.evaluate(
      (node, value) => {
        (node as HTMLElement).style.width = value;
      },
      pixels ? `${pixels}px` : '',
    );
    if (!pixels) await page.setViewportSize({ width: 1400, height: 800 });
  };
  // Made wide, the year still fits once the element narrows.
  await width(4000);
  await control(page, 'view').selectOption('year');
  await expect(title(page)).toHaveText('2026');
  await expect.poll(overflow).toBeLessThanOrEqual(1);
  await width(null);
  await expect.poll(overflow).toBeLessThanOrEqual(1);

  // In 300 px, the days stay at least 3 px wide and the view scrolls; at its end it's still the one year.
  await width(300);
  await expect.poll(async () => (await days.first().boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(3);
  expect(await overflow()).toBeGreaterThan(1);
  await axis.evaluate((node) => {
    node.scrollLeft = node.scrollWidth;
  });
  await expect(page.locator('os-timeline .b-sch-header-time-axis-cell').filter({ hasText: /^Dec 2026$/ })).toHaveCount(
    1,
  );
  await expect(page.locator('os-timeline .b-sch-header-time-axis-cell').filter({ hasText: /2027$/ })).toHaveCount(0);
  await expect(title(page)).toHaveText('2026');
  // 300 px is narrow (M5 spec §16.1): the controls are in the "⋯" menu, and the year view stays.
  await page.locator('os-timeline .os-toolbar-more').click();
  await expect(control(page, 'view')).toHaveValue('year');
  await control(page, 'back').click();
  await expect(title(page)).toHaveText('2025');
});

test('in New York, Today is New York’s day, though the workspace keeps Berlin time', async ({ page }) => {
  // 23:30 on Wednesday in New York: Thursday already in Berlin.
  await page.clock.setFixedTime(new Date('2026-12-17T04:30:00Z'));
  await open(page, 'locale=en&view=day&date=2026-12-20');
  await page.locator('os-timeline').evaluate((node) => node.setAttribute('time-zone', 'America/New_York'));
  await control(page, 'today').click();
  await expect(title(page)).toHaveText('Wednesday, December 16, 2026');
});

test('a slow answer isn’t asked for twice: the view settles inside the load on its way', async ({ page }) => {
  await open(page, 'locale=en&view=week&date=2026-12-14');
  for (const view of ['week', 'month', 'year']) {
    const asked: string[] = [];
    await page.route(/\/timeline\?/, async (route) => {
      asked.push(new URL(route.request().url()).search);
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await route.continue();
    });
    await page.goto(`/?locale=en&view=${view}&date=2026-12-14`);
    await expect(page.locator('os-timeline .b-sch-event').first()).toBeVisible();
    await page.waitForTimeout(1000); // past the range's debounce: nothing more is asked
    expect(asked, view).toHaveLength(1);
    await page.unroute(/\/timeline\?/);
  }
});
