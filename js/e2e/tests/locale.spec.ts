/**
 * Locale tags (M5 spec §15, done-when 15): `en-GB` starts the week on Monday and `en-US` on Sunday in every view,
 * `en-IN` writes the day first but starts on Sunday, and a live change of `locale` moves the week and the words.
 * The demo pages keep the address's whole tag, and their language menu offers English, English (UK) and German.
 */
import { expect, type Page, test } from '@playwright/test';
import { open, openPage } from './helpers';

type Scheduler = {
  isScheduler?: boolean;
  visibleDateRange: { startDate: Date };
  timeAxisViewModel: { columnConfig: { start: Date }[][] };
};

/** The weekday (0 Sunday) the timeline's visible range starts on. */
function firstShownDay(page: Page): Promise<number> {
  return page.evaluate(() => {
    const bryntum = (globalThis as unknown as { bryntum: { query(test: (widget: unknown) => boolean): unknown } })
      .bryntum;
    const scheduler = bryntum.query((widget) => (widget as Scheduler).isScheduler === true) as Scheduler | null;
    return scheduler ? scheduler.visibleDateRange.startDate.getDay() : -1; // -1: not drawn yet
  });
}

/** The weekday (0 Sunday) each cell of the year view's week row starts on, past the first (cut) one. */
function yearWeekStarts(page: Page): Promise<number[]> {
  return page.evaluate(() => {
    const bryntum = (globalThis as unknown as { bryntum: { query(test: (widget: unknown) => boolean): unknown } })
      .bryntum;
    const scheduler = bryntum.query((widget) => (widget as Scheduler).isScheduler === true) as Scheduler | null;
    return scheduler?.timeAxisViewModel.columnConfig[1]?.slice(1, 6).map((cell) => cell.start.getDay()) ?? [];
  });
}

/** The weekday (0 Sunday) of the first day the calendar shows in `selector`'s cells. */
function calendarFirstDay(page: Page, selector: string): Promise<number> {
  return page
    .locator(`os-calendar ${selector}`)
    .first()
    .getAttribute('data-date')
    .then((date) => (date ? new Date(`${date}T00:00:00Z`).getUTCDay() : -1));
}

const WEEK = '.b-day-view-day-detail[data-date]';
const MONTH = '.b-month-view-content .b-calendar-cell[data-date]';
const MONDAY = 1;
const SUNDAY = 0;
const STARTS: Record<string, number> = { 'en-GB': MONDAY, 'en-US': SUNDAY, 'en-IN': SUNDAY };
const five = (day: number) => Array.from({ length: 5 }, () => day);

test('done-when 15: en-GB starts the timeline’s week and the year’s week row on Monday; en-US and en-IN on Sunday', async ({
  page,
}) => {
  await open(page, 'locale=en&view=week&date=2026-12-16');
  for (const [tag, day] of Object.entries(STARTS)) {
    await page.goto(`/?locale=${tag}&view=week&date=2026-12-16`);
    await expect.poll(() => firstShownDay(page), `${tag} week`).toBe(day);
    await page.goto(`/?locale=${tag}&view=year&date=2026-12-16`);
    await expect.poll(() => yearWeekStarts(page), `${tag} year`).toEqual(five(day));
  }
});

test('done-when 15: the calendar’s week and month start as the tag says', async ({ page }) => {
  await openPage(page, '/demo/calendar', 'locale=en&view=week&date=2027-04-21', 'Bob', 'os-calendar');
  for (const [tag, day] of Object.entries(STARTS)) {
    await page.goto(`/demo/calendar?locale=${tag}&view=week&date=2027-04-21`);
    await expect.poll(() => calendarFirstDay(page, WEEK), `${tag} week`).toBe(day);
    await page.goto(`/demo/calendar?locale=${tag}&view=month&date=2027-04-21`);
    await expect.poll(() => calendarFirstDay(page, MONTH), `${tag} month`).toBe(day);
  }
});

test('done-when 15: the form’s date picker starts its weeks as the tag says', async ({ page }) => {
  await open(page, 'locale=en&view=week&date=2026-12-16');
  for (const [tag, first] of [
    ['en-GB', 'Mo'],
    ['en-US', 'Su'],
  ] as const) {
    await page.goto(`/demo/form?locale=${tag}`);
    await page.locator('#new').click();
    const form = page.locator('os-booking-form');
    await expect(form.locator('h2')).toHaveText('New booking');
    await form.locator('.osf-time[data-edge="start"] .osf-date .b-icon-calendar').click();
    await expect(page.locator('.b-date-picker .b-calendar-day-header').first(), tag).toHaveText(first);
  }
});

test('a live change of locale moves the timeline’s week, its year’s weeks and its words: de, en-GB, then en', async ({
  page,
}) => {
  await open(page, 'locale=de&view=week&date=2026-12-16');
  const title = page.locator('os-timeline .os-period');
  await expect.poll(() => firstShownDay(page)).toBe(MONDAY);
  await expect(title).toContainText('Woche');
  await page.locator('#locale').selectOption('en-GB');
  await expect(title).not.toContainText('Woche');
  await expect.poll(() => firstShownDay(page)).toBe(MONDAY);
  await page.locator('#locale').selectOption('en');
  await expect.poll(() => firstShownDay(page)).toBe(SUNDAY);
  await page.locator('os-timeline [name="view"]').selectOption('year');
  await expect.poll(() => yearWeekStarts(page), 'en year').toEqual(five(SUNDAY));
  await page.locator('#locale').selectOption('en-GB');
  await expect.poll(() => yearWeekStarts(page), 'en-GB year').toEqual(five(MONDAY));
});

test('a live change of locale moves the calendar’s month: en-GB, then en', async ({ page }) => {
  await openPage(page, '/demo/calendar', 'locale=en-GB&view=month&date=2027-04-21', 'Bob', 'os-calendar');
  await expect.poll(() => calendarFirstDay(page, MONTH)).toBe(MONDAY);
  await page.locator('#locale').selectOption('en');
  await expect.poll(() => calendarFirstDay(page, MONTH)).toBe(SUNDAY);
  await page.locator('#locale').selectOption('de');
  await expect.poll(() => calendarFirstDay(page, MONTH)).toBe(MONDAY);
});
