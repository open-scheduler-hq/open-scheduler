/**
 * Views and navigation in `<os-timeline>`'s toolbar (M5 spec §10; done-when 10): the day view in hours, the year view
 * in days, Today, Back and Forward by the view's step, the period's title, and `os-view-change`, which the demo page
 * follows in its address.
 */
import { expect, type Locator, type Page, test } from '@playwright/test';
import { inBackground } from '../background';
import {
  bookedByTheMinute,
  onScreen,
  open,
  requestsTo,
  showsAllOf,
  showWorkspace,
  treeRows,
  VACATION_ROWS,
} from './helpers';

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
  expect(change?.date).toBe(await firstDay(page)); // as in a month
  expect([change?.start.toISOString(), change?.end.toISOString()]).toEqual([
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
  const headerWeek = page
    .locator('os-timeline .b-sch-header-time-axis-cell')
    .filter({ hasText: /^Week 50 · Dec 2026$/ });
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
    const { bryntum } = window as unknown as { bryntum: { query(test: (widget: unknown) => boolean): Scheduler } };
    const scheduler = bryntum.query((widget) => (widget as { isScheduler?: boolean }).isScheduler === true);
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
  await page.clock.setFixedTime(new Date('2026-12-16T10:00:00Z')); // late in December the month opens on to today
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
  // Day ticks, twelve months of them on screen.
  await yearOpensOn(page, '2026-01-01');
  const [from, to] = await onScreen(page);
  const shown = (Date.parse(to) - Date.parse(from)) / DAY_MS;
  expect(shown).toBeGreaterThan(364.5);
  expect(shown).toBeLessThan(372); // what the rows' scrollbar would take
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

test('the year view fits its element at any width, and below 3 px a day it shows a part of it', async ({ page }) => {
  await open(page, 'locale=en&view=month&date=2026-12-16');
  const element = page.locator('os-timeline');
  const shown = async () => {
    const [from, to] = await onScreen(page);
    return (Date.parse(to) - Date.parse(from)) / DAY_MS;
  };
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
  await expect.poll(async () => Math.round(await shown())).toBeLessThan(372);
  await yearOpensOn(page, '2026-01-01');
  await width(null);
  await expect.poll(async () => Math.round(await shown())).toBeGreaterThanOrEqual(365);
  await yearOpensOn(page, '2026-01-01');
  expect(await shown()).toBeLessThan(372);

  // In 300 px, the days stay at least 3 px wide, so only some of them show.
  await width(300);
  await expect.poll(shown).toBeLessThan(101);
  await yearOpensOn(page, '2026-01-01');
  await expect(title(page)).toHaveText('2026');
  // 300 px is narrow (M5 spec §16.1): the controls are in the "⋯" menu, and the year view stays.
  await page.locator('os-timeline .os-toolbar-more').click();
  await expect(control(page, 'view')).toHaveValue('year');
  await control(page, 'back').click();
  await expect(title(page)).toHaveText('2025');
});

test('a year scrolls on into the next and back into the one before', async ({ page }) => {
  const reads = requestsTo(page.context(), '/timeline');
  await page.setViewportSize({ width: 1600, height: 800 });
  await open(page, 'locale=en&view=year&date=2026-12-16');
  await yearOpensOn(page, '2026-01-01');
  const axis = page.locator('os-timeline .b-grid-sub-grid-normal');
  const bar = page.locator('os-timeline .b-virtual-scroller').last();
  await expect(bar).toBeVisible();
  expect(await bar.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeGreaterThan(1000);
  await listen(page);
  // Half a year on, then more than a year: the title names the year on screen first, and the page hears its first day.
  const scroll = (days: number) =>
    axis.evaluate((node, by) => {
      node.scrollLeft += (by * node.clientWidth) / 366;
    }, days);
  await scroll(181);
  await expect.poll(async () => (await onScreen(page))[1] > '2027-06-01').toBe(true);
  await expect(title(page)).toHaveText('2026');
  await expect.poll(async () => (await lastView(page))?.visibleEnd.toISOString() ?? '').toMatch(/^2027-0[67]/);
  await scroll(250);
  await expect(title(page)).toHaveText('2027');
  await expect.poll(async () => (await lastView(page))?.date).toMatch(/^2027-03-/);
  // What came on screen was read, never more than the server gives at once.
  await expect.poll(() => reads.open).toBe(0);
  await expect.poll(async () => reads.urls.at(-1)?.searchParams.get('to')?.slice(0, 10) ?? '').toMatch(/^2028-0/);
  for (const url of reads.urls) {
    const days =
      (Date.parse(url.searchParams.get('to') ?? '') - Date.parse(url.searchParams.get('from') ?? '')) / DAY_MS;
    expect(days, String(url)).toBeLessThanOrEqual(400);
  }
  // Back opens the year before on its first day; from there, back over New Year.
  await control(page, 'back').click();
  await yearOpensOn(page, '2026-01-01');
  await scroll(-60);
  await expect(title(page)).toHaveText('2025');
  // Another view opens where the user scrolled to.
  await control(page, 'view').selectOption('month');
  await expect(title(page)).toHaveText('November 2025');
});

test('a year scrolled on stays there in another language or width, and as the page copies what it hears', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 800 });
  await open(page, 'locale=en&view=year&date=2026-01-01');
  await yearOpensOn(page, '2026-01-01');
  await listen(page);
  const axis = page.locator('os-timeline .b-grid-sub-grid-normal');
  const scroll = (days: number) =>
    axis.evaluate((node, by) => {
      node.scrollLeft += (by * node.clientWidth) / 366;
    }, days);
  const say = (date: string | undefined) =>
    page.locator('os-timeline').evaluate((node, value) => node.setAttribute('date', value ?? ''), date);
  await scroll(181);
  await expect.poll(async () => (await lastView(page))?.date ?? '').toMatch(/^2026-0[67]-/);
  const july = await firstDay(page);
  await page.locator('#locale').selectOption('de');
  await yearOpensOn(page, july);
  await page.setViewportSize({ width: 1200, height: 800 });
  await yearOpensOn(page, july);
  await page.setViewportSize({ width: 1600, height: 800 });
  await yearOpensOn(page, july);
  // The page copies the day into `date` a little late, once the user is a few days on.
  await scroll(4);
  const on = await firstDay(page);
  expect(on).not.toBe(july);
  await say(july);
  await yearOpensOn(page, on);
  await expect.poll(async () => (await lastView(page))?.date).toBe(on);
  await say(on);
  // The browser's Back brings the page a day it heard before, or the one it began with.
  await say(july);
  await yearOpensOn(page, july);
  await say('2026-01-01');
  await yearOpensOn(page, '2026-01-01');
  // Any other day asks for the year that holds it.
  await say('2027-05-04');
  await yearOpensOn(page, '2027-01-01');
});

