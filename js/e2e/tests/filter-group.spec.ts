/**
 * The filter and the grouping in `<os-timeline>`'s toolbar (M5 spec §8, §9; done-when 8 and 9). Projects' tree holds
 * people by department, with an open role that has none. The tests that make bookings make them after the sample's
 * weeks: Vacation in the week of 2027-04-05, Lab equipment in the week of 2027-04-12.
 */
import { expect, type Locator, type Page, test } from '@playwright/test';
import {
  bar,
  booking,
  box,
  center,
  closeWindows,
  create,
  DAY,
  drag,
  items,
  newWindow,
  nextWrite,
  open,
  PROJECTS_ROWS,
  row,
  rowId,
  showWorkspace,
  THIS_WEEK,
  treeRows,
  VACATION_ROWS,
} from './helpers';

/** How soon a change shows in another window. */
const SOON = 2_000;

test.afterEach(closeWindows);

function control(page: Page, name: string, value?: string): Locator {
  const selector = value === undefined ? `[name="${name}"]` : `[name="${name}"][value="${value}"]`;
  return page.locator(`os-timeline ${selector}`);
}

function filterButton(page: Page): Locator {
  return control(page, 'filter');
}

/** Keeps the details of the page's `type` events, from now on. */
async function listen(page: Page, type: string): Promise<void> {
  await page.evaluate((name) => {
    const heard: unknown[] = [];
    (window as unknown as Record<string, unknown[]>)[name] = heard;
    document.addEventListener(name, (event) => heard.push((event as CustomEvent).detail));
  }, type);
}

async function heard<T>(page: Page, type: string): Promise<T[]> {
  return page.evaluate((name) => (window as unknown as Record<string, unknown[]>)[name] ?? [], type) as Promise<T[]>;
}

/** The bars of other workspaces' bookings: blocks, which follow their rows whatever the types. */
function otherBars(page: Page): Locator {
  return page.locator('os-timeline .b-sch-event-wrap').filter({ has: page.locator('.os-other') });
}

test('done-when 8: the filter keeps a department, hides a type, or shows only Alice’s own, and Clear undoes it', async ({
  page,
}) => {
  await open(page, THIS_WEEK);
  await showWorkspace(page, 'Projects', PROJECTS_ROWS);
  await listen(page, 'os-filter-change');
  const zephyr = await bar(page, await booking(page, 'Projects', 'Project Zephyr'), 'Alice');
  const bobs = await bar(page, await booking(page, 'Projects', 'Project Apollo', await rowId(page, 'Bob')), 'Bob');
  await expect(zephyr).toBeVisible();
  await expect(filterButton(page)).toHaveText('Filter');

  await filterButton(page).click();
  await expect(page.locator('os-timeline .os-filter-panel')).toBeVisible();
  // A department: Engineering's people, under their group row; Design's group goes with its rows.
  await control(page, 'filter-field-department', 'engineering').check();
  await expect(treeRows(page)).toHaveText(['Engineering', 'Alice', 'Bob']);
  await expect(filterButton(page)).toHaveText('Filter (1)');
  expect((await heard<{ filter: unknown }>(page, 'os-filter-change')).at(-1)?.filter).toEqual({
    fields: { department: ['engineering'] },
  });
  // "None": the resources without one, the open role.
  await control(page, 'filter-field-department', 'engineering').uncheck();
  await control(page, 'filter-field-department', '').check();
  await expect(treeRows(page)).toHaveText(['Design', 'Designer (open)']);
  await control(page, 'filter-field-department', '').uncheck();
  await expect(treeRows(page)).toHaveText(PROJECTS_ROWS);

  // A type: no Allocation bar is left; the rows stay, and so do other workspaces' bookings on them.
  const others = await otherBars(page).count();
  expect(others).toBeGreaterThan(0); // Bob's sick day, which Alice may see
  await control(page, 'filter-type').uncheck();
  await expect(zephyr).toHaveCount(0);
  await expect(bobs).toHaveCount(0);
  await expect(treeRows(page)).toHaveText(PROJECTS_ROWS);
  await expect(otherBars(page)).toHaveCount(others);
  expect((await heard<{ filter: unknown }>(page, 'os-filter-change')).at(-1)?.filter).toEqual({ bookingTypes: [] });
  await control(page, 'filter-type').check();
  await expect(zephyr).toBeVisible();

  // "Only mine": Alice's row and her bookings; Bob's Apollo goes with his row.
  await control(page, 'filter-mine').check();
  await expect(treeRows(page)).toHaveText(['Engineering', 'Alice']);
  await expect(zephyr).toBeVisible();
  await expect(bobs).toHaveCount(0);
  await control(page, 'filter-field-department', 'engineering').check();
  await expect(filterButton(page)).toHaveText('Filter (2)');

  // Clear: everything is back, and the page heard it.
  await control(page, 'filter-clear').click();
  await expect(treeRows(page)).toHaveText(PROJECTS_ROWS);
  await expect(filterButton(page)).toHaveText('Filter');
  await expect(bobs).toBeVisible();
  expect((await heard<{ filter: unknown }>(page, 'os-filter-change')).at(-1)?.filter).toEqual({});
  await page.keyboard.press('Escape');
  await expect(page.locator('os-timeline .os-filter-panel')).toHaveCount(0);
  await expect(filterButton(page)).toBeFocused();
});

