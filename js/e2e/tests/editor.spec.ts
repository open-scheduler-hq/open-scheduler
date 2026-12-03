/**
 * The booking editor on each kind of grid (M2 spec §10.4): a day type's editor shows the last day included and no
 * times, and saves whole days; other types' time fields step by the type's grid, so what they show is what the server
 * takes. Each test makes its own booking through the API, in a week after the sample's that no other test uses.
 */
import { expect, type Locator, type Page, test } from '@playwright/test';
import { type Booking, bar, create, nextWrite, open, showWorkspace, treeRows, VACATION_ROWS } from './helpers';

/** Monday 2027-01-18 to Sunday: after the sample's weeks, the approvals tests' weeks and the year-end closing. */
const LATER_WEEK = 'locale=en&view=week&date=2027-01-18';

function editor(page: Page): Locator {
  return page.locator('os-timeline .b-event-editor');
}

/** One of the editor's fields, by its name in Bryntum's editor. */
function field(page: Page, ref: string): Locator {
  return editor(page).locator(`[data-ref="${ref}"]`);
}

function input(page: Page, ref: string): Locator {
  return field(page, ref).locator('input');
}

/**
 * A time field's input. Bryntum's `<bry-time>` has an input for the hour and one for the minute, and keeps what it
 * shows in its `value`, after its date field's date: "01/18/2027 9:00 AM".
 */
function time(page: Page, ref: string): Locator {
  return field(page, ref).locator('bry-time');
}

function instants(booking: Booking): [string, string] {
  return [new Date(booking.start).toISOString(), new Date(booking.end).toISOString()];
}

/** Saves the open editor's changes to a booking, and answers the booking as the server saved it. */
async function save(page: Page): Promise<Booking> {
  const written = nextWrite(page, 'PATCH');
  await editor(page).getByRole('button', { name: 'Save' }).click();
  const response = await written;
  expect(response.status(), await response.text()).toBe(200);
  await expect(editor(page)).toBeHidden();
  return (await response.json()) as Booking;
}

test('an allocation, a day type, shows its last day and no times, and saves whole days', async ({ page }) => {
  await open(page, LATER_WEEK);
  const allocation = await create(page, {
    workspace: 'Projects',
    type: 'Allocation',
    resource: 'Bob',
    start: '2027-01-17T23:00:00Z', // Monday to Friday in Berlin
    end: '2027-01-22T23:00:00Z',
    description: 'Project Borealis',
  });
  await showWorkspace(page, 'Projects', ['Alice', 'Bob', 'Chris']);
  await (await bar(page, allocation, 'Bob')).dblclick();
  await expect(editor(page)).toBeVisible();
  await expect(input(page, 'startDateField')).toHaveValue('01/18/2027');
  await expect(input(page, 'endDateField')).toHaveValue('01/22/2027'); // Friday: the last day included
  await expect(field(page, 'startTimeField')).toBeHidden();
  await expect(field(page, 'endTimeField')).toBeHidden();

  await input(page, 'endDateField').press('Shift+ArrowDown'); // a day earlier: Thursday
  await expect(input(page, 'endDateField')).toHaveValue('01/21/2027');
  const saved = await save(page);
  // Monday's midnight to the midnight after Thursday, in Berlin.
  expect(instants(saved)).toEqual(['2027-01-17T23:00:00.000Z', '2027-01-21T23:00:00.000Z']);
});

test("a lab booking's time fields step by its 30-minute grid, and it saves what they show", async ({ page }) => {
  await open(page, LATER_WEEK);
  const imaging = await create(page, {
    workspace: 'Lab equipment',
    type: 'Booking',
    resource: 'Microscope 1',
    start: '2027-01-18T08:00:00Z', // Monday 9:00 to 11:00 in Berlin
    end: '2027-01-18T10:00:00Z',
    description: 'Imaging in January',
  });
  await page.reload(); // the lab is the workspace on show: load it again with the new booking
  await expect(treeRows(page).first()).toBeVisible();
  await (await bar(page, imaging, 'Microscope 1')).dblclick();
  const start = time(page, 'startTimeField');
  await expect(start).toHaveAttribute('value', '01/18/2027 9:00 AM');
  await start.press('Shift+ArrowUp');
  await expect(start).toHaveAttribute('value', '01/18/2027 9:30 AM');
  await expect(time(page, 'endTimeField')).toHaveAttribute('value', '01/18/2027 11:30 AM'); // the duration stays
  const saved = await save(page);
  expect(instants(saved)).toEqual(['2027-01-18T08:30:00.000Z', '2027-01-18T10:30:00.000Z']);
});

test('a half-day vacation steps by 12 hours in the editor and saves at noon', async ({ page }) => {
  await open(page, LATER_WEEK);
  const vacation = await create(page, {
    workspace: 'Vacation',
    type: 'Vacation',
    resource: 'Chris',
    start: '2027-01-17T23:00:00Z', // Monday and Tuesday in Berlin
    end: '2027-01-19T23:00:00Z',
    description: 'Two quiet days',
  });
  await showWorkspace(page, 'Vacation', VACATION_ROWS);
  await (await bar(page, vacation, 'Chris')).dblclick();
  const start = time(page, 'startTimeField');
  await expect(start).toHaveAttribute('value', '01/18/2027 12:00 AM');
  await start.press('Shift+ArrowUp');
  await expect(start).toHaveAttribute('value', '01/18/2027 12:00 PM');
  await expect(time(page, 'endTimeField')).toHaveAttribute('value', '01/20/2027 12:00 PM');
  const saved = await save(page);
  // Monday noon to Wednesday noon in Berlin: Bryntum kept the two days' length.
  expect(instants(saved)).toEqual(['2027-01-18T11:00:00.000Z', '2027-01-20T11:00:00.000Z']);
  expect(saved.status).toBe('requested');
});
