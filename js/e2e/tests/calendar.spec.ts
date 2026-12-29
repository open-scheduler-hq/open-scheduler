/**
 * `<os-calendar>` on the demo's calendar page (M5 spec §11; done-when 11). Lab equipment opens with Microscope 1 picked,
 * in the week view the address asks for. The tests that make bookings make them after the other files' weeks: Lab
 * equipment in the week of 2027-04-19, Vacation in the week of 2027-04-26 (Berlin is two hours ahead of UTC then).
 * What is marked as today has bookings of its own, in the weeks of 2027-11-15, 2027-11-22 and 2027-12-06.
 */
import { expect, type Locator, type Page, test } from '@playwright/test';
import {
  type Booking,
  booking,
  box,
  center,
  closeWindows,
  create,
  drag,
  newPageWindow,
  nextWrite,
  openPage,
  type Point,
  pick,
  resourceId,
  saveForm,
  sheetForm,
  toast,
  workspaceId,
} from './helpers';

const CALENDAR = '/demo/calendar';
const LAB_WEEK = 'locale=en&view=week&date=2027-04-19';
/** How soon a change shows in another window. */
const SOON = 2_000;

test.afterEach(closeWindows);

/** A booking's entries: one for a timed booking; an all-day one may draw several pieces. */
function entry(page: Page, id: string): Locator {
  return page.locator(`os-calendar .b-cal-event-wrap[data-event-id="${id}"]`);
}

function period(page: Page): Locator {
  return page.locator('os-calendar .os-period');
}

function control(page: Page, name: string): Locator {
  return page.locator(`os-calendar [name="${name}"]`);
}

function picker(page: Page): Locator {
  return page.locator('os-calendar .os-resource-picker');
}

/** A day's column in the day and week views: the whole day, top to bottom. */
async function column(page: Page, date: string) {
  return box(page.locator(`os-calendar .b-day-view-day-detail[data-date="${date}"]`));
}

/** Where `hour` (10.5: half past ten) is in a day's column. */
/** How far the day view that shows `date` can scroll, and how far it has. */
async function scrolling(page: Page, date: string): Promise<{ max: number; top: number }> {
  return page.locator(`os-calendar .b-day-view-day-detail[data-date="${date}"]`).evaluate((day) => {
    const view = day.closest('.b-day-view-day-content');
    return view ? { max: view.scrollHeight - view.clientHeight, top: view.scrollTop } : { max: -1, top: -1 };
  });
}

async function overflow(page: Page, date: string): Promise<number> {
  return (await scrolling(page, date)).max;
}

function at(day: { x: number; y: number; width: number; height: number }, hour: number): Point {
  return { x: day.x + day.width / 2, y: day.y + (hour * day.height) / 24 };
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

async function bookingNow(page: Page, id: string): Promise<Booking> {
  const response = await page.request.get(`/scheduler/v1/bookings/${id}`);
  expect(response.status()).toBe(200);
  return (await response.json()) as Booking;
}

test('done-when 11: the picked resource’s bookings show, each once; the picker shows another’s, or all', async ({
  page,
}) => {
  await openPage(page, CALENDAR, 'locale=en&view=week&date=2026-12-14', 'Bob', 'os-calendar');
  const imaging = await booking(page, 'Lab equipment', 'Cell imaging');
  const kit = await booking(page, 'Lab equipment', 'Microscope kit: Microscope 1 with 2 laptops');
  const lapse = await booking(page, 'Lab equipment', 'Live-cell time lapse');
  const [microscope1, microscope2] = [await resourceId(page, 'Microscope 1'), await resourceId(page, 'Microscope 2')];
  await expect(entry(page, imaging.id)).toHaveCount(1);
  await expect(entry(page, kit.id)).toHaveCount(1);
  await expect(entry(page, lapse.id)).toHaveCount(0);
  await expect(control(page, 'resources')).toHaveText('Resources (1)');
  await expect(page).toHaveURL(new RegExp(`resources=${microscope1}`));

  await control(page, 'resources').click();
  await picker(page).locator(`[name="resource"][value="${microscope2}"]`).check();
  await picker(page).locator(`[name="resource"][value="${microscope1}"]`).uncheck();
  await expect(entry(page, lapse.id)).toHaveCount(1);
  await expect(entry(page, imaging.id)).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`resources=${microscope2}(&|$)`));

  // All of them: the kit has Microscope 1 and two laptops, and still shows once.
  await picker(page).locator('[name="resource-all"]').check();
  await expect(control(page, 'resources')).toHaveText('Resources');
  await expect(entry(page, kit.id)).toHaveCount(1);
  await expect(entry(page, imaging.id)).toHaveCount(1);
  await expect(entry(page, lapse.id)).toHaveCount(1);
  await expect(page).toHaveURL(/resources=(&|$)/);
});

test('with one person picked, another workspace’s booking shows read-only, and as Busy to who may not see it; with two, neither', async ({
  page,
  browser,
}) => {
  await openPage(page, CALENDAR, 'locale=en', 'Alice', 'os-calendar');
  const away = await create(page, {
    workspace: 'Vacation',
    type: 'Vacation',
    resource: 'Alice',
    start: '2027-04-26T22:00:00Z',
    end: '2027-04-28T22:00:00Z',
    description: 'Calendar: Alice away',
    status: 'confirmed',
  });
  const projects = await workspaceId(page, 'Projects');
  const alice = await resourceId(page, 'Alice');
  const query = `workspace=${projects}&locale=en&view=week&date=2027-04-26&resources=${alice}`;
  await page.goto(`${CALENDAR}?${query}`);
  await expect(entry(page, away.id).first()).toBeVisible();
  await expect(entry(page, away.id).first()).toHaveClass(/os-other/);
  await expect(entry(page, away.id).first()).toContainText('Vacation');
  await entry(page, away.id).first().click({ button: 'right' });
  await expect(page.locator('os-calendar').getByRole('menuitem')).toHaveCount(0);

  // Dana may not see Vacation: the same days are Busy for her.
  const dana = await newPageWindow(browser, 'Dana', CALENDAR, query, 'os-calendar');
  await expect(dana.locator('os-calendar .b-cal-event-wrap.os-busy').first()).toContainText('Busy');
  await expect(entry(dana, away.id)).toHaveCount(0);

  // Two people: neither shows, since they would pile up.
  await control(page, 'resources').click();
  await picker(page)
    .locator(`[name="resource"][value="${await resourceId(page, 'Bob')}"]`)
    .check();
  await expect(entry(page, away.id)).toHaveCount(0);
});

