/**
 * The text checks (M5 spec §15.3): a tour of each element's surfaces in the pseudo-locale `en-XA`, where every text of
 * ours shows as `⟦…⟧`, so a text written into the code shows bare whatever its language; and the same tour in German,
 * which may show none of our English messages. Names from the data, dates and numbers are left in; Bryntum's own
 * texts are left out by selector (`SKIP`, each with its reason).
 */
import { expect, type Locator, type Page, test } from '@playwright/test';
import {
  bar,
  booking,
  center,
  DAY,
  drag,
  formField,
  open,
  openForm,
  openPage,
  resourceId,
  row,
  rowBars,
  sheet,
  sheetForm,
  stillCenter,
  stripCell,
  toast,
  workspaceId,
} from './helpers';
import { bare, english, type Found, sampleData, visibleTexts } from './texts';

/** Bryntum's own texts, which our tour meets but we don't write. */
const SKIP: readonly string[] = [
  '.b-date-picker', // its month and weekday names, and its own buttons
  'bry-time', // TimeField's spinners, whose labels are our label, then Bryntum's "4:30 PM - hour."
  '.b-cal-cell-overflow', // Calendar's "+2 more"
  '.b-cal-agenda-header', // the agenda's Date, Time and Event
  '.b-aria-live-el', // Grid's announcements for screen readers: "No rows match filter."
  '.b-lowest .b-sch-header-text', // the time axis's days and hours, in Bryntum's formats: "Mo 14"
  '.b-menu-item[data-ref="deleteEvent"]', // the booking menu's Delete, Scheduler's own item
  // Grid's header menu: its own items (the column picker's submenu lists our column titles, which stay in)
  ...['toggleFilterBar', 'columnPicker', 'hideColumn', 'resizeColumn', 'sortAsc', 'sortDesc', 'multiSort'].map(
    (ref) => `.b-menu-item[data-ref="${ref}"]`,
  ),
];

type Language = 'en-XA' | 'de';

/** Collects what an element shows at each step of a tour. */
class Tour {
  readonly found: Found[] = [];

  constructor(
    private readonly page: Page,
    private readonly host: string,
  ) {}

  async look(step: string, host = this.host): Promise<void> {
    const found = await visibleTexts(this.page, host, SKIP);
    expect(found.length, `${step} shows texts`).toBeGreaterThan(0);
    for (const item of found) this.found.push({ text: item.text, where: `${step}: ${item.where}` });
  }

  /** Fails with every finding: bare texts in the pseudo-locale, our English messages in German. */
  async check(language: Language): Promise<void> {
    const data = await sampleData(this.page);
    const findings = language === 'en-XA' ? bare(this.found, data) : english(this.found, data);
    expect(
      findings.map(({ text, where }) => `${JSON.stringify(text)} at ${where}`),
      language === 'en-XA' ? 'texts not from our messages' : 'English messages on a German page',
    ).toEqual([]);
  }
}

function menu(page: Page, view: string): Locator {
  return page.locator(`${view} .b-menu`).first();
}

async function pressEscape(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
}

/** The timeline: its toolbar and rows, a bar's tooltip and menu, an empty spot's menu, the sheet's form (an existing
 * booking and a new one), a refused drag's toast, a plugin's dialog, the filter panel, group rows, the utilization
 * strip's hover, and the "⋯" menu of a narrow timeline. */
