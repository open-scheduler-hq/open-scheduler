/**
 * How some of Equipment & rooms' pages look where a unit test can't measure them, in Chromium: the QR codes' sheet,
 * printed while the page is dark, is black on white as ever, with nothing of the app around it; "Take out of service",
 * with a planned start, an end and a number asked for, shows all of itself on a small laptop's screen; and in Settings
 * a week of opening hours fits a laptop's window, a day a line and on a phone two, a refused time stays in its line,
 * the groups stand side by side where a window has room and under each other on a phone, and a closed day has its
 * fields inside its frame, on a laptop and on the narrowest phone. A category's fields are defined in a line each.
 */
import type { Locator, Page } from '@playwright/test';
import { type Api, asPerson, PEOPLE } from './api';
import { setTime } from './controls';
import { expect, test } from './fixtures';
import { germanOrganization, tagOf } from './products';
import { signIn } from './session';
import { textsOf } from './texts';

const t = textsOf('en');

test.use({ locale: 'en-US', viewport: { width: 1400, height: 800 } });

/** Equipment in an organization of Alice's, with a loan item of which there are five. */
async function shop(
  alice: Api,
  name: string,
): Promise<{ organization: string; item: string; category: string | undefined }> {
  const organization = await germanOrganization(alice, name, 'en', 'Europe/Berlin');
  await alice.app('POST', '/products/products.equipment', { answers: {} }, organization);
  const { categories } = await alice.library<{ categories: { resource_type_id: string; preset: string }[] }>(
    'GET',
    '/plugins/products/equipment',
    undefined,
    organization,
  );
  const category = categories.find(({ preset }) => preset === 'loan')?.resource_type_id;
  const item = await alice.library<{ id: string }>(
    'POST',
    '/plugins/products/equipment/items',
    { category_id: category, name: 'Laptops', capacity: 5 },
    organization,
  );
  return { organization, item: item.id, category };
}

/** An element's color, as the red, green and blue it paints on white. */
const painted = (part: Locator, property: 'color' | 'backgroundColor' | 'fill') =>
  part.evaluate((element, name) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('no canvas');
    for (const color of ['#fff', getComputedStyle(element)[name]]) {
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
    }
    return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
  }, property);

/** What of a dialog has to be scrolled to be seen: each part that is higher than its room, with both heights. */
const cutParts = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('[role="dialog"], [role="dialog"] *')]
      .filter((part) => /auto|scroll/.test(getComputedStyle(part).overflowY) && part.scrollHeight > part.clientHeight)
      .map((part) => [part.tagName, part.className, part.scrollHeight, part.clientHeight]),
  );

test('a sheet of QR codes printed from the dark page is black on white', async ({ page }, info) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await signIn(page, PEOPLE.alice, t);
  const { organization } = await shop(await asPerson(page), `Print ${tagOf('en', info)}`);
  await page.goto(`/o/${organization}/equipment/catalogue?qr=all`);
  const code = page.locator('.qr-sheet figure').first();
  await expect(code).toBeVisible();
  // It is the dark page that is printed.
  expect(await painted(page.locator('body'), 'backgroundColor')).not.toEqual([255, 255, 255]);

  await page.emulateMedia({ colorScheme: 'dark', media: 'print' });
  await expect(page.getByRole('banner')).toBeHidden();
  await expect(page.getByRole('heading')).toHaveCount(0);
  await expect(page.getByRole('button')).toHaveCount(0);
  await expect.poll(() => painted(page.locator('body'), 'backgroundColor')).toEqual([255, 255, 255]);
  expect(await painted(page.locator('.qr-sheet'), 'backgroundColor')).toEqual([255, 255, 255]);
  expect(await painted(code.locator('.qr-name'), 'color')).toEqual([0, 0, 0]);
  expect(await painted(code.locator('.qr-link'), 'color')).toEqual([0, 0, 0]);
  expect(await painted(code.locator('svg path').last(), 'fill')).toEqual([0, 0, 0]);
});

