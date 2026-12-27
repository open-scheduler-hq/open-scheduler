/**
 * Repeating bookings in the form (M5 spec §7): a drawn booking that repeats, checked and saved as a series; an
 * occurrence that opens on its own and switches to its series; template and schedule changes; a rule the choices
 * can't show; deleting a series; and a viewer who only looks. Each test uses weeks in May to October 2027, which no
 * other test uses, and deletes what it made, through the API as Alice.
 */
import { expect, type Locator, type Page, test } from '@playwright/test';
import {
  type Booking,
  bar,
  center,
  dayStart,
  discardChanges,
  drag,
  formField,
  formLines,
  items,
  openForm,
  row,
  sheet,
  sheetForm,
  treeRows,
  workspaceId,
} from './helpers';

const week = (monday: string) => `locale=en&view=week&date=${monday}`;

interface SeriesWrite {
  id: string;
  version: number;
  rule: string;
  description: string | null;
  bookings: Booking[];
  skipped: { start: string }[];
}

/** Signs `user` in for the page and its requests (the demo's login), then shows a workspace in `query`'s week. */
async function openLab(page: Page, query: string, user: string, workspace = 'Lab equipment'): Promise<void> {
  await signIn(page, user);
  await page.goto(`/?${query}&workspace=${await workspaceId(page, workspace)}&ui-plugins=off`);
  await expect(treeRows(page).first()).toBeVisible();
}

async function signIn(page: Page, user: string): Promise<void> {
  expect((await page.request.post('/demo/logout')).status()).toBe(204);
  expect((await page.request.post('/demo/login', { data: { user: user.toLowerCase() } })).status()).toBe(204);
}

/** The lab's ids: its booking type "Booking", and a resource by its name. */
async function lab(page: Page): Promise<{ type: string; resource: (name: string) => Promise<string> }> {
  const workspace = await workspaceId(page, 'Lab equipment');
  const types = await items<{ id: string; name: string }>(page, `booking-types?workspace_id=${workspace}`);
  const type = types.find((item) => item.name === 'Booking')?.id;
  if (!type) throw new Error('no type "Booking"');
  const resources = await items<{ id: string; name: string }>(page, 'resources?limit=100');
  return {
    type,
    resource: async (name) => {
      const found = resources.find((item) => item.name === name)?.id;
      if (!found) throw new Error(`no resource "${name}"`);
      return found;
    },
  };
}

/** A series made through the API by the user signed in, in Berlin time, that fails rather than skip a date. */
async function makeSeries(
  page: Page,
  input: { resource: string; start: string; end: string; rule: string; description: string },
): Promise<SeriesWrite> {
  const { type, resource } = await lab(page);
  const response = await page.request.post('/scheduler/v1/series', {
    data: {
      booking_type_id: type,
      resources: [{ resource_id: await resource(input.resource) }],
      start: input.start,
      end: input.end,
      rule: input.rule,
      time_zone: 'Europe/Berlin',
      description: input.description,
      on_conflict: 'fail',
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()) as SeriesWrite;
}

/** Deletes what a test made, as Alice: series (with their occurrences) and single bookings. Gone already is fine. */
async function cleanUp(page: Page, made: { series?: string[]; bookings?: string[] }): Promise<void> {
  await signIn(page, 'Alice');
  for (const id of made.series ?? []) {
    expect([204, 404]).toContain((await page.request.delete(`/scheduler/v1/series/${id}`)).status());
  }
  for (const id of made.bookings ?? []) {
    expect([204, 404]).toContain((await page.request.delete(`/scheduler/v1/bookings/${id}`)).status());
  }
}

/** The answer to the next series write that isn't a dry run. */
function nextSeriesWrite(page: Page, method: 'POST' | 'PATCH' | 'DELETE') {
  return page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      response.request().method() === method &&
      url.pathname.startsWith('/scheduler/v1/series') &&
      !url.searchParams.has('dry_run')
    );
  });
}

/** The form's Repeat section. */
function repeat(form: Locator) {
  return {
    kind: formField(form, 'repeat'),
    count: formField(form, 'repeat-count'),
    day: (day: string) => form.locator(`input[name="repeat-day"][value="${day}"]`),
    rule: formField(form, 'repeat-rule'),
    collide: formField(form, 'on-conflict'),
    note: form.locator('.osf-repeat .osf-warning'),
  };
}

/** The page's event log (the demo's), newest first. */
function events(page: Page): Locator {
  return page.locator('#events li');
}

