/**
 * `<os-booking-form>` end to end (M5 spec §4, part A's walk-through §2): what the API says each user may do; a vacation
 * drawn by Bob that waits for approval; a conflict shown before saving; the demo UI plugin's field editor and the
 * form without it; "Confirm now"; a read-only form; a booking changed elsewhere while its form is open; private
 * fields a planner may not see; and a display zone other than the workspace's. Each test books in a week of March or
 * April 2027, which no other test uses.
 */
import { type APIRequestContext, type APIResponse, expect, test } from '@playwright/test';
import {
  type Booking,
  bar,
  booking,
  center,
  create,
  DAY,
  dayStart,
  drag,
  formField,
  formLines,
  HOUR,
  items,
  nextWrite,
  open,
  openForm,
  PROJECTS_ROWS,
  pick,
  row,
  rowId,
  saveForm,
  sheetForm,
  showWorkspace,
  stillCenter,
  THIS_WEEK,
  toast,
  treeRows,
  VACATION_ROWS,
  when,
  workspaceId,
} from './helpers';

const week = (monday: string) => `locale=en&view=week&date=${monday}`;
const ACTIONS = ['book', 'book_others', 'approve', 'override', 'admin'];

interface WorkspacePage {
  items: { id: string; name: string }[];
  actions: Record<string, string[]>;
}

/** A booking as the API answers it, with its custom fields. */
type Stored = Booking & { fields: Record<string, unknown> };

async function json<T>(answer: Promise<APIResponse>, status = 200): Promise<T> {
  const response = await answer;
  expect(response.status(), await response.text()).toBe(status);
  return (await response.json()) as T;
}

/** Signs `user` in for the page's requests, and for the page once it loads again. */
async function signInAs(request: APIRequestContext, user: string): Promise<void> {
  expect((await request.post('/demo/logout')).status()).toBe(204);
  expect((await request.post('/demo/login', { data: { user } })).status()).toBe(204);
}

function instants(booking: { start: string; end: string }): [string, string] {
  return [new Date(booking.start).toISOString(), new Date(booking.end).toISOString()];
}

/** The months the tests book in, which the sample data leaves empty. */
const MONTHS = [
  ['2027-02-28T00:00:00Z', '2027-05-01T00:00:00Z'],
  ['2028-02-01T00:00:00Z', '2028-03-01T00:00:00Z'],
] as const;

// Each test finds its week empty, also when it has run before on the same server (`--repeat-each`).
test.beforeEach(async ({ request }) => {
  expect((await request.post('/demo/login', { data: { user: 'alice' } })).status()).toBe(204);
  const { items: workspaces } = await json<WorkspacePage>(request.get('/scheduler/v1/workspaces?limit=100'));
  for (const { id } of workspaces) {
    for (const [from, to] of MONTHS) {
      const window = `workspace_id=${id}&from=${from}&to=${to}&limit=500`;
      const { items: left } = await json<{ items: Booking[] }>(request.get(`/scheduler/v1/bookings?${window}`));
      for (const booked of left) {
        expect((await request.delete(`/scheduler/v1/bookings/${booked.id}`)).status()).toBe(204);
      }
    }
  }
});

test('the API says who is signed in, and what each user may do in each workspace', async ({ page }) => {
  await open(page, THIS_WEEK, 'Bob');
  const me = await json<{ user: { id: string; display_name: string } }>(page.request.get('/scheduler/v1/me'));
  expect(me.user).toMatchObject({ id: 'bob', display_name: 'Bob' });
  const bobs = await json<WorkspacePage>(page.request.get('/scheduler/v1/workspaces?include=actions&limit=100'));
  const names = bobs.items.map((workspace) => workspace.name);
  expect(names).toEqual(expect.arrayContaining(['Vacation', 'Lab equipment', 'On-call']));
  expect(names).not.toContain('Projects'); // Bob has no role there
  expect(bobs.actions[await workspaceId(page, 'Vacation')]).toContain('book');
  // Bob approves (and hands loans over) only in Loans, where he's the approver (M8 part D's demo).
  for (const workspace of bobs.items) {
    const approves = bobs.actions[workspace.id]?.includes('approve');
    expect([workspace.name, approves]).toEqual([workspace.name, workspace.name === 'Loans']);
  }

  await signInAs(page.request, 'alice');
  const alices = await json<WorkspacePage>(page.request.get('/scheduler/v1/workspaces?include=actions&limit=100'));
  expect(alices.items.map((workspace) => workspace.name)).toContain('Projects');
  for (const workspace of alices.items) expect(alices.actions[workspace.id]).toEqual(expect.arrayContaining(ACTIONS));
});