async function timelineTour(page: Page, language: Language): Promise<Tour> {
  const tour = new Tour(page, 'os-timeline');
  await open(page, `locale=${language}&view=week&date=2026-12-14`);
  await tour.look('lab week');

  const imaging = await booking(page, 'Lab equipment', 'Cell imaging'); // Microscope 1, Tuesday 9:00 to 12:00
  const target = await bar(page, imaging, 'Microscope 1');
  await target.hover();
  await expect(page.locator('os-timeline .b-tooltip').first()).toBeVisible();
  await tour.look('tooltip');
  await page.mouse.move(0, 0);

  await target.click({ button: 'right' });
  await expect(menu(page, 'os-timeline')).toBeVisible();
  await tour.look('booking menu');
  await pressEscape(page);

  const at = await center(target);
  const empty = { x: at.x - DAY, y: at.y }; // Monday, while the lab is open: Microscope 1 is free
  await page.mouse.click(empty.x, empty.y, { button: 'right' });
  await expect(menu(page, 'os-timeline')).toBeVisible();
  await tour.look('empty-spot menu');
  await pressEscape(page);

  await openForm(page, target);
  await tour.look('existing booking’s form');
  await pressEscape(page);
  await expect(sheet(page)).toHaveCount(0);

  const bars = await rowBars(page, 'Microscope 1');
  const shown = await bars.count();
  const monday = await center(target); // where the bar is now: the form may have scrolled the view
  await page.mouse.dblclick(monday.x - DAY, monday.y);
  await expect(sheetForm(page).locator('h2')).toBeVisible();
  await tour.look('new booking’s form');
  await pressEscape(page);
  await expect(sheet(page)).toHaveCount(0);
  // The double-clicked bar goes once the sheet has closed, and Cell imaging moves back up the row it shared.
  await expect(bars).toHaveCount(shown);

  const before = await stillCenter(page, target);
  await drag(page, before, { x: before.x + DAY, y: before.y }); // on Wednesday the microscope kit has it
  await expect(toast(page).first()).toBeVisible();
  await tour.look('refused drag’s toast');

  // The calendar feed's dialog. The longer words don't all fit in the toolbar's row: the ⋯ has its button then.
  const subscribe = page.locator('os-timeline .os-toolbar-actions button').last();
  if (await subscribe.isVisible()) await subscribe.click();
  else {
    await page.locator('os-timeline .os-toolbar-more').click();
    await tour.look('the toolbar’s ⋯ menu');
    await page.locator('os-timeline .os-toolbar-folded button').last().click();
  }
  await expect(page.locator('os-timeline dialog[open]')).toBeVisible();
  await tour.look('plugin’s dialog');
  await pressEscape(page);

  await page.locator('os-timeline [name="filter"]').click();
  await expect(page.locator('os-timeline .os-filter-panel')).toBeVisible();
  await tour.look('filter panel');
  await pressEscape(page);

  await page.locator('#workspace').selectOption({ label: 'Projects' });
  await expect((await row(page, 'Alice')).locator('.os-utilization .os-u').first()).toBeVisible();
  await page.locator('os-timeline [name="filter"]').click();
  await page.locator('os-timeline .os-filter-panel input[type="checkbox"]').first().check();
  await tour.look('filter panel with a row');
  await page.locator('os-timeline .os-filter-panel input[type="checkbox"]').first().uncheck();
  await pressEscape(page);
  await page.locator('os-timeline [name="group-by"]').selectOption('department');
  await tour.look('projects grouped by department');
  const cell = await center(await stripCell(page, 'Alice', '2026-12-15')); // Tuesday, in view
  await page.mouse.move(cell.x - 4, cell.y);
  await page.mouse.move(cell.x, cell.y);
  await expect(page.locator('os-timeline .b-sch-schedule-tip')).toBeVisible(); // Bryntum's tip shows the strip's text
  await tour.look('utilization hover');
  await page.mouse.move(0, 0);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('os-timeline .os-toolbar-more').click();
  await expect(page.locator('os-timeline [name="view"]')).toBeVisible();
  await tour.look('⋯ menu at 390 px');
  return tour;
}

/** The calendar: its toolbar and a week, the resource picker, an entry's menu, the agenda; and Dana's week, where
 * Alice's vacation is Busy. */
async function calendarTour(page: Page, language: Language): Promise<Tour> {
  const tour = new Tour(page, 'os-calendar');
  await openPage(page, '/demo/calendar', `locale=${language}`, 'Alice', 'os-calendar');
  const projects = await workspaceId(page, 'Projects');
  await page.goto(`/demo/calendar?workspace=${projects}&locale=${language}&view=week&date=2026-12-14`);
  const entry = page.locator('os-calendar .b-cal-event-wrap').first();
  await expect(entry).toBeVisible();
  await tour.look('projects week');

  await page.locator('os-calendar [name="resources"]').click();
  await expect(page.locator('os-calendar .os-filter-panel, os-calendar .os-resource-panel').first()).toBeVisible();
  await tour.look('resource picker');
  await pressEscape(page);

  await entry.click({ button: 'right' });
  await expect(menu(page, 'os-calendar')).toBeVisible();
  await tour.look('entry’s menu');
  await pressEscape(page);

  await page.locator('os-calendar [name="view"]').selectOption('agenda');
  await expect(page.locator('os-calendar .b-agenda-view')).toBeVisible();
  await tour.look('agenda');

  const alice = await resourceId(page, 'Alice');
  expect((await page.request.post('/demo/logout')).status()).toBe(204);
  await openPage(page, '/demo/calendar', `locale=${language}`, 'Dana', 'os-calendar');
  await page.goto(
    `/demo/calendar?workspace=${projects}&locale=${language}&view=week&date=2026-12-21&resources=${alice}`,
  );
  await expect(page.locator('os-calendar .b-cal-event-wrap.os-busy').first()).toBeVisible();
  await tour.look('Dana’s week with Busy');
  return tour;
}

