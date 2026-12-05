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

  // The timeline shows the month around the day picked and reports the month's first; the picker keeps the day, also
  // one late in the month that the 1400 px view doesn't reach.
  const day = page.getByRole('banner').getByLabel('Day');
  let reported = viewChange(page, { date: '2027-08' });
  await day.fill('2027-08-31');
  expect((await reported).date).toBe('2027-08-01');
  await expect(timeline.locator('.os-period')).toHaveText('August 2027');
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