test('another workspace keeps the parts of the filter it knows, and the page hears what it dropped', async ({
  page,
}) => {
  await open(page, THIS_WEEK);
  await showWorkspace(page, 'Projects', PROJECTS_ROWS);
  await listen(page, 'os-filter-change');
  // Projects' department and its only type, and a text: nothing of Projects matches "micro".
  await page.locator('os-timeline').evaluate((element) => {
    (element as HTMLElement & { filter: unknown }).filter = {
      text: 'micro',
      fields: { department: ['engineering'] },
      bookingTypes: [],
    };
  });
  await expect(treeRows(page)).toHaveCount(0);
  await expect(filterButton(page)).toHaveText('Filter (3)');
  // Lab equipment has neither: the text stays, and the rest goes.
  // Laptops holds the microscope kit, a booking whose description matches.
  await showWorkspace(page, 'Lab equipment', ['Erlangen', 'Lab A', 'Microscope 1', 'Microscope 2', 'Laptops']);
  await expect(filterButton(page)).toHaveText('Filter (1)');
  await expect
    .poll(async () => (await heard<{ filter: unknown }>(page, 'os-filter-change')).at(-1)?.filter)
    .toEqual({ text: 'micro' });
  const scan = await booking(page, 'Lab equipment', 'Microscopy training', await rowId(page, 'Microscope 1'));
  await expect(await bar(page, scan, 'Microscope 1')).toBeVisible();
});

test('with "Only mine", a booking for Bob made elsewhere shows in his window, and one for Alice doesn’t', async ({
  page,
  browser,
}) => {
  const week = 'locale=en&view=week&date=2027-04-05';
  const bob = await newWindow(browser, 'Bob', week);
  await showWorkspace(bob, 'Vacation', VACATION_ROWS);
  await bob.locator('os-timeline').evaluate((element) => {
    (element as HTMLElement & { filter: unknown }).filter = { mine: true };
  });
  await expect(treeRows(bob)).toHaveCount(0); // nothing of his that week yet
  await expect(filterButton(bob)).toHaveText('Filter (1)');

  await open(page, week);
  const his = await create(page, {
    workspace: 'Vacation',
    type: 'Vacation',
    resource: 'Bob',
    start: '2027-04-05T22:00:00Z', // Tuesday in Berlin
    end: '2027-04-06T22:00:00Z',
    description: 'Dentist',
    status: 'confirmed',
  });
  const hers = await create(page, {
    workspace: 'Vacation',
    type: 'Vacation',
    resource: 'Alice',
    start: '2027-04-06T22:00:00Z',
    end: '2027-04-07T22:00:00Z',
    description: 'Garden',
    status: 'confirmed',
  });
  await expect(treeRows(bob)).toHaveText(['Engineering', 'Bob'], { timeout: SOON });
  await expect(await bar(bob, his, 'Bob')).toBeVisible();
  await expect(bob.locator(`os-timeline .b-sch-event-wrap[data-event-id="${hers.id}"]`)).toHaveCount(0);
});