test('Bob draws two days of vacation: the form offers half days, says what they use of his leave, and sends a request', async ({
  page,
}) => {
  await open(page, week('2027-03-01'), 'Bob');
  await showWorkspace(page, 'Vacation', VACATION_ROWS);
  const monday = await dayStart(page, 'Mo 01');
  const y = (await center(await row(page, 'Bob'))).y;
  await drag(page, { x: monday + 3 * HOUR, y }, { x: monday + DAY + 21 * HOUR, y }); // Monday and Tuesday

  const form = sheetForm(page);
  await expect(form.locator('h2')).toHaveText('New booking');
  await expect(form.locator('select[name="type"] option:checked')).toHaveText('Vacation');
  const [start, end] = [when(form, 'start'), when(form, 'end')];
  await expect(start.date).toHaveValue('03/01/2027');
  await expect(start.half).toHaveValue('am');
  await expect(end.date).toHaveValue('03/02/2027');
  await expect(end.half).toHaveValue('pm');
  await expect(formLines(form)).toHaveText([
    /^Uses 2 days of Annual leave for Bob \(Jan 1, 2027 – Dec 31, 2027\): [\d.]+ days left after this booking$/,
  ]);
  await expect(formField(form, 'save')).toHaveText('Send request');
  await formField(form, 'description').fill('Two days in March');
  const saved = await saveForm(form, 'POST');

  expect(saved.status).toBe('requested');
  expect(instants(saved)).toEqual(['2027-02-28T23:00:00.000Z', '2027-03-02T23:00:00.000Z']); // Berlin midnights
  await expect((await bar(page, saved, 'Bob')).locator('.b-sch-event')).toHaveClass(/os-pending/);
});

test('Bob books both microscopes at once: the form shows the conflict before he saves, saves once the time is free, and tells the page what it books', async ({
  page,
}) => {
  await open(page, week('2027-03-08'), 'Bob');
  const calibration = await create(page, {
    workspace: 'Lab equipment',
    type: 'Booking',
    resource: 'Microscope 1',
    start: '2027-03-09T08:00:00Z', // Tuesday 9:00 to 11:00 in Berlin
    end: '2027-03-09T10:00:00Z',
    description: 'Calibration',
  });
  await page.reload(); // the lab is the workspace on show: load it again with the new booking
  await expect(treeRows(page).first()).toBeVisible();
  const box = await (await bar(page, calibration, 'Microscope 1')).boundingBox();
  if (!box) throw new Error('no calibration bar');
  const nine = box.x;
  const y = (await center(await row(page, 'Microscope 2'))).y;
  await page.evaluate(() => {
    const seen: unknown[] = [];
    (window as unknown as { drafts: unknown[] }).drafts = seen;
    window.addEventListener('os-draft-change', (event) => seen.push((event as CustomEvent).detail));
  });
  await drag(page, { x: nine + 1.25 * HOUR, y }, { x: nine + 2.25 * HOUR, y });

  const form = sheetForm(page);
  const start = when(form, 'start');
  await expect(start.hour).toHaveValue('10'); // 10:00 to 11:00, on the lab's 30-minute grid
  await expect(pick(form, 'Microscope 2')).toBeChecked();
  await pick(form, 'Microscope 1').check();
  await expect(formLines(form).first()).toContainText('Microscope 1 is already booked');
  await expect(formLines(form).nth(1)).toContainText('Calibration'); // the booking in the way, which Bob may see
  const checked = page.waitForResponse((response) => response.url().includes('dry_run'));
  await start.hour.click();
  await start.hour.press('ArrowUp'); // 11:00, when the calibration is over; the end follows to 11:30
  await expect(start.hour).toHaveValue('11');
  expect((await checked).ok()).toBe(true);
  await expect(formLines(form)).toHaveCount(0);
  const saved = await saveForm(form, 'POST');

  const both = [await rowId(page, 'Microscope 1'), await rowId(page, 'Microscope 2')];
  // os-draft-change: Microscope 2 alone first, then both; once each, not on every keystroke.
  const drafts = (await page.evaluate(() => (window as unknown as { drafts: unknown[] }).drafts)) as {
    bookingType: string | null;
    resources: string[];
  }[];
  expect(drafts.map((draft) => draft.resources)).toEqual([[both[1]], [both[1], both[0]]]);
  expect(drafts[0]?.bookingType).toBeTruthy();
  expect(saved.resources.map((share) => share.resource_id).sort()).toEqual(both.sort());
  await expect(await bar(page, saved, 'Microscope 1')).toBeVisible();
  await expect(await bar(page, saved, 'Microscope 2')).toBeVisible();
});

