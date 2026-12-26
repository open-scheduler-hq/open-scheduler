/** Leave's Settings (M10 spec §5.3): HR's approval, the most of a team away at once, and blocked periods. */
import type { Schemas } from '@open-scheduler/core';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { hrStage } from '../src/products/leave/settings-approval';
import { STAMPS } from './admin';
import { mouse, setDay } from './controls';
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
} from './leave';
import { renderApp } from './render';

vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => () => <div data-testid={name} />;
  return { Timeline: view('timeline'), BookingList: view('list'), BookingForm: view('form'), Balances: view('b') };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div data-testid="calendar" /> }));

type BookingTypeOut = Schemas['BookingTypeOut'];
const [MANAGER, HR_STAGE] = VACATION.approval_stages as [unknown, unknown];
const managerOnly = (type: BookingTypeOut) => ({ ...type, approval_stages: [MANAGER] }) as BookingTypeOut;

/** An organization whose types change as they are patched. */
function world(options: LeaveWorld & { periods?: unknown[]; refuse?: string } = {}) {
  const types = [...(options.types ?? TYPES)];
  return leaveWorld({
    held: HR,
    ...options,
    more: {
      'GET /api/v1/plugins/products/leave/defaults': () => json({ items: [] }),
      'GET /api/v1/booking-types': () => json({ items: types, next_cursor: null }),
      'PATCH /api/v1/booking-types/{booking_type_id}': (request) => {
        const at = types.findIndex((type) => request.path.endsWith(`/${type.id}`));
        if (types[at]?.id === options.refuse) return refused(503, 'busy');
        types[at] = { ...types[at], ...(request.body as object) } as BookingTypeOut;
        return json(types[at]);
      },
      'GET /api/v1/blocked-periods': () => json({ items: options.periods ?? [], next_cursor: null }),
      ...options.more,
    },
  });
}

const sent = (api: ReturnType<typeof leaveWorld>) =>
  api.requests
    .filter((request) => request.method !== 'GET')
    .map((request) => [request.method, request.path.replace('/api/v1', ''), request.body]);
const section = async (name: string) =>
  within((await screen.findByRole('heading', { level: 2, name })).closest('section') as HTMLElement);
const save = (part: ReturnType<typeof within>) => fireEvent.click(part.getByRole('button', { name: 'Save' }));
const hrBox = (part: ReturnType<typeof within>) =>
  part.getByRole('checkbox', { name: 'HR approves after the manager' }) as HTMLInputElement;

beforeEach(() => window.localStorage.clear());

describe('hrStage', () => {
  it('reads the steps of the types that need approval', () => {
    expect(hrStage(TYPES)).toBe('on');
    expect(hrStage([managerOnly(VACATION), SICK, managerOnly(UNPAID)])).toBe('off');
    expect(hrStage([VACATION, managerOnly(UNPAID)])).toBe('mixed');
    expect(hrStage([SICK])).toBe('none');
    const custom = (stages: unknown[]) => hrStage([VACATION, { ...UNPAID, approval_stages: stages } as BookingTypeOut]);
    expect(custom([HR_STAGE])).toBe('custom');
    expect(custom([MANAGER, HR_STAGE, HR_STAGE])).toBe('custom');
    expect(custom([])).toBe('custom');
    // An archived type's steps hold nobody up.
    expect(hrStage([VACATION, { ...managerOnly(UNPAID), archived: true }])).toBe('on');
  });
});