test('the browser’s Back to a year’s start is as opening that year: Month after it is today’s', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-16T10:00:00Z'));
  await page.setViewportSize({ width: 1600, height: 800 });
  await open(page, 'locale=en&view=year');
  await listen(page);
  await control(page, 'forward').click();
  await expect.poll(async () => (await lastView(page))?.date).toBe('2027-01-01');
  await control(page, 'back').click();
  await expect.poll(async () => (await lastView(page))?.date).toBe('2026-01-01');
  await control(page, 'forward').click();
  await expect.poll(async () => (await lastView(page))?.date).toBe('2027-01-01');
  await page.locator('os-timeline').evaluate((node) => node.setAttribute('date', '2026-01-01'));
  await yearOpensOn(page, '2026-01-01');
  await control(page, 'view').selectOption('month');
  await expect(title(page)).toHaveText('December 2026');
});

/** The first day on screen, as `os-view-change` names it: one scrolled half out of view doesn't count. */
async function firstDay(page: Page): Promise<string> {
  const at = Date.parse(`${(await onScreen(page))[0].replace(' ', 'T')}Z`) + DAY_MS / 2;
  return new Date(at).toISOString().slice(0, 10);
}

/** A year whose days share the axis opens on `first`: to half a day, as one is about 4 px wide, and stays there. */
async function yearOpensOn(page: Page, first: string): Promise<void> {
  const off = async () => Math.abs(Date.parse(`${(await onScreen(page))[0]}Z`) - Date.parse(`${first}T00:00:00Z`));
  await expect.poll(off).toBeLessThan(DAY_MS / 2);
  await page.waitForTimeout(600);
  expect(await off()).toBeLessThan(DAY_MS / 2);
}

/** Waits until the view opens on `first` (`YYYY-MM-DD`) and stays there. */
async function opensOn(page: Page, first: string): Promise<void> {
  await expect.poll(async () => (await onScreen(page))[0]).toBe(`${first} 00:00`);
  await page.waitForTimeout(600);
  expect((await onScreen(page))[0]).toBe(`${first} 00:00`);
}

