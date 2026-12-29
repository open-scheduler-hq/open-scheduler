/** Leave's Settings (M10 spec §5.3): the leave types, the allowances per location and the leave year. */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { choose, mouse } from './controls';
import type { FakeRequest } from './fake-api';
import { json, refused } from './fake-api';
import {
  expectLeaveWords,
  HR,
  isDryRun,
  LEAVE_WORKSPACE,
  type LeaveWorld,
  leave,
  leaveWorld,
  SICK,
  TYPES,
  UNPAID,
  VACATION,
  VACATION_DAYS,
} from './leave';
import { BERLIN, MUNICH } from './people';
import { renderApp } from './render';

vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => () => <div data-testid={name} />;
  return { Timeline: view('timeline'), BookingList: view('list'), BookingForm: view('form'), Balances: view('b') };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div data-testid="calendar" /> }));

const DEFAULTS = '/api/v1/plugins/products/leave/defaults';
const both = [
  { quota_id: 'q-vacation', location_id: BERLIN, amount: 30 },
  { quota_id: 'q-vacation', location_id: MUNICH, amount: 28 },
];

function world(options: LeaveWorld = {}, defaults = both) {
  return leaveWorld({
    held: HR,
    ...options,
    more: { [`GET ${DEFAULTS}`]: () => json({ items: defaults }), ...options.more },
  });
}

const sent = (api: Pick<ReturnType<typeof leaveWorld>, 'requests'>) =>
  api.requests
    .filter((request) => request.method !== 'GET')
    .map((request: FakeRequest) => [request.method, request.path.replace('/api/v1', ''), request.body]);
const section = async (name: string) =>
  within((await screen.findByRole('heading', { level: 2, name })).closest('section') as HTMLElement);
const typeRow = async (name: string) =>
  within((await screen.findByRole('heading', { level: 3, name })).closest('li') as HTMLElement);
const edit = async (name: string) => {
  const row = await typeRow(name);
  fireEvent.click(row.getByRole('button', { name: `Edit ${name}` }));
  return within(await screen.findByRole('dialog', { name: `Edit ${name}` }));
};
const box = (scope: ReturnType<typeof within>, name: string | RegExp) =>
  scope.getByRole('checkbox', { name }) as HTMLInputElement;

const COUNTS = 'PUT /api/v1/plugins/products/leave/types/{booking_type_id}/allowance';
/** What the server answers when a change does nothing to leave that is booked. */
const NOTHING = { joins: null, leaves: [], over: [], deletes: [], expect: 'nothing' };
const TRAINING = { ...UNPAID, id: 't-training', name: 'Training' };
const TRAINING_DAYS = {
  ...VACATION_DAYS,
  id: 'q-training',
  name: 'Training',
  booking_type_ids: ['t-training'],
  allowance: 5,
  external_id: null,
  carry_over: null,
};
/** Without the questions what a change would do. */
const stored = (api: ReturnType<typeof leaveWorld>) =>
  sent({ requests: api.requests.filter((request) => !isDryRun(request)) });
const counts = (scope: ReturnType<typeof within>) => scope.getByLabelText('Counts against') as HTMLSelectElement;
const picked = (scope: ReturnType<typeof within>) => counts(scope).selectedOptions[0]?.textContent;
const offered = (scope: ReturnType<typeof within>) => [...counts(scope).options].map((option) => option.textContent);
const against = (scope: ReturnType<typeof within>, label: string) => {
  const option = [...counts(scope).options].find((item) => item.textContent === label);
  fireEvent.change(counts(scope), { target: { value: option?.value } });
};
const press = (scope: ReturnType<typeof within>, name: string) => fireEvent.click(scope.getByRole('button', { name }));

beforeEach(() => window.localStorage.clear());