test('live, the search follows a booking moved onto a hidden row, and a resource renamed into it', async ({ page }) => {
  await open(page, 'locale=en&view=week&date=2027-04-19');
  const lab = ['Erlangen', 'Lab A', 'Microscope 1', 'Microscope 2', 'Laptops'];
  await expect(treeRows(page)).toHaveText(lab);
  const scan = await create(page, {
    workspace: 'Lab equipment',
    type: 'Booking',
    resource: 'Microscope 2',
    start: '2027-04-19T08:00:00Z', // Monday, 10:00 to 12:00 in Berlin
    end: '2027-04-19T10:00:00Z',
    description: 'Spectral scan',
  });
  await expect(await bar(page, scan, 'Microscope 2')).toBeVisible({ timeout: SOON });
  await page.locator('os-timeline').evaluate((element) => {
    (element as HTMLElement & { filter: unknown }).filter = { text: 'spectral' };
  });
  await expect(treeRows(page)).toHaveText(['Erlangen', 'Lab A', 'Microscope 2']);

  // Moved elsewhere onto Microscope 1, a row the search hides: that row comes in, and Microscope 2 goes.
  const resources = await items<{ id: string; name: string }>(page, 'resources?limit=100');
  const idOf = (name: string) => resources.find((item) => item.name === name)?.id ?? '';
  const moved = await page.request.patch(`/scheduler/v1/bookings/${scan.id}`, {
    data: { resources: [{ resource_id: idOf('Microscope 1') }] },
  });
  expect(moved.status(), await moved.text()).toBe(200);
  await expect(treeRows(page)).toHaveText(['Erlangen', 'Lab A', 'Microscope 1'], { timeout: SOON });

  // A resource renamed into the search shows; renamed back, it goes again.
  const rename = (name: string) => page.request.patch(`/scheduler/v1/resources/${idOf('Laptops')}`, { data: { name } });
  try {
    expect((await rename('Spectral laptops')).status()).toBe(200);
    await expect(treeRows(page)).toHaveText(['Erlangen', 'Lab A', 'Microscope 1', 'Spectral laptops'], {
      timeout: SOON,
    });
  } finally {
    expect((await rename('Laptops')).status()).toBe(200);
  }
  await expect(treeRows(page)).toHaveText(['Erlangen', 'Lab A', 'Microscope 1'], { timeout: SOON });
});

test('the resources attribute limits the rows, under the reader’s own filter, which it leaves alone', async ({
  page,
}) => {
  await open(page, THIS_WEEK);
  await showWorkspace(page, 'Projects', PROJECTS_ROWS);
  await listen(page, 'os-filter-change');
  const [alice, bob] = [await rowId(page, 'Alice'), await rowId(page, 'Bob')];
  const limit = (ids: string[] | null) =>
    page.locator('os-timeline').evaluate((element, value) => {
      if (value === null) element.removeAttribute('resources');
      else element.setAttribute('resources', value.join(','));
    }, ids);

  // One person, under their group; the other groups go with their rows.
  await limit([alice]);
  await expect(treeRows(page)).toHaveText(['Engineering', 'Alice']);
  // It isn't the reader's filter: nothing counts on the button, and the page hears nothing.
  await expect(filterButton(page)).toHaveText('Filter');
  expect(await heard(page, 'os-filter-change')).toEqual([]);

  // The reader's search looks among the rows left, and clearing it brings back those only. The panel offers what
  // those rows have: no department of someone who isn't there.
  await filterButton(page).click();
  const departments = () =>
    control(page, 'filter-field-department').evaluateAll((boxes) =>
      boxes.map((box) => (box as HTMLInputElement).value),
    );
  expect(await departments()).toEqual(['engineering', '']);
  await control(page, 'filter-text').fill('Bob');
  await expect(treeRows(page)).toHaveCount(0);
  await limit([alice, bob]);
  await expect(treeRows(page)).toHaveText(['Engineering', 'Bob']);
  await control(page, 'filter-clear').click();
  await expect(treeRows(page)).toHaveText(['Engineering', 'Alice', 'Bob']);
  expect((await heard<{ filter: unknown }>(page, 'os-filter-change')).at(-1)?.filter).toEqual({});
  await page.keyboard.press('Escape');

  // Another reading and another grouping keep to it.
  await page
    .locator('os-timeline')
    .evaluate((element) => (element as HTMLElement & { reload(): Promise<void> }).reload());
  await expect(treeRows(page)).toHaveText(['Engineering', 'Alice', 'Bob']);
  await control(page, 'group-by').selectOption('none');
  await expect(treeRows(page)).toHaveText(['Alice', 'Bob']);
  await control(page, 'group-by').selectOption('tree');

  // Without the attribute, everything.
  await limit(null);
  await expect(treeRows(page)).toHaveText(PROJECTS_ROWS);
  await filterButton(page).click();
  expect(await departments()).toEqual(expect.arrayContaining(['engineering', 'design', '']));
});