test('a month opened late in it shows today, and Today comes back to it; Back and Forward open on the 1st', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date('2026-12-30T10:00:00Z'));
  await open(page, 'locale=en&view=month');
  await expect(title(page)).toHaveText('December 2026');
  await showsAllOf(page, '2026-12-30');
  const opened = (await onScreen(page))[0].slice(0, 10);
  expect(opened > '2026-12-01', opened).toBe(true); // the month is wider than the page
  await listen(page);

  await control(page, 'forward').click();
  await expect(title(page)).toHaveText('January 2027');
  await opensOn(page, '2027-01-01');
  await control(page, 'today').click();
  await expect(title(page)).toHaveText('December 2026');
  await opensOn(page, opened);
  // Again, where it is already: nothing moves, and the page is told the day it shows first.
  await control(page, 'today').click();
  await opensOn(page, opened);
  expect((await lastView(page))?.date).toBe(opened);
  // The demo page follows in its address, and a reload shows today too.
  await expect(page).toHaveURL(new RegExp(`view=month&date=${opened}`));
  await page.reload();
  await expect(title(page)).toHaveText('December 2026');
  await opensOn(page, opened);

  // Another language keeps the place, and so does the way through another view, which shows today itself.
  await page.locator('#locale').selectOption('de');
  await expect(title(page)).toHaveText('Dezember 2026');
  await opensOn(page, opened);
  await page.locator('#locale').selectOption('en');
  await control(page, 'today').click();
  for (const view of ['week', 'year']) {
    await control(page, 'view').selectOption(view);
    await expect(title(page)).toHaveText(view === 'week' ? 'Week 52, 2026' : '2026');
    if (view === 'week') await showsAllOf(page, '2026-12-30');
    await control(page, 'view').selectOption('month');
    await expect(title(page)).toHaveText('December 2026');
    await opensOn(page, opened);
  }

  await control(page, 'back').click();
  await expect(title(page)).toHaveText('November 2026');
  await opensOn(page, '2026-11-01');
  // Forward into the month that holds today: its 1st all the same.
  await control(page, 'forward').click();
  await expect(title(page)).toHaveText('December 2026');
  await opensOn(page, '2026-12-01');
});

test('a month opens on its 1st while today fits beside it; the day the page asks for comes before today', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date('2026-12-10T10:00:00Z'));
  await open(page, 'locale=en&view=month');
  await expect(title(page)).toHaveText('December 2026');
  await opensOn(page, '2026-12-01');

  await page.clock.setFixedTime(new Date('2026-12-30T10:00:00Z'));
  for (const date of ['2026-12-01', '2026-12-03']) {
    await page.goto(`/?locale=en&view=month&date=${date}`);
    await expect(title(page)).toHaveText('December 2026');
    await opensOn(page, '2026-12-01');
  }
});

test('a month keeps today on screen as the page’s width changes, until the user scrolls on', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-30T10:00:00Z'));
  await open(page, 'locale=en&view=month');
  await showsAllOf(page, '2026-12-30');
  // A little narrower, as when a scrollbar takes its place beside the rows, and a lot; neither is the narrow layout.
  for (const width of [1385, 900, 1400]) {
    await page.setViewportSize({ width, height: 800 });
    await showsAllOf(page, '2026-12-30');
  }
  await page.locator('os-timeline .b-grid-sub-grid-normal').evaluate((node) => {
    node.scrollLeft -= 400; // ten days
  });
  await page.waitForTimeout(600);
  const [scrolled] = await onScreen(page);
  await page.setViewportSize({ width: 900, height: 800 });
  await page.waitForTimeout(600);
  expect((await onScreen(page))[0]).toBe(scrolled);
});

/** Hides the timeline, until the function it returns shows it again. */
async function hide(page: Page): Promise<() => Promise<void>> {
  const style = await page.addStyleTag({ content: 'os-timeline { display: none !important; }' });
  return () => style.evaluate((node) => (node as unknown as Element).remove());
}

/** Opens the demo page with the timeline hidden from the start, and answers what shows it. */
async function openHidden(page: Page, query: string): Promise<() => Promise<void>> {
  await page.goto(`/?${query}`);
  const show = await hide(page);
  const read = page.waitForResponse((response) => response.url().includes('/timeline?'));
  await page.getByRole('button', { name: 'Alice' }).click();
  await read;
  await page.waitForTimeout(300);
  return show;
}

/** The month is drawn in days of their own width: at 1400 px, 27 of them. */
async function showsTheMonthFrom(page: Page, first: string): Promise<void> {
  await expect(title(page)).toHaveText('December 2026');
  await opensOn(page, first);
  const [from, to] = await onScreen(page);
  expect(Math.floor((Date.parse(to) - Date.parse(from)) / DAY_MS)).toBe(27);
}

test('a month made while the element is hidden opens as any other once it’s shown', async ({ page }) => {
  for (const [today, first] of [
    ['2026-12-30', '2026-12-11'],
    ['2026-12-10', '2026-12-01'],
  ] as const) {
    await page.clock.setFixedTime(new Date(`${today}T10:00:00Z`));
    const show = await openHidden(page, 'locale=en&view=month');
    await show();
    await showsTheMonthFrom(page, first);
    await page.context().clearCookies();
  }
});

test('a month the page moves to while the element is hidden shows today once it’s shown', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-30T10:00:00Z'));
  const moveTo = (view: string) =>
    page.locator('os-timeline').evaluate((node, view) => node.setAttribute('view', view), view);
  let show = await openHidden(page, 'locale=en&view=week');
  await moveTo('month');
  await page.waitForTimeout(300);
  await show();
  await showsTheMonthFrom(page, '2026-12-11');
  // The same for one that was on the page before.
  await moveTo('week');
  await opensOn(page, '2026-12-27');
  show = await hide(page);
  await moveTo('month');
  await page.waitForTimeout(300);
  await show();
  await showsTheMonthFrom(page, '2026-12-11');
});