/** The list: its toolbar, rows and filter bar, the column picker, a row's menu; and the approvals inbox, empty. */
async function listTour(page: Page, language: Language): Promise<Tour> {
  const tour = new Tour(page, 'os-list');
  await openPage(page, '/demo/list', `locale=${language}`, 'Alice', 'os-list');
  const lab = await workspaceId(page, 'Lab equipment');
  await page.goto(`/demo/list?workspace=${lab}&locale=${language}&from=2026-12-14&to=2026-12-27`);
  const rows = page.locator('os-list .b-grid-row[data-id]');
  await expect(rows.first()).toBeVisible();
  await tour.look('lab list');

  await page.locator('os-list .b-grid-header[data-column-id="typeName"]').click({ button: 'right' });
  await page.locator('os-list .b-menu-item[data-ref="columnPicker"]').hover();
  await expect(page.locator('os-list .b-menu').nth(1)).toBeVisible();
  await tour.look('column picker');
  await pressEscape(page);
  await pressEscape(page);

  await rows.first().locator('.b-grid-cell').first().click({ button: 'right' });
  await expect(menu(page, 'os-list')).toBeVisible();
  await tour.look('row menu');
  await pressEscape(page);

  expect((await page.request.post('/demo/logout')).status()).toBe(204);
  await openPage(page, '/demo/approvals', `locale=${language}`, 'Chris', 'os-list');
  await expect(page.locator('os-list .b-empty-text')).toBeAttached(); // a box of no size, its text overflowing
  await tour.look('empty inbox');
  return tour;
}

/** The form on its page: a new booking, each booking type's fields, and the repeat section with its check. */
async function formTour(page: Page, language: Language): Promise<Tour> {
  const tour = new Tour(page, 'os-booking-form');
  await open(page, `locale=${language}&view=week&date=2026-12-14`);
  await page.goto(`/demo/form?locale=${language}`);
  await page.locator('#new').click();
  const form = page.locator('os-booking-form');
  await expect(form.locator('h2')).toBeVisible();
  await tour.look('new booking');

  const types = await formField(form, 'type')
    .locator('option')
    .evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value).filter(Boolean));
  for (const type of types) {
    await formField(form, 'type').selectOption(type);
    await tour.look(`type ${type}`);
  }
  await formField(form, 'type').selectOption(types[0] ?? '');
  await formField(form, 'repeat').selectOption('weekly');
  await expect(form.locator('.osf-repeat')).toBeVisible();
  await page.waitForTimeout(1_000); // the dry run answers as the user types
  await tour.look('repeat section and its check');
  return tour;
}

const TOURS = { timeline: timelineTour, calendar: calendarTour, list: listTour, form: formTour } as const;

for (const language of ['en-XA', 'de'] as const) {
  for (const [name, tour] of Object.entries(TOURS)) {
    test(`done-when 19: the ${name}’s texts are ours, in ${language}`, async ({ page }) => {
      test.setTimeout(120_000); // a tour of every surface
      await (await tour(page, language)).check(language);
    });
  }
}

test('the checks find a text written into the code: bare in the pseudo-locale, English in German', async ({ page }) => {
  const plant = (text: string) =>
    page.locator('os-timeline').evaluate((host, text) => {
      const planted = document.createElement('span');
      planted.className = 'planted';
      planted.textContent = text;
      host.shadowRoot?.querySelector('.os-toolbar')?.append(planted);
    }, text);
  await open(page, 'locale=en-XA&view=week&date=2026-12-14');
  await plant('Busy');
  const data = await sampleData(page);
  const pseudo = await visibleTexts(page, 'os-timeline', SKIP);
  expect(bare(pseudo, data).map(({ text }) => text)).toEqual(['Busy']);

  await page.goto('/?locale=de&view=week&date=2026-12-14');
  await expect(page.locator('os-timeline [name="today"]')).toBeVisible();
  await plant('Today');
  const german = await visibleTexts(page, 'os-timeline', SKIP);
  expect(english(german, data).map(({ text }) => text)).toEqual(['Today']);
});