test('a row the page wants only while something is booked in it comes and goes with its bookings', async ({ page }) => {
  await open(page, 'locale=en&view=week&date=2027-07-05');
  const lab = ['Erlangen', 'Lab A', 'Microscope 1', 'Microscope 2', 'Laptops'];
  await expect(treeRows(page)).toHaveText(lab);
  const [first, second] = [await rowId(page, 'Microscope 1'), await rowId(page, 'Microscope 2')];
  const ifBooked = (ids: string[]) =>
    page
      .locator('os-timeline')
      .evaluate((element, value) => element.setAttribute('resources-if-booked', value), ids.join(','));
  await ifBooked([second]);
  await expect(treeRows(page)).toHaveText(['Erlangen', 'Lab A', 'Microscope 1', 'Laptops']);
  // It is no filter of the reader's; and a group goes with the last of its rows.
  await expect(filterButton(page)).toHaveText('Filter');
  await ifBooked([first, second]);
  await expect(treeRows(page)).toHaveText(['Erlangen', 'Laptops']);
  await ifBooked([second]);

  // Booked in the week after, it has its row there, and not in this week, though its days are read with this one's.
  const changed = page.evaluate(
    () => new Promise<void>((resolve) => document.addEventListener('os-live-change', () => resolve(), { once: true })),
  );
  const scan = await create(page, {
    workspace: 'Lab equipment',
    type: 'Booking',
    resource: 'Microscope 2',
    start: '2027-07-16T08:00:00Z', // Friday of the week after: this week's screen goes on to its Wednesday
    end: '2027-07-16T10:00:00Z',
    description: 'Before it goes',
  });
  await changed;
  const show = (date: string) =>
    page.locator('os-timeline').evaluate((element, day) => element.setAttribute('date', day), date);
  const without = ['Erlangen', 'Lab A', 'Microscope 1', 'Laptops'];
  await page.waitForTimeout(400); // a row that came would be there
  await expect(treeRows(page)).toHaveText(without);
  // The same on every way to a week: from beside it, from far away, by scrolling there, and opened anew.
  await show('2027-07-12');
  await expect(treeRows(page)).toHaveText(lab);
  await show('2027-07-05');
  await expect(treeRows(page)).toHaveText(without);
  await show('2027-06-21');
  await expect(treeRows(page)).toHaveText(without);
  await show('2027-07-05');
  await expect(treeRows(page)).toHaveText(without);
  const days = await box(page.locator('os-timeline .b-grid-body-container'));
  await page.mouse.move(days.x + days.width / 2, days.y + 30);
  await expect(async () => {
    await page.mouse.wheel(300, 0);
    await expect(treeRows(page)).toHaveText(lab, { timeout: 700 });
  }).toPass();
  await page.goto('/?locale=en&view=week&date=2027-07-05'); // still signed in
  await expect(treeRows(page)).toHaveText(lab); // the page wants them all again
  await ifBooked([second]);
  await expect(treeRows(page)).toHaveText(without);
  await show('2027-07-12');
  await expect(await bar(page, scan, 'Microscope 2')).toBeVisible();

  const cancelled = await page.request.post(`/scheduler/v1/bookings/${scan.id}/cancel`, { data: {} });
  expect(cancelled.status(), await cancelled.text()).toBe(200);
  await expect(treeRows(page)).toHaveText(['Erlangen', 'Lab A', 'Microscope 1', 'Laptops'], { timeout: SOON });
  await page.locator('os-timeline').evaluate((element) => element.removeAttribute('resources-if-booked'));
  await expect(treeRows(page)).toHaveText(lab);
});

/** How far the timeline's rows are scrolled down, in pixels. */
const scrolledDown = (page: Page): Promise<number> =>
  page.evaluate(() => {
    const { bryntum } = globalThis as unknown as { bryntum: { query(test: (widget: unknown) => boolean): unknown } };
    const scheduler = bryntum.query((widget) => (widget as { isScheduler?: boolean }).isScheduler === true);
    return Math.round((scheduler as { scrollable: { y: number } }).scrollable.y);
  });