describe('Approval', () => {
  it('asks before HR’s step goes, with how many requests wait for HR', async () => {
    const waiting = (id: string, stage: string) =>
      leave('p-ben', '2027-01-18T23:00:00Z', '2027-01-19T23:00:00Z', {
        id,
        status: 'requested',
        approval_stage: stage,
      });
    const api = world({ bookings: [waiting('b-1', 'hr'), waiting('b-2', 'manager'), waiting('b-3', 'hr')] });
    renderApp('/o/a/leave/settings', api);
    const part = await section('Approval');
    expect(hrBox(part).checked).toBe(true);
    fireEvent.click(hrBox(part));
    save(part);
    const dialog = within(await screen.findByRole('dialog'));
    expect(
      dialog.getByText('2 requests wait for HR. They go back to the manager, who approves them again.'),
    ).toBeTruthy();
    expect(sent(api)).toEqual([]);
    const asked = api.requests.find((request) => request.query.get('status') === 'requested');
    expect(asked?.query.get('workspace_id')).toBe(LEAVE_WORKSPACE);
    fireEvent.click(dialog.getByRole('button', { name: 'Yes, turn it off' }));
    await part.findByText('Saved.');
    expect(sent(api)).toEqual([
      ['PATCH', '/booking-types/t-vacation', { approval_stages: [MANAGER] }],
      ['PATCH', '/booking-types/t-unpaid', { approval_stages: [MANAGER] }],
    ]);
  });

  it('adds HR’s step without a question', async () => {
    const api = world({ types: [managerOnly(VACATION), SICK, managerOnly(UNPAID)] });
    renderApp('/o/a/leave/settings', api);
    const part = await section('Approval');
    fireEvent.click(hrBox(part));
    save(part);
    await part.findByText('Saved.');
    expect(sent(api).map(([, , body]) => body)).toEqual([
      { approval_stages: [MANAGER, HR_STAGE] },
      { approval_stages: [MANAGER, HR_STAGE] },
    ]);
  });

  it('brings types in line that differ', async () => {
    const api = world({ types: [VACATION, SICK, managerOnly(UNPAID)] });
    renderApp('/o/a/leave/settings', api);
    const part = await section('Approval');
    expect(part.getByText('Not every leave type has this step yet.')).toBeTruthy();
    expect(hrBox(part).checked).toBe(false);
    fireEvent.click(hrBox(part));
    save(part);
    await part.findByText('Saved.');
    expect(sent(api)).toEqual([['PATCH', '/booking-types/t-unpaid', { approval_stages: [MANAGER, HR_STAGE] }]]);
  });

  it('says what went wrong halfway and shows what is stored', async () => {
    const api = world({ types: [managerOnly(VACATION), managerOnly(UNPAID)], refuse: 't-unpaid' });
    renderApp('/o/a/leave/settings', api);
    const part = await section('Approval');
    fireEvent.click(hrBox(part));
    save(part);
    expect(await part.findByRole('alert')).toBeTruthy();
    expect(await part.findByText('Not every leave type has this step yet.')).toBeTruthy();
  });

  it('leaves steps set in Advanced alone', async () => {
    const api = world({ types: [{ ...VACATION, approval_stages: [HR_STAGE] } as BookingTypeOut, SICK] });
    renderApp('/o/a/leave/settings', api);
    const part = await section('Approval');
    expect(part.getByText(/set in Advanced/)).toBeTruthy();
    expect(part.queryByRole('checkbox')).toBeNull();
    expect(part.queryByRole('button', { name: 'Save' })).toBeNull();
  });
});

