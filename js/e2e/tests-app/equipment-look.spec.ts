/**
 * How some of Equipment & rooms' pages look where a unit test can't measure them, in Chromium: the QR codes' sheet,
 * printed while the page is dark, is black on white as ever, with nothing of the app around it; "Take out of service",
 * with a planned start, an end and a number asked for, shows all of itself on a small laptop's screen; and in Settings
 * a week of opening hours fits a laptop's window, a day a line and on a phone two, a refused time stays in its line,
 * the groups stand side by side where a window has room and under each other on a phone, and a closed day has its
 * fields inside its frame, on a laptop and on the narrowest phone. A category's fields are defined in a line each.
 * Leave's and Resource planning's settings use a wide window as well.
 */
import type { Locator, Page } from '@playwright/test';
import { type Api, asPerson, PEOPLE } from './api';
import { choose, setTime } from './controls';
import { expect, test } from './fixtures';
import { measured, tabbed } from './look';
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

test('Leave’s settings stand in two columns on a laptop, in three on a wide screen, and as before on a phone', async ({
  page,
}, info) => {
  await signIn(page, PEOPLE.alice, t);
  const alice = await asPerson(page);
  const organization = await germanOrganization(alice, `Leave columns ${tagOf('en', info)}`, 'en', 'Europe/Berlin');
  await alice.app('POST', '/products/products.leave', { answers: {} }, organization);
  const parts = async (width: number, height: number) => {
    await page.setViewportSize({ width, height });
    await page.goto(`/o/${organization}/leave/settings`);
    const place = (code: string) =>
      placeOf(page.getByRole('region', { name: t(`app.leave.settings.${code}`), exact: true }));
    return {
      types: await place('types'),
      approval: await place('approval'),
      maxAway: await place('maxAway'),
      allowances: await place('allowances'),
      year: await place('year'),
      blocked: await place('blocked'),
      main: await placeOf(page.getByRole('main')),
    };
  };

  const laptop = await parts(1440, 900);
  expect([laptop.approval.left, laptop.maxAway.left]).toEqual([laptop.types.left, laptop.types.left]);
  expect(laptop.allowances.top).toBe(laptop.types.top);
  expect(laptop.allowances.left).toBeGreaterThan(laptop.types.right);
  expect([laptop.year.left, laptop.blocked.left]).toEqual([laptop.allowances.left, laptop.allowances.left]);
  expect(laptop.main.right - laptop.allowances.right).toBeLessThan(50);

  const wide = await parts(2502, 1300);
  expect([wide.allowances.top, wide.blocked.top]).toEqual([wide.types.top, wide.types.top]);
  expect(wide.year.left).toBe(wide.allowances.left);
  expect(wide.blocked.left).toBeGreaterThan(wide.allowances.right);

  const { main: _, ...phone } = await parts(390, 800);
  expect(new Set(Object.values(phone).map(({ left }) => left)).size).toBe(1);
  const tops = Object.values(phone).map(({ top }) => top);
  expect(tops).toEqual([...tops].sort((a, b) => a - b));
});