test('hidden and shown again, every view keeps the place the user scrolled to', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 800 }); // the year is wider than that
  await page.clock.setFixedTime(new Date('2026-12-30T10:00:00Z'));
  await open(page, 'locale=en&view=day');
  for (const view of ['day', 'week', 'month', 'year']) {
    await control(page, 'view').selectOption(view);
    await page.waitForTimeout(600);
    const [opened] = await onScreen(page);
    await page.locator('os-timeline .b-grid-sub-grid-normal').evaluate((node) => {
      node.scrollLeft += 300;
    });
    await page.waitForTimeout(600);
    const [scrolled] = await onScreen(page);
    expect(scrolled > opened, `${view}: ${opened} to ${scrolled}`).toBe(true);
    const show = await hide(page);
    await page.waitForTimeout(400);
    await show();
    await page.waitForTimeout(600);
    expect((await onScreen(page))[0], view).toBe(scrolled);
    await control(page, 'today').click();
  }
});

test('a year wider than the screen opens on its first day, whichever view was there before', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.clock.setFixedTime(new Date('2026-12-30T10:00:00Z'));
  await open(page, 'locale=en&view=year');
  await opensOn(page, '2026-01-01');
  for (const view of ['day', 'week', 'month']) {
    await control(page, 'view').selectOption(view);
    await page.waitForTimeout(600);
    await control(page, 'view').selectOption('year');
    await page.waitForTimeout(600);
    expect((await onScreen(page))[0], `after the ${view}`).toBe('2026-01-01 00:00');
  }
  // Scrolled on, Back opens the year before on its first day.
  await page.locator('os-timeline .b-grid-sub-grid-normal').evaluate((node) => {
    node.scrollLeft += 300;
  });
  await page.waitForTimeout(300);
  await control(page, 'back').click();
  await opensOn(page, '2025-01-01');
});

test('Today in a year wider than its element shows today, wherever the year was scrolled to', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.clock.setFixedTime(new Date('2026-12-30T10:00:00Z'));
  await open(page, 'locale=en&view=year');
  await opensOn(page, '2026-01-01');
  await listen(page);
  await control(page, 'today').click();
  await showsAllOf(page, '2026-12-30');
  // The page hears the first day on screen, as in a month, and the year's end.
  const change = await lastView(page);
  expect(change?.date).toBe(await firstDay(page));
  expect(change?.end.toISOString()).toBe('2026-12-31T23:00:00.000Z');
  expect(change?.visibleEnd.getTime()).toBeGreaterThan(Date.parse('2026-12-30T12:00:00Z'));
  // Again where it stands already, and from a year before.
  await control(page, 'today').click();
  await showsAllOf(page, '2026-12-30');
  await expect(title(page)).toHaveText('2026');
  await control(page, 'back').click();
  await opensOn(page, '2025-01-01');
  await control(page, 'today').click();
  await showsAllOf(page, '2026-12-30');
  // Month after it is today's month.
  await control(page, 'view').selectOption('month');
  await showsAllOf(page, '2026-12-30');
});

for (const width of [390, 1000, 1600]) {
  test(`no view says an error in the console as it goes to another, ${width} px wide`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    await page.setViewportSize({ width, height: 800 });
    await open(page, 'locale=en&view=year');
    const element = page.locator('os-timeline');
    const views = [
      'day',
      'year',
      'week',
      'year',
      'month',
      'day',
      'week',
      'month',
      'week',
      'day',
      'month',
      'year',
      'day',
    ];
    for (const view of views) {
      await element.evaluate((node, value) => node.setAttribute('view', value), view);
      await page.waitForTimeout(400);
      expect(errors, `to the ${view}`).toEqual([]);
    }
  });
}

/** The week's days are as wide as a week's days are, and all of `day` is on screen. */
async function aWeekWith(page: Page, day: string): Promise<void> {
  await showsAllOf(page, day);
  const [from, to] = await onScreen(page);
  expect((Date.parse(to) - Date.parse(from)) / DAY_MS, `the days from ${from} to ${to}`).toBeGreaterThan(5);
}

test('a week booked by the minute keeps its days’ width when the window’s changes', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-25T10:00:00Z')); // a Friday
  await bookedByTheMinute(page);
  await open(page, 'locale=en&view=week');
  await aWeekWith(page, '2026-12-25');
  await page.setViewportSize({ width: 1200, height: 800 });
  await aWeekWith(page, '2026-12-25');
  await expect(page).not.toHaveURL(/date=2026-(0|10|11)/);
});