test('Alice books Bob at 40 % with a ticket through the UI plugin, and the form without the plugin keeps it', async ({
  page,
}) => {
  await open(page, week('2027-03-15'));
  await showWorkspace(page, 'Projects', PROJECTS_ROWS);
  const monday = await dayStart(page, 'Mo 15');
  const y = (await center(await row(page, 'Bob'))).y;
  await drag(page, { x: monday + 6 * HOUR, y }, { x: monday + 2 * DAY + 18 * HOUR, y }); // Monday to Wednesday

  const form = sheetForm(page);
  await expect(form.locator('select[name="type"] option:checked')).toHaveText('Allocation');
  await formField(form, 'amount').fill('40');
  // The wheel scrolls; it doesn't change the number under the pointer.
  await formField(form, 'amount').hover();
  await page.mouse.wheel(0, 120);
  await expect(formField(form, 'amount')).not.toBeFocused();
  await expect(formField(form, 'amount')).toHaveValue('40');
  const ticketRow = form.locator('.osf-field[data-key="ticket"]');
  const ticket = ticketRow.locator('input');
  await expect(ticket).toHaveAttribute('placeholder', 'ABC-123');
  await ticket.pressSequentially('apo');
  await expect(ticket).toHaveValue('APO'); // upper-cased as typed
  await expect(ticketRow.locator('.osf-error')).toHaveText('A ticket looks like ABC-123'); // under its field
  await ticket.pressSequentially('-40');
  await expect(ticketRow.locator('.osf-error')).toBeHidden();
  const saved = (await saveForm(form, 'POST')) as Stored;
  expect(saved.resources).toEqual([{ resource_id: await rowId(page, 'Bob'), amount: 40 }]);
  expect(saved.fields).toEqual({ ticket: 'APO-40' });

  await page.goto(`/?${week('2027-03-15')}&workspace=${await workspaceId(page, 'Projects')}&ui-plugins=off`);
  await expect(treeRows(page)).toHaveText(PROJECTS_ROWS);
  const again = await openForm(page, await bar(page, saved, 'Bob'));
  const fallback = again.locator('.osf-field[data-key="ticket"]');
  await expect(fallback.locator('input')).toHaveValue('"APO-40"'); // the value as JSON
  await expect(fallback).toContainText('isn’t installed');
  await formField(again, 'description').fill('Still on APO-40');
  const edited = (await saveForm(again, 'PATCH')) as Stored;
  expect(edited.fields).toEqual({ ticket: 'APO-40' });
});

test('Alice books a vacation for Chris with "Confirm now", and Dana gets a read-only form', async ({ page }) => {
  await open(page, week('2027-03-22'));
  await showWorkspace(page, 'Vacation', VACATION_ROWS);
  const monday = await dayStart(page, 'Mo 22');
  const y = (await center(await row(page, 'Chris'))).y;
  await drag(page, { x: monday + 3 * HOUR, y }, { x: monday + 21 * HOUR, y });

  const form = sheetForm(page);
  await expect(formField(form, 'save')).toHaveText('Send request');
  await expect(form.locator('.osf-read-only')).toBeHidden();
  await formField(form, 'confirm').check();
  await expect(formField(form, 'save')).toHaveText('Save');
  const saved = await saveForm(form, 'POST');
  expect(saved.status).toBe('confirmed');
  await expect((await bar(page, saved, 'Chris')).locator('.b-sch-event')).not.toHaveClass(/os-pending/);

  expect((await page.request.post('/demo/logout')).status()).toBe(204);
  await open(page, THIS_WEEK, 'Dana');
  await showWorkspace(page, 'Projects', PROJECTS_ROWS);
  const redesign = await booking(page, 'Projects', 'Website redesign'); // Chris's
  const readOnly = await openForm(page, await bar(page, redesign, 'Chris'));
  await expect(readOnly.locator('.osf-buttons button:visible')).toHaveText(['Close']);
  await expect(readOnly.locator('.osf-read-only')).toHaveText('You can’t change this booking.');
  await expect(formField(readOnly, 'type')).toBeDisabled();
  await expect(formField(readOnly, 'description')).toHaveJSProperty('readOnly', true);
});

test('a booking changed elsewhere while its form is open keeps what was typed, and saves on top of the change', async ({
  page,
}) => {
  await open(page, week('2027-03-29'));
  const session = await create(page, {
    workspace: 'Lab equipment',
    type: 'Booking',
    resource: 'Microscope 2',
    start: '2027-03-30T07:00:00Z', // Tuesday 9:00 to 11:00 in Berlin, in summer time
    end: '2027-03-30T09:00:00Z',
    description: 'Before',
  });
  await page.reload();
  await expect(treeRows(page).first()).toBeVisible();
  const form = await openForm(page, await bar(page, session, 'Microscope 2'));
  await formField(form, 'description').fill('Typed here');

  // Meanwhile, elsewhere, the end moves half an hour later.
  await json(
    page.request.patch(`/scheduler/v1/bookings/${session.id}`, {
      data: { end: '2027-03-30T09:30:00Z' },
      headers: { 'If-Match': `"${session.version}"` },
    }),
  );
  const refused = nextWrite(page, 'PATCH');
  await formField(form, 'save').click();
  expect((await refused).status()).toBe(412);
  await expect(formLines(form)).toContainText(['Someone else changed this booking meanwhile.']);
  await expect(formField(form, 'description')).toHaveValue('Typed here');
  const endClock = form.locator('.osf-time[data-edge="end"] .osf-clock bry-time input');
  await expect(endClock.nth(0)).toHaveValue('11');
  await expect(endClock.nth(1)).toHaveValue('30'); // their end

  const saved = await saveForm(form, 'PATCH');
  expect(saved.description).toBe('Typed here');
  expect(instants(saved)).toEqual(['2027-03-30T07:00:00.000Z', '2027-03-30T09:30:00.000Z']);
});