describe('Leave types', () => {
  it('shows each with what holds for it', async () => {
    renderApp(
      '/o/a/leave/settings',
      world({ types: [...TYPES, { ...UNPAID, id: 't-old', name: 'Old', archived: true }] }),
    );
    expect(
      (await typeRow('Vacation')).getByText('Needs approval · Counts against Vacation days · Half days'),
    ).toBeTruthy();
    expect((await typeRow('Sick leave')).getByText('Half days · Private')).toBeTruthy();
    const old = await typeRow('Old');
    expect(old.getByText(/Archived/)).toBeTruthy();
    expect(old.getByRole('button', { name: 'Restore Old' })).toBeTruthy();
    expectLeaveWords(screen.getByRole('main'));
  });

  it('sends only what changed', async () => {
    const api = world({ more: { 'PATCH /api/v1/booking-types/{booking_type_id}': () => json(VACATION) } });
    renderApp('/o/a/leave/settings', api);
    const form = await edit('Vacation');
    fireEvent.change(form.getByLabelText('Name'), { target: { value: 'Holiday' } });
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(sent(api)).toEqual([['PATCH', '/booking-types/t-vacation', { name: 'Holiday' }]]);
  });

  it('keeps the last type that counts, and says why', async () => {
    const api = world({
      more: {
        [COUNTS]: () => refused(409, 'products.leave_last_counted_type'),
      },
    });
    renderApp('/o/a/leave/settings', api);
    const form = await edit('Vacation');
    against(form, 'No allowance');
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'At least one leave type has to count against the vacation allowance.',
    );
    // In the dialog, which stays open with what was picked.
    expect(form.getByRole('alert')).toBeTruthy();
    expect(picked(form)).toBe('No allowance');
    expectLeaveWords(document.body);
  });

  it('sends only the second half again when the first was saved', async () => {
    let name = 'Vacation';
    let busy = true;
    const types = () => [{ ...VACATION, name }, SICK, UNPAID];
    const api = world({
      more: {
        'GET /api/v1/booking-types': () => json({ items: types(), next_cursor: null }),
        'PATCH /api/v1/booking-types/{booking_type_id}': () => {
          name = 'Holiday';
          return json(types()[0]);
        },
        [COUNTS]: (request) => (busy && !isDryRun(request) ? refused(503, 'busy') : json(NOTHING)),
      },
    });
    renderApp('/o/a/leave/settings', api);
    const form = await edit('Vacation');
    fireEvent.change(form.getByLabelText('Name'), { target: { value: 'Holiday' } });
    against(form, 'No allowance');
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    // The list has the new name already, and the dialog what was typed, with the refusal.
    const again = within(await screen.findByRole('dialog', { name: 'Edit Holiday' }));
    expect((again.getByLabelText('Name') as HTMLInputElement).value).toBe('Holiday');
    expect(picked(again)).toBe('No allowance');
    expect(again.getByRole('alert')).toBeTruthy();
    busy = false;
    fireEvent.click(again.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(stored(api).map(([method, , body]) => [method, body])).toEqual([
      ['PATCH', { name: 'Holiday' }],
      ['PUT', { quota_id: null, own: null, delete_unused: false, expect: 'nothing' }],
      ['PUT', { quota_id: null, own: null, delete_unused: false, expect: 'nothing' }],
    ]);
  });

  it('stays the dialog of its type when that is gone from the list after a refusal', async () => {
    let gone = false;
    const api = world({
      more: {
        'GET /api/v1/booking-types': () =>
          json({ items: gone ? [SICK, UNPAID] : [VACATION, SICK, UNPAID], next_cursor: null }),
        [COUNTS]: (request) => {
          if (isDryRun(request)) return json(NOTHING);
          gone = true;
          return refused(404, 'not_found');
        },
      },
    });
    renderApp('/o/a/leave/settings', api);
    const form = await edit('Vacation');
    against(form, 'No allowance');
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(document.querySelector('[data-row="t-vacation"]')).toBeNull());
    expect(screen.getByRole('dialog', { name: 'Edit Vacation' })).toBeTruthy();
    expect(within(screen.getByRole('dialog')).getByRole('alert')).toBeTruthy();
  });

  it('gives a type that needs approval now the steps the others have, and a private one its label', async () => {
    const api = world({
      types: [VACATION, { ...SICK, privacy: 'public', private_label: '' }],
      more: { 'PATCH /api/v1/booking-types/{booking_type_id}': () => json(SICK) },
    });
    renderApp('/o/a/leave/settings', api);
    const form = await edit('Sick leave');
    fireEvent.click(box(form, 'Needs approval'));
    fireEvent.click(box(form, /^Private/));
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    await screen.findByText('Saved.');
    expect(sent(api)).toEqual([
      [
        'PATCH',
        '/booking-types/t-sick',
        {
          approval: 'required',
          approval_stages: VACATION.approval_stages,
          privacy: 'private',
          private_label: 'Away',
        },
      ],
    ]);
  });

  it('gives the manager and then HR when no other type needs approval', async () => {
    const api = world({
      types: [{ ...VACATION, approval: 'none', approval_stages: [] }, SICK],
      more: { 'PATCH /api/v1/booking-types/{booking_type_id}': () => json(VACATION) },
    });
    renderApp('/o/a/leave/settings', api);
    const form = await edit('Vacation');
    fireEvent.click(box(form, 'Needs approval'));
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    await screen.findByText('Saved.');
    expect(sent(api)[0]?.[2]).toEqual({
      approval: 'required',
      approval_stages: [
        { key: 'manager', label: 'Manager', approvers: { field: 'manager' } },
        { key: 'hr', label: 'HR', approvers: { permission: 'booking.approve' } },
      ],
    });
  });

  it('says how many requests wait when approval is turned off, and that they stay waiting', async () => {
    const waiting = (id: string, type: string, series: string | null = null) =>
      leave('p-ben', '2027-01-18T23:00:00Z', '2027-01-19T23:00:00Z', {
        id,
        status: 'requested',
        approval_stage: 'manager',
        booking_type_id: type,
        series_id: series,
      });
    const api = world({
      // Two of Vacation's: one alone, and a series of two dates; one of Unpaid leave's.
      bookings: [
        waiting('b-1', 't-vacation'),
        waiting('b-2', 't-vacation', 's-1'),
        waiting('b-3', 't-vacation', 's-1'),
        waiting('b-4', 't-unpaid'),
      ],
      more: { 'PATCH /api/v1/booking-types/{booking_type_id}': () => json({ ...VACATION, approval: 'none' }) },
    });
    renderApp('/o/a/leave/settings', api);
    const form = await edit('Vacation');
    const said = '2 requests for this leave type are waiting. They stay waiting until they’re approved or declined.';
    await waitFor(() => expect(api.requests.some((request) => request.query.get('status') === 'requested')).toBe(true));
    expect(form.queryByText(said)).toBeNull();
    fireEvent.click(box(form, 'Needs approval'));
    expect(await form.findByText(said)).toBeTruthy();
    fireEvent.click(box(form, 'Needs approval'));
    expect(form.queryByText(said)).toBeNull();
    fireEvent.click(box(form, 'Needs approval'));
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved. 2 requests still wait until they’re approved or declined.')).toBeTruthy();
    expect(sent(api)).toEqual([['PATCH', '/booking-types/t-vacation', { approval: 'none' }]]);
    const asked = api.requests.find((request) => request.query.get('status') === 'requested');
    expect(asked?.query.get('workspace_id')).toBe(LEAVE_WORKSPACE);
  });

  it('says nothing of waiting requests when none waits, or for a type that needs no approval', async () => {
    const api = world({
      more: { 'PATCH /api/v1/booking-types/{booking_type_id}': () => json({ ...VACATION, approval: 'none' }) },
    });
    renderApp('/o/a/leave/settings', api);
    const form = await edit('Vacation');
    fireEvent.click(box(form, 'Needs approval'));
    await waitFor(() => expect(api.requests.some((request) => request.query.get('status') === 'requested')).toBe(true));
    expect(form.queryByText(/waiting/)).toBeNull();
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved.')).toBeTruthy();
    // Sick leave needs no approval: nothing waits for it, so nothing is read.
    const reads = api.requests.length;
    await edit('Sick leave');
    expect(api.requests.slice(reads).some((request) => request.query.get('status') === 'requested')).toBe(false);
  });

  it('says in German how many wait', async () => {
    const api = world({
      language: 'de',
      bookings: [leave('p-ben', '2027-01-18T23:00:00Z', '2027-01-19T23:00:00Z', { status: 'requested' })],
    });
    renderApp('/o/a/leave/settings', api);
    const row = within(
      (await screen.findByRole('heading', { level: 3, name: 'Vacation' })).closest('li') as HTMLElement,
    );
    fireEvent.click(row.getByRole('button', { name: 'Vacation bearbeiten' }));
    const form = within(await screen.findByRole('dialog', { name: 'Vacation bearbeiten' }));
    fireEvent.click(box(form, 'Mit Genehmigung'));
    expect(
      await form.findByText(
        'Ein Antrag für diese Abwesenheitsart wartet. Er wartet weiter, bis er genehmigt oder abgelehnt wird.',
      ),
    ).toBeTruthy();
    expectLeaveWords(document.body);
  });

  it('says that HR approves what managers can’t see', async () => {
    renderApp('/o/a/leave/settings', leaveWorld({ held: HR, types: [VACATION, { ...SICK, approval: 'required' }] }));
    const form = await edit('Vacation');
    const said = 'Managers can’t see private leave, so HR approves it.';
    expect(form.queryByText(said)).toBeNull();
    fireEvent.click(form.getByLabelText('Private'));
    expect(form.getByText(said)).toBeTruthy();
    fireEvent.click(form.getByLabelText('Needs approval'));
    expect(form.queryByText(said)).toBeNull();
    const sick = (await screen.findByRole('heading', { name: 'Sick leave', hidden: true })).closest(
      'li',
    ) as HTMLElement;
    expect(sick.textContent).toContain('Only HR approves');
  });

  it('adds one in a single request', async () => {
    const types = [...TYPES];
    const api = world({
      more: {
        'GET /api/v1/booking-types': () => json({ items: types, next_cursor: null }),
        'POST /api/v1/plugins/products/leave/types': () => {
          const made = { ...UNPAID, id: 't-parental', name: 'Parental leave' };
          types.push(made);
          return json(made, 201);
        },
      },
    });
    renderApp('/o/a/leave/settings', api);
    fireEvent.click(await screen.findByRole('button', { name: 'Add a leave type' }));
    const form = within(await screen.findByRole('dialog', { name: 'Add a leave type' }));
    fireEvent.change(form.getByLabelText('Name'), { target: { value: 'Parental leave' } });
    fireEvent.click(box(form, 'Half days'));
    fireEvent.click(form.getByRole('button', { name: 'Add' }));
    const row = await typeRow('Parental leave');
    await waitFor(() => expect(document.activeElement).toBe(row.getByRole('button', { name: 'Edit Parental leave' })));
    expect(screen.getByText('Saved.')).toBeTruthy();
    expect(sent(api)).toEqual([
      [
        'POST',
        '/plugins/products/leave/types',
        { name: 'Parental leave', allowance: null, approval: true, half_days: false, private: false },
      ],
    ]);
  });

  it('archives and restores', async () => {
    const api = world({ more: { 'PATCH /api/v1/booking-types/{booking_type_id}': () => json(UNPAID) } });
    renderApp('/o/a/leave/settings', api);
    fireEvent.click((await typeRow('Unpaid leave')).getByRole('button', { name: 'Archive Unpaid leave' }));
    await waitFor(() => expect(sent(api)).toEqual([['PATCH', '/booking-types/t-unpaid', { archived: true }]]));
  });
});