test('“Take out of service” with everything it asks needs no scrolling at 1400 × 800', async ({ page }, info) => {
  await signIn(page, PEOPLE.alice, t);
  const { organization, item } = await shop(await asPerson(page), `Out ${tagOf('en', info)}`);
  await page.goto(`/o/${organization}/r/${item}`);
  await page.getByRole('button', { name: t('app.equipment.item.takeOut'), exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('radio', { name: t('app.equipment.item.fromPlanned'), exact: true }).check();
  await dialog.getByRole('radio', { name: t('app.equipment.item.untilEnd'), exact: true }).check();
  await expect(dialog.getByLabel(t('app.equipment.item.amount'), { exact: true })).toBeVisible();
  await expect(dialog.getByLabel(t('app.equipment.item.note'), { exact: true })).toBeVisible();
  expect(await cutParts(page)).toEqual([]);
  await expect(dialog.getByRole('heading').first()).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByRole('button', { name: t('app.equipment.item.takeOut'), exact: true })).toBeInViewport({
    ratio: 1,
  });
});

/** Where the controls of the week's days stand, a day after the other: the top and the height of each line of them. */
const weekLines = (page: Page) =>
  page.locator('.week-editor fieldset fieldset:has(> div)').evaluateAll((days) =>
    days.map((day) => {
      const boxes = [...day.querySelectorAll('.MuiInputBase-root, .MuiPickersOutlinedInput-root, button')]
        .filter((part) => !part.parentElement?.closest('.MuiPickersOutlinedInput-root'))
        .map((part) => part.getBoundingClientRect());
      const lines = new Set(boxes.map(({ top, height }) => Math.round(top + height / 2)));
      return { controls: boxes.length, lines: lines.size, bottom: day.getBoundingClientRect().bottom };
    }),
  );

test('a week of opening hours fits a laptop’s window, a day a line, and a refused time stays in it', async ({
  page,
}, info) => {
  await signIn(page, PEOPLE.alice, t);
  const { organization } = await shop(await asPerson(page), `Week ${tagOf('en', info)}`);
  const settings = `/o/${organization}/equipment/settings`;
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(settings);
  const hours = page.getByRole('form', { name: t('app.equipment.settings.hours') });
  const tuesday = hours.getByRole('group', { name: 'Tuesday' });
  await expect(tuesday).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toBeInViewport({ ratio: 1 });
  const week = await weekLines(page);
  expect(week.map(({ controls }) => controls)).toEqual([4, 4, 4, 4, 4, 1, 1]);
  expect(week.map(({ lines }) => lines)).toEqual([1, 1, 1, 1, 1, 1, 1]);
  expect(week.at(-1)?.bottom).toBeLessThan(900);

  await tuesday.getByRole('button', { name: t('app.calendars.addHours') }).click();
  expect((await weekLines(page))[1]).toMatchObject({ controls: 7, lines: 2 });
  await setTime(tuesday.getByLabel(t('app.calendars.end'), { exact: true }).first(), '07:00');
  await hours.getByRole('button', { name: t('app.save'), exact: true }).click();
  const refusal = tuesday.getByText(t('app.equipment.settings.closesBeforeOpens'));
  await expect(refusal).toBeVisible();
  expect((await weekLines(page))[1]).toMatchObject({ controls: 7, lines: 2 });
  // Under the line it is about, as wide as that.
  expect((await refusal.boundingBox())?.height).toBeLessThan(24);

  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(settings);
    await expect(tuesday).toBeVisible();
    const phone = await weekLines(page);
    expect(phone.map(({ lines }) => lines)).toEqual([2, 2, 2, 2, 2, 1, 1]);
    const off = hours.getByRole('group', { name: 'Sunday' });
    const said = await off.getByText(t('app.equipment.settings.closed')).boundingBox();
    const add = await off.getByRole('button').boundingBox();
    expect((said?.x ?? 0) + (said?.width ?? Number.NaN)).toBeLessThanOrEqual(add?.x ?? 0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  }
});

/** The left edge and the top of a part, and where it ends at the right, in whole pixels. */
async function placeOf(part: Locator) {
  await expect(part).toBeVisible();
  const { left, top, right } = await part.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return { left: box.left, top: box.top + window.scrollY, right: box.right };
  });
  return { left: Math.round(left), top: Math.round(top), right: Math.round(right) };
}