for (const { whose, limit, monday, tuesday } of [
  { whose: 'the page’s', limit: 'resources-if-booked', monday: '2027-08-02', tuesday: '2027-08-03' },
  { whose: 'the reader’s own', limit: 'filter', monday: '2027-08-09', tuesday: '2027-08-10' },
  { whose: 'a bars’', limit: 'bars', monday: '2027-08-16', tuesday: '2027-08-17' },
  { whose: 'no', limit: undefined, monday: '2027-08-23', tuesday: '2027-08-24' },
] as const) {
  test(`with ${whose} filter the rows stay where they were scrolled to as bars come, move and go`, async ({ page }) => {
    await open(page, `locale=en&view=week&date=${monday}`);
    const four = ['Erlangen', 'Lab A', 'Microscope 1', 'Microscope 2'];
    await expect(treeRows(page)).toHaveText([...four, 'Laptops']);
    const laptops = await rowId(page, 'Laptops');
    const timeline = page.locator('os-timeline');
    const filter = (wanted: object) =>
      timeline.evaluate((element, value) => void Object.assign(element, { filter: value }), wanted);
    if (limit === 'filter') await filter({ text: 'scope' });
    else if (limit === 'bars') await filter({ hideTentative: true });
    else if (limit) await timeline.evaluate((element, id) => element.setAttribute('resources-if-booked', id), laptops);
    await expect(treeRows(page)).toHaveText(limit && limit !== 'bars' ? four : [...four, 'Laptops']);
    // Two rows and a bit of them.
    const body = page.locator('os-timeline .b-grid-body-container');
    const height = Math.round((await box(timeline)).height - (await box(body)).height + 130);
    await timeline.evaluate((element, px) => {
      (element as HTMLElement).style.cssText = `flex: none; min-height: 0; height: ${px}px`;
    }, height);
    await expect.poll(async () => (await box(body)).height).toBeLessThan(140);
    const down = () => scrolledDown(page);
    await page.mouse.move(700, (await box(body)).y + 60);
    const settled = async () => {
      await page.waitForTimeout(400);
      return down();
    };
    // So far that the last microscope's row is whole.
    await expect(async () => {
      await page.mouse.wheel(0, 60);
      expect(await settled()).toBeGreaterThan(100);
    }).toPass();
    const at = await settled();

    // Somebody books, the reader moves it, and it is cancelled elsewhere.
    const made = await create(page, {
      workspace: 'Lab equipment',
      type: 'Booking',
      resource: 'Microscope 2',
      start: `${tuesday}T08:00:00Z`,
      end: `${tuesday}T13:00:00Z`,
      description: 'Scrolled',
    });
    const itsBar = await bar(page, made, 'Microscope 2');
    await expect(itsBar).toBeVisible({ timeout: SOON });
    expect(await settled()).toBe(at);
    const from = await center(itsBar);
    const saved = nextWrite(page, 'PATCH');
    await drag(page, from, { x: from.x + DAY, y: from.y });
    expect((await saved).status()).toBe(200);
    expect(await settled()).toBe(at);
    const cancelled = await page.request.post(`/scheduler/v1/bookings/${made.id}/cancel`, { data: {} });
    expect(cancelled.status(), await cancelled.text()).toBe(200);
    await expect(itsBar).toHaveCount(0, { timeout: SOON });
    expect(await settled()).toBe(at);

    if (limit === 'resources-if-booked') {
      // Another row comes with its first booking, and goes with it.
      const first = await create(page, {
        workspace: 'Lab equipment',
        type: 'Booking',
        resource: 'Laptops',
        start: `${tuesday}T08:00:00Z`,
        end: `${tuesday}T13:00:00Z`,
        description: 'A row of its own',
      });
      await expect(treeRows(page)).toHaveText([...four, 'Laptops'], { timeout: SOON });
      expect(await settled()).toBe(at);
      expect((await page.request.post(`/scheduler/v1/bookings/${first.id}/cancel`, { data: {} })).status()).toBe(200);
      await expect(treeRows(page)).toHaveText(four, { timeout: SOON });
      expect(await settled()).toBe(at);
    }

    // Nor does a page that gives the same filter again, or a read: of it all, or of other days.
    if (limit === 'filter') await filter({ text: 'scope' });
    await timeline.evaluate((element) => (element as HTMLElement & { reload(): Promise<void> }).reload());
    expect(await settled()).toBe(at);
    const read = page.waitForResponse((response) => response.url().includes('/timeline?'));
    await timeline.evaluate((element) => element.setAttribute('date', '2027-11-01'));
    await read;
    expect(await settled()).toBe(at);

    // A search is the reader's, or the page's for them: it starts with the first row.
    await filter({ text: 'micro' });
    await expect.poll(down).toBe(0);
    await expect(treeRows(page)).toHaveText(four);
  });
}