test('a planner who may not see private fields edits a booking without them, and what is in them stays', async ({
  page,
}) => {
  await open(page, THIS_WEEK); // as Alice, the owner
  const api = page.request;
  const workspace = await json<{ id: string }>(
    api.post('/scheduler/v1/workspaces', { data: { name: 'Z private fields', time_zone: 'Europe/Berlin' } }),
    201,
  );
  const laptops = (await items<{ name: string; resource_type_id: string }>(page, 'resources?limit=100')).find(
    (resource) => resource.name === 'Laptops',
  );
  if (!laptops) throw new Error('no Laptops');
  const room = await json<{ id: string }>(
    api.post('/scheduler/v1/resources', {
      data: { resource_type_id: laptops.resource_type_id, name: 'Audit kit', capacity: 1 },
    }),
    201,
  );
  try {
    await json(api.post(`/scheduler/v1/workspaces/${workspace.id}/nodes`, { data: { resource_id: room.id } }), 201);
    const type = await json<{ id: string }>(
      api.post('/scheduler/v1/booking-types', {
        data: {
          workspace_id: workspace.id,
          name: 'Audit',
          field_defs: [{ key: 'cost_center', label: 'Cost center', type: 'text', required: true, private: true }],
        },
      }),
      201,
    );
    const planner = (await items<{ id: string; preset: string | null }>(page, 'roles?limit=100')).find(
      (role) => role.preset === 'planner',
    );
    if (!planner) throw new Error('no planner preset');
    await json(
      api.post('/scheduler/v1/role-assignments', {
        data: { role_id: planner.id, principal: { kind: 'user', id: 'bob' }, workspace_id: workspace.id },
      }),
      201,
    );
    const audit = await json<Stored>(
      api.post('/scheduler/v1/bookings', {
        data: {
          booking_type_id: type.id,
          resources: [{ resource_id: room.id }],
          start: '2027-04-06T07:00:00Z',
          end: '2027-04-06T09:00:00Z',
          description: 'Audit',
          fields: { cost_center: 'CC-7' },
        },
      }),
      201,
    );

    await signInAs(api, 'bob'); // a planner here, without view_private
    const sent: unknown[] = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (request.method() === 'PATCH' && !url.searchParams.has('dry_run')) sent.push(request.postDataJSON());
    });
    await page.goto(`/demo/form?locale=en&workspace=${workspace.id}&booking=${audit.id}`);
    const form = page.locator('os-booking-form');
    await expect(formField(form, 'description')).toHaveValue('Audit');
    await expect(form.locator('.osf-field[data-key="cost_center"]')).toHaveCount(0);
    await formField(form, 'description').fill('Audit, second floor');
    await saveForm(form, 'PATCH');
    expect(sent).toEqual([{ description: 'Audit, second floor' }]);

    // A new booking shows its private fields: its creator is involved (M5 spec §6).
    await page.locator('#new').click();
    const fresh = page.locator('os-booking-form');
    await expect(fresh.locator('h2')).toHaveText('New booking');
    await pick(fresh, 'Audit kit').check();
    await formField(fresh, 'description').fill('A new audit');
    await expect(formField(fresh, 'save')).toBeDisabled(); // the cost center is required
    await fresh.locator('.osf-field[data-key="cost_center"] input').fill('CC-9');
    const created = await saveForm(fresh, 'POST');
    // Saved, the form edits it: its maker still sees the private field, so a second save keeps it.
    await expect(fresh.locator('.osf-field[data-key="cost_center"] input')).toHaveValue('CC-9');
    await formField(fresh, 'description').fill('A new audit, second floor');
    await saveForm(fresh, 'PATCH');

    await signInAs(api, 'alice');
    const kept = await json<Stored>(api.get(`/scheduler/v1/bookings/${audit.id}`));
    expect([kept.description, kept.fields]).toEqual(['Audit, second floor', { cost_center: 'CC-7' }]);
    expect((await json<Stored>(api.get(`/scheduler/v1/bookings/${created.id}`))).fields).toEqual({
      cost_center: 'CC-9',
    });
  } finally {
    await signInAs(api, 'alice');
    expect((await api.delete(`/scheduler/v1/workspaces/${workspace.id}`)).status()).toBe(204);
    expect((await api.delete(`/scheduler/v1/resources/${room.id}`)).status()).toBe(204);
  }
});