describe('Most of a team away at once', () => {
  const start = async (types?: BookingTypeOut[]) => {
    const api = world(types ? { types } : {});
    renderApp('/o/a/leave/settings', api);
    const part = await section('Most of a team away at once');
    return { api, part, field: part.getByLabelText('People') as HTMLInputElement };
  };
  const [WORKING, OVERLAP, CONCURRENT] = VACATION.rules;

  it('changes only the number', async () => {
    const { api, part, field } = await start();
    expect(field.value).toBe('2');
    fireEvent.change(field, { target: { value: '3' } });
    save(part);
    await part.findByText('Saved.');
    expect(sent(api)).toEqual([
      ['PATCH', '/booking-types/t-vacation', { rules: [WORKING, OVERLAP, { ...CONCURRENT, max: 3 }] }],
    ]);
  });

  it('removes the rule when it’s emptied', async () => {
    const { api, part, field } = await start();
    fireEvent.change(field, { target: { value: '' } });
    save(part);
    await part.findByText('Saved.');
    expect(sent(api)).toEqual([['PATCH', '/booking-types/t-vacation', { rules: [WORKING, OVERLAP] }]]);
  });

  it('adds it again for all leave types', async () => {
    const { api, part, field } = await start([{ ...VACATION, rules: [OVERLAP] } as BookingTypeOut, SICK, UNPAID]);
    expect(field.value).toBe('');
    fireEvent.change(field, { target: { value: '1' } });
    save(part);
    await part.findByText('Saved.');
    const added = {
      kind: 'concurrent',
      max: 1,
      scope: 'group',
      on_violation: 'warn',
      booking_type_ids: ['t-vacation', 't-sick', 't-unpaid'],
    };
    expect(sent(api)).toEqual([['PATCH', '/booking-types/t-vacation', { rules: [OVERLAP, added] }]]);
  });

  it('says when leave types differ, changes nothing by itself, and sets a number on all of them', async () => {
    const unpaid = { ...UNPAID, rules: [{ ...CONCURRENT, max: 5 }] } as BookingTypeOut;
    const { api, part, field } = await start([VACATION, SICK, unpaid]);
    expect(field.value).toBe('');
    expect(part.getByText(/Leave types differ/)).toBeTruthy();
    save(part);
    await part.findByText('Nothing changed.');
    fireEvent.change(field, { target: { value: '5' } });
    save(part);
    await part.findByText('Saved.');
    expect(sent(api)).toEqual([
      ['PATCH', '/booking-types/t-vacation', { rules: [WORKING, OVERLAP, { ...CONCURRENT, max: 5 }] }],
    ]);
  });

  it('says that more warns when the rule warns, and when there is none yet', async () => {
    const said = 'More gives a warning; it doesn’t refuse the request. Empty: no limit.';
    expect((await start()).part.getByText(said)).toBeTruthy();
  });

  it('says that more is refused when the rule refuses, and adds a new rule that refuses too', async () => {
    const refusing = { ...CONCURRENT, on_violation: 'reject' } as typeof CONCURRENT;
    const vacation = { ...VACATION, rules: [OVERLAP] } as BookingTypeOut;
    const unpaid = { ...UNPAID, rules: [refusing] } as BookingTypeOut;
    const { api, part, field } = await start([vacation, SICK, unpaid]);
    expect(part.getByText('More refuses the request. Empty: no limit.')).toBeTruthy();
    expect(part.queryByText(/gives a warning/)).toBeNull();
    fireEvent.change(field, { target: { value: '3' } });
    save(part);
    await part.findByText('Saved.');
    expect(sent(api)).toEqual([
      [
        'PATCH',
        '/booking-types/t-vacation',
        {
          rules: [
            OVERLAP,
            {
              kind: 'concurrent',
              max: 3,
              scope: 'group',
              on_violation: 'reject',
              booking_type_ids: ['t-vacation', 't-sick', 't-unpaid'],
            },
          ],
        },
      ],
      ['PATCH', '/booking-types/t-unpaid', { rules: [{ ...refusing, max: 3 }] }],
    ]);
  });

  it('says when some leave types refuse and others warn, in English and German', async () => {
    const refusing = { ...UNPAID, rules: [{ ...CONCURRENT, on_violation: 'reject' }] } as BookingTypeOut;
    const { part } = await start([VACATION, SICK, refusing]);
    expect(
      part.getByText('More refuses the request for some leave types and gives a warning for others. Empty: no limit.'),
    ).toBeTruthy();
    cleanup();
    renderApp('/o/a/leave/settings', world({ language: 'de', types: [VACATION, SICK, refusing] }));
    const german = await section('Höchstens gleichzeitig abwesend je Team');
    expect(
      german.getByText(
        'Bei mehr wird der Antrag je nach Abwesenheitsart abgelehnt oder es gibt eine Warnung. Leer: keine Grenze.',
      ),
    ).toBeTruthy();
  });

  it('refuses what isn’t a whole number', async () => {
    const { api, part, field } = await start();
    fireEvent.change(field, { target: { value: '1.5' } });
    save(part);
    expect(await part.findByText('Give a whole number from 0 to 1,000, or nothing.')).toBeTruthy();
    expect(sent(api)).toEqual([]);
  });
});

