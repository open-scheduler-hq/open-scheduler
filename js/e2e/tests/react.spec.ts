/**
 * The React example (examples/react, M5 spec §17, done-when 17): `@open-scheduler/react`'s components in a Vite app
 * of their own, against the demo host through the app's proxy. The example signs in, picks a workspace and a day,
 * shows the timeline, and opens the booking form in a dialog. It books in the week of 8 November 2027, which no other
 * test uses.
 */
import { expect, type Page, test } from '@playwright/test';
import { type Booking, PROJECTS_ROWS, rowId, treeRows } from './helpers';

/** The example's own server (playwright.config.ts): `vite preview`, which proxies the demo host. */
const EXAMPLE = `http://127.0.0.1:${process.env.OS_E2E_REACT_PORT}`;

async function signIn(page: Page, user: string): Promise<void> {
  await page.goto(`${EXAMPLE}/`);
  await page.getByRole('button', { name: user, exact: true }).click();
  await expect(page.getByText(`Signed in as ${user}`)).toBeVisible();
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

  // A booking from the dialog, on the day the timeline shows.
  await page.getByRole('banner').getByLabel('Day').fill('2027-11-08');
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
  const written = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' && new URL(response.url()).pathname === '/scheduler/v1/bookings',
  );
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