/** Where a day's column has its ranges of `kind`, or its names: from and to, in hours, and what each says. */
async function closedOn(page: Page, date: string, kind: string): Promise<{ from: number; to: number; name: string }[]> {
  return page.locator(`os-calendar .b-day-view-day-detail[data-date="${date}"]`).evaluate((day, wanted) => {
    const all = day.getBoundingClientRect();
    const hour = (y: number) => Math.round(((y - all.y) / all.height) * 24 * 10) / 10;
    return [...day.querySelectorAll(`.os-ranges > .os-range-${wanted}`)].map((range) => {
      const box = range.getBoundingClientRect();
      return { from: hour(box.top), to: hour(box.bottom), name: range.textContent ?? '' };
    });
  }, kind);
}

test('with one resource picked, its closed hours, holidays and their names show under its entries; with all, none', async ({
  page,
}) => {
  // Lab hours: Monday to Friday, 8:00 to 18:00; from 9:00 to noon on Christmas Eve; closed on Christmas Day.
  await openPage(page, CALENDAR, 'locale=en&view=week&date=2026-12-21', 'Bob', 'os-calendar');
  await expect
    .poll(() => closedOn(page, '2026-12-22', 'off'))
    .toEqual([
      { from: 0, to: 8, name: '' },
      { from: 18, to: 24, name: '' },
    ]);
  expect(await closedOn(page, '2026-12-24', 'exception')).toHaveLength(2);
  expect(await closedOn(page, '2026-12-24', 'named')).toEqual([
    { from: 0, to: 9, name: 'Christmas Eve' },
    { from: 12, to: 24, name: 'Christmas Eve' },
  ]);
  expect(await closedOn(page, '2026-12-25', 'holiday')).toEqual([{ from: 0, to: 24, name: '' }]);
  expect(await closedOn(page, '2026-12-25', 'named')).toEqual([{ from: 0, to: 24, name: 'Christmas Day' }]);
  // The name stays in view, though the day starts above what shows.
  await expect(page.locator('os-calendar .os-range-name', { hasText: 'Christmas Day' })).toBeInViewport();
  // The weekend is the lab's own, not Bryntum's.
  const sunday = page.locator('os-calendar .b-day-view-day-detail[data-date="2026-12-20"]');
  await expect(sunday).not.toHaveClass(/b-non-working-day/);
  expect(await closedOn(page, '2026-12-20', 'off')).toEqual([{ from: 0, to: 24, name: '' }]);

  // The lab's resources needn't share their hours: with all of them, only Bryntum's weekend.
  await control(page, 'resources').click();
  await picker(page).locator('[name="resource-all"]').check();
  await expect.poll(() => closedOn(page, '2026-12-22', 'off')).toEqual([]);
  await expect(sunday).toHaveClass(/b-non-working-day/);
});

test('in the month, a day the picked resource is closed all of is marked, a night isn’t', async ({ page }) => {
  await openPage(page, CALENDAR, 'locale=en&view=month&date=2026-12-21', 'Bob', 'os-calendar');
  const day = (date: string) => page.locator(`os-calendar .b-calendar-cell[data-date="${date}"]`);
  await expect(day('2026-12-25')).toHaveClass(/b-non-working-day/);
  await expect(day('2026-12-25')).toHaveAttribute('title', 'Christmas Day');
  await expect(day('2026-12-24')).not.toHaveClass(/b-non-working-day/);
  await expect(day('2026-12-24')).toHaveAttribute('title', 'Christmas Eve');
  await expect(day('2026-12-22')).not.toHaveClass(/b-non-working-day/);
  await expect(day('2026-12-26')).toHaveClass(/b-non-working-day/);
});

test('a blocked period is striped, over a closed day too, and its name has a line of its own beside a holiday’s', async ({
  page,
}) => {
  await openPage(page, CALENDAR, 'locale=en', 'Alice', 'os-calendar');
  const lab = await workspaceId(page, 'Lab equipment');
  // Thursday 2027-05-06 (Ascension Day) to Sunday the 9th.
  const made = await page.request.post('/scheduler/v1/blocked-periods', {
    data: { workspace_id: lab, name: 'Moving the lab', start: '2027-05-05T22:00:00Z', end: '2027-05-09T22:00:00Z' },
  });
  expect(made.status(), await made.text()).toBe(201);
  const period = (await made.json()) as { id: string };
  try {
    const microscope = await resourceId(page, 'Microscope 1');
    const query = `workspace=${lab}&locale=en&date=2027-05-06&resources=${microscope}`;
    await page.goto(`${CALENDAR}?${query}&view=week`);
    const day = page.locator('os-calendar .b-day-view-day-detail[data-date="2027-05-06"]');
    const names = day.locator('.os-range-name');
    await expect(names).toHaveCount(2);
    const [first, second] = [await box(names.nth(0)), await box(names.nth(1))];
    expect(Math.abs(first.y - second.y)).toBeGreaterThanOrEqual(Math.min(first.height, second.height));

    await page.goto(`${CALENDAR}?${query}&view=month`);
    const cell = (date: string) => page.locator(`os-calendar .b-calendar-cell[data-date="${date}"]`);
    const look = (date: string) =>
      cell(date).evaluate((node) => {
        const { backgroundImage, backgroundColor } = getComputedStyle(node);
        return { striped: backgroundImage.includes('gradient'), color: backgroundColor };
      });
    await expect(cell('2027-05-07')).toHaveAttribute('title', 'Moving the lab');
    const [open, both, closed] = [await look('2027-05-07'), await look('2027-05-08'), await look('2027-05-15')];
    expect([open.striped, both.striped, closed.striped]).toEqual([true, true, false]);
    expect(both.color).toBe(closed.color);
    expect(open.color).not.toBe(closed.color);
  } finally {
    await page.request.delete(`/scheduler/v1/blocked-periods/${period.id}`);
  }
});