describe('What a leave type counts against', () => {
  const quotas = [VACATION_DAYS, TRAINING_DAYS];
  const types = [...TYPES, TRAINING];

  it('says which allowance each counts against', async () => {
    const both = { ...TRAINING_DAYS, id: 'q-both', name: 'Extra days', booking_type_ids: ['t-unpaid', 't-sick'] };
    renderApp('/o/a/leave/settings', world({ types, quotas: [...quotas, both, { ...both, id: 'q-3', name: 'More' }] }));
    expect((await typeRow('Vacation')).getByText(/Counts against Vacation days/)).toBeTruthy();
    expect((await typeRow('Training')).getByText(/Has an allowance of its own/)).toBeTruthy();
    expect((await typeRow('Unpaid leave')).getByText(/Counts against Extra days and More/)).toBeTruthy();
  });

  it('offers the allowances there are, a new one and none; its own stands for a new one', async () => {
    renderApp('/o/a/leave/settings', world({ types, quotas }));
    const vacation = await edit('Vacation');
    expect(offered(vacation)).toEqual(['Vacation days', 'Training', 'A new allowance of its own', 'No allowance']);
    expect(picked(vacation)).toBe('Vacation days');
    press(vacation, 'Cancel');
    const training = await edit('Training');
    expect(offered(training)).toEqual(['Vacation days', 'Training (its own)', 'No allowance']);
    expect(picked(training)).toBe('Training (its own)');
  });

  it('keeps what Advanced set until something else is picked', async () => {
    const quota = { ...TRAINING_DAYS, booking_type_ids: ['t-vacation', 't-training'] };
    const api = world({ types, quotas: [VACATION_DAYS, quota], more: { [COUNTS]: () => json(NOTHING) } });
    renderApp('/o/a/leave/settings', api);
    const form = await edit('Vacation');
    expect(picked(form)).toBe('As it is: Vacation days and Training');
    press(form, 'Save');
    await screen.findByText('Saved.');
    expect(sent(api)).toEqual([]);
    const again = await edit('Vacation');
    against(again, 'Vacation days');
    press(again, 'Save');
    await waitFor(() => expect(stored(api)).toHaveLength(1));
    expect(stored(api)[0]?.[2]).toEqual({ quota_id: 'q-vacation', own: null, delete_unused: false, expect: 'nothing' });
  });

  it('gives a type an allowance of its own, with a carry-over only when asked for', async () => {
    const api = world({ more: { [COUNTS]: () => json(NOTHING) } });
    renderApp('/o/a/leave/settings', api);
    const form = await edit('Unpaid leave');
    expect(form.queryByLabelText('Days a year')).toBeNull();
    against(form, 'A new allowance of its own');
    expect(form.getByText('This applies to the whole leave year, also to leave already booked.')).toBeTruthy();
    press(form, 'Save');
    expect(await form.findByText('Give a number from 0 to 1,000.')).toBeTruthy();
    expect(sent(api)).toEqual([]);
    fireEvent.change(form.getByLabelText('Days a year'), { target: { value: '5' } });
    expect(box(form, 'Carry over what is left to the next year').checked).toBe(false);
    press(form, 'Save');
    await screen.findByText('Saved.');
    const own = { name: 'Unpaid leave', amount: 5, carry_over: null };
    const body = { quota_id: null, own, delete_unused: false };
    // Nothing is booked for it, so nothing is asked.
    expect(sent(api).map(([, , sentBody]) => sentBody)).toEqual([
      { ...body, expect: null },
      { ...body, expect: 'nothing' },
    ]);
    expect(stored(api)[0]?.[1]).toBe('/plugins/products/leave/types/t-unpaid/allowance');
  });

  it('sends the cap and the expiry of a new type’s own allowance with it', async () => {
    const api = world({ more: { 'POST /api/v1/plugins/products/leave/types': () => json(TRAINING, 201) } });
    renderApp('/o/a/leave/settings', api);
    fireEvent.click(await screen.findByRole('button', { name: 'Add a leave type' }));
    const form = within(await screen.findByRole('dialog', { name: 'Add a leave type' }));
    fireEvent.change(form.getByLabelText('Name'), { target: { value: 'Training' } });
    expect(picked(form)).toBe('No allowance');
    against(form, 'A new allowance of its own');
    expect(form.queryByText(/already booked/)).toBeNull(); // nothing can be, for a new type
    fireEvent.change(form.getByLabelText('Days a year'), { target: { value: '5' } });
    fireEvent.click(box(form, 'Carry over what is left to the next year'));
    fireEvent.change(form.getByLabelText('At most'), { target: { value: '2' } });
    fireEvent.change(form.getByLabelText('Expires'), { target: { value: 'months' } });
    fireEvent.change(form.getByLabelText('Months'), { target: { value: '3' } });
    press(form, 'Add');
    await screen.findByText('Saved.');
    expect(sent(api)[0]?.[2]).toEqual({
      name: 'Training',
      allowance: { quota_id: null, own: { name: null, amount: 5, carry_over: { max: 2, expires_after: 'P3M' } } },
      approval: true,
      half_days: true,
      private: false,
    });
  });

  it('says what a change does to booked leave, and saves nothing on “Cancel”', async () => {
    const does = {
      joins: { name: 'Vacation days', unit: 'days', since: '2027-01-01', amount: 9.5, people: 2 },
      leaves: [],
      over: [
        { person_id: 'p-ben', name: 'Ben', since: '2027-01-01', until: '2027-12-31', amount: 1 },
        { person_id: 'p-ben', name: 'Ben', since: '2028-01-01', until: '2028-12-31', amount: 2 },
      ],
      deletes: [{ name: 'Training', unit: 'days', personal: 1, adjustments: 2, carried: 3.5 }],
      expect: 'all this',
    };
    const api = world({
      types,
      quotas,
      more: {
        [COUNTS]: () => json(does),
        'PATCH /api/v1/booking-types/{booking_type_id}': () => json({ ...TRAINING, name: 'Courses' }),
      },
    });
    renderApp('/o/a/leave/settings', api);
    const form = await edit('Training');
    fireEvent.change(form.getByLabelText('Name'), { target: { value: 'Courses' } });
    against(form, 'Vacation days');
    press(form, 'Save');
    const title = 'Change what Training counts against?';
    const question = within(await screen.findByRole('dialog', { name: title }));
    const said = [
      '“Vacation days” then counts 9.5 days more, for 2 people: what is booked or taken from Jan 1, 2027 on.',
      'More booked then than there is: Ben (1 day), Ben (2 days, leave year from Jan 1, 2028).',
      'Earlier leave years of “Vacation days” stay as they are.',
      'No leave type then counts against “Training”, so it is deleted, also for earlier leave years. The leave itself ' +
        'stays. One person’s own allowance goes with it. 2 adjustments go with it. 3.5 days carried over go with it.',
      'To keep its numbers, archive the leave type instead.',
    ];
    for (const text of said) expect(question.getByText(text)).toBeTruthy();
    expectLeaveWords(document.body);
    press(question, 'Cancel');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: title })).toBeNull());
    expect(stored(api)).toEqual([]);
    expect(picked(form)).toBe('Vacation days');
    await waitFor(() => expect(form.getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(false));
    press(form, 'Save');
    press(within(await screen.findByRole('dialog', { name: title })), 'Yes, change it');
    await screen.findByText('Saved.');
    expect(stored(api)).toEqual([
      ['PATCH', '/booking-types/t-training', { name: 'Courses' }],
      [
        'PUT',
        '/plugins/products/leave/types/t-training/allowance',
        { quota_id: 'q-vacation', own: null, delete_unused: false, expect: 'all this' },
      ],
    ]);
  });

  it('asks again when the change does something else by the time it is saved', async () => {
    const joins = { name: 'Vacation days', unit: 'days', since: '2027-01-01', amount: 2, people: 1 };
    let amount = 2;
    const does = () => ({ ...NOTHING, joins: { ...joins, amount }, expect: `${amount} days` });
    const api = world({
      types,
      quotas,
      more: {
        [COUNTS]: (request) => {
          if (isDryRun(request)) return json(does());
          if (amount < 4) {
            amount += 1; // somebody asks for a day more
            return refused(409, 'products.leave_counts_changed');
          }
          return json(does());
        },
        'PATCH /api/v1/booking-types/{booking_type_id}': () => json({ ...UNPAID, name: 'Unpaid' }),
      },
    });
    renderApp('/o/a/leave/settings', api);
    const form = await edit('Unpaid leave');
    fireEvent.change(form.getByLabelText('Name'), { target: { value: 'Unpaid' } });
    against(form, 'Vacation days');
    press(form, 'Save');
    const asked = async (days: number) => {
      const line = await screen.findByText(new RegExp(`counts ${days} days more`));
      return within(line.closest('[role="dialog"]') as HTMLElement);
    };
    const meanwhile = 'Something changed in the meantime. This is what the change does now:';
    const first = await asked(2);
    expect(first.queryByText(meanwhile)).toBeNull();
    press(first, 'Yes, change it');
    const second = await asked(3);
    expect(second.getByText(meanwhile)).toBeTruthy();
    press(second, 'Cancel');
    await waitFor(() => expect(form.getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(false));
    expect(screen.queryByText('Saved.')).toBeNull();
    expect(picked(form)).toBe('Vacation days');
    press(form, 'Save');
    press(await asked(3), 'Yes, change it');
    press(await asked(4), 'Yes, change it');
    await screen.findByText('Saved.');
    const puts = stored(api).filter(([method]) => method === 'PUT');
    expect(puts.map(([, , body]) => (body as { expect: string }).expect)).toEqual(['2 days', '3 days', '4 days']);
  });

  it('says at the name that another allowance has it', async () => {
    const taken = () => refused(409, 'products.leave_allowance_name_taken', { params: { name: 'Training' } });
    renderApp('/o/a/leave/settings', world({ types, quotas, more: { [COUNTS]: taken } }));
    const form = await edit('Unpaid leave');
    fireEvent.change(form.getByLabelText('Name'), { target: { value: 'Training' } });
    against(form, 'A new allowance of its own');
    fireEvent.change(form.getByLabelText('Days a year'), { target: { value: '5' } });
    press(form, 'Save');
    await waitFor(() => expect(form.getByLabelText('Name').getAttribute('aria-invalid')).toBe('true'));
    expect(form.getByLabelText('Days a year').getAttribute('aria-invalid')).not.toBe('true');
  });

  it('says it at what the type counts against when its name was left as it is', async () => {
    const taken = () => refused(409, 'products.leave_allowance_name_taken', { params: { name: 'Unpaid leave' } });
    renderApp('/o/a/leave/settings', world({ types, quotas, more: { [COUNTS]: taken } }));
    const form = await edit('Unpaid leave');
    against(form, 'A new allowance of its own');
    fireEvent.change(form.getByLabelText('Days a year'), { target: { value: '5' } });
    press(form, 'Save');
    const counts = form.getByLabelText('Counts against');
    await waitFor(() => expect(counts.getAttribute('aria-invalid')).toBe('true'));
    expect(form.getByLabelText('Name').getAttribute('aria-invalid')).not.toBe('true');
  });

  it('says who changes what private leave counts against', async () => {
    renderApp('/o/a/leave/settings', world({ types, quotas, more: { [COUNTS]: () => refused(403, 'forbidden') } }));
    const form = await edit('Sick leave');
    against(form, 'Vacation days');
    press(form, 'Save');
    expect((await form.findByRole('alert')).textContent).toContain(
      'For private leave, that takes somebody who may see it, such as HR.',
    );
  });

  it('says a line twice when two allowances give the same back', async () => {
    const complaints = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const gives = { name: 'Vacation days', unit: 'days', since: '2027-01-01', amount: 1, people: 1 };
    renderApp('/o/a/leave/settings', world({ more: { [COUNTS]: () => json({ ...NOTHING, leaves: [gives, gives] }) } }));
    const form = await edit('Vacation');
    against(form, 'No allowance');
    press(form, 'Save');
    expect(await screen.findAllByText(/^“Vacation days” then counts 1 day less/)).toHaveLength(2);
    expect(complaints.mock.calls.filter(([text]) => String(text).includes('same key'))).toEqual([]);
    complaints.mockRestore();
  });

  it('names five people who have too much booked, and how many more', async () => {
    const over = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((name) => ({
      person_id: `p-${name}`,
      name,
      since: '2027-01-01',
      until: '2027-12-31',
      amount: 1,
    }));
    const joins = { name: 'Vacation days', unit: 'days', since: '2027-01-01', amount: 7, people: 7 };
    renderApp('/o/a/leave/settings', world({ more: { [COUNTS]: () => json({ ...NOTHING, joins, over }) } }));
    const form = await edit('Unpaid leave');
    against(form, 'Vacation days');
    press(form, 'Save');
    expect(await screen.findByText(/A \(1 day\), .*E \(1 day\) and 2 more\.$/)).toBeTruthy();
  });

  it('renames an allowance of its own with its type', async () => {
    const api = world({
      types,
      quotas,
      more: {
        'PATCH /api/v1/booking-types/{booking_type_id}': () => json({ ...TRAINING, name: 'Courses' }),
        'PATCH /api/v1/quotas/{quota_id}': () => json({ ...TRAINING_DAYS, name: 'Courses' }),
      },
    });
    renderApp('/o/a/leave/settings', api);
    const form = await edit('Training');
    fireEvent.change(form.getByLabelText('Name'), { target: { value: 'Courses' } });
    press(form, 'Save');
    await screen.findByText('Saved.');
    expect(sent(api)).toEqual([
      ['PATCH', '/booking-types/t-training', { name: 'Courses' }],
      ['PATCH', '/quotas/q-training', { name: 'Courses' }],
    ]);
  });

  it('says in German what a change does', async () => {
    const joins = { name: 'Urlaubstage', unit: 'days', since: '2027-01-01', amount: 1, people: 1 };
    const leaves = [{ name: 'Fortbildung', unit: 'days', since: null, amount: 3, people: 2 }];
    const over = [{ person_id: 'p-ben', name: 'Ben', since: '2027-01-01', until: '2027-12-31', amount: 1 }];
    const deletes = [
      { name: 'Kurse', unit: 'days', personal: 0, adjustments: 1, carried: 1 },
      { name: 'Messen', unit: 'days', personal: 0, adjustments: 0, carried: 2.5 },
    ];
    renderApp(
      '/o/a/leave/settings',
      world({ language: 'de', more: { [COUNTS]: () => json({ joins, leaves, over, deletes }) } }),
    );
    const row = within(
      (await screen.findByRole('heading', { level: 3, name: 'Unpaid leave' })).closest('li') as HTMLElement,
    );
    press(row, 'Unpaid leave bearbeiten');
    const form = within(await screen.findByRole('dialog'));
    fireEvent.change(form.getByLabelText('Zählt auf'), { target: { value: 'q-vacation' } });
    press(form, 'Speichern');
    const question = within(await screen.findByRole('dialog', { name: 'Ändern, worauf Unpaid leave zählt?' }));
    for (const text of [
      '„Urlaubstage“ zählt dann 1 Tag mehr, bei einer Person: was ab dem 01.01.2027 beantragt, genehmigt oder ' +
        'genommen ist.',
      '„Fortbildung“ zählt dann 3 Tage weniger, bei 2 Personen: Das ist dort wieder übrig.',
      'Dann mehr eingetragen als vorhanden: Ben (1 Tag).',
      'Frühere Urlaubsjahre von „Urlaubstage“ und „Fortbildung“ bleiben, wie sie sind.',
      'Auf „Kurse“ zählt dann keine Abwesenheitsart mehr, daher wird der Anspruch gelöscht, auch für frühere ' +
        'Urlaubsjahre. Die Abwesenheiten selbst bleiben. Eine Anpassung fällt damit weg. 1 übertragener Tag fällt ' +
        'damit weg.',
      'Auf „Messen“ zählt dann keine Abwesenheitsart mehr, daher wird der Anspruch gelöscht, auch für frühere ' +
        'Urlaubsjahre. Die Abwesenheiten selbst bleiben. 2,5 übertragene Tage fallen damit weg.',
      'Sollen die Zahlen erhalten bleiben, archivieren Sie stattdessen die Abwesenheitsart.',
    ]) {
      expect(question.getByText(text)).toBeTruthy();
    }
    expectLeaveWords(document.body);
  });
});