test('a required yes or no waits for an answer, which the keyboard gives, and No is one', async ({ page }) => {
  await open(page, THIS_WEEK);
  const api = page.request;
  const workspace = await json<{ id: string }>(
    api.post('/scheduler/v1/workspaces', { data: { name: 'Z yes or no', time_zone: 'Europe/Berlin' } }),
    201,
  );
  const alice = (await items<{ resource_type_id: string; name: string }>(page, 'resources?limit=100')).find(
    (resource) => resource.name === 'Alice',
  );
  if (!alice) throw new Error('no Alice');
  // Somebody new: the form starts now, when the sample people may be booked.
  const zoe = await json<{ id: string }>(
    api.post('/scheduler/v1/resources', { data: { resource_type_id: alice.resource_type_id, name: 'Zoe' } }),
    201,
  );
  try {
    await json(api.post(`/scheduler/v1/workspaces/${workspace.id}/nodes`, { data: { resource_id: zoe.id } }), 201);
    await json(
      api.post('/scheduler/v1/booking-types', {
        data: {
          workspace_id: workspace.id,
          name: 'Trip',
          field_defs: [{ key: 'insured', label: 'Insured', type: 'boolean', required: true }],
        },
      }),
      201,
    );
    await page.goto(`/demo/form?locale=en&workspace=${workspace.id}`);
    const form = page.locator('os-booking-form');
    const group = form.getByRole('radiogroup', { name: 'Insured' });
    const [yes, no] = [group.getByRole('radio', { name: 'Yes' }), group.getByRole('radio', { name: 'No' })];
    await pick(form, 'Zoe').check();
    await formField(form, 'description').fill('Unanswered');
    await expect(yes).not.toBeChecked();
    await expect(no).not.toBeChecked();
    await expect(group).toHaveAttribute('aria-required', 'true');
    await expect(formField(form, 'save')).toBeDisabled();
    await yes.focus();
    await page.keyboard.press('ArrowDown');
    await expect(no).toBeFocused();
    await expect(no).toBeChecked();
    const saved = (await saveForm(form, 'POST')) as Stored;
    expect(saved.fields).toEqual({ insured: false });
    // Opened again, the form shows the answer.
    await page.goto(`/demo/form?locale=en&workspace=${workspace.id}&booking=${saved.id}`);
    await expect(no).toBeChecked();
  } finally {
    expect((await api.delete(`/scheduler/v1/workspaces/${workspace.id}`)).status()).toBe(204);
    expect((await api.delete(`/scheduler/v1/resources/${zoe.id}`)).status()).toBe(204);
  }
});

test('in another time zone, a vacation shows the workspace’s days and saves its midnights, across the clock change', async ({
  page,
}) => {
  await open(page, `${week('2027-03-22')}&zone=America/New_York`);
  const vacation = await create(page, {
    workspace: 'Vacation',
    type: 'Vacation',
    resource: 'Alice',
    start: '2027-03-24T23:00:00Z', // Thursday and Friday in Berlin, in winter time
    end: '2027-03-26T23:00:00Z',
    description: 'Before the clock change',
    status: 'confirmed',
  });
  await showWorkspace(page, 'Vacation', VACATION_ROWS);
  const form = await openForm(page, await bar(page, vacation, 'Alice'));
  const end = when(form, 'end');
  await expect(when(form, 'start').date).toHaveValue('03/25/2027'); // Berlin's Thursday, not New York's Wednesday
  await expect(end.date).toHaveValue('03/26/2027');
  await expect(form.getByText('Times in Europe/Berlin')).toBeVisible();

  await end.date.press('Shift+ArrowUp');
  await end.date.press('Shift+ArrowUp');
  await end.date.press('Shift+ArrowUp'); // Monday, after the clocks go forward on Sunday
  await expect(end.date).toHaveValue('03/29/2027');
  await expect(end.date).toHaveAttribute('aria-label', 'End'); // its label stays when its value changes
  const saved = await saveForm(form, 'PATCH');
  expect(instants(saved)).toEqual(['2027-03-24T23:00:00.000Z', '2027-03-29T22:00:00.000Z']);
});