test('with all resources, an entry says whose it is, and so do its tooltip and its label; with one picked, its name does', async ({
  page,
}) => {
  await openPage(page, CALENDAR, 'locale=en&view=week&date=2026-12-14', 'Bob', 'os-calendar');
  const kit = await booking(page, 'Lab equipment', 'Microscope kit: Microscope 1 with 2 laptops');
  const text = entry(page, kit.id).locator('.os-entry');
  const name = (await text.textContent()) ?? '';
  expect(name).not.toBe('');
  expect(name).not.toContain('Microscope 1');
  await expect(entry(page, kit.id)).toHaveAttribute('aria-label', new RegExp(`^${name},`));

  await control(page, 'resources').click();
  await picker(page).locator('[name="resource-all"]').check();
  await page.keyboard.press('Escape');
  await expect(text).toHaveText(`Microscope 1, Laptops: ${name}`);
  await expect(entry(page, kit.id)).toHaveAttribute('aria-label', new RegExp(`^Microscope 1, Laptops: ${name},`));
  await entry(page, kit.id).hover();
  await expect(page.locator('os-calendar .b-cal-event-tooltip, os-calendar .b-tooltip').first()).toContainText(
    'Microscope 1, Laptops',
  );
});

test('a private booking shows its label only', async ({ page }) => {
  await openPage(page, CALENDAR, 'locale=en', 'Chris', 'os-calendar');
  const vacation = await workspaceId(page, 'Vacation');
  await page.goto(`${CALENDAR}?workspace=${vacation}&locale=en&view=week&date=2026-12-14`);
  const absent = page.locator('os-calendar .b-cal-event-wrap.os-private').first();
  await expect(absent).toHaveText('Bob: Absent'); // whose it is, as the timeline's row says
  await absent.click({ button: 'right' });
  await expect(page.locator('os-calendar').getByRole('menuitem')).toHaveCount(0);
});

test('done-when 11: a drag onto a conflict or a resize past the longest booking snaps back with the message; a drag to a free slot saves', async ({
  page,
}) => {
  // Tall enough that the day view shows the whole day, with nothing to scroll. A view that can't scroll down to 7 AM
  // scrolls as far as it can up to 2.5 s after it's drawn (Bryntum's late scroll, docs/bryntum.md): on CI's fonts at
  // 1200 px that happened in the middle of a drag, and the drop landed three hours late.
  await page.setViewportSize({ width: 1400, height: 1400 });
  await openPage(page, CALENDAR, LAB_WEEK, 'Bob', 'os-calendar');
  const moved = await create(page, {
    workspace: 'Lab equipment',
    type: 'Booking',
    resource: 'Microscope 1',
    start: '2027-04-20T08:00:00Z',
    end: '2027-04-20T09:00:00Z',
    description: 'Calendar: moved',
  });
  await create(page, {
    workspace: 'Lab equipment',
    type: 'Booking',
    resource: 'Microscope 1',
    start: '2027-04-20T12:00:00Z',
    end: '2027-04-20T13:00:00Z',
    description: 'Calendar: in the way',
  });
  await page.reload();
  const mine = entry(page, moved.id);
  await expect(mine).toHaveAttribute('aria-label', /10 AM to 11 AM/);
  await listen(page, 'os-booking-saved');
  const tuesday = await column(page, '2027-04-20');
  const hour = tuesday.height / 24;
  expect(await overflow(page, '2027-04-20'), 'the day view has nothing to scroll').toBe(0);

  // Onto the other booking at 2 PM: refused, and back where it was.
  let refused = nextWrite(page, 'PATCH');
  const from = await center(mine);
  await drag(page, from, { x: from.x, y: from.y + 4 * hour });
  expect((await refused).status()).toBeGreaterThanOrEqual(400);
  await expect(toast(page, 'os-calendar').last()).toContainText('Microscope 1');
  await expect(mine).toHaveAttribute('aria-label', /10 AM to 11 AM/);

  // Its end to 7 PM: nine hours, past the type's eight.
  refused = nextWrite(page, 'PATCH');
  const edge = await box(mine);
  await drag(page, { x: edge.x + edge.width / 2, y: edge.y + edge.height - 3 }, at(tuesday, 19));
  expect((await refused).status()).toBeGreaterThanOrEqual(400);
  await expect(mine).toHaveAttribute('aria-label', /10 AM to 11 AM/);

  // To Wednesday at the same time: saved, and still there after a reload.
  const wednesday = await column(page, '2027-04-21');
  const saved = nextWrite(page, 'PATCH');
  const start = await center(mine);
  await drag(page, start, { x: wednesday.x + wednesday.width / 2, y: start.y });
  expect((await saved).status()).toBe(200);
  await expect.poll(async () => (await heard<{ booking: Booking }>(page, 'os-booking-saved')).length).toBe(1);
  expect(Date.parse((await bookingNow(page, moved.id)).start)).toBe(Date.parse('2027-04-21T08:00:00Z'));
  await page.reload();
  const there = await box(entry(page, moved.id));
  expect(there.x).toBeGreaterThanOrEqual(wednesday.x - 1);
  expect(there.x).toBeLessThan(wednesday.x + wednesday.width);
});