test('a row that comes or goes above the place where one reads leaves what is on screen where it is', async ({
  page,
}) => {
  const [monday, tuesday] = ['2027-08-30', '2027-08-31'];
  await open(page, `locale=en&view=week&date=${monday}`);
  const above = await rowId(page, 'Microscope 1');
  const timeline = page.locator('os-timeline');
  await timeline.evaluate((element, id) => element.setAttribute('resources-if-booked', id), above);
  const without = ['Erlangen', 'Lab A', 'Microscope 2', 'Laptops'];
  await expect(treeRows(page)).toHaveText(without);
  const body = page.locator('os-timeline .b-grid-body-container');
  const height = Math.round((await box(timeline)).height - (await box(body)).height + 130);
  await timeline.evaluate((element, px) => {
    (element as HTMLElement).style.cssText = `flex: none; min-height: 0; height: ${px}px`;
  }, height);
  await expect.poll(async () => (await box(body)).height).toBeLessThan(140);
  await page.mouse.move(700, (await box(body)).y + 60);
  await expect(async () => {
    await page.mouse.wheel(0, 60);
    await page.waitForTimeout(400);
    expect(await scrolledDown(page)).toBeGreaterThan(100);
  }).toPass();
  const read = treeRows(page).filter({ hasText: 'Laptops' });
  const [at, down] = [Math.round((await box(read)).y), await scrolledDown(page)];

  const booked = await create(page, {
    workspace: 'Lab equipment',
    type: 'Booking',
    resource: 'Microscope 1',
    start: `${tuesday}T08:00:00Z`,
    end: `${tuesday}T13:00:00Z`,
    description: 'A row above',
  });
  // The rows scroll on by the height of the one that came.
  await expect.poll(() => scrolledDown(page), { timeout: SOON }).toBeGreaterThan(down + 20);
  await page.waitForTimeout(400);
  expect(Math.round((await box(read)).y)).toBe(at);

  expect((await page.request.post(`/scheduler/v1/bookings/${booked.id}/cancel`, { data: {} })).status()).toBe(200);
  await expect.poll(() => scrolledDown(page), { timeout: SOON }).toBe(down);
  await expect(treeRows(page)).toHaveText(without);
  expect(Math.round((await box(read)).y)).toBe(at);
});

test('the first whole row on screen, when it goes, leaves the next one where it is', async ({ page }) => {
  await open(page, 'locale=en&view=week&date=2027-08-30');
  await showWorkspace(page, 'Projects', PROJECTS_ROWS);
  const bob = await rowId(page, 'Bob');
  const timeline = page.locator('os-timeline');
  const body = page.locator('os-timeline .b-grid-body-container');
  const height = Math.round((await box(timeline)).height - (await box(body)).height + 100);
  await timeline.evaluate((element, px) => {
    (element as HTMLElement).style.cssText = `flex: none; min-height: 0; height: ${px}px`;
  }, height);
  await expect.poll(async () => (await box(body)).height).toBeLessThan(110);
  const [bobs, design] = [treeRows(page).filter({ hasText: 'Bob' }), treeRows(page).filter({ hasText: /^Design$/ })];
  await page.evaluate(() => {
    const { bryntum } = globalThis as unknown as { bryntum: { query(test: (widget: unknown) => boolean): unknown } };
    const scheduler = bryntum.query((widget) => (widget as { isScheduler?: boolean }).isScheduler === true);
    (scheduler as { scrollable: { y: number } }).scrollable.y = 100;
  });
  await expect.poll(() => scrolledDown(page)).toBe(100);
  // Bob's is the first whole row on screen, and the group after it shows too.
  const top = (await box(body)).y;
  expect((await box(bobs)).y).toBeGreaterThanOrEqual(top - 1);
  const at = Math.round((await box(design)).y);
  expect(at).toBeLessThan(top + 100);
  // He isn't booked in this week.
  await timeline.evaluate((element, ids) => element.setAttribute('resources-if-booked', ids), bob);
  await expect(bobs).toHaveCount(0, { timeout: SOON });
  await page.waitForTimeout(400);
  expect(Math.round((await box(design)).y)).toBe(at);
});

test('done-when 9: grouping by department, with "No Department", collapsing on either grouping', async ({ page }) => {
  await open(page, THIS_WEEK);
  await showWorkspace(page, 'Projects', PROJECTS_ROWS);
  await listen(page, 'os-view-change');
  const groupBy = control(page, 'group-by');
  await expect(groupBy.locator('option')).toHaveText(['Workspace tree', 'Department', 'None']);

  await groupBy.selectOption('department');
  const byDepartment = ['Engineering', 'Alice', 'Bob', 'Design', 'Chris', 'No Department', 'Designer (open)'];
  await expect(treeRows(page)).toHaveText(byDepartment);
  await expect
    .poll(async () => (await heard<{ groupBy: string }>(page, 'os-view-change')).at(-1)?.groupBy)
    .toBe('department');
  // Bars stay on their people's rows.
  const zephyr = await bar(page, await booking(page, 'Projects', 'Project Zephyr'), 'Alice');
  await expect(zephyr).toBeVisible();

  await control(page, 'collapse-all').click();
  await expect(treeRows(page)).toHaveText(['Engineering', 'Design', 'No Department']);
  // Each grouping keeps its own: the tree is as it was.
  await groupBy.selectOption('tree');
  await expect(treeRows(page)).toHaveText(PROJECTS_ROWS);
  await control(page, 'collapse-all').click();
  await expect(treeRows(page)).toHaveText(['Engineering', 'Design']);
  await control(page, 'expand-all').click();
  await expect(treeRows(page)).toHaveText(PROJECTS_ROWS);
  await groupBy.selectOption('department');
  await expect(treeRows(page)).toHaveText(['Engineering', 'Design', 'No Department']);
  await control(page, 'expand-all').click();
  await expect(treeRows(page)).toHaveText(byDepartment);

  // "None": the people, by name, and no expanding.
  await groupBy.selectOption('none');
  await expect(treeRows(page)).toHaveText(['Alice', 'Bob', 'Chris', 'Designer (open)']);
  await expect(control(page, 'expand-all')).toBeHidden();
  await groupBy.selectOption('department');

  // A drop onto a group row is refused, as in the tree: nothing is sent, and the bar goes back.
  const before = await center(zephyr);
  let sent = 0;
  page.on('request', (request) => {
    if (request.method() === 'PATCH' && request.url().includes('/bookings/')) sent++;
  });
  await drag(page, before, { x: before.x, y: (await center(await row(page, 'Design'))).y });
  await expect.poll(async () => Math.round((await center(zephyr)).y - before.y)).toBe(0);
  expect(sent).toBe(0);
});