test('a week booked by the minute keeps its days’ width weeks on, and back at today', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-25T10:00:00Z'));
  await bookedByTheMinute(page);
  await open(page, 'locale=en&view=week');
  for (let week = 1; week <= 10; week++) await control(page, 'forward').click();
  await aWeekWith(page, '2027-03-05'); // ten weeks from the Friday
  await control(page, 'today').click();
  await aWeekWith(page, '2026-12-25');
});

test('a week drawn in a tab in the background shows today once the tab is in front', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-25T10:00:00Z'));
  await bookedByTheMinute(page);
  await open(page, 'locale=en&view=week');
  const toFront = await inBackground(page, { width: 1, height: 1 });
  const read = page.waitForResponse((response) => response.url().includes('/timeline?'));
  await page.goto('/?locale=en&view=week');
  await read;
  await page.waitForTimeout(500);
  await toFront();
  await aWeekWith(page, '2026-12-25');
  await expect(page).not.toHaveURL(/date=2026-(0|10|11)/);
});

/** Every row keeps one calendar in the read, shut on `day` before `opens` and from `closes` on (Berlin, UTC+1). */
async function openFrom(page: Page, day: string, opens: number, closes: number): Promise<void> {
  const at = (hour: number) => new Date(Date.parse(`${day}T00:00:00Z`) + (hour - 1) * 3_600_000).toISOString();
  const shut = (from: number, to: number) => ({
    calendar_id: 'hours',
    start: at(from),
    end: at(to),
    kind: 'off',
    name: 'Closed',
  });
  await page.route('**/timeline?*', async (route) => {
    const response = await route.fetch();
    const read: { non_working: unknown[]; blocked_periods: unknown[]; resources: object[] } = await response.json();
    read.non_working = [shut(0, opens), shut(closes, 24)];
    read.blocked_periods = [];
    for (const resource of read.resources) Object.assign(resource, { calendar_id: 'hours' });
    await route.fulfill({ response, json: read });
  });
}

/** The first hour on screen, once the view stands still. */
async function firstHour(page: Page): Promise<string> {
  await page.waitForTimeout(600);
  return (await onScreen(page))[0];
}

test('a day in a narrow element opens on the hour that matters: now, else opening time, else eight', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.setFixedTime(new Date('2026-12-17T14:20:00Z')); // 15:20 in Berlin
  await openFrom(page, '2026-12-18', 10, 18);
  await open(page, 'locale=en&view=day');
  const shows = async (hour: number) => {
    const [from, to] = [await firstHour(page), (await onScreen(page))[1]].map((text) => Number(text?.slice(11, 13)));
    expect(from, `${hour} within ${from} to ${to}`).toBeLessThanOrEqual(hour);
    expect((to || 24) - 1, `${hour} within ${from} to ${to}`).toBeGreaterThanOrEqual(hour);
  };
  const go = async (name: string) => {
    if (!(await control(page, name).isVisible())) await page.locator('os-timeline .os-toolbar-more').click();
    await control(page, name).click();
  };
  await shows(15);
  await go('forward');
  await shows(10); // Friday's rows open at ten
  await go('forward');
  await expect(title(page)).toHaveText(/19/);
  await shows(8); // Saturday's rows have no hours in the read
  await go('back');
  await shows(10);
});

test('a day keeps the hour it opened for as the width changes, until the user scrolls on', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.setFixedTime(new Date('2026-12-17T14:20:00Z'));
  await open(page, 'locale=en&view=day');
  const narrow = await firstHour(page);
  expect(narrow).toMatch(/^2026-12-17 1[2-5]:00$/);
  // A whole day's working hours fit at 1400 px: the day opens where those after now do.
  await page.setViewportSize({ width: 1400, height: 800 });
  expect(await firstHour(page)).toMatch(/^2026-12-17 0[0-9]:00$/);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await firstHour(page)).toBe(narrow);
  await page.locator('os-timeline .b-grid-sub-grid-normal').evaluate((node) => {
    node.scrollLeft -= 350; // five hours back
  });
  const scrolled = await firstHour(page);
  expect(scrolled < narrow).toBe(true);
  await page.setViewportSize({ width: 420, height: 844 });
  expect(await firstHour(page)).toBe(scrolled);
});

test('a week and a month in a narrow element show today, though only a few days fit', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.setFixedTime(new Date('2026-12-17T10:00:00Z')); // a Thursday
  await open(page, 'locale=en&view=week');
  await opensOn(page, '2026-12-17'); // two days fit: today first
  await page.locator('os-timeline .os-toolbar-more').click();
  await control(page, 'view').selectOption('month');
  await showsAllOf(page, '2026-12-17');
  // Wide, the whole week fits; narrow again, today comes back.
  await page.locator('os-timeline .os-toolbar-more').click();
  await control(page, 'view').selectOption('week');
  await showsAllOf(page, '2026-12-17');
  await page.setViewportSize({ width: 1400, height: 800 });
  await opensOn(page, '2026-12-13');
  await page.setViewportSize({ width: 390, height: 844 });
  await opensOn(page, '2026-12-17');
  // Not once the user scrolled on: they keep what they were looking at, which the week it opened on doesn't hold.
  await page.locator('os-timeline .b-grid-sub-grid-normal').evaluate((node) => {
    node.scrollLeft += 1500;
  });
  await opensOn(page, '2027-01-01');
  await page.setViewportSize({ width: 1400, height: 800 });
  await showsAllOf(page, '2027-01-01');
});