test('a drag of a booking that changed meanwhile is refused, and the server’s version shows when it ends', async ({
  page,
}) => {
  await openPage(page, CALENDAR, LAB_WEEK, 'Bob', 'os-calendar');
  const meanwhile = await create(page, {
    workspace: 'Lab equipment',
    type: 'Booking',
    resource: 'Microscope 1',
    start: '2027-04-23T08:00:00Z',
    end: '2027-04-23T09:00:00Z',
    description: 'Calendar: changed meanwhile',
  });
  await page.reload();
  const mine = entry(page, meanwhile.id);
  await expect(mine).toHaveAttribute('aria-label', /10 AM to 11 AM/);
  const friday = await column(page, '2027-04-23');

  // The drag starts; the booking moves to 3 PM elsewhere, which the calendar holds back while the drag goes on.
  const from = await center(mine);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x, from.y + 20, { steps: 5 });
  const elsewhere = await page.request.patch(`/scheduler/v1/bookings/${meanwhile.id}`, {
    data: { start: '2027-04-23T13:00:00Z', end: '2027-04-23T14:00:00Z' },
    headers: { 'If-Match': `"${meanwhile.version}"` },
  });
  expect(elsewhere.status()).toBe(200);
  await page.waitForTimeout(1_000);
  const answer = nextWrite(page, 'PATCH');
  await page.mouse.move(from.x, at(friday, 12.5).y, { steps: 5 });
  await page.mouse.up();
  expect((await answer).status()).toBe(412);
  await expect(toast(page, 'os-calendar').last()).toBeVisible();
  await expect(mine).toHaveAttribute('aria-label', /3 PM to 4 PM/, { timeout: SOON });
});

test('Delete on a booking asks the user, then the server, and the entry goes only when both agree', async ({
  page,
}) => {
  await openPage(page, CALENDAR, LAB_WEEK, 'Bob', 'os-calendar');
  const doomed = await create(page, {
    workspace: 'Lab equipment',
    type: 'Booking',
    resource: 'Microscope 1',
    start: '2027-04-19T12:00:00Z',
    end: '2027-04-19T13:00:00Z',
    description: 'Calendar: deleted by key',
  });
  await page.reload();
  const mine = entry(page, doomed.id);
  await expect(mine).toHaveCount(1);
  await mine.click();
  const removed = page.waitForResponse(
    (response) => response.request().method() === 'DELETE' && response.url().includes(doomed.id),
    { timeout: 5_000 },
  );
  await page.keyboard.press('Delete');
  const asked = page.locator('os-calendar dialog.os-dialog');
  await expect(asked.getByRole('heading')).toHaveText('Delete this booking?');
  await asked.getByRole('button', { name: 'Back' }).click();
  await expect(mine).toHaveCount(1);
  await mine.click();
  await page.keyboard.press('Delete');
  await asked.getByRole('button', { name: 'Delete' }).click();
  expect((await removed).status()).toBe(204);
  await expect(mine).toHaveCount(0);
  expect((await page.request.get(`/scheduler/v1/bookings/${doomed.id}`)).status()).toBe(404);
});

test('done-when 11: drawing opens the form with Microscope 1 and the drawn times, and saving shows the booking', async ({
  page,
}) => {
  await openPage(page, CALENDAR, LAB_WEEK, 'Bob', 'os-calendar');
  const thursday = await column(page, '2027-04-22');
  await drag(page, at(thursday, 10.1), at(thursday, 10.9));
  const form = sheetForm(page, 'os-calendar');
  await expect(form.locator('h2')).toBeVisible();
  await expect(pick(form, 'Microscope 1')).toBeChecked();
  await expect(pick(form, 'Microscope 2')).not.toBeChecked();
  const made = await saveForm(form, 'POST');
  expect(Date.parse(made.start)).toBe(Date.parse('2027-04-22T08:00:00Z'));
  expect(Date.parse(made.end)).toBe(Date.parse('2027-04-22T09:00:00Z'));
  await expect(entry(page, made.id)).toHaveAttribute('aria-label', /10 AM to 11 AM/);
});