test('a search opens the collapsed groups that hold what it finds', async ({ page }) => {
  await open(page, THIS_WEEK);
  await showWorkspace(page, 'Projects', PROJECTS_ROWS);
  await control(page, 'collapse-all').click();
  await expect(treeRows(page)).toHaveText(['Engineering', 'Design']);
  await filterButton(page).click();
  await control(page, 'filter-text').fill('Alice');
  await expect(treeRows(page)).toHaveText(['Engineering', 'Alice']);
});

test('a search opens the groups of another grouping too, collapsed there before', async ({ page }) => {
  await open(page, THIS_WEEK);
  await showWorkspace(page, 'Projects', PROJECTS_ROWS);
  const groupBy = control(page, 'group-by');
  await groupBy.selectOption('department');
  await control(page, 'collapse-all').click();
  await expect(treeRows(page)).toHaveText(['Engineering', 'Design', 'No Department']);
  await groupBy.selectOption('tree');
  await expect(treeRows(page)).toHaveText(PROJECTS_ROWS);
  await page.locator('os-timeline').evaluate((element) => {
    (element as HTMLElement & { filter: unknown }).filter = { text: 'Alice' };
  });
  await expect(treeRows(page)).toHaveText(['Engineering', 'Alice']);
  await groupBy.selectOption('department');
  await expect(treeRows(page)).toHaveText(['Engineering', 'Alice']);
});

test('a grouping by a key no field has, set before or after, shows the tree, with one warning', async ({ page }) => {
  const warnings: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'warning' && message.text().includes('"salary"')) warnings.push(message.text());
  });
  await open(page, THIS_WEEK);
  await showWorkspace(page, 'Projects', PROJECTS_ROWS);
  for (let time = 0; time < 2; time++) {
    await page.locator('os-timeline').evaluate((element) => {
      (element as HTMLElement & { groupBy: string }).groupBy = 'salary';
    });
    await expect(treeRows(page)).toHaveText(PROJECTS_ROWS);
  }
  await expect(control(page, 'group-by')).toHaveValue('tree');
  expect(warnings).toHaveLength(1);
});

test('a drop on a row the search keeps saves, and the search still applies after it', async ({ page }) => {
  await open(page, 'locale=en&view=week&date=2027-04-12');
  await expect(treeRows(page)).toHaveText(['Erlangen', 'Lab A', 'Microscope 1', 'Microscope 2', 'Laptops']);
  const made = await create(page, {
    workspace: 'Lab equipment',
    type: 'Booking',
    resource: 'Microscope 1',
    start: '2027-04-12T08:00:00Z', // Monday, 10:00 to 12:00 in Berlin
    end: '2027-04-12T10:00:00Z',
    description: 'Filtered drop',
  });
  await page
    .locator('os-timeline')
    .evaluate((element) => (element as HTMLElement & { reload(): Promise<void> }).reload());
  await filterButton(page).click();
  await control(page, 'filter-text').fill('Microscope 1');
  await expect(treeRows(page)).toHaveText(['Erlangen', 'Lab A', 'Microscope 1']);
  await page.keyboard.press('Escape');
  const target = await bar(page, made, 'Microscope 1');
  const before = await box(target);
  const saved = nextWrite(page, 'PATCH');
  const from = await center(target);
  await drag(page, from, { x: from.x + DAY, y: from.y });
  expect((await saved).status()).toBe(200);
  await expect.poll(async () => Math.round((await box(target)).x - before.x)).toBe(DAY);
  await expect(treeRows(page)).toHaveText(['Erlangen', 'Lab A', 'Microscope 1']);
  await expect(filterButton(page)).toHaveText('Filter (1)');
});