test('a refusal names whole and half days as the form does: the workspace’s, whatever zone the times are in', async ({
  page,
}) => {
  await open(page, THIS_WEEK);
  const api = page.request;
  const workspace = await json<{ id: string }>(
    api.post('/scheduler/v1/workspaces', { data: { name: 'Z half days', time_zone: 'Europe/Berlin' } }),
    201,
  );
  const alice = (await items<{ resource_type_id: string; name: string }>(page, 'resources?limit=100')).find(
    (resource) => resource.name === 'Alice',
  );
  if (!alice) throw new Error('no Alice');
  const yara = await json<{ id: string }>(
    api.post('/scheduler/v1/resources', { data: { resource_type_id: alice.resource_type_id, name: 'Yara' } }),
    201,
  );
  try {
    await json(api.post(`/scheduler/v1/workspaces/${workspace.id}/nodes`, { data: { resource_id: yara.id } }), 201);
    for (const [granularity, end, days] of [
      ['half_day', '2027-03-25T11:00:00Z', 'Mar 25, 2027, the morning'],
      ['day', '2027-03-26T23:00:00Z', 'Mar 25 – 26, 2027'],
    ] as const) {
      const type = await json<{ id: string }>(
        api.post('/scheduler/v1/booking-types', {
          data: { workspace_id: workspace.id, name: granularity, granularity },
        }),
        201,
      );
      const time = { booking_type_id: type.id, start: '2027-03-24T23:00:00Z', end };
      const taken = { ...time, resources: [{ resource_id: yara.id }] };
      const booked = await json<{ id: string }>(api.post('/scheduler/v1/bookings', { data: taken }), 201);
      await page.goto(`/demo/form?locale=en&workspace=${workspace.id}`);
      const form = page.locator('os-booking-form');
      await expect(formField(form, 'save')).toBeVisible();
      await form.evaluate((element: HTMLElement & { draft?: unknown }, draft) => {
        element.setAttribute('time-zone', 'America/New_York');
        element.draft = draft;
      }, taken);
      const line = formLines(form).filter({ hasText: 'Yara is already booked' });
      await expect(line).toContainText(new RegExp(`\\(${days.replace(/ /g, '\\s')}\\)`));
      expect((await api.delete(`/scheduler/v1/bookings/${booked.id}`)).status()).toBe(204);
    }

    // On the timeline too: Friday morning dropped on Thursday's.
    const booking = { workspace: 'Z half days', type: 'half_day', resource: 'Yara', description: '' };
    await create(page, { ...booking, start: '2027-03-24T23:00:00Z', end: '2027-03-25T11:00:00Z' });
    const friday = await create(page, { ...booking, start: '2027-03-25T23:00:00Z', end: '2027-03-26T11:00:00Z' });
    await page.goto(`/?${week('2027-03-22')}&zone=America/New_York`);
    await showWorkspace(page, 'Z half days', ['Yara']);
    const from = await stillCenter(page, await bar(page, friday, 'Yara'));
    const refused = nextWrite(page, 'PATCH');
    await drag(page, from, { x: from.x - DAY, y: from.y });
    expect((await refused).status()).toBe(409);
    await expect(toast(page)).toHaveText(/^Yara is already booked \(Mar 25, 2027, the morning\)\.$/);
  } finally {
    await signInAs(api, 'alice');
    expect((await api.delete(`/scheduler/v1/workspaces/${workspace.id}`)).status()).toBe(204);
    expect((await api.delete(`/scheduler/v1/resources/${yara.id}`)).status()).toBe(204);
  }
});

test('the form over a view asks each time after a save was refused, which takes the focus off its button', async ({
  page,
}) => {
  await open(page, week('2028-02-14'));
  await showWorkspace(page, 'Vacation', VACATION_ROWS);
  const vacation = await create(page, {
    workspace: 'Vacation',
    type: 'Vacation',
    resource: 'Alice',
    start: '2028-02-13T23:00:00Z', // Monday in Berlin
    end: '2028-02-15T23:00:00Z',
    description: 'Two days',
  });
  const form = await openForm(page, await bar(page, vacation, 'Alice'));
  await formField(form, 'description').fill('Three days');
  let answer = (): void => undefined;
  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route(`**/bookings/${vacation.id}*`, async (route) => {
    if (route.request().method() !== 'PATCH' || route.request().url().includes('dry_run=true')) return route.fallback();
    await answered;
    await route.fulfill({
      status: 409,
      contentType: 'application/problem+json',
      body: JSON.stringify({ status: 409, code: 'booking.overlap', detail: 'Overlaps', params: {} }),
    });
  });
  const question = page.locator('os-timeline dialog.os-dialog');
  await formField(form, 'save').click();
  for (const _ of [1, 2, 3]) await page.keyboard.press('Escape'); // while it saves, nothing
  await expect(question).toHaveCount(0);
  await expect(form).toBeVisible();
  answer();
  await expect(formField(form, 'save')).toBeEnabled();
  for (const _ of [1, 2, 3]) {
    await page.keyboard.press('Escape');
    await expect(question).toHaveText(/Discard your changes\?/);
    await page.keyboard.press('Escape');
    await expect(question).toHaveCount(0);
    await expect(formField(form, 'description')).toHaveValue('Three days');
  }
});