test('a drawn entry shows the name and colour of the type its form starts with, and “New event” without a type', async ({
  page,
}) => {
  await openPage(page, CALENDAR, LAB_WEEK, 'Alice', 'os-calendar');
  const make = async <T>(path: string, data: object): Promise<T> => {
    const answer = await page.request.post(`/scheduler/v1/${path}`, { data });
    expect(answer.status(), await answer.text()).toBe(201);
    return (await answer.json()) as T;
  };
  const workspace = await make<{ id: string }>('workspaces', { name: 'Z drawn', time_zone: 'Europe/Berlin' });
  /** Draws an hour on Thursday, from `hour`, and gives its entry, while the pointer is down and once the form is open. */
  const draw = async (check: (drawn: Locator) => Promise<void>, hour = 10) => {
    await page.goto(`${CALENDAR}?${LAB_WEEK}&workspace=${workspace.id}&resources=`);
    const thursday = await column(page, '2027-04-22');
    const drawn = page.locator('os-calendar .b-cal-tentative-event');
    const [from, to] = [at(thursday, hour + 0.1), at(thursday, hour + 0.9)];
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 5 });
    await check(drawn);
    await page.mouse.up();
    await expect(sheetForm(page, 'os-calendar')).toBeVisible();
    await check(drawn);
  };
  const colour = (entry: Locator) =>
    entry.locator('.b-cal-event-body').evaluate((node) => getComputedStyle(node).borderLeftColor);
  try {
    await make(`workspaces/${workspace.id}/nodes`, { resource_id: await resourceId(page, 'Alice') });
    const seen: string[] = [];
    await draw(async (drawn) => {
      await expect(drawn.locator('.os-entry')).toHaveText('New event');
      seen.push(await colour(drawn));
    });

    const old = await make<{ id: string }>('booking-types', {
      workspace_id: workspace.id,
      name: 'Old',
      color: '#1d4ed8',
    });
    expect((await page.request.patch(`/scheduler/v1/booking-types/${old.id}`, { data: { archived: true } })).ok()).toBe(
      true,
    );
    // A private type: the person who draws it sees its name, as on their saved booking; others only ever its label.
    const type = { workspace_id: workspace.id, name: 'Sick leave', color: '#b91c1c', privacy: 'private' };
    await make('booking-types', { ...type, private_label: 'Away' });
    await draw(async (drawn) => {
      await expect(drawn.locator('.os-entry')).toHaveText('Sick leave');
      await expect(drawn).toHaveAttribute('aria-label', /^Sick leave,/);
      seen.push(await colour(drawn));
    });
    const form = sheetForm(page, 'os-calendar');
    await expect(form.locator('select[name="type"] option:checked')).toHaveText('Sick leave');
    if (!(await pick(form, 'Alice').isChecked())) await pick(form, 'Alice').check();
    const saved = await saveForm(form, 'POST');
    await expect(entry(page, saved.id).locator('.os-entry')).toHaveText('Alice: Sick leave'); // nobody is picked
    await page.mouse.move(0, 0);
    const red = 'rgb(185, 28, 28)';
    expect([...seen.slice(2), await colour(entry(page, saved.id))]).toEqual([red, red, red]);
    expect(seen.slice(0, 2)).not.toContain(red);

    // Another type picked in the form: the entry behind it shows as one of it, and as the first one again.
    await make('booking-types', { workspace_id: workspace.id, name: 'Travel', color: '#15803d' });
    await draw(async (drawn) => {
      await expect(drawn.locator('.os-entry')).toHaveText('Sick leave');
    }, 12);
    const drawn = page.locator('os-calendar .b-cal-tentative-event');
    const times = (await drawn.getAttribute('aria-label'))?.replace('Sick leave', '');
    for (const [name, paint] of [
      ['Travel', 'rgb(21, 128, 61)'],
      ['Sick leave', red],
    ] as const) {
      await form.locator('select[name="type"]').selectOption({ label: name });
      await expect(drawn.locator('.os-entry')).toHaveText(name);
      await expect(drawn).toHaveAttribute('aria-label', `${name}${times}`);
      expect(await colour(drawn)).toBe(paint);
    }
  } finally {
    expect((await page.request.delete(`/scheduler/v1/workspaces/${workspace.id}`)).status()).toBe(204);
  }
});

/** The views that mark today, by their class in Bryntum's calendar. */
const MARKING = {
  day: '.b-day-view:not(.b-week-view)',
  week: '.b-week-view',
  month: '.b-month-view',
  agenda: '.b-agenda-view',
};
type Marking = keyof typeof MARKING;

/** The days `view` marks as today; only its own marks, as the view before it is still there for a moment. */
function markedIn(page: Page, view: Marking): Promise<(string | undefined)[]> {
  return page.locator(`os-calendar ${MARKING[view]} .b-today:visible`).evaluateAll((all) => {
    const days = all.map((one) => one.closest<HTMLElement>('[data-date], [data-header-date]')?.dataset);
    return [...new Set(days.map((day) => day?.date ?? day?.headerDate))];
  });
}

/** A booking on each of two days, from nine to ten in Berlin: the agenda shows only days that have one. */
async function bookedOn(page: Page, days: readonly string[]): Promise<void> {
  for (const day of days) {
    const at = { workspace: 'Lab equipment', type: 'Booking', resource: 'Microscope 1' };
    await create(page, { ...at, start: `${day}T08:00:00Z`, end: `${day}T09:00:00Z`, description: `Today: ${day}` });
  }
}

test('today and the line of now are the shown zone’s, not the browser’s, in every view', async ({ page }) => {
  // Half past midnight on Wednesday in Berlin, the workspace's zone; still Tuesday in the browser's, UTC.
  await page.clock.setFixedTime(new Date('2027-11-16T23:30:00Z'));
  await openPage(page, CALENDAR, 'locale=en&view=week&date=2027-11-17', 'Alice', 'os-calendar');
  await bookedOn(page, ['2027-11-16', '2027-11-17']);
  const now = () =>
    page
      .locator('os-calendar .b-day-view:visible')
      .first()
      .evaluate((view) => Number(getComputedStyle(view).getPropertyValue('--bi-current-time-seconds')) / 3600);
  await expect.poll(() => markedIn(page, 'week')).toEqual(['2027-11-17']);
  expect(await now()).toBe(0.5);
  for (const view of ['day', 'month', 'agenda'] as const) {
    await control(page, 'view').selectOption(view);
    await expect.poll(() => markedIn(page, view), view).toEqual(['2027-11-17']);
    if (view === 'day') expect(await now()).toBe(0.5);
  }
  // Another zone in the same page: the day before, at 18:30.
  await page.locator('#zone').selectOption('America/New_York');
  await expect.poll(() => markedIn(page, 'agenda'), 'the agenda in New York').toEqual(['2027-11-16']);
  await control(page, 'view').selectOption('week');
  await expect.poll(() => markedIn(page, 'week'), 'the week in New York').toEqual(['2027-11-16']);
  expect(await now()).toBe(18.5);
});