async function seriesBookings(page: Page, seriesId: string): Promise<Booking[]> {
  const workspace = await workspaceId(page, 'Lab equipment');
  const query = `bookings?workspace_id=${workspace}&series_id=${seriesId}&limit=500`;
  return (await items<Booking>(page, query)).sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
}

test('Bob draws a booking that repeats weekly: the check names the colliding date, "Skip those dates" saves the rest', async ({
  page,
}) => {
  const made: { series: string[]; bookings: string[] } = { series: [], bookings: [] };
  try {
    // Alice books Microscope 1 on the third Tuesday, 9:00 to 13:00 in Berlin.
    await signIn(page, 'Alice');
    const { type, resource } = await lab(page);
    const taken = await page.request.post('/scheduler/v1/bookings', {
      data: {
        booking_type_id: type,
        resources: [{ resource_id: await resource('Microscope 1') }],
        start: '2027-05-18T07:00:00Z',
        end: '2027-05-18T11:00:00Z',
        description: 'Taken on the third Tuesday',
      },
    });
    expect(taken.status(), await taken.text()).toBe(201);
    made.bookings.push(((await taken.json()) as Booking).id);

    await openLab(page, week('2027-05-03'), 'Bob');
    const tuesday = await dayStart(page, 'Tu 04');
    const y = (await center(await row(page, 'Microscope 1'))).y;
    await drag(page, { x: tuesday + 10 * (100 / 24), y }, { x: tuesday + 11 * (100 / 24), y });
    const form = sheetForm(page);
    await expect(form.locator('h2')).toHaveText('New booking');
    await formField(form, 'description').fill('Weekly imaging');
    const choice = repeat(form);
    await choice.kind.selectOption('weekly');
    await expect(choice.day('TU')).toBeChecked(); // the drawn day
    await choice.count.fill('6');

    // "Don't save" (the default): the check names the colliding date and its reason; Save keeps nothing.
    await expect(formLines(form).first()).toHaveText('One occurrence was rejected, so nothing was saved.');
    await expect(formLines(form).nth(1)).toHaveText(
      /^May 18, 2027, \d+:\d+ [AP]M: Microscope 1 is already booked \(May 18, 2027, /,
    );
    const refused = nextSeriesWrite(page, 'POST');
    await formField(form, 'save').click();
    expect((await refused).status()).toBe(409);
    await expect(sheet(page)).toHaveCount(1);
    const workspace = await workspaceId(page, 'Lab equipment');
    const none = await items<{ description: string | null }>(page, `series?workspace_id=${workspace}`);
    expect(none.filter((item) => item.description === 'Weekly imaging')).toEqual([]);

    // "Skip those dates": the check lists the five dates and the skipped one; Save keeps the five.
    await choice.collide.selectOption('skip');
    await expect(formLines(form).first()).toHaveText(
      /^Makes 5 bookings: May 4, 2027, .*, May 11, 2027, .*, May 25, 2027, .*, Jun 1, 2027, .*, and Jun 8, 2027, /,
    );
    await expect(formLines(form).nth(1)).toHaveText(
      /^May 18, 2027, .* is skipped: Microscope 1 is already booked \(May 18, 2027, /,
    );
    const written = nextSeriesWrite(page, 'POST');
    await formField(form, 'save').click();
    const response = await written;
    expect(response.status(), await response.text()).toBe(201);
    const saved = (await response.json()) as SeriesWrite;
    made.series.push(saved.id);
    expect(saved.bookings).toHaveLength(5);
    expect(saved.skipped.map((item) => item.start.slice(0, 10))).toEqual(['2027-05-18']);
    await expect(sheet(page)).toHaveCount(0);
    await expect(events(page).first()).toContainText(`os-series-saved  ${saved.id}`);

    // The view read its week again: the first occurrence's bar, and no drawn bar left.
    const [first] = await seriesBookings(page, saved.id);
    if (!first) throw new Error('no occurrence');
    await expect(await bar(page, first, 'Microscope 1')).toBeVisible();
    await expect(page.locator('os-timeline .b-sch-event-wrap[data-event-id^="_generated"]')).toHaveCount(0);
  } finally {
    await cleanUp(page, made);
  }
});

test('an occurrence opens on its own with a note; "Edit the series" changes every date that hasn’t started', async ({
  page,
}) => {
  let made: string[] = [];
  try {
    await signIn(page, 'Bob');
    const made1 = await makeSeries(page, {
      resource: 'Microscope 2',
      start: '2027-06-15T08:00:00Z', // Tuesdays 10:00 to 11:00 in Berlin
      end: '2027-06-15T09:00:00Z',
      rule: 'FREQ=WEEKLY;COUNT=4',
      description: 'Weekly calibration',
    });
    made = [made1.id];
    await openLab(page, week('2027-06-21'), 'Bob');
    const second = made1.bookings[1];
    if (!second) throw new Error('no second occurrence');
    const form = await openForm(page, await bar(page, second, 'Microscope 2'));
    await expect(form.locator('.osf-occurrence')).toContainText('Part of a repeating series');
    await expect(form.locator('.osf-repeat')).toBeHidden(); // an occurrence doesn't repeat on its own

    await formField(form, 'edit-series').click();
    await expect(form.locator('h2')).toHaveText('Edit the series');
    await expect(sheet(page)).toHaveAttribute('aria-label', 'Edit the series');
    await expect(form.locator('.osf-occurrence')).toBeHidden();
    await expect(formField(form, 'type')).toBeDisabled();
    await expect(repeat(form).kind).toHaveValue('weekly');
    await expect(repeat(form).count).toHaveValue('4');
    await expect(form.getByText('This series has begun')).toBeHidden(); // it hasn't
    await formField(form, 'description').fill('Weekly calibration, new probe');
    await expect(repeat(form).note).toBeHidden(); // a template change keeps the series
    const written = nextSeriesWrite(page, 'PATCH');
    await formField(form, 'save').click();
    const response = await written;
    expect(response.status(), await response.text()).toBe(200);
    const saved = (await response.json()) as SeriesWrite;
    expect(saved.id).toBe(made1.id);
    await expect(sheet(page)).toHaveCount(0);
    await expect(events(page).first()).toContainText(`os-series-saved  ${made1.id}`);

    const now = await seriesBookings(page, made1.id);
    expect(now.map((item) => item.description)).toEqual(Array(4).fill('Weekly calibration, new probe'));
    const target = await bar(page, second, 'Microscope 2');
    await target.hover();
    await expect(page.locator('os-timeline .b-sch-event-tooltip')).toContainText('Weekly calibration, new probe');
  } finally {
    await cleanUp(page, { series: made });
  }
});

test('a series that has begun says, under its times, that changed times need a start in the future', async ({
  page,
}) => {
  let made: string[] = [];
  try {
    await signIn(page, 'Bob');
    const made1 = await makeSeries(page, {
      resource: 'Microscope 2',
      start: '2027-07-06T08:00:00Z', // Tuesdays 10:00 to 11:00 in Berlin
      end: '2027-07-06T09:00:00Z',
      rule: 'FREQ=WEEKLY;COUNT=4',
      description: 'Weekly alignment',
    });
    made = [made1.id];
    await page.clock.setFixedTime(new Date('2027-07-14T12:00:00Z')); // the browser's clock: after the first two
    await openLab(page, week('2027-07-19'), 'Bob');
    const third = made1.bookings[2];
    if (!third) throw new Error('no third occurrence');
    const form = await openForm(page, await bar(page, third, 'Microscope 2'));
    await expect(form.getByText('This series has begun')).toBeHidden(); // an occurrence's own times are its own
    await formField(form, 'edit-series').click();
    await expect(form.locator('h2')).toHaveText('Edit the series');
    await expect(form.locator('.osf-when').getByText('This series has begun')).toBeVisible();
    await formField(form, 'close').click();
    await expect(sheet(page)).toHaveCount(0);
  } finally {
    await cleanUp(page, { series: made });
  }
});

test('a schedule change says so before saving, and the form then holds the new series', async ({ page }) => {
  const made: string[] = [];
  try {
    await signIn(page, 'Bob');
    const old = await makeSeries(page, {
      resource: 'Microscope 2',
      start: '2027-07-13T08:00:00Z', // Tuesdays 10:00 to 11:00 in Berlin
      end: '2027-07-13T09:00:00Z',
      rule: 'FREQ=WEEKLY;COUNT=4',
      description: 'Twice a week from now on',
    });
    made.push(old.id);
    await openLab(page, week('2027-07-12'), 'Bob');
    // Without the live stream, only the view's reload after the save can show the new dates.
    await page.locator('os-timeline').evaluate((element) => element.setAttribute('live', 'off'));
    await expect(treeRows(page).first()).toBeVisible();
    const first = old.bookings[0];
    if (!first) throw new Error('no occurrence');
    const form = await openForm(page, await bar(page, first, 'Microscope 2'));
    await formField(form, 'edit-series').click();
    await expect(form.locator('h2')).toHaveText('Edit the series');
    const choice = repeat(form);
    await expect(choice.note).toBeHidden();
    await choice.day('TH').check();
    await expect(choice.note).toHaveText(
      'Saving ends this series before its next date and starts a new series there with the new schedule.',
    );
    const written = nextSeriesWrite(page, 'PATCH');
    await formField(form, 'save').click();
    const response = await written;
    expect(response.status(), await response.text()).toBe(200);
    const fresh = (await response.json()) as SeriesWrite;
    made.push(fresh.id);
    expect(fresh.id).not.toBe(old.id);
    expect(fresh.bookings.map((item) => item.start.slice(0, 10))).toEqual([
      '2027-07-13',
      '2027-07-15',
      '2027-07-20',
      '2027-07-22',
    ]);
    await expect(sheet(page)).toHaveCount(0);
    expect((await page.request.get(`/scheduler/v1/series/${old.id}`)).status()).toBe(404); // nothing left in it

    // After the reload: the old bars are gone, Tuesday's and Thursday's new ones show.
    for (const gone of old.bookings) {
      await expect(page.locator(`os-timeline .b-sch-event-wrap[data-event-id="${gone.id}"]`)).toHaveCount(0);
    }
    const [tuesday, thursday] = fresh.bookings;
    if (!tuesday || !thursday) throw new Error('no new occurrences');
    await expect(await bar(page, tuesday, 'Microscope 2')).toBeVisible();
    await expect(await bar(page, thursday, 'Microscope 2')).toBeVisible();
  } finally {
    await cleanUp(page, { series: made });
  }
});

test('a rule the choices can’t show stays text, and a description change doesn’t send it', async ({ page }) => {
  let made: string[] = [];
  try {
    await signIn(page, 'Bob');
    const monthly = await makeSeries(page, {
      resource: 'Microscope 2',
      start: '2027-08-02T08:00:00Z', // the first Monday of the month, 10:00 to 11:00 in Berlin
      end: '2027-08-02T09:00:00Z',
      rule: 'FREQ=MONTHLY;COUNT=3;BYDAY=MO;BYSETPOS=1',
      description: 'First Monday service',
    });
    made = [monthly.id];
    await openLab(page, week('2027-08-02'), 'Bob');
    const first = monthly.bookings[0];
    if (!first) throw new Error('no occurrence');
    const form = await openForm(page, await bar(page, first, 'Microscope 2'));
    await formField(form, 'edit-series').click();
    const choice = repeat(form);
    await expect(choice.kind).toHaveValue('rule');
    await expect(choice.rule).toHaveValue(monthly.rule);
    await expect(choice.count).toBeHidden();
    await formField(form, 'description').fill('First Monday service, both lenses');
    const sent = page.waitForRequest(
      (request) => request.method() === 'PATCH' && !new URL(request.url()).searchParams.has('dry_run'),
    );
    const written = nextSeriesWrite(page, 'PATCH');
    await formField(form, 'save').click();
    expect((await sent).postDataJSON()).toEqual({
      description: 'First Monday service, both lenses',
      on_conflict: 'fail',
    });
    const saved = (await (await written).json()) as SeriesWrite;
    expect([saved.id, saved.rule]).toEqual([monthly.id, monthly.rule]);
  } finally {
    await cleanUp(page, { series: made });
  }
});

test('Delete the series asks first: Back keeps it, Delete removes its dates', async ({ page }) => {
  let made: string[] = [];
  try {
    await signIn(page, 'Bob');
    const weekly = await makeSeries(page, {
      resource: 'Microscope 1',
      start: '2027-08-18T08:00:00Z', // Wednesdays 10:00 to 11:00 in Berlin
      end: '2027-08-18T09:00:00Z',
      rule: 'FREQ=WEEKLY;COUNT=3',
      description: 'Short course',
    });
    made = [weekly.id];
    await openLab(page, week('2027-08-16'), 'Bob');
    const first = weekly.bookings[0];
    if (!first) throw new Error('no occurrence');
    const form = await openForm(page, await bar(page, first, 'Microscope 1'));
    await formField(form, 'edit-series').click();
    await expect(formField(form, 'delete')).toBeHidden(); // the booking's Delete is the occurrence's
    const dialog = form.locator('dialog.os-dialog');

    await formField(form, 'delete-series').click();
    await expect(dialog).toContainText('Delete the series and its dates that haven’t started?');
    await dialog.getByRole('button', { name: 'Back' }).click();
    await expect(dialog).toHaveCount(0);
    expect(await seriesBookings(page, weekly.id)).toHaveLength(3);

    await formField(form, 'delete-series').click();
    const deleted = nextSeriesWrite(page, 'DELETE');
    await dialog.getByRole('button', { name: 'Delete the series' }).click();
    expect((await deleted).status()).toBe(204);
    await expect(sheet(page)).toHaveCount(0);
    await expect(events(page).first()).toContainText(`os-series-deleted  ${weekly.id}`);
    await expect(page.locator(`os-timeline .b-sch-event-wrap[data-event-id="${first.id}"]`)).toHaveCount(0);
    expect(await seriesBookings(page, weekly.id)).toEqual([]);
  } finally {
    await cleanUp(page, { series: made });
  }
});

test('Cancel the series asks for a comment under a button that says so, and says unsaved changes go', async ({
  page,
}) => {
  let made: string[] = [];
  try {
    await signIn(page, 'Bob');
    const weekly = await makeSeries(page, {
      resource: 'Microscope 1',
      start: '2027-08-26T08:00:00Z', // Thursdays 10:00 to 11:00 in Berlin
      end: '2027-08-26T09:00:00Z',
      rule: 'FREQ=WEEKLY;COUNT=2',
      description: 'Evening course',
    });
    made = [weekly.id];
    await openLab(page, week('2027-08-23'), 'Bob');
    const first = weekly.bookings[0];
    if (!first) throw new Error('no occurrence');
    const form = await openForm(page, await bar(page, first, 'Microscope 1'));
    await formField(form, 'edit-series').click();
    const dialog = form.locator('dialog.os-comment');

    await formField(form, 'cancel-series').click();
    await expect(dialog.locator('h2')).toHaveText('Cancel the series’ dates that haven’t started?');
    await expect(dialog.locator('.os-comment-confirm')).toHaveText('Cancel the series');
    await expect(dialog.locator('.os-comment-note')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Back' }).click();

    await formField(form, 'description').fill('Evening course, room 2');
    await formField(form, 'cancel-series').click();
    await expect(dialog.locator('.os-comment-note')).toHaveText('Your unsaved changes will be discarded.');
    await dialog.getByRole('button', { name: 'Back' }).click();
    await expect(formField(form, 'description')).toHaveValue('Evening course, room 2');
  } finally {
    await cleanUp(page, { series: made });
  }
});

test('Dana, a viewer, sees an occurrence and its series read-only, without the series’ buttons', async ({ page }) => {
  let made: string[] = [];
  try {
    await signIn(page, 'Bob');
    const weekly = await makeSeries(page, {
      resource: 'Microscope 2',
      start: '2027-09-07T08:00:00Z', // Tuesdays 10:00 to 11:00 in Berlin
      end: '2027-09-07T09:00:00Z',
      rule: 'FREQ=WEEKLY;COUNT=2',
      description: 'Visible to viewers',
    });
    made = [weekly.id];
    await openLab(page, week('2027-09-06'), 'Dana');
    const first = weekly.bookings[0];
    if (!first) throw new Error('no occurrence');
    const form = await openForm(page, await bar(page, first, 'Microscope 2'));
    await expect(formField(form, 'description')).toHaveJSProperty('readOnly', true);
    await expect(formField(form, 'save')).toBeHidden();
    await formField(form, 'edit-series').click();
    await expect(form.locator('h2')).toHaveText('Edit the series');
    await expect(formField(form, 'description')).toHaveJSProperty('readOnly', true);
    await expect(repeat(form).kind).toBeDisabled();
    await expect(formField(form, 'save')).toBeHidden();
    for (const name of ['approve-series', 'decline-series', 'cancel-series', 'delete-series']) {
      await expect(formField(form, name)).toBeHidden();
    }
  } finally {
    await cleanUp(page, { series: made });
  }
});

test.describe('in a browser east of UTC', () => {
  test.use({ timezoneId: 'Europe/Berlin' });

  test('a whole day drawn on a Tuesday repeats on Tuesdays, and monthly on its own day', async ({ page }) => {
    await openLab(page, week('2027-10-11'), 'Bob', 'Vacation');
    const tuesday = await dayStart(page, 'Tu 12');
    const y = (await center(await row(page, 'Bob'))).y;
    await drag(page, { x: tuesday + 10 * (100 / 24), y }, { x: tuesday + 14 * (100 / 24), y });
    const form = sheetForm(page);
    await expect(form.locator('h2')).toHaveText('New booking');
    await expect(form.locator('.osf-time[data-edge="start"] .osf-date input')).toHaveValue('10/12/2027');
    const choice = repeat(form);
    await choice.kind.selectOption('weekly');
    await expect(choice.day('TU')).toBeChecked();
    await expect(choice.day('MO')).not.toBeChecked();
    await choice.kind.selectOption('monthly');
    await expect(formField(form, 'repeat-month-day')).toHaveValue('12');
    await formField(form, 'close').click();
    await discardChanges(page);
    await expect(sheet(page)).toHaveCount(0);
  });
});