describe('Allowances', () => {
  const path = (location: string) => `/plugins/products/leave/defaults/q-vacation/${location}`;
  const PUT = `PUT ${DEFAULTS}/{quota_id}/{location_id}`;

  it('saves only the location that changed', async () => {
    const api = world({ more: { [PUT]: () => json(both[0]) } });
    renderApp('/o/a/leave/settings', api);
    const part = await section('Allowances');
    expect(part.getByText(/applies from the next leave year/)).toBeTruthy();
    expect(((await part.findByLabelText('Berlin')) as HTMLInputElement).value).toBe('30');
    fireEvent.change(part.getByLabelText('Munich'), { target: { value: '29.5' } });
    fireEvent.click(part.getByRole('button', { name: 'Save' }));
    expect(await part.findByText('Saved.')).toBeTruthy();
    expect(sent(api)).toEqual([['PUT', path(MUNICH), { amount: 29.5 }]]);
  });

  it('saves one after another, keeps what was saved, and names the location that wasn’t', async () => {
    let release = () => {};
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    const stored = [...both];
    const api = world({
      more: {
        [`GET ${DEFAULTS}`]: () => json({ items: stored }),
        [PUT]: async (request) => {
          if (request.path.endsWith(MUNICH)) return refused(503, 'busy');
          await waiting;
          stored[0] = { quota_id: 'q-vacation', location_id: BERLIN, amount: 31 };
          return json(stored[0]);
        },
      },
    });
    renderApp('/o/a/leave/settings', api);
    const part = await section('Allowances');
    const berlin = (await part.findByLabelText('Berlin')) as HTMLInputElement;
    const munich = part.getByLabelText('Munich') as HTMLInputElement;
    fireEvent.change(berlin, { target: { value: '31' } });
    fireEvent.change(munich, { target: { value: '29' } });
    fireEvent.click(part.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent(api)).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sent(api)).toHaveLength(1);
    release();
    await waitFor(() => expect(munich.getAttribute('aria-invalid')).toBe('true'));
    expect(munich.value).toBe('29');
    expect(berlin.value).toBe('31');
    fireEvent.click(part.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent(api)).toHaveLength(3));
    expect(sent(api).map(([, where]) => where)).toEqual([path(BERLIN), path(MUNICH), path(MUNICH)]);
  });

  it('shows a new allowance’s days at each location as soon as it is made', async () => {
    const quotas = [VACATION_DAYS];
    const defaults = [...both];
    const api = world({
      more: {
        'GET /api/v1/quotas': () => json({ items: quotas, next_cursor: null }),
        [`GET ${DEFAULTS}`]: () => json({ items: defaults }),
        [COUNTS]: (request) => {
          if (!isDryRun(request)) {
            quotas.push({ ...TRAINING_DAYS, booking_type_ids: ['t-unpaid'] });
            defaults.push(...[BERLIN, MUNICH].map((id) => ({ quota_id: 'q-training', location_id: id, amount: 5 })));
          }
          return json(NOTHING);
        },
        [PUT]: () => json(both[0]),
      },
    });
    renderApp('/o/a/leave/settings', api);
    const part = await section('Allowances');
    await part.findByLabelText('Berlin');
    const form = await edit('Unpaid leave');
    against(form, 'A new allowance of its own');
    fireEvent.change(form.getByLabelText('Days a year'), { target: { value: '5' } });
    press(form, 'Save');
    const training = within(await part.findByRole('group', { name: 'Training, per year' }));
    expect((training.getByLabelText('Berlin') as HTMLInputElement).value).toBe('5');
    const before = sent(api).length;
    fireEvent.click(part.getByRole('button', { name: 'Save' }));
    expect(await part.findByText('Nothing changed.')).toBeTruthy();
    expect(sent(api)).toHaveLength(before);
  });

  /** An allowance made for Unpaid leave, whose days per location the page is still waiting for. */
  async function waitingForDays(days: Record<string, number>) {
    const quotas = [VACATION_DAYS];
    let release = () => {};
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    const api = world({
      more: {
        'GET /api/v1/quotas': () => json({ items: quotas, next_cursor: null }),
        [`GET ${DEFAULTS}`]: async () => {
          if (quotas.length === 1) return json({ items: both });
          await waiting;
          const made = Object.entries(days).map(([id, amount]) => ({
            quota_id: 'q-training',
            location_id: id,
            amount,
          }));
          return json({ items: [...both, ...made] });
        },
        [COUNTS]: (request) => {
          if (!isDryRun(request)) quotas.push({ ...TRAINING_DAYS, booking_type_ids: ['t-unpaid'] });
          return json(NOTHING);
        },
        [PUT]: () => json(both[0]),
      },
    });
    renderApp('/o/a/leave/settings', api);
    const part = await section('Allowances');
    const berlin = (await part.findByLabelText('Berlin')) as HTMLInputElement;
    const form = await edit('Unpaid leave');
    against(form, 'A new allowance of its own');
    fireEvent.change(form.getByLabelText('Days a year'), { target: { value: '5' } });
    press(form, 'Save');
    const reads = () => api.requests.filter(({ path, method }) => path === DEFAULTS && method === 'GET');
    await waitFor(() => expect(reads()).toHaveLength(2));
    const amounts = () => sent(api).filter(([, where]) => String(where).includes('/leave/defaults/'));
    return { part, berlin, release, amounts };
  }

  it('saves nothing for a new allowance before it knows its days at each location', async () => {
    const { part, berlin, release, amounts } = await waitingForDays({ [BERLIN]: 5, [MUNICH]: 7 });
    fireEvent.click(part.getByRole('button', { name: 'Save' }));
    expect(await part.findByText('Nothing changed.')).toBeTruthy();
    expect(amounts()).toEqual([]);
    fireEvent.change(berlin, { target: { value: '31' } });
    release();
    const training = within(await part.findByRole('group', { name: 'Training, per year' }));
    expect((training.getByLabelText('Munich') as HTMLInputElement).value).toBe('7');
    expect(berlin.value).toBe('31');
    fireEvent.click(part.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(amounts()).toEqual([['PUT', path(BERLIN), { amount: 31 }]]));
  });

  it('knows what was saved while the days were read again', async () => {
    const { part, berlin, release, amounts } = await waitingForDays({ [BERLIN]: 5, [MUNICH]: 5 });
    fireEvent.change(berlin, { target: { value: '28' } });
    fireEvent.click(part.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(amounts()).toHaveLength(1));
    await part.findByText('Saved.');
    release(); // answered from before that
    await part.findByRole('group', { name: 'Training, per year' });
    fireEvent.change(berlin, { target: { value: '30' } });
    fireEvent.click(part.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(amounts().map(([, , body]) => body)).toEqual([{ amount: 28 }, { amount: 30 }]));
  });

  it('starts a location without one at the allowance’s own, and saves it', async () => {
    const api = world({ more: { [PUT]: () => json(both[1]) } }, both.slice(0, 1));
    renderApp('/o/a/leave/settings', api);
    const part = await section('Allowances');
    expect(((await part.findByLabelText('Munich')) as HTMLInputElement).value).toBe('30');
    fireEvent.click(part.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent(api)).toEqual([['PUT', path(MUNICH), { amount: 30 }]]));
  });

  it.each(['', '-1', '1001'])('refuses “%s” in the form', async (value) => {
    const api = world();
    renderApp('/o/a/leave/settings', api);
    const part = await section('Allowances');
    fireEvent.change(await part.findByLabelText('Berlin'), { target: { value } });
    fireEvent.click(part.getByRole('button', { name: 'Save' }));
    expect(await part.findByText('Give a number from 0 to 1,000.')).toBeTruthy();
    expect(sent(api)).toEqual([]);
  });
});

