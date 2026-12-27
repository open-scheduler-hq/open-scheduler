/** Leave's Settings (M10 spec §5.3): the leave types, the allowances per location and the leave year. */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { choose, mouse } from './controls';
import type { FakeRequest } from './fake-api';
import { json, refused } from './fake-api';
import {
  expectLeaveWords,
  HR,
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

const sent = (api: ReturnType<typeof leaveWorld>) =>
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

beforeEach(() => window.localStorage.clear());

describe('Leave types', () => {
  it('shows each with what holds for it', async () => {
    renderApp(
      '/o/a/leave/settings',
      world({ types: [...TYPES, { ...UNPAID, id: 't-old', name: 'Old', archived: true }] }),
    );
    expect(
      (await typeRow('Vacation')).getByText('Needs approval · Counts against the allowance · Half days'),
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
        'PUT /api/v1/plugins/products/leave/types/{booking_type_id}/counts': () =>
          refused(409, 'products.leave_last_counted_type'),
      },
    });
    renderApp('/o/a/leave/settings', api);
    const form = await edit('Vacation');
    fireEvent.click(box(form, 'Counts against the allowance'));
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'At least one leave type has to count against the allowance.',
    );
    // In the dialog, which stays open with what was picked.
    expect(form.getByRole('alert')).toBeTruthy();
    expect(box(form, 'Counts against the allowance').checked).toBe(false);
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
        'PUT /api/v1/plugins/products/leave/types/{booking_type_id}/counts': () =>
          busy ? refused(503, 'busy') : new Response(null, { status: 204 }),
      },
    });
    renderApp('/o/a/leave/settings', api);
    const form = await edit('Vacation');
    fireEvent.change(form.getByLabelText('Name'), { target: { value: 'Holiday' } });
    fireEvent.click(box(form, 'Counts against the allowance'));
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    // The list has the new name already, and the dialog what was typed, with the refusal.
    const again = within(await screen.findByRole('dialog', { name: 'Edit Holiday' }));
    expect((again.getByLabelText('Name') as HTMLInputElement).value).toBe('Holiday');
    expect(box(again, 'Counts against the allowance').checked).toBe(false);
    expect(again.getByRole('alert')).toBeTruthy();
    busy = false;
    fireEvent.click(again.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(sent(api).map(([method, , body]) => [method, body])).toEqual([
      ['PATCH', { name: 'Holiday' }],
      ['PUT', { counts: false }],
      ['PUT', { counts: false }],
    ]);
  });

  it('stays the dialog of its type when that is gone from the list after a refusal', async () => {
    let gone = false;
    const api = world({
      more: {
        'GET /api/v1/booking-types': () =>
          json({ items: gone ? [SICK, UNPAID] : [VACATION, SICK, UNPAID], next_cursor: null }),
        'PUT /api/v1/plugins/products/leave/types/{booking_type_id}/counts': () => {
          gone = true;
          return refused(404, 'not_found');
        },
      },
    });
    renderApp('/o/a/leave/settings', api);
    const form = await edit('Vacation');
    fireEvent.click(box(form, 'Counts against the allowance'));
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
        { name: 'Parental leave', counts: false, approval: true, half_days: false, private: false },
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
  const PATCH = 'PATCH /api/v1/quotas/{quota_id}';
  const start = async (quota = VACATION_DAYS) => {
    const api = world({ quotas: [quota], more: { [PATCH]: () => json(quota) } });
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
    expect(sent(api)).toEqual([['PATCH', '/quotas/q-vacation', { year_start_month: 4 }]]);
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
      ['PATCH', '/quotas/q-vacation', { year_start_month: 4, carry_over: { max: 5, expires_after: null } }],
    ]);
  });

  it('keeps the other pro-rating when the days a week change', async () => {
    const { api, part } = await start();
    fireEvent.change(part.getByLabelText('Full-time days a week'), { target: { value: '6' } });
    save(part);
    await part.findByText('Saved.');
    expect(sent(api)[0]?.[2]).toEqual({ pro_rate: { ...VACATION_DAYS.pro_rate, part_time_days: 6 } });
  });

  it('takes back what was just saved, before it is read again', async () => {
    const api = world({
      quotas: [VACATION_DAYS],
      more: { [PATCH]: (request) => json({ ...VACATION_DAYS, ...(request.body as object) }) },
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
        { pro_rate: { ...VACATION_DAYS.pro_rate, part_time_days: 6 } },
        { pro_rate: { ...VACATION_DAYS.pro_rate, part_time_days: 5 } },
      ]),
    );
  });

  it('keeps both answers when two allowances are saved while the other is on its way', async () => {
    const other = { ...VACATION_DAYS, id: 'q-other', name: 'Other days' };
    const answers = new Map<string, () => void>();
    const api = world({
      quotas: [VACATION_DAYS, other],
      more: {
        [PATCH]: (request) =>
          new Promise<Response>((resolve) => {
            const quota = request.params.quota_id === other.id ? other : VACATION_DAYS;
            answers.set(quota.id, () => resolve(json({ ...quota, ...(request.body as object) })));
          }),
      },
    });
    renderApp('/o/a/leave/settings', api);
    const part = await section('Leave year');
    api.route('GET /api/v1/quotas', () => new Promise<Response>(() => undefined));
    const days = () => part.getAllByLabelText('Full-time days a week') as HTMLInputElement[];
    const saveOne = (index: number, value: string) => {
      fireEvent.change(days()[index] as HTMLInputElement, { target: { value } });
      fireEvent.click(part.getAllByRole('button', { name: 'Save' })[index] as HTMLElement);
    };
    saveOne(0, '6');
    saveOne(1, '4');
    await waitFor(() => expect(answers.size).toBe(2));
    await act(async () => answers.get(other.id)?.());
    await act(async () => answers.get(VACATION_DAYS.id)?.());
    await waitFor(() => expect(days().map((input) => input.value)).toEqual(['6', '4']));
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