test('controls="off" leaves the navigation, grouping and filter to the page; the plugins’ buttons stay', async ({
  page,
}) => {
  await open(page, THIS_WEEK);
  const ours = page.locator('os-timeline .os-toolbar-controls');
  const theirs = page.locator('os-timeline .os-toolbar-actions').getByRole('button');
  await expect(ours).toBeVisible();
  await page.locator('os-timeline').evaluate((element) => element.setAttribute('controls', 'off'));
  await expect(ours).toBeHidden();
  await expect(theirs).toHaveText(['Export CSV', 'Subscribe']);
  await page.locator('os-timeline').evaluate((element) => element.removeAttribute('controls'));
  await expect(ours).toBeVisible();
});

for (const [element, button, path, query] of [
  ['os-timeline', 'filter', '/', THIS_WEEK],
  ['os-calendar', 'filter', '/demo/calendar', 'locale=en&view=week&date=2026-12-16'],
  ['os-calendar', 'resources', '/demo/calendar', 'locale=en&view=week&date=2026-12-16'],
  ['os-list', 'filter', '/demo/list', 'locale=en&from=2026-12-14&to=2026-12-27'],
] as const) {
  test(`what "${button}" of ${element} opens before the workspace is read stays open, and gets its lists`, async ({
    page,
  }) => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.goto(`${path}?${query}`);
    // The plugins' texts and the workspace, as the element asks for them: the demo page asks too, before it shows one.
    let reads = 0;
    await page.route(/\/scheduler\/v1\/(plugins\?|workspaces\/[^/]+\/timeline\?)/, async (route) => {
      if ((await page.locator(element).count()) > 0) {
        reads++;
        await held;
      }
      await route.continue();
    });
    await page.getByRole('button', { name: 'Alice', exact: true }).click();
    await page.locator(`${element} [name="${button}"]`).click();
    const panel = page.locator(`${element} .os-filter-panel`);
    const search = panel.locator('input[type="search"]');
    await search.fill('a');
    expect(reads).toBeGreaterThan(0);
    const rows = panel.locator('input[name="filter-type"], input[name="resource"]');
    await expect(rows).toHaveCount(0);
    release();
    await expect(rows).not.toHaveCount(0);
    await page.waitForTimeout(600); // whatever else comes with the read
    await expect(panel).toBeVisible();
    await expect(search).toHaveValue('a');
    await expect(search).toBeFocused();
  });
}

for (const [element, path, query] of [
  ['os-timeline', '/', THIS_WEEK],
  ['os-calendar', '/demo/calendar', 'locale=en&view=week&date=2026-12-16'],
  ['os-list', '/demo/list', 'locale=en&from=2026-12-14&to=2026-12-27'],
] as const) {
  test(`${element}: text typed into the filter while the first read is drawn stays there, and is searched for`, async ({
    page,
  }) => {
    // Safari can draw an answer that waited between a text going in and the filter hearing of it: as soon as the
    // page's own first listener has run. Here the element's first answer always comes just then.
    await page.addInitScript((element) => {
      let draw = () => {};
      const real = window.fetch.bind(window);
      window.fetch = async (...asked) => {
        const answer = await real(...asked);
        const url = asked[0] instanceof Request ? asked[0].url : String(asked[0]);
        // The demo page reads the workspace too, before it shows the element.
        const its = document.querySelector(element) && new URL(url, location.href).pathname.endsWith('/timeline');
        if (!its) return answer;
        const body = await answer.text();
        Object.assign(answer, { text: async () => body, json: async () => JSON.parse(body) });
        await new Promise<void>((resolve) => {
          draw = resolve;
          document.documentElement.dataset.waiting = 'yes';
        });
        return answer;
      };
      window.addEventListener('input', () => draw(), { capture: true });
    }, element);
    await page.goto(`${path}?${query}`);
    await page.getByRole('button', { name: 'Alice', exact: true }).click();
    await expect(page.locator('html[data-waiting]')).toBeAttached();
    await page.locator(`${element} [name="filter"]`).click();
    const box = page.locator(`${element} [name="filter-text"]`);
    await box.fill('Microscope 1');
    await expect(page.locator(`${element} [name="filter-type"]`).first()).toBeAttached(); // the read is drawn
    await expect(box).toHaveValue('Microscope 1');
    await expect(page.locator(`${element} [name="filter"]`)).toHaveText('Filter (1)');
  });
}
