/**
 * The React example (examples/react, M5 spec §17, done-when 17): `@open-scheduler/react`'s components in a Vite app
 * of their own, against the demo host through the app's proxy. The example signs in, picks a workspace and a day,
 * shows the timeline, and opens the booking form in a dialog. It books in the week of 8 November 2027, which no other
 * test uses.
 */
import { expect, type Page, test } from '@playwright/test';
import { type Booking, nextWrite, PROJECTS_ROWS, rowId, treeRows } from './helpers';

/** The example's own server (playwright.config.ts): `vite preview`, which proxies the demo host. */
const EXAMPLE = `http://127.0.0.1:${process.env.OS_E2E_REACT_PORT}`;

async function signIn(page: Page, user: string): Promise<void> {
  await page.goto(`${EXAMPLE}/`);
  await page.getByRole('button', { name: user, exact: true }).click();
  await expect(page.getByText(`Signed in as ${user}`)).toBeVisible();
}

/** What `os-view-change` tells the page. */
interface ViewChange {
  view: string;
  date: string;
}

/**
 * The detail of the timeline's next `os-view-change` with `view` (when given) and a date starting with `date`, once
 * the page has had two frames to act on it (the example sets its own state from it, and React renders that a task
 * later).
 */
function viewChange(page: Page, want: { view?: string; date?: string }): Promise<ViewChange> {
  return page.evaluate(
    (want) =>
      new Promise<ViewChange>((done) => {
        const timeline = document.querySelector('os-timeline');
        const heard = (event: Event) => {
          const { view, date } = (event as CustomEvent<ViewChange>).detail;
          if ((want.view && view !== want.view) || !date.startsWith(want.date ?? '')) return;
          timeline?.removeEventListener('os-view-change', heard);
          requestAnimationFrame(() => requestAnimationFrame(() => done({ view, date })));
        };
        timeline?.addEventListener('os-view-change', heard);
      }),
    want,
  );
}

test('done-when 17: the React example signs in, shows Projects with Alice’s bars, and books from its dialog', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await signIn(page, 'Alice');
  await page.getByRole('banner').getByLabel('Workspace').selectOption({ label: 'Projects' });
  await page.getByRole('banner').getByLabel('Day').fill('2026-12-16');
  const timeline = page.locator('os-timeline');
  await expect(treeRows(page)).toHaveText(PROJECTS_ROWS);
  const alice = await rowId(page, 'Alice');
  await expect(timeline.locator(`.b-sch-event-wrap[data-resource-id="${alice}"]`).first()).toBeVisible();

  // The timeline shows the month around the day picked, on to that day where the 1400 px view doesn't reach it from the
  // month's first, and reports the first day on screen; the picker keeps the day.
  const day = page.getByRole('banner').getByLabel('Day');
  let reported = viewChange(page, { date: '2027-08' });
  await day.fill('2027-08-31');
  expect((await reported).date > '2027-08-01').toBe(true);
  await expect(timeline.locator('.os-period')).toHaveText('August 2027');
  await expect(timeline.locator('.b-sch-header-time-axis-cell').filter({ hasText: /^31$/ }).last()).toBeInViewport();
  expect(await day.inputValue()).toBe('2027-08-31');

  // The timeline's own view picker: Day stays Day.
  const view = timeline.getByRole('combobox', { name: 'View' });
  reported = viewChange(page, { view: 'day' });
  await view.selectOption({ label: 'Day' });
  await reported;
  expect(await view.inputValue()).toBe('day');

  // A booking from the dialog, on the day picked, which the day view shows (not the 1st of November, All Saints' Day,
  // when Alice is away).
  reported = viewChange(page, { view: 'day', date: '2027-11-08' });
  await day.fill('2027-11-08');
  await reported;
  expect(await view.inputValue()).toBe('day');
  expect(await day.inputValue()).toBe('2027-11-08');
  await page.getByRole('button', { name: 'New booking' }).click();
  const dialog = page.locator('dialog[open]');
  const form = dialog.locator('os-booking-form');
  await expect(form.locator('h2')).toBeVisible();
  await expect(form.locator('select[name="type"] option:checked')).toHaveText('Allocation');
  await form
    .locator('.osf-option')
    .filter({ hasText: /^\s*Alice\s*$/ })
    .locator('input')
    .check();
  await form.locator('[name="description"]').fill('Booked from React');
  const written = nextWrite(page, 'POST');
  await form.locator('[name="save"]').click();
  const response = await written;
  expect(response.status(), await response.text()).toBe(201);
  const saved = (await response.json()) as Booking;
  try {
    expect(saved.description).toBe('Booked from React');
    expect(saved.resources.map((share) => share.resource_id)).toEqual([alice]);
    await expect(page.getByRole('status').filter({ hasText: /^Saved$/ })).toBeVisible();
    await expect(dialog).toHaveCount(0);
    // The timeline hears of it through its live stream, through the example's proxy.
    await expect(timeline.locator(`.b-sch-event-wrap[data-event-id="${saved.id}"]`)).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    expect([204, 404]).toContain((await page.request.delete(`/scheduler/v1/bookings/${saved.id}`)).status());
  }
});

test('the React example signs out, and Dana, who may only look at Projects, gets no "New booking"', async ({
  page,
}) => {
  await signIn(page, 'Alice');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByRole('button', { name: 'Dana', exact: true }).click();
  await expect(page.getByText('Signed in as Dana')).toBeVisible();
  await page.getByRole('banner').getByLabel('Workspace').selectOption({ label: 'Projects (view only)' });
  await expect(treeRows(page)).toHaveText(PROJECTS_ROWS);
  await expect(page.getByRole('button', { name: 'New booking' })).toHaveCount(0);
});

test('on a phone, Today keeps the day picked in the week shown, though the week opens on a later one', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.setFixedTime(new Date('2026-12-17T10:00:00Z')); // a Thursday
  await signIn(page, 'Alice');
  const day = page.getByRole('banner').getByLabel('Day');
  await day.fill('2026-12-14');
  const more = page.locator('os-timeline .os-toolbar-more');
  let reported = viewChange(page, { view: 'week' });
  await more.click();
  await page.locator('os-timeline [name="view"]').selectOption('week');
  await reported;
  expect(await day.inputValue()).toBe('2026-12-14');
  reported = viewChange(page, { view: 'week', date: '2026-12-16' });
  if (!(await page.locator('os-timeline [name="today"]').isVisible())) await more.click();
  await page.locator('os-timeline [name="today"]').click();
  await reported; // Wednesday and Thursday fit
  expect(await day.inputValue()).toBe('2026-12-14');
  // Another week: its first day on screen.
  reported = viewChange(page, { view: 'week', date: '2026-12-20' });
  if (!(await page.locator('os-timeline [name="forward"]').isVisible())) await more.click();
  await page.locator('os-timeline [name="forward"]').click();
  await reported;
  expect(await day.inputValue()).toBe('2026-12-20');
});