test('Resource planning’s settings stand side by side where there is room', async ({ page }, info) => {
  await signIn(page, PEOPLE.alice, t);
  const alice = await asPerson(page);
  const organization = await germanOrganization(alice, `Plan columns ${tagOf('en', info)}`, 'en', 'Europe/Berlin');
  await alice.app('POST', '/products/products.planning', { answers: {} }, organization);
  await alice.library(
    'POST',
    '/plugins/products/planning/clients',
    { name: 'Northwind', color: '#0ea5e9' },
    organization,
  );
  const parts = async (width: number, height: number) => {
    await page.setViewportSize({ width, height });
    await page.goto(`/o/${organization}/planning/settings`);
    return {
      list: await placeOf(page.getByRole('list').filter({ hasText: 'Northwind' })),
      add: await placeOf(page.getByRole('button', { name: t('app.planning.settings.addClient'), exact: true })),
      clients: await placeOf(page.getByRole('region', { name: t('app.planning.settings.clients'), exact: true })),
      hours: await placeOf(page.getByRole('region', { name: t('app.planning.settings.allocation'), exact: true })),
      main: await placeOf(page.getByRole('main')),
    };
  };

  const laptop = await parts(1440, 900);
  expect(laptop.add.left).toBe(laptop.list.left);
  expect(laptop.add.top).toBeGreaterThan(laptop.list.top);
  expect(laptop.hours.top).toBe(laptop.clients.top);
  expect(laptop.hours.left).toBeGreaterThan(laptop.clients.right);
  expect(laptop.main.right - laptop.hours.right).toBeLessThan(50);

  // Also on a wide screen, where neither is stretched.
  const wide = await parts(2502, 1300);
  expect(wide.add.left).toBe(wide.list.left);
  expect(wide.hours.top).toBe(wide.clients.top);
  expect(wide.hours.left).toBeGreaterThan(wide.clients.right);
  expect(wide.clients.right - wide.clients.left).toBeLessThan(700);

  const phone = await parts(390, 800);
  expect([phone.add.left, phone.hours.left]).toEqual([phone.list.left, phone.list.left]);
  expect(phone.add.top).toBeGreaterThan(phone.list.top);
  expect(phone.hours.top).toBeGreaterThan(phone.add.top);

  // For who may not plan, the list fills its column, and the notice over it is no wider.
  await page.route(/\/plugins\/products\/planning$/, async (route) => {
    const response = await route.fetch();
    const plan = (await response.json()) as { can: object };
    await route.fulfill({ response, json: { ...plan, can: { ...plan.can, plan: false } } });
  });
  await page.setViewportSize({ width: 2502, height: 1300 });
  await page.goto(`/o/${organization}/planning/settings`);
  const notice = await placeOf(page.getByRole('main').getByText(t('app.planning.settings.plannersOnly')));
  const list = await placeOf(page.getByRole('list').filter({ hasText: 'Northwind' }));
  const clients = await placeOf(page.getByRole('region', { name: t('app.planning.settings.clients'), exact: true }));
  expect([list.left, list.right]).toEqual([clients.left, clients.right]);
  expect(notice.right).toBeLessThanOrEqual(clients.right);
});