describe('Leave year', () => {
  const types = [...TYPES, TRAINING];
  const PATCH = 'PATCH /api/v1/quotas/{quota_id}';
  const YEAR = 'PUT /api/v1/plugins/products/leave/year';
  /** What the server makes of each allowance's leave year. */
  const moved = (quotas: (typeof VACATION_DAYS)[]) => (request: FakeRequest) => {
    const body = request.body as { year_start_month: number; part_time_days: number | null };
    const items = quotas.map((quota) => ({
      ...quota,
      year_start_month: body.year_start_month,
      pro_rate: quota.pro_rate && { ...quota.pro_rate, part_time_days: body.part_time_days },
    }));
    return json({ items });
  };
  const start = async (quota = VACATION_DAYS) => {
    const api = world({ quotas: [quota], more: { [PATCH]: () => json(quota), [YEAR]: moved([quota]) } });
    renderApp('/o/a/leave/settings', api);
    return { api, part: await section('Leave year') };
  };
  const save = (part: ReturnType<typeof within>) => fireEvent.click(part.getByRole('button', { name: 'Save' }));

  it('asks before the first month moves, and sends it alone', async () => {
    const { api, part } = await start();
    fireEvent.change(part.getByLabelText('First month'), { target: { value: '4' } });
    save(part);
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText(/Balances move to the new leave year at once/)).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent(api)).toEqual([]);
    // The dialog closes first, then the form's button is on again.
    await waitFor(() => expect(part.getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(false));
    save(part);
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Yes, change it' }));
    await part.findByText('Saved.');
    expect(sent(api)).toEqual([['PUT', '/plugins/products/leave/year', { year_start_month: 4, part_time_days: 5 }]]);
  });

  it('says at the first month why the leave year stays where it is', async () => {
    const kept = () => refused(409, 'products.leave_year_carried', { params: { name: 'Vacation days' } });
    renderApp('/o/a/leave/settings', world({ more: { [YEAR]: kept } }));
    const part = await section('Leave year');
    fireEvent.change(part.getByLabelText('First month'), { target: { value: '4' } });
    save(part);
    press(within(await screen.findByRole('dialog')), 'Yes, change it');
    await waitFor(() => expect(part.getByLabelText('First month').getAttribute('aria-invalid')).toBe('true'));
  });

  it('sends what was picked with a mouse', async () => {
    mouse();
    const { api, part } = await start();
    await choose(part.getByLabelText('First month'), 'April');
    await choose(part.getByLabelText('Expires'), 'Never');
    save(part);
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Yes, change it' }));
    await part.findByText('Saved.');
    expect(sent(api)).toEqual([
      ['PUT', '/plugins/products/leave/year', { year_start_month: 4, part_time_days: 5 }],
      ['PATCH', '/quotas/q-vacation', { carry_over: { max: 5, expires_after: null } }],
    ]);
  });

  it('sends the days a week for all allowances', async () => {
    const { api, part } = await start();
    fireEvent.change(part.getByLabelText('Full-time days a week'), { target: { value: '6' } });
    save(part);
    await part.findByText('Saved.');
    expect(sent(api)).toEqual([['PUT', '/plugins/products/leave/year', { year_start_month: 1, part_time_days: 6 }]]);
  });

  it('takes back what was just saved, before it is read again', async () => {
    const api = world({
      quotas: [VACATION_DAYS],
      more: { [YEAR]: moved([VACATION_DAYS]) },
    });
    renderApp('/o/a/leave/settings', api);
    const part = await section('Leave year');
    api.route('GET /api/v1/quotas', () => new Promise<Response>(() => undefined));
    const days = (value: string) => {
      fireEvent.change(part.getByLabelText('Full-time days a week'), { target: { value } });
      save(part);
    };
    days('6');
    await part.findByText('Saved.');
    days('5');
    await waitFor(() =>
      expect(sent(api).map(([, , body]) => body)).toEqual([
        { year_start_month: 1, part_time_days: 6 },
        { year_start_month: 1, part_time_days: 5 },
      ]),
    );
  });

  it('has one leave year for all allowances, and what carries over of each', async () => {
    const quotas = [VACATION_DAYS, TRAINING_DAYS];
    const api = world({
      types,
      quotas,
      more: {
        [YEAR]: moved(quotas),
        [PATCH]: (request) => json({ ...TRAINING_DAYS, ...(request.body as object) }),
      },
    });
    renderApp('/o/a/leave/settings', api);
    const part = await section('Leave year');
    api.route('GET /api/v1/quotas', () => new Promise<Response>(() => undefined));
    const vacation = within(part.getByRole('group', { name: 'Vacation days' }));
    const training = () => within(part.getByRole('group', { name: 'Training' }));
    expect(box(vacation, 'Carry over what is left to the next year').checked).toBe(true);
    expect(box(training(), 'Carry over what is left to the next year').checked).toBe(false);
    fireEvent.change(part.getByLabelText('Full-time days a week'), { target: { value: '4' } });
    fireEvent.click(box(training(), 'Carry over what is left to the next year'));
    fireEvent.change(training().getByLabelText('At most'), { target: { value: '2' } });
    save(part);
    await part.findByText('Saved.');
    expect(sent(api)).toEqual([
      ['PUT', '/plugins/products/leave/year', { year_start_month: 1, part_time_days: 4 }],
      ['PATCH', '/quotas/q-training', { carry_over: { max: 2, expires_after: null } }],
    ]);
    // What was stored stays in the form, before it is read again.
    expect((part.getByLabelText('Full-time days a week') as HTMLInputElement).value).toBe('4');
    expect((training().getByLabelText('At most') as HTMLInputElement).value).toBe('2');
  });

  it('shows what is stored when only the first part of a save was', async () => {
    const quotas = [VACATION_DAYS, TRAINING_DAYS];
    const api = world({ types, quotas, more: { [YEAR]: moved(quotas), [PATCH]: () => refused(503, 'busy') } });
    renderApp('/o/a/leave/settings', api);
    const part = await section('Leave year');
    api.route('GET /api/v1/quotas', () => new Promise<Response>(() => undefined));
    fireEvent.change(part.getByLabelText('Full-time days a week'), { target: { value: '4' } });
    fireEvent.click(
      box(within(part.getByRole('group', { name: 'Training' })), 'Carry over what is left to the next year'),
    );
    save(part);
    expect(await part.findByRole('alert')).toBeTruthy();
    expect((part.getByLabelText('Full-time days a week') as HTMLInputElement).value).toBe('4');
    const training = within(part.getByRole('group', { name: 'Training' }));
    expect(box(training, 'Carry over what is left to the next year').checked).toBe(false);
    expect(part.queryByText('Saved.')).toBeNull();
  });

  it('says that the allowances differ, which only Advanced can make them', async () => {
    const said = 'The allowances differ now; what is saved here applies to all of them.';
    renderApp(
      '/o/a/leave/settings',
      world({ types, quotas: [VACATION_DAYS, { ...TRAINING_DAYS, year_start_month: 4 }] }),
    );
    expect((await section('Leave year')).getByText(said)).toBeTruthy();
  });

  it('offers no days a week without pro-rating', async () => {
    const { part } = await start({ ...VACATION_DAYS, pro_rate: null });
    expect(part.queryByLabelText('Full-time days a week')).toBeNull();
  });

  it('keeps an unusual expiry when the cap changes', async () => {
    const { api, part } = await start({ ...VACATION_DAYS, carry_over: { max: 5, expires_after: 'P45D' } });
    expect((part.getByLabelText('Expires') as HTMLSelectElement).selectedOptions[0]?.textContent).toBe(
      'As saved (P45D)',
    );
    fireEvent.change(part.getByLabelText('At most'), { target: { value: '8' } });
    save(part);
    await part.findByText('Saved.');
    expect(sent(api)[0]?.[2]).toEqual({ carry_over: { max: 8, expires_after: 'P45D' } });
  });

  it('turns carry-over off, and sends nothing when nothing changed', async () => {
    const { api, part } = await start();
    save(part);
    expect(await part.findByText('Nothing changed.')).toBeTruthy();
    fireEvent.click(box(part, 'Carry over what is left to the next year'));
    save(part);
    await waitFor(() => expect(sent(api)).toEqual([['PATCH', '/quotas/q-vacation', { carry_over: null }]]));
  });

  it('says who may turn carry-over off after private leave, also when another allowance was saved', async () => {
    const said =
      'Once private leave has counted against an allowance, turning its carry-over off takes somebody who may see private leave, such as HR.';
    const quotas = [{ ...TRAINING_DAYS, carry_over: { max: 2, expires_after: null } }, VACATION_DAYS];
    let saved = 0;
    const api = world({
      types,
      quotas,
      more: {
        [PATCH]: ({ path, body }) => {
          if (path.endsWith('/q-vacation')) return refused(403, 'forbidden');
          saved += 1;
          return json({ ...TRAINING_DAYS, ...(body as object) });
        },
      },
    });
    renderApp('/o/a/leave/settings', api);
    const part = await section('Leave year');
    const off = (name: string) =>
      fireEvent.click(box(within(part.getByRole('group', { name })), 'Carry over what is left to the next year'));
    off('Vacation days');
    save(part);
    expect((await part.findByRole('alert')).textContent).toContain(said);
    expect(saved).toBe(0);
    off('Training');
    save(part);
    await waitFor(() => expect(saved).toBe(1));
    await waitFor(() => expect(part.getByRole('alert').textContent).toContain(said));
    expectLeaveWords(screen.getByRole('main'));
  });

  it('refuses months and days that aren’t whole', async () => {
    const { api, part } = await start();
    fireEvent.change(part.getByLabelText('Months'), { target: { value: '0' } });
    fireEvent.change(part.getByLabelText('Full-time days a week'), { target: { value: '8' } });
    save(part);
    expect(await part.findByText('Give a whole number of 1 or more.')).toBeTruthy();
    expect(part.getByText('Give a whole number from 1 to 7.')).toBeTruthy();
    expect(sent(api)).toEqual([]);
  });
});

it('says it all in German, without an engine word', async () => {
  renderApp('/o/a/leave/settings', world({ language: 'de' }));
  expect(await screen.findByRole('heading', { level: 2, name: 'Abwesenheitsarten' })).toBeTruthy();
  await screen.findByLabelText('Berlin');
  expectLeaveWords(screen.getByRole('main'));
});