test('the form over a view asks before what was entered goes, and Escape in its lists and dialogs is theirs', async ({
  page,
}) => {
  await open(page, week('2028-02-07'));
  await showWorkspace(page, 'Vacation', VACATION_ROWS);
  const booked = {
    workspace: 'Vacation',
    type: 'Vacation',
    resource: 'Alice',
    start: '2028-02-06T23:00:00Z', // Monday in Berlin
    end: '2028-02-08T23:00:00Z',
    description: 'A long weekend',
  };
  const vacation = await create(page, { ...booked, status: 'confirmed' });
  const shown = await bar(page, vacation, 'Alice');
  const question = page.locator('os-timeline dialog.os-dialog');
  let form = await openForm(page, shown);
  const note = formField(form, 'description');
  // Nothing changed: it closes at once, and a list or a dialog of the form's takes the key for itself.
  const start = when(form, 'start').date;
  await start.press('Alt+ArrowDown');
  const calendar = page.locator('.b-date-picker:visible');
  await expect(calendar).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(calendar).toHaveCount(0);
  await expect(note).toBeVisible();
  await form.getByRole('button', { name: 'Cancel booking' }).click();
  const cancelling = page.getByRole('dialog', { name: 'Cancel this booking?' });
  await expect(cancelling).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(cancelling).toHaveCount(0);
  await expect(note).toBeVisible();
  await note.press('Escape');
  await expect(form).toHaveCount(0);

  form = await openForm(page, shown);
  await note.fill('A very long weekend');
  // As often as they press it: the browser would close the sheet itself at the second one in a row.
  for (const _ of [1, 2, 3]) {
    await page.keyboard.press('Escape');
    await expect(question).toHaveText(/Discard your changes\?/);
    await expect(question.getByRole('button', { name: 'Keep editing' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(question).toHaveCount(0);
    await expect(note).toBeFocused();
  }
  await formField(form, 'close').click();
  await question.getByRole('button', { name: 'Keep editing' }).click();
  await expect(note).toHaveValue('A very long weekend');
  await formField(form, 'close').click();
  await question.getByRole('button', { name: 'Discard' }).click();
  await expect(form).toHaveCount(0);
  expect((await page.request.delete(`/scheduler/v1/bookings/${vacation.id}`)).status()).toBe(204);
});

test('Escape with the focus on nothing is for the dialog on top: a second view’s form, or one the page opens', async ({
  page,
}) => {
  await open(page, week('2028-02-21'));
  await showWorkspace(page, 'Vacation', VACATION_ROWS);
  const vacation = await create(page, {
    workspace: 'Vacation',
    type: 'Vacation',
    resource: 'Alice',
    start: '2028-02-20T23:00:00Z', // Monday in Berlin
    end: '2028-02-22T23:00:00Z',
    description: 'Under a dialog',
    status: 'confirmed',
  });
  const [first, second] = ['os-timeline:not(#second)', 'os-timeline#second'];
  const pressOnPage = async () => {
    await page.evaluate(() => {
      let focused = document.activeElement;
      while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
      if (focused instanceof HTMLElement) focused.blur();
    });
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    await page.keyboard.press('Escape');
  };
  try {
    await openForm(page, await bar(page, vacation, 'Alice'));
    await page.locator(first).evaluate((view) => {
      const another = view.cloneNode() as HTMLElement;
      another.id = 'second';
      view.after(another);
    });
    await expect(page.locator(second).locator('.b-sch-event-wrap').first()).toBeAttached();
    await page
      .locator(second)
      .evaluate((view, id) => (view as unknown as { openBooking(id: string): void }).openBooking(id), vacation.id);
    await expect(sheetForm(page, second).locator('h2')).toBeVisible();
    await pressOnPage();
    await expect(sheetForm(page, second)).toHaveCount(0);
    await expect(sheetForm(page, first)).toHaveCount(1);

    await page.evaluate(() => {
      const dialog = document.createElement('dialog');
      dialog.id = 'pages-own';
      dialog.innerHTML = '<p>The page asks something.</p><button>Yes</button>';
      document.body.append(dialog);
      dialog.showModal();
    });
    const own = page.locator('#pages-own');
    await expect(own).toBeVisible();
    await pressOnPage();
    await expect(own).toBeHidden();
    await expect(sheetForm(page, first)).toHaveCount(1);
    await pressOnPage();
    await expect(sheetForm(page, first)).toHaveCount(0);
  } finally {
    expect((await page.request.delete(`/scheduler/v1/bookings/${vacation.id}`)).status()).toBe(204);
  }
});

test('an approver who may not approve their own booking sees the refusal under "Confirm now"', async ({ page }) => {
  await open(page, THIS_WEEK); // as Alice, the owner
  const api = page.request;
  const approver = (await items<{ id: string; preset: string | null }>(page, 'roles?limit=100')).find(
    (role) => role.preset === 'approver', // may approve others' bookings, not their own
  );
  if (!approver) throw new Error('no approver preset');
  const assignment = await json<{ id: string }>(
    api.post('/scheduler/v1/role-assignments', {
      data: {
        role_id: approver.id,
        principal: { kind: 'user', id: 'bob' },
        workspace_id: await workspaceId(page, 'Vacation'),
      },
    }),
    201,
  );
  try {
    expect((await api.post('/demo/logout')).status()).toBe(204);
    await open(page, week('2027-04-12'), 'Bob');
    await showWorkspace(page, 'Vacation', VACATION_ROWS);
    const monday = await dayStart(page, 'Mo 12');
    const y = (await center(await row(page, 'Bob'))).y;
    await drag(page, { x: monday + 3 * HOUR, y }, { x: monday + 21 * HOUR, y });
    const form = sheetForm(page);
    await expect(formField(form, 'save')).toHaveText('Send request');
    const checked = page.waitForResponse((response) => response.url().includes('dry_run'));
    await formField(form, 'confirm').check();
    expect((await checked).status()).toBe(403);
    const refusal = form.locator('.osf-confirm .osf-error');
    await expect(refusal).toHaveText(/permission/);
    await expect(formField(form, 'confirm')).toHaveAttribute('aria-invalid', 'true');
    const described = await formField(form, 'confirm').getAttribute('aria-describedby');
    expect(described).toBe(await refusal.getAttribute('id')); // read out with the checkbox
    await expect(formLines(form)).toHaveCount(0); // not among the other lines
    await formField(form, 'confirm').uncheck();
    await expect(refusal).toBeHidden();
    await formField(form, 'close').click();
  } finally {
    await signInAs(api, 'alice');
    expect((await api.delete(`/scheduler/v1/role-assignments/${assignment.id}`)).status()).toBe(204);
  }
});

test('the form names each control for assistive technology, and ties a field’s refusal to its editor', async ({
  page,
}) => {
  await open(page, THIS_WEEK); // as Alice, the owner
  const api = page.request;
  const workspace = await json<{ id: string }>(
    api.post('/scheduler/v1/workspaces', { data: { name: 'Z named controls', time_zone: 'Europe/Berlin' } }),
    201,
  );
  const laptops = (await items<{ name: string; resource_type_id: string }>(page, 'resources?limit=100')).find(
    (resource) => resource.name === 'Laptops',
  );
  if (!laptops) throw new Error('no Laptops');
  const kit = await json<{ id: string }>(
    api.post('/scheduler/v1/resources', {
      data: { resource_type_id: laptops.resource_type_id, name: 'Label kit', capacity: 1 },
    }),
    201,
  );
  try {
    await json(api.post(`/scheduler/v1/workspaces/${workspace.id}/nodes`, { data: { resource_id: kit.id } }), 201);
    await json(
      api.post('/scheduler/v1/booking-types', {
        data: {
          workspace_id: workspace.id,
          name: 'Labelled',
          field_defs: [
            { key: 'due', label: 'Due', type: 'date' },
            { key: 'ref', label: 'Reference', type: 'text' },
          ],
        },
      }),
      201,
    );
    // Every check refuses the reference, so its refusal shows under it.
    await page.route(/\/scheduler\/v1\/bookings\?dry_run=true/, (route) =>
      route.fulfill({
        status: 422,
        contentType: 'application/problem+json',
        body: JSON.stringify({
          type: 'about:blank',
          status: 422,
          title: 'Unprocessable',
          code: 'booking.invalid',
          detail: 'x',
          params: {},
          errors: [{ code: 'field.invalid', params: {}, path: ['fields', 'ref'] }],
        }),
      }),
    );
    await page.goto(`/demo/form?locale=en&workspace=${workspace.id}`);
    const form = page.locator('os-booking-form');
    await expect(form.locator('h2')).toHaveText('New booking');
    const start = form.locator('.osf-time[data-edge="start"]');
    const end = form.locator('.osf-time[data-edge="end"]');
    await expect(start.locator('.osf-date input')).toHaveAccessibleName('Start');
    await expect(start.locator('.osf-clock bry-time input').first()).toHaveAccessibleName(/^Start time .* hour\.$/);
    await expect(end.locator('.osf-date input')).toHaveAccessibleName('End');
    await expect(end.locator('.osf-clock bry-time input').first()).toHaveAccessibleName(/^End time .* hour\.$/);
    const due = form.locator('.osf-field[data-key="due"]');
    await expect(due.locator('input')).toHaveAccessibleName('Due');
    await expect(due.locator('[role="group"]')).toHaveAccessibleName('Due');

    await pick(form, 'Label kit').check();
    const ref = form.locator('.osf-field[data-key="ref"]');
    await ref.locator('input').fill('R-1');
    const error = ref.locator('.osf-error');
    await expect(error).toBeVisible();
    await expect(ref.locator('input')).toHaveAccessibleDescription((await error.textContent()) ?? '');
    await expect(ref.locator('input')).toHaveAttribute('aria-invalid', 'true');
    await page.unroute(/\/scheduler\/v1\/bookings\?dry_run=true/);
    await ref.locator('input').fill('R-2');
    await expect(error).toBeHidden();
    await expect(ref.locator('input')).not.toHaveAttribute('aria-invalid', 'true');
  } finally {
    expect((await api.delete(`/scheduler/v1/workspaces/${workspace.id}`)).status()).toBe(204);
    expect((await api.delete(`/scheduler/v1/resources/${kit.id}`)).status()).toBe(204);
  }
});