test('the settings’ groups stand side by side where there is room, and under each other on a phone', async ({
  page,
}, info) => {
  await signIn(page, PEOPLE.alice, t);
  const { organization, category } = await shop(await asPerson(page), `Groups ${tagOf('en', info)}`);
  const settings = `/o/${organization}/equipment/settings`;
  const group = (code: string) => page.getByRole('group', { name: t(code), exact: true });
  const section = (code: string) => page.getByRole('region', { name: t(code), exact: true });
  const parts = async () => {
    const week = await placeOf(group('app.equipment.settings.weeks'));
    const holidays = await placeOf(group('app.calendars.holidays'));
    const sites = await placeOf(section('app.equipment.settings.sites'));
    const categories = await placeOf(section('app.equipment.settings.categories'));
    const main = await placeOf(page.getByRole('main'));
    return { week, holidays, sites, categories, main };
  };

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(settings);
  const laptop = await parts();
  expect(laptop.holidays.top).toBe(laptop.week.top);
  expect(laptop.holidays.left).toBeGreaterThan(laptop.week.right);
  expect(laptop.categories.top).toBe(laptop.sites.top);
  expect(laptop.categories.left).toBe(laptop.holidays.left);
  // The second one ends where the page does.
  expect(laptop.main.right - laptop.holidays.right).toBeLessThan(50);

  await page.setViewportSize({ width: 2502, height: 1300 });
  await page.goto(settings);
  const wide = await parts();
  expect(wide.holidays.top).toBe(wide.week.top);
  expect(wide.sites.left).toBeGreaterThan(wide.holidays.right);
  expect(wide.categories.left).toBe(wide.sites.left);
  expect(wide.categories.top).toBeGreaterThan(wide.sites.top);

  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(settings);
  const phone = await parts();
  const stacked = [phone.week, phone.holidays, phone.sites, phone.categories];
  expect(new Set(stacked.map(({ left }) => left)).size).toBe(1);
  expect(stacked.map(({ top }) => top)).toEqual(stacked.map(({ top }) => top).sort((a, b) => a - b));

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${settings}?category=${category}`);
  const limits = await placeOf(section('app.equipment.settings.limits'));
  const hours = await placeOf(section('app.equipment.settings.hours'));
  expect(hours.top).toBe(limits.top);
  expect(hours.left).toBeGreaterThan(limits.right);
});

test('a category’s fields are defined in a line each, and on a phone in a few', async ({ page }, info) => {
  await signIn(page, PEOPLE.alice, t);
  const { organization, category } = await shop(await asPerson(page), `Fields ${tagOf('en', info)}`);
  const field = page.getByRole('group', { name: t('app.fieldDefs.row', { n: 2 }), exact: true });
  /**
   * Of each field's definition: the middle, down the page, of what most people fill in, the height of it all, and what
   * reaches out of its frame.
   */
  const measured = () =>
    page.locator('.field-defs > fieldset').evaluateAll((rows) =>
      rows.map((row) => {
        const frame = row.getBoundingClientRect();
        const middles = ['label', 'type', 'required', 'private'].map((name) => {
          const control = row.querySelector(`[data-field$=".${name}"] :is(.MuiInputBase-root, .MuiCheckbox-root)`);
          const box = control?.getBoundingClientRect();
          return Math.round((box?.top ?? Number.NaN) + (box?.height ?? Number.NaN) / 2);
        });
        const outside = [...row.querySelectorAll('.field, button')].filter((part) => {
          const { left, right, width } = part.getBoundingClientRect();
          // What is folded has no box.
          return width > 0 && (left < frame.left || right > frame.right);
        }).length;
        return { middles, height: frame.height, outside };
      }),
    );

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/o/${organization}/equipment/catalogue?category=${category}`);
  await expect(field).toBeVisible();
  const lines = await measured();
  expect(lines.length).toBeGreaterThanOrEqual(3);
  for (const { middles, height, outside } of lines) {
    expect(Math.max(...middles) - Math.min(...middles)).toBeLessThanOrEqual(1);
    expect(height).toBeLessThan(230);
    expect(outside).toBe(0);
  }
  const key = field.getByLabel(t('app.fieldDefs.key'), { exact: true });
  await expect(key).toBeHidden();
  await field.getByRole('button', { name: t('app.fieldDefs.more'), exact: true }).click();
  await expect(key).toBeVisible();

  await page.setViewportSize({ width: 390, height: 800 });
  await page.reload();
  await expect(field).toBeVisible();
  for (const { middles, height, outside } of await measured()) {
    const [label = Number.NaN, type, required, others] = middles;
    expect([type, others]).toEqual([label, required]);
    expect(required).toBeGreaterThan(label);
    expect(height).toBeLessThan(400);
    expect(outside).toBe(0);
  }
});

test('a closed day’s fields stand inside its frame, on a laptop and on the narrowest phone', async ({ page }, info) => {
  await signIn(page, PEOPLE.alice, t);
  const { organization } = await shop(await asPerson(page), `Closed ${tagOf('en', info)}`);
  const day = page.getByRole('group', { name: t('app.equipment.settings.closedDay', { n: 1 }), exact: true });
  for (const viewport of [
    { width: 1400, height: 800 },
    { width: 320, height: 700 },
  ]) {
    // Opened at each size: a page made narrower takes a moment to change its header for a phone's.
    await page.setViewportSize(viewport);
    await page.goto(`/o/${organization}/equipment/settings`);
    await page.getByRole('button', { name: t('app.equipment.settings.addClosedDay'), exact: true }).click();
    await expect(day).toBeVisible();
    const measured = await day.evaluate((frame) => {
      const { left, right } = frame.getBoundingClientRect();
      const parts = [...frame.querySelectorAll('.field, button')].map((part) => part.getBoundingClientRect());
      return {
        parts: parts.length,
        outside: parts.filter((part) => part.left < left || part.right > right).length,
        narrow: Math.min(...[...frame.querySelectorAll('.field')].map((field) => field.clientWidth)),
        sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
    expect(measured).toMatchObject({ outside: 0, sideways: 0 });
    expect(measured.parts).toBeGreaterThanOrEqual(4);
    expect(measured.narrow).toBeGreaterThan(120);
  }
});