test('a move the element is hidden in the middle of lands once it’s shown', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-30T10:00:00Z'));
  await open(page, 'locale=en&view=month');
  await opensOn(page, '2026-12-11');
  for (const [view, first] of [
    ['week', '2026-12-27'],
    ['month', '2026-12-11'],
  ] as const) {
    await control(page, 'view').selectOption(view);
    const show = await hide(page);
    await page.waitForTimeout(400);
    await show();
    await opensOn(page, first);
    const day = new RegExp(`\\b${first.slice(-2)}$`); // "Su 27", "04"
    await expect(page.locator('os-timeline .b-sch-header-time-axis-cell').filter({ hasText: day })).toBeInViewport();
  }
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

test('the time axis is named after the days on screen, for screen readers', async ({ page }) => {
  await page.clock.setFixedTime('2026-12-16T09:00:00Z');
  await open(page, 'locale=en&view=week&date=2026-12-14');
  const axis = page.locator('os-timeline .b-grid-header[data-column-id="timeaxiscolumn"]');
  await expect(axis).toHaveAccessibleName('Time axis showing Dec 13, 2026 to Dec 24, 2026');
  // Bryntum names it again as the arrow keys reach the bars.
  await page.locator('os-timeline .b-grid-sub-grid-locked .b-grid-cell').first().click();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('os-timeline .b-grid-sub-grid-normal .b-grid-cell').first()).toBeFocused();
  await expect(axis).toHaveAccessibleName('Time axis showing Dec 13, 2026 to Dec 24, 2026');

  await control(page, 'forward').click();
  await expect(axis).toHaveAccessibleName('Time axis showing Dec 20, 2026 to Dec 31, 2026');

  await control(page, 'view').selectOption('year');
  await expect(axis).toHaveAccessibleName('Time axis showing Jan 1, 2026 to Dec 31, 2026');
  await page.locator('#locale').selectOption('de');
  await expect(axis).toHaveAccessibleName('Zeitachse zeigt 01.01.2026 bis 31.12.2026');
});

test('in a day, the time axis’s name says the hours on screen', async ({ page }) => {
  await open(page, 'locale=en&view=day&date=2026-12-14');
  const axis = page.locator('os-timeline .b-grid-header[data-column-id="timeaxiscolumn"]');
  await expect(axis).toHaveAccessibleName(
    /^Time axis showing Dec 14, 2026, \d{1,2}:\d\d\s[AP]M to Dec 14, 2026, \d{1,2}:\d\d\s[AP]M$/,
  );
});

test('another language raises no error on the page', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await open(page, 'locale=en&view=week&date=2026-12-14');
  await page.locator('#locale').selectOption('de');
  await expect(page.locator('os-timeline .b-sch-header-time-axis-cell', { hasText: /^Di\b/ }).first()).toBeVisible();
  await page.waitForTimeout(300);
  expect(errors).toEqual([]);
});

test('without a date the timeline opens on today in the zone it shows, not in the browser’s', async ({ page }) => {
  // Half past midnight on Wednesday in Berlin, the workspace's zone, which the first read tells; the browser's is UTC.
  await page.clock.setFixedTime(new Date('2027-12-14T23:30:00Z'));
  await open(page, 'locale=en&view=day');
  await expect(title(page)).toHaveText('Wednesday, December 15, 2027');
  // The page names the zone: ten in the evening on Tuesday in New York.
  await page.clock.setFixedTime(new Date('2027-12-15T03:00:00Z'));
  await page.goto('/?locale=en&view=day&zone=America/New_York');
  await expect(title(page)).toHaveText('Tuesday, December 14, 2027');
  // The last evening of a month: the month that has begun there.
  await page.clock.setFixedTime(new Date('2027-11-30T23:30:00Z'));
  await page.goto('/?locale=en&view=month');
  await expect(title(page)).toHaveText('December 2027');
});