test('today moves on at the shown zone’s midnight in a page that stays open, in every view', async ({ page }) => {
  // Two minutes to Wednesday in Berlin, the workspace's zone; the browser's, UTC, is an hour behind.
  const eve = new Date('2027-11-23T22:58:00Z');
  await page.clock.install({ time: eve });
  await openPage(page, CALENDAR, 'locale=en&view=week&date=2027-11-23', 'Alice', 'os-calendar');
  await bookedOn(page, ['2027-11-23', '2027-11-24']);
  for (const view of ['week', 'day', 'month', 'agenda'] as const) {
    await page.clock.setSystemTime(eve);
    await page.goto(`${CALENDAR}?locale=en&view=${view}&date=2027-11-23`);
    await expect(page.locator(`os-calendar ${MARKING[view]} .b-cal-event-wrap`).first()).toBeVisible();
    await expect.poll(() => markedIn(page, view), `${view} before`).toEqual(['2027-11-23']);
    // A jump of the clock also ends the live connection, and what is read then draws the calendar again.
    await page.locator('os-calendar').evaluate((element) => element.setAttribute('live', 'off'));
    await page.clock.fastForward(3 * 60_000);
    await expect.poll(() => markedIn(page, view), `${view} after`).toEqual(['2027-11-24']);
  }
});

test('a view drawn before midnight and not on screen then marks the new day once it is shown again', async ({
  page,
}) => {
  const eve = new Date('2027-12-07T22:58:00Z'); // two minutes to Wednesday in Berlin
  await page.clock.install({ time: eve });
  await openPage(page, CALENDAR, 'locale=en&view=week&date=2027-12-07', 'Alice', 'os-calendar');
  await bookedOn(page, ['2027-12-07', '2027-12-08']);
  const orders = [
    ['week', 'day'],
    ['agenda', 'week'],
    ['month', 'week'],
  ] as const;
  for (const [first, then] of orders) {
    await page.clock.setSystemTime(eve);
    await page.goto(`${CALENDAR}?locale=en&view=${first}&date=2027-12-07`);
    await expect.poll(() => markedIn(page, first), first).toEqual(['2027-12-07']);
    await control(page, 'view').selectOption(then);
    await expect.poll(() => markedIn(page, then), `${first}, ${then}`).toEqual(['2027-12-07']);
    await page.locator('os-calendar').evaluate((element) => element.setAttribute('live', 'off'));
    await page.clock.fastForward(3 * 60_000);
    await expect.poll(() => markedIn(page, then), `${first}, ${then} after`).toEqual(['2027-12-08']);
    await control(page, 'view').selectOption(first);
    await expect.poll(() => markedIn(page, first), `${first} again`).toEqual(['2027-12-08']);
  }
});

test('without a date the calendar opens on today in the zone it shows, not in the browser’s', async ({ page }) => {
  // Half past midnight on Wednesday in Berlin, the workspace's zone, which the first read tells; the browser's is UTC.
  await page.clock.setFixedTime(new Date('2027-12-14T23:30:00Z'));
  await openPage(page, CALENDAR, 'locale=en&view=day', 'Alice', 'os-calendar');
  await expect(period(page)).toHaveText('Wednesday, December 15, 2027');
  // The page names the zone: ten in the evening on Tuesday in New York.
  await page.clock.setFixedTime(new Date('2027-12-15T03:00:00Z'));
  await page.goto(`${CALENDAR}?locale=en&view=day&zone=America/New_York`);
  await expect(period(page)).toHaveText('Tuesday, December 14, 2027');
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
  const element = page.locator('os-calendar');
  const name = (day: string) => element.evaluate((tag, date) => tag.setAttribute('date', date), day);
  await openPage(page, CALENDAR, 'locale=en&view=day', 'Alice', 'os-calendar');
  await expect(period(page)).toHaveText('Wednesday, December 15, 2027');
  await page.waitForTimeout(500); // the event would come 200 ms after the last move
  expect(await heard()).toEqual([]);
  // The browser's day, which the element had opened on before it knew the zone.
  await name('2027-12-14');
  await expect(period(page)).toHaveText('Tuesday, December 14, 2027');
  await expect.poll(heard).toEqual(['2027-12-14']); // back within 200 ms, nothing would have changed
  await element.evaluate((tag) => tag.removeAttribute('date'));
  await expect(period(page)).toHaveText('Wednesday, December 15, 2027');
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
  // `resources` given: without it the demo page reads the timeline itself before it adds the element.
  await page.goto(`${CALENDAR}?locale=en&view=day&resources=`);
  await expect(period(page)).toHaveText('Tuesday, December 14, 2027');
  await name('2027-12-14');
  const read = page.waitForResponse((response) => response.url().includes('/timeline?'));
  answer();
  await read;
  await page.waitForTimeout(500); // nothing is to come
  await expect(period(page)).toHaveText('Tuesday, December 14, 2027');
});

test('without a date, a calendar left open stays where the user went once another day has come', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2027-12-14T12:00:00Z'));
  await openPage(page, CALENDAR, 'locale=en&view=month', 'Alice', 'os-calendar');
  await expect(period(page)).toHaveText('December 2027');
  // The demo page copies the day shown into the tag; a page need not.
  await page.evaluate(() => {
    document.addEventListener('os-view-change', (event) => event.stopImmediatePropagation(), true);
    document.querySelector('os-calendar')?.removeAttribute('date');
  });
  await control(page, 'forward').click();
  await expect(period(page)).toHaveText('January 2028');
  await page.clock.setFixedTime(new Date('2027-12-15T12:00:00Z'));
  await page.locator('os-calendar').evaluate((element) => element.setAttribute('live', 'off'));
  await page.waitForTimeout(500); // nothing is to come
  await expect(period(page)).toHaveText('January 2028');
});