test('a category’s fields are defined in a line each, and on a phone in a few', async ({ page }, info) => {
  await signIn(page, PEOPLE.alice, t);
  const { organization, category } = await shop(await asPerson(page), `Fields ${tagOf('en', info)}`);
  const field = page.getByRole('group', { name: t('app.fieldDefs.row', { n: 2 }), exact: true });
  /**
   * Of each field's definition: the middle, down the page, of what most people fill in, the height of it all, the width
   * of its type, and what reaches out of its frame.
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
        const type = row.querySelector('[data-field$=".type"]')?.getBoundingClientRect().width ?? 0;
        return { middles, height: frame.height, type, outside };
      }),
    );

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/o/${organization}/equipment/catalogue?category=${category}`);
  await expect(field).toBeVisible();
  const lines = await measured();
  expect(lines.length).toBeGreaterThanOrEqual(3);
  for (const { middles, height, type, outside } of lines) {
    expect(Math.max(...middles) - Math.min(...middles)).toBeLessThanOrEqual(1);
    // One that every category has says so, and the hint beside "Private" takes two lines in the dialog.
    expect(height).toBeLessThan(250);
    // The longest name of a type, the German "Personen und Gruppen", needs about 200.
    expect(type).toBeGreaterThanOrEqual(220);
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
    // The label and the type have a line each, and the two boxes share one.
    const [label = Number.NaN, type = Number.NaN, required = Number.NaN, others] = middles;
    expect(type).toBeGreaterThan(label);
    expect(required).toBeGreaterThan(type);
    expect(others).toBe(required);
    expect(height).toBeLessThan(430);
    expect(outside).toBe(0);
  }
});

test('the public holidays’ editor has its country beside its region, and the kinds of holidays in a line', async ({
  page,
}, info) => {
  await signIn(page, PEOPLE.alice, t);
  const { organization } = await shop(await asPerson(page), `Holidays ${tagOf('en', info)}`);
  const holidays = page.getByRole('group', { name: t('app.calendars.holidayRow', { n: 1 }), exact: true });
  const parts = async (width: number, height: number) => {
    await page.setViewportSize({ width, height });
    await page.goto(`/o/${organization}/equipment/settings`);
    const kinds = holidays.getByRole('group', { name: t('app.calendars.categories'), exact: true }).locator('label');
    await expect(kinds).toHaveCount(3);
    return {
      country: await placeOf(holidays.getByLabel(t('app.calendars.country'), { exact: true })),
      region: await placeOf(holidays.getByLabel(t('app.calendars.region'), { exact: true })),
      kinds: await kinds.evaluateAll((lines) => lines.map((line) => Math.round(line.getBoundingClientRect().top))),
      height: (await holidays.boundingBox())?.height ?? Number.NaN,
      sideways: await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
    };
  };

  const laptop = await parts(1440, 900);
  expect(laptop.region.top).toBe(laptop.country.top);
  expect(laptop.region.left).toBeGreaterThan(laptop.country.right);
  expect(new Set(laptop.kinds).size).toBe(1);
  expect(laptop.height).toBeLessThan(300);

  for (const width of [390, 320]) {
    const phone = await parts(width, 800);
    expect(phone.region.left).toBe(phone.country.left);
    expect(phone.region.top).toBeGreaterThan(phone.country.top);
    expect(phone.sideways).toBe(0);
  }

  // A place's own country and region, in Locations.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/o/${organization}/locations`);
  await page
    .getByRole('button', { name: t('app.locations.add'), exact: true })
    .first()
    .click();
  // The lists themselves: one that is just closing has its field's name too.
  const list = (code: string) => page.getByRole('combobox', { name: t(code), exact: true });
  await choose(list('app.start.country'), { value: 'DE' });
  // The country has the whole line until its regions are read, so its place counts once the region is there.
  const region = await placeOf(list('app.start.region'));
  const country = await placeOf(list('app.start.country'));
  expect(region.top).toBe(country.top);
  expect(region.left).toBeGreaterThan(country.right);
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

test('the administration’s long forms stand in two columns of their dialog where there is room, in one order', async ({
  page,
}, info) => {
  test.slow();
  await measured(page);
  await signIn(page, PEOPLE.alice, t);
  const alice = await asPerson(page);
  const tag = tagOf('en', info);
  const organization = await germanOrganization(alice, `Long forms ${tag}`, 'en', 'Europe/Berlin');
  const { id: workspace } = await alice.library<{ id: string }>(
    'POST',
    '/workspaces',
    { name: `Laboratory ${tag}`, time_zone: 'Europe/Berlin' },
    organization,
  );
  const admin = `/o/${organization}/admin/advanced`;
  const field = (code: string) => page.locator('.field').filter({ has: page.getByLabel(t(code), { exact: true }) });
  const group = (code: string) => page.getByRole('group', { name: t(code), exact: true });
  /** Each form, with what begins each of its columns: the first pair beside each other, the next under that. */
  const forms = [
    { path: `${admin}/calendars/new`, rows: [[field('app.calendars.name'), group('app.calendars.holidays')]] },
    {
      path: `${admin}/resource-types/new`,
      rows: [[field('app.resourceTypes.name'), group('app.resourceTypes.fields')]],
    },
    {
      path: `${admin}/workspaces/${workspace}/booking-types/new`,
      rows: [
        [field('app.bookingTypes.name'), field('app.bookingTypes.amount')],
        [group('app.bookingTypes.fields'), group('app.bookingTypes.rules')],
      ],
    },
    {
      path: `${admin}/workspaces/${workspace}/quotas/new`,
      rows: [[field('app.quotas.name'), group('app.quotas.carryOver')]],
    },
  ];
  for (const { path, rows } of forms) {
    for (const [width, height] of [
      [1440, 900],
      [2502, 1300],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.goto(path);
      await placeOf(rows[0]?.[0] as Locator);
      const dialog = await placeOf(page.getByRole('dialog'));
      let under = 0;
      for (const [first, second] of rows) {
        const [left, right] = [await placeOf(first as Locator), await placeOf(second as Locator)];
        expect(right.top).toBe(left.top);
        expect(right.left).toBeGreaterThan(left.right);
        // The two fill it but for its padding.
        expect(left.left - dialog.left).toBeLessThan(40);
        expect(dialog.right - right.right).toBeLessThan(40);
        expect(left.top).toBeGreaterThan(under);
        under = left.top;
      }
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(path);
    await placeOf(rows[0]?.[0] as Locator);
    expect(await tabbed(page, 'Tab')).toEqual([]);

    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto(path);
    const phone = [];
    for (const part of rows.flat()) phone.push(await placeOf(part));
    expect(new Set(phone.map(({ left }) => left)).size).toBe(1);
    expect(phone.map(({ top }) => top)).toEqual(phone.map(({ top }) => top).sort((a, b) => a - b));
  }

  // The week keeps a day a line, and a field refused in the second column takes the focus and is in sight.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${admin}/calendars/new`);
  await page.getByLabel(t('app.calendars.name'), { exact: true }).fill('Laboratory');
  expect((await weekLines(page)).map(({ lines }) => lines)).toEqual([1, 1, 1, 1, 1, 1, 1]);
  await page.getByRole('button', { name: t('app.calendars.addHolidays'), exact: true }).click();
  await page.getByRole('button', { name: t('app.calendars.create'), exact: true }).click();
  const country = page.getByLabel(t('app.calendars.country'), { exact: true });
  await expect(country).toBeFocused();
  await expect(country).toBeInViewport({ ratio: 1 });
});