describe('Blocked periods', () => {
  it.each([
    [
      'en',
      'Blocked periods',
      'Is the company closed that day? Enter it as a day off at the location, so that nobody needs leave.',
      'Locations',
    ],
    [
      'de',
      'Gesperrte Zeiträume',
      'Ist der Betrieb an dem Tag geschlossen? Tragen Sie ihn beim Standort als freien Tag ein, dann braucht niemand Urlaub.',
      'Standorte',
    ],
  ] as const)('say in %s where a day belongs on which the company is closed', async (language, title, text, link) => {
    const view = renderApp('/o/a/leave/settings', world({ language, can: ['products.location_write'] }));
    const part = await section(title);
    expect(part.getByText((_, element) => element?.textContent === `${text} ${link}`)).toBeTruthy();
    expect((await part.findByRole('link', { name: link })).getAttribute('href')).toBe('/o/a/locations');
    view.unmount();
    // Without the way there for who may not change locations.
    renderApp('/o/a/leave/settings', world({ language }));
    const other = await section(title);
    expect(other.getByText(text)).toBeTruthy();
    expect(other.queryByRole('link')).toBeNull();
  });

  const period = {
    id: 'p-close',
    workspace_id: LEAVE_WORKSPACE,
    name: 'Year-end closing',
    start: '2098-12-19T23:00:00Z',
    end: '2098-12-23T23:00:00Z',
    booking_type_ids: ['t-vacation'],
    node_ids: ['n-eng'],
    on_violation: 'reject',
    description: null,
    metadata: {},
    external_id: null,
    ...STAMPS,
  };
  const past = { ...period, id: 'p-past', name: 'Old', start: '2020-01-01T23:00:00Z', end: '2020-01-02T23:00:00Z' };

  it('blocks days for one team', async () => {
    const periods: unknown[] = [];
    const api = world({
      periods,
      more: {
        'POST /api/v1/blocked-periods': () => {
          periods.push(period);
          return json(period, 201);
        },
      },
    });
    renderApp('/o/a/leave/settings', api);
    const part = await section('Blocked periods');
    fireEvent.click(await part.findByRole('button', { name: 'Add a blocked period' }));
    const form = within(await screen.findByRole('dialog'));
    fireEvent.change(form.getByLabelText('Name'), { target: { value: 'Year-end closing' } });
    fireEvent.change(form.getByLabelText('First day'), { target: { value: '2098-12-20' } });
    fireEvent.change(form.getByLabelText('Last day'), { target: { value: '2098-12-23' } });
    fireEvent.click(form.getByRole('radio', { name: 'Chosen teams and people' }));
    fireEvent.click(form.getByRole('checkbox', { name: 'Engineering' }));
    expectLeaveWords(document.body);
    fireEvent.click(form.getByRole('button', { name: 'Add' }));
    expect(await part.findByRole('heading', { level: 3, name: 'Year-end closing' })).toBeTruthy();
    // The focus is on the new row.
    const row = part.getByRole('button', { name: 'Edit Year-end closing' });
    await waitFor(() => expect(document.activeElement).toBe(row));
    expect(part.getByText('Vacation · Engineering · Refuses')).toBeTruthy();
    expect(sent(api)[0]?.[2]).toMatchObject({
      workspace_id: LEAVE_WORKSPACE,
      name: 'Year-end closing',
      start: '2098-12-19T23:00:00.000Z',
      end: '2098-12-23T23:00:00.000Z',
      booking_type_ids: [],
      node_ids: ['n-eng'],
      on_violation: 'reject',
    });
  });

  it('sends the days typed key by key with a mouse', async () => {
    mouse();
    const api = world({ periods: [], more: { 'POST /api/v1/blocked-periods': () => json(period, 201) } });
    renderApp('/o/a/leave/settings', api);
    const part = await section('Blocked periods');
    fireEvent.click(await part.findByRole('button', { name: 'Add a blocked period' }));
    const form = within(await screen.findByRole('dialog'));
    fireEvent.change(form.getByLabelText('Name'), { target: { value: 'Year-end closing' } });
    await setDay(form.getByLabelText('First day', { selector: '[role="group"]' }), '2098-12-20');
    await setDay(form.getByLabelText('Last day', { selector: '[role="group"]' }), '2098-12-23');
    fireEvent.click(form.getByRole('button', { name: 'Add' }));
    await part.findByText('Saved.');
    expect(sent(api)[0]?.[2]).toMatchObject({
      name: 'Year-end closing',
      start: '2098-12-19T23:00:00.000Z',
      end: '2098-12-23T23:00:00.000Z',
      node_ids: [],
    });
  });

  it('edits in a dialog and deletes in place, with the past ones folded', async () => {
    const periods: unknown[] = [period, past];
    const api = world({
      periods,
      more: {
        'PATCH /api/v1/blocked-periods/{blocked_period_id}': () => json(period),
        'DELETE /api/v1/blocked-periods/{blocked_period_id}': () => {
          periods.shift();
          return new Response(null, { status: 204 });
        },
      },
    });
    renderApp('/o/a/leave/settings', api);
    const part = await section('Blocked periods');
    const row = (await part.findByRole('heading', { level: 3, name: 'Year-end closing' })).closest('li') as HTMLElement;
    fireEvent.click(part.getByRole('button', { name: 'Past periods', expanded: false }));
    expect(part.getByRole('group', { name: 'Past periods' }).textContent).toMatch(/Old/);
    fireEvent.click(within(row).getByRole('button', { name: 'Edit Year-end closing' }));
    const form = within(await screen.findByRole('dialog'));
    fireEvent.change(form.getByLabelText('Name'), { target: { value: 'Closing' } });
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    await part.findByText('Saved.');
    fireEvent.click(await within(row).findByRole('button', { name: 'Delete' }));
    fireEvent.click(await within(row).findByRole('button', { name: 'Delete this period' }));
    await waitFor(() => expect(part.queryByRole('heading', { level: 3, name: 'Year-end closing' })).toBeNull());
    expect(sent(api)).toEqual([
      ['PATCH', '/blocked-periods/p-close', { name: 'Closing' }],
      ['DELETE', '/blocked-periods/p-close', undefined],
    ]);
  });

  it('is said in German without an engine word', async () => {
    renderApp('/o/a/leave/settings', world({ periods: [period], language: 'de' }));
    const part = await section('Gesperrte Zeiträume');
    fireEvent.click(await part.findByRole('button', { name: 'Year-end closing bearbeiten' }));
    await screen.findByRole('dialog', { name: 'Year-end closing bearbeiten' });
    expectLeaveWords(document.body);
  });
});