test('without a date, opening on today is no change of view for the page, and a day the page names later counts', async ({
  page,
}) => {
  // Half past midnight on Wednesday in Berlin, the workspace's zone; still Tuesday in the browser's.
  await page.clock.setFixedTime(new Date('2027-12-14T23:30:00Z'));
  await page.addInitScript(() => {
    // The demo page copies the day shown into the tag; a page need not.
    const heard: unknown[] = [];
    (window as unknown as { heard: unknown[] }).heard = heard;
    const keep = (event: Event) => {
      event.stopImmediatePropagation();
      heard.push((event as CustomEvent).detail.date);
    };
    document.addEventListener('os-view-change', keep, true);
  });
  const heard = () => page.evaluate(() => (window as unknown as { heard: string[] }).heard);
  const element = page.locator('os-timeline');
  const name = (day: string) => element.evaluate((tag, date) => tag.setAttribute('date', date), day);
  await open(page, 'locale=en&view=day');
  await expect(title(page)).toHaveText('Wednesday, December 15, 2027');
  await page.waitForTimeout(500); // the event would come 200 ms after the last move
  expect(await heard()).toEqual([]);
  // The browser's day, which the element had opened on before it knew the zone.
  await name('2027-12-14');
  await expect(title(page)).toHaveText('Tuesday, December 14, 2027');
  await expect.poll(heard).toEqual(['2027-12-14']); // back within 200 ms, nothing would have changed
  await element.evaluate((tag) => tag.removeAttribute('date'));
  await expect(title(page)).toHaveText('Wednesday, December 15, 2027');
  await expect.poll(heard).toEqual(['2027-12-14', '2027-12-15']);

  // Named while the first read is on its way.
  let answer = () => {};
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route('**/timeline?*', async (route) => {
    await held;
    await route.continue();
  });
  await page.goto('/?locale=en&view=day');
  await expect(title(page)).toHaveText('Tuesday, December 14, 2027');
  await name('2027-12-14');
  const read = page.waitForResponse((response) => response.url().includes('/timeline?'));
  answer();
  await read;
  await page.waitForTimeout(500); // nothing is to come
  await expect(title(page)).toHaveText('Tuesday, December 14, 2027');
});

test('without a date, a timeline left open stays where the user went once another day has come', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2027-12-14T12:00:00Z'));
  await open(page, 'locale=en&view=month');
  await expect(title(page)).toHaveText('December 2027');
  // The demo page copies the day shown into the tag; a page need not.
  await page.evaluate(() => {
    document.addEventListener('os-view-change', (event) => event.stopImmediatePropagation(), true);
    document.querySelector('os-timeline')?.removeAttribute('date');
  });
  await control(page, 'forward').click();
  await expect(title(page)).toHaveText('January 2028');
  await page.clock.setFixedTime(new Date('2027-12-15T12:00:00Z'));
  await page.locator('os-timeline').evaluate((element) => element.setAttribute('live', 'off'));
  await page.waitForTimeout(500); // nothing is to come
  await expect(title(page)).toHaveText('January 2028');
});

test('a month opens with the week after today on screen, past its end too, and on a phone with most of it', async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 800 });
  await page.clock.setFixedTime(new Date('2026-12-18T10:00:00Z'));
  await open(page, 'locale=en&view=month');
  await showsAllOf(page, '2026-12-18');
  await showsAllOf(page, '2026-12-25');
  await page.clock.setFixedTime(new Date('2026-12-30T10:00:00Z'));
  await page.goto('/?locale=en&view=month');
  await expect(title(page)).toHaveText('December 2026');
  await showsAllOf(page, '2026-12-30');
  await showsAllOf(page, '2027-01-06');
  await page.setViewportSize({ width: 390, height: 800 });
  await opensOn(page, '2026-12-29'); // six days fit
  await expect(title(page)).toHaveText('December 2026');
  await page.reload();
  await expect(title(page)).toHaveText('December 2026');
  await opensOn(page, '2026-12-29');
});

test('the month and the week that begin on screen are named where they begin', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 800 });
  await page.clock.setFixedTime(new Date('2026-12-30T10:00:00Z')); // a Wednesday
  await open(page, 'locale=en&view=month');
  const names = page.locator('os-timeline .b-sch-header-row').first().locator('.b-sch-header-text');
  await expect(names.filter({ hasText: /^December 2026$/ })).toBeInViewport({ ratio: 1 });
  await expect(names.filter({ hasText: /^January 2027$/ })).toBeInViewport({ ratio: 1 });
  await control(page, 'view').selectOption('week');
  await expect(names.filter({ hasText: /^Week 52 · Dec 2026$/ })).toBeInViewport({ ratio: 1 });
  await page.waitForTimeout(600); // the view is where it goes: a scroll on its way there is taken back
  await page.locator('os-timeline .b-grid-sub-grid-normal').evaluate((node) => {
    node.scrollLeft += 200; // the next week begins on Sunday
  });
  await expect(names.filter({ hasText: /^Week 1 · Jan 2027$/ })).toBeInViewport({ ratio: 1 });
  // In German, where weeks start on Monday and week 53 goes on to 3 January: Bryntum's own name said "Dez 2027" next.
  await page.locator('#locale').selectOption('de');
  await expect(names.filter({ hasText: /^KW 53 · Dez\.? 2026$/ })).toBeInViewport({ ratio: 1 });
  await expect(names.filter({ hasText: /^KW 1 · Jan\.? 2027$/ })).toBeAttached();
});