test('the filled circle in a day’s head is today’s; the day the calendar is on a week later looks different', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date('2027-04-21T10:00:00Z')); // a Wednesday
  await openPage(page, CALENDAR, 'locale=en&view=week', 'Bob', 'os-calendar');
  const head = (date: string) =>
    page.locator(`os-calendar .b-day-view .b-cal-cell-header[data-header-date="${date}"] .b-day-name-date`);
  // Still: the circle fades in and out.
  const look = (date: string) =>
    head(date).evaluate((node) => {
      for (const animation of node.getAnimations()) animation.finish();
      const { backgroundColor, borderTopWidth } = getComputedStyle(node);
      return { filled: !/^(transparent|rgba\(.*, 0\))$/.test(backgroundColor), ring: borderTopWidth !== '0px' };
    });
  await expect(head('2027-04-21')).toBeVisible();
  expect(await look('2027-04-21')).toEqual({ filled: true, ring: true });
  expect(await look('2027-04-22')).toEqual({ filled: false, ring: false });
  await control(page, 'forward').click();
  await expect(head('2027-04-28')).toBeVisible();
  // The calendar is on the week's first day now.
  const week = ['04-25', '04-26', '04-27', '04-28', '04-29', '04-30', '05-01'].map((day) => `2027-${day}`);
  const looks = await Promise.all(week.map(look));
  expect(looks.filter(({ filled }) => filled)).toEqual([]);
  expect(looks.filter(({ ring }) => ring)).toHaveLength(1);
  // Today keeps its own when the calendar is on another day of its week.
  await page.goto(`${CALENDAR}?locale=en&view=week&date=2027-04-22`);
  await expect(head('2027-04-22')).toBeVisible();
  expect(await look('2027-04-21')).toEqual({ filled: true, ring: true });
  expect(await look('2027-04-22')).toEqual({ filled: false, ring: true });
  // In the system's own colors nothing is filled: the two rings differ.
  await page.emulateMedia({ forcedColors: 'active' });
  const line = (date: string) => head(date).evaluate((node) => getComputedStyle(node).borderTopStyle);
  expect([await line('2027-04-21'), await line('2027-04-22')]).toEqual(['solid', 'dotted']);
});

test('os-view-change names the whole month, and the weeks around it that show', async ({ page }) => {
  await openPage(page, CALENDAR, LAB_WEEK, 'Alice', 'os-calendar');
  await listen(page, 'os-view-change');
  type Change = { view: string; date: string; start: Date; end: Date; visibleStart: Date; visibleEnd: Date };
  const told = async () => {
    const change = (await heard<Change>(page, 'os-view-change')).at(-1);
    return (
      change && {
        view: change.view,
        period: [change.start.toISOString(), change.end.toISOString()],
        visible: [change.visibleStart.toISOString(), change.visibleEnd.toISOString()],
      }
    );
  };
  // Berlin's days; an English week starts on Sunday.
  const april = ['2027-03-31T22:00:00.000Z', '2027-04-30T22:00:00.000Z'];
  await control(page, 'view').selectOption('month');
  await expect.poll(told).toMatchObject({ view: 'month', period: april });
  const shown = (await told())?.visible ?? [];
  expect(shown[0]).toBe('2027-03-27T23:00:00.000Z'); // Sunday 28 March, the day the clocks change
  expect(Date.parse(shown[1] ?? '')).toBeGreaterThan(Date.parse(april[1] ?? ''));
  await control(page, 'view').selectOption('week');
  const week = ['2027-04-17T22:00:00.000Z', '2027-04-24T22:00:00.000Z'];
  await expect.poll(told).toEqual({ view: 'week', period: week, visible: week });
});

test('a workspace that starts with the month shows it at once: no week slides out of the way', async ({ page }) => {
  await page.route('**/timeline?*', async (route) => {
    const response = await route.fetch();
    const read = await response.json();
    read.workspace.views = { ...read.workspace.views, range: 'month' };
    await route.fulfill({ response, json: read });
  });
  // Every frame from here on: whether a week and a month stand beside each other.
  await page.addInitScript(() => {
    const seen = { both: false };
    Object.assign(window, { seen });
    const wide = (part: string) => {
      const root = document.querySelector('os-calendar')?.shadowRoot;
      return (root?.querySelector(part)?.getBoundingClientRect().width ?? 0) > 0;
    };
    const look = () => {
      if (wide('.b-week-view') && wide('.b-month-view')) seen.both = true;
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  await openPage(page, CALENDAR, 'locale=en&date=2027-04-19', 'Alice', 'os-calendar');
  await expect(control(page, 'view')).toHaveValue('month');
  await expect(page.locator('os-calendar .b-month-view')).toBeVisible();
  await expect(page.locator('os-calendar .b-week-view')).toBeHidden();
  await page.waitForTimeout(500); // longer than Bryntum's slide
  expect(await page.evaluate(() => (window as unknown as { seen: { both: boolean } }).seen.both)).toBe(false);
});

test('done-when 11: in a page 500 px wide it starts as the agenda', async ({ page }) => {
  await page.setViewportSize({ width: 500, height: 800 });
  await openPage(page, CALENDAR, 'locale=en', 'Bob', 'os-calendar');
  await expect(control(page, 'view')).toHaveValue('agenda');
  await expect(page.locator('os-calendar .b-agenda-view')).toBeVisible();
});

test('the agenda writes days and times as the reader’s language does', async ({ page }) => {
  await openPage(page, CALENDAR, 'locale=en', 'Alice', 'os-calendar');
  const lab = await workspaceId(page, 'Lab equipment');
  const start = '2027-06-08T13:00:00Z'; // 3 PM in Berlin
  const at = { workspace: 'Lab equipment', type: 'Booking', resource: 'Microscope 1', start };
  await create(page, { ...at, end: '2027-06-08T14:30:00Z', description: 'Agenda: an afternoon' });
  const times = page.locator('os-calendar .b-cal-event-list-event-time');
  await page.goto(`${CALENDAR}?workspace=${lab}&locale=en&view=agenda&date=2027-06-08`);
  await expect(times).toHaveText([/^3:00\s–\s4:30\sPM$/]);
  await page.goto(`${CALENDAR}?workspace=${lab}&locale=de&view=agenda&date=2027-06-08`);
  await expect(times).toHaveText([/^15:00.16:30\sUhr$/]);
});

test('vacation days are all-day entries in the workspace’s zone and timed in New York; a drag to another day saves whole days', async ({
  page,
}) => {
  await openPage(page, CALENDAR, 'locale=en', 'Alice', 'os-calendar');
  const away = await create(page, {
    workspace: 'Vacation',
    type: 'Vacation',
    resource: 'Bob',
    start: '2027-04-28T22:00:00Z',
    end: '2027-04-30T22:00:00Z',
    description: 'Calendar: Bob away',
    status: 'confirmed',
  });
  const vacation = await workspaceId(page, 'Vacation');
  await page.goto(`${CALENDAR}?workspace=${vacation}&locale=en&view=week&date=2027-04-26`);
  const days = entry(page, away.id).first();
  await expect(days).toHaveAttribute('aria-label', /Thursday 29th April to Friday 30th April\.$/);

  await page.locator('#zone').selectOption('America/New_York');
  await expect(days).toHaveAttribute('aria-label', /Wednesday 28th April 6:00 PM to Friday 30th April 6:00 PM/);

  await page.locator('#zone').selectOption('');
  await expect(days).toHaveAttribute('aria-label', /Thursday 29th April to Friday 30th April\.$/);
  const thursday = await box(page.locator('os-calendar .b-day-view-all-day[data-date="2027-04-29"]'));
  const wednesday = await box(page.locator('os-calendar .b-day-view-all-day[data-date="2027-04-28"]'));
  const written = nextWrite(page, 'PATCH');
  const from = { x: thursday.x + thursday.width / 2, y: (await center(days)).y };
  await drag(page, from, { x: wednesday.x + wednesday.width / 2, y: from.y });
  const response = await written;
  expect(response.status()).toBe(200);
  const saved = (await response.json()) as Booking;
  expect(Date.parse(saved.start)).toBe(Date.parse('2027-04-27T22:00:00Z'));
  expect(Date.parse(saved.end)).toBe(Date.parse('2027-04-29T22:00:00Z'));
});

test('a timed request in the week view is hatched on its block, which Bryntum paints over the entry', async ({
  page,
}) => {
  await openPage(page, CALENDAR, 'locale=en', 'Alice', 'os-calendar');
  const away = await create(page, {
    workspace: 'Vacation',
    type: 'Vacation',
    resource: 'Chris',
    start: '2027-05-05T22:00:00Z', // the morning of Thursday 6 May in Berlin: half a day, a timed entry
    end: '2027-05-06T10:00:00Z',
    description: 'Calendar: Chris asks',
  });
  expect(away.status).toBe('requested');
  const vacation = await workspaceId(page, 'Vacation');
  await page.goto(`${CALENDAR}?workspace=${vacation}&locale=en&view=week&date=2027-05-03`);
  const block = page.locator(
    `os-calendar .b-day-view-day-container .b-cal-event-wrap[data-event-id="${away.id}"].os-pending .b-cal-event-body`,
  );
  await expect(block.first()).toBeVisible();
  // The other views' light hatch: the text keeps 4.5:1. With retries: an entry drawn again has no style.
  await expect(block.first()).toHaveCSS('background-image', /rgba\(255, 255, 255, 0\.45\)/);
});

test('a day view that cannot scroll down to 7 AM stays put while the user holds it, instead of jumping late', async ({
  page,
}) => {
  // Between about 1030 and 1280 px the week's hours don't fit, and 7 AM is out of reach: Bryntum waits for the
  // bookings and the all-day row before it scrolls as far as it can (docs/bryntum.md). The bookings come late here.
  await page.setViewportSize({ width: 1400, height: 1150 });
  await openPage(page, CALENDAR, LAB_WEEK, 'Bob', 'os-calendar');
  await page.route(/\/timeline\?/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.continue();
  });
  await page.reload();
  const tuesday = page.locator('os-calendar .b-day-view-day-detail[data-date="2027-04-20"]');
  await expect(tuesday).toBeVisible();
  const before = await scrolling(page, '2027-04-20');
  expect(before.max, 'the hours overflow the view').toBeGreaterThan(0);
  // The user presses on an empty hour and holds, as at the start of a drag, until well after the bookings came.
  const day = await box(tuesday);
  await page.mouse.move(day.x + day.width / 2, day.y + 5);
  await page.mouse.down();
  await page.waitForTimeout(3_500);
  expect((await scrolling(page, '2027-04-20')).top).toBe(before.top);
  await page.mouse.up();
});

test.describe('in a browser in Berlin', () => {
  test.use({ timezoneId: 'Europe/Berlin' });

  test('an entry dragged out of the clock change’s night keeps its times of day', async ({ page }) => {
    await page.setViewportSize({ width: 1400, height: 1400 }); // the whole day shows, as above
    await openPage(page, CALENDAR, 'locale=en&view=week&date=2027-10-31', 'Alice', 'os-calendar');
    const night = await create(page, {
      workspace: 'Lab equipment',
      type: 'Maintenance', // at any hour
      resource: 'Microscope 1',
      start: '2027-10-30T23:00:00Z', // Sunday 1:00 to 5:00 in Berlin, where the clocks go back at 3:00
      end: '2027-10-31T04:00:00Z',
      description: 'Calendar: over the clock change',
    });
    await page.reload();
    const mine = entry(page, night.id);
    await expect(mine).toHaveAttribute('aria-label', /1 AM to 5 AM/);
    const tuesday = await column(page, '2027-11-02');
    const shown = await box(mine);
    const from = { x: shown.x + shown.width / 2, y: shown.y + tuesday.height / 48 }; // half past one, before the change
    const saved = nextWrite(page, 'PATCH');
    await drag(page, from, { x: tuesday.x + tuesday.width / 2, y: from.y });
    const times = (await (await saved).json()) as Booking;
    expect([times.start, times.end]).toEqual(['2027-11-02T00:00:00Z', '2027-11-02T04:00:00Z']); // Tuesday 1:00 to 5:00
  });
});