/** How a phone-wide window gets as wide as a screen: at once, dragged slowly, or while the element is hidden. */
const WIDENED = {
  'made as wide as a screen': async (page: Page) => {
    await page.setViewportSize({ width: 1400, height: 800 });
  },
  'dragged as wide as a screen': async (page: Page) => {
    for (let width = 400; width <= 1400; width += 25) {
      await page.setViewportSize({ width, height: 800 });
      await page.waitForTimeout(16);
    }
  },
  'made as wide as a screen while the element is hidden': async (page: Page) => {
    const show = await hide(page);
    await page.setViewportSize({ width: 1400, height: 800 });
    await page.waitForTimeout(400);
    await show();
  },
};

for (const [view, narrow, wide, period, dayWidth] of [
  ['month', '2026-12-17', '2026-12-01', 'December 2026', 40],
  ['week', '2026-12-18', '2026-12-13', 'Week 50, 2026', 100],
] as const) {
  for (const [widened, widen] of Object.entries(WIDENED)) {
    test(`a ${view} in a phone-wide window ${widened} stays in its days, scrolled on or not`, async ({ page }) => {
      // The screen stays as it is while a window on it is dragged; Playwright's has the window's size.
      await page.addInitScript(() => {
        Object.defineProperties(Screen.prototype, { width: { get: () => 1440 }, height: { get: () => 900 } });
      });
      await page.clock.setFixedTime(new Date('2026-12-18T10:00:00Z')); // a Friday
      await page.setViewportSize({ width: 390, height: 800 });
      await open(page, 'locale=en&view=year');
      for (const days of [0, 1.5, 10.5]) {
        await page.setViewportSize({ width: 390, height: 800 });
        await page.goto(`/?locale=en&view=${view}`);
        await expect(treeRows(page).first()).toBeVisible();
        await opensOn(page, narrow);
        if (days > 0) {
          await page.locator('os-timeline .b-grid-sub-grid-normal').evaluate((node, by) => {
            node.scrollLeft += by;
          }, days * dayWidth);
        }
        await page.waitForTimeout(600);
        const [scrolled] = await onScreen(page);
        await widen(page);
        await page.waitForTimeout(1000); // a jump may come late
        // Scrolled on, a little or a lot, the user stays where they are, to the hour.
        expect((await onScreen(page))[0], `${days} days on`).toBe(days > 0 ? scrolled : `${wide} 00:00`);
        if (days === 0) await expect(title(page)).toHaveText(period);
      }
    });
  }
}

/** Scrolls the days by `px` in steps, as a wheel does. */
async function scrollBy(page: Page, px: number): Promise<void> {
  const days = page.locator('os-timeline .b-grid-sub-grid-normal');
  for (let done = 0; done !== px; done += Math.sign(px) * 120) {
    await days.evaluate((node, by) => {
      node.scrollLeft += by;
    }, Math.sign(px) * 120);
    await page.waitForTimeout(50);
  }
  await page.waitForTimeout(1000); // a jump may come late
}

for (const [view, first, on, back] of [
  ['month', '2026-12-01', '2026-12-31', '2026-11-01'],
  ['week', '2026-12-13', '2026-12-25', '2026-12-01'],
] as const) {
  for (const [screen, width] of [
    [[3840, 2160], 1400],
    [[3840, 2160], 3800],
    [[2560, 1440], 2500],
  ] as const) {
    test(`a ${view} in a window moved from a laptop to a screen of ${screen[0]} px, ${width} px wide there, stays in its days as it is scrolled`, async ({
      page,
    }) => {
      await page.addInitScript(() => {
        const size = { width: 1440, height: 900 };
        Object.defineProperties(Screen.prototype, {
          width: { get: () => size.width },
          height: { get: () => size.height },
        });
        Object.assign(window, { moveTo: (width: number, height: number) => Object.assign(size, { width, height }) });
      });
      await page.clock.setFixedTime(new Date('2026-12-18T10:00:00Z')); // a Friday
      await page.setViewportSize({ width: 1400, height: 800 });
      await open(page, `locale=en&view=${view}`);
      await expect(treeRows(page).first()).toBeVisible();
      await opensOn(page, first);
      await page.waitForTimeout(600);
      await page.evaluate(([width, height]) => window.moveTo(width, height), screen);
      await page.setViewportSize({ width, height: 800 });
      await page.waitForTimeout(600);
      expect((await onScreen(page))[0], 'on the other screen').toBe(`${first} 00:00`);
      // 1,200 px: 30 days of a month, 12 of a week.
      await scrollBy(page, 1200);
      expect((await onScreen(page))[0], 'scrolled on').toBe(`${on} 00:00`);
      await scrollBy(page, -2400);
      expect((await onScreen(page))[0], 'scrolled back').toBe(`${back} 00:00`);
    });
  }
}
