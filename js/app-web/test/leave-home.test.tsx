/** My leave (M10 spec §5.3): the person's balances, their coming and waiting leave, and asking for more. */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
  VACATION,
} from './leave';
import { renderApp } from './render';

const balances = vi.fn();
vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => () => <div data-testid={name} />;
  return {
    Timeline: view('timeline'),
    BookingList: view('list'),
    BookingForm: view('form'),
    Balances: (props: Record<string, unknown>) => {
      balances(props);
      return <div data-testid="balances" />;
    },
  };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div data-testid="calendar" /> }));

const NOW = new Date('2027-01-11T09:00:00Z');
const JAN = leave('p-alice', '2027-01-17T23:00:00Z', '2027-01-20T11:00:00Z', {
  id: 'b-jan',
  status: 'requested',
  approval_stage: 'hr',
  version: 4,
});
const FEB = leave('p-alice', '2027-01-31T23:00:00Z', '2027-02-02T23:00:00Z', { id: 'b-feb', version: 2 });
const NOW_AWAY = leave('p-alice', '2027-01-09T23:00:00Z', '2027-01-12T23:00:00Z', { id: 'b-now' });

function world(options: LeaveWorld = {}, bookings = [FEB, NOW_AWAY, JAN]) {
  return leaveWorld({
    ...options,
    more: {
      'GET /api/v1/bookings': () =>
        json({
          items: bookings,
          next_cursor: null,
          allowed: Object.fromEntries(bookings.map((item) => [item.id, ['cancel']])),
          users: [],
        }),
      ...options.more,
    },
  });
}

const rows = async () =>
  within(await screen.findByRole('list', { name: 'Upcoming and waiting' })).getAllByRole('listitem');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  balances.mockClear();
  window.localStorage.clear();
});
afterEach(() => vi.useRealTimers());

describe('My leave', () => {
  it('shows the person’s own balances and leave, by start, as company days', async () => {
    const api = world();
    renderApp('/o/a/leave', api);
    const [first, second, third] = await rows();
    expect(first?.textContent).toMatch(/Vacation.*Jan 10.*12, 2027.*Confirmed/);
    expect(second?.textContent).toMatch(/Jan 18.*20, 2027, to midday.*Requested.*Waiting for: HR \(2 of 2\)/);
    expect(third?.textContent).toMatch(/Feb 1.*2, 2027/);
    expect(
      within(second as HTMLElement)
        .getByRole('link', { name: 'Vacation' })
        .getAttribute('href'),
    ).toBe('/o/a/bookings/b-jan');
    expect(balances.mock.lastCall?.[0]).toMatchObject({ workspace: LEAVE_WORKSPACE, resource: 'p-alice' });
    const query = api.requests.find((request) => request.path === '/api/v1/bookings')?.query;
    expect(query?.get('resource_id')).toBe('p-alice');
    expect(query?.get('workspace_id')).toBe(LEAVE_WORKSPACE);
    expect(query?.get('from')).toBe('2027-01-10T23:00:00.000Z');
    expect(query?.getAll('status')).toEqual(['requested', 'confirmed']);
    expect(query?.has('mine')).toBe(false);
    expectLeaveWords(screen.getByRole('main'));
  });

  it('lets them withdraw a request and cancel coming leave, but not leave that has started', async () => {
    renderApp('/o/a/leave', world());
    const [started, waiting, coming] = await rows();
    expect(within(started as HTMLElement).queryByRole('button')).toBeNull();
    expect(within(waiting as HTMLElement).getByRole('button', { name: 'Withdraw' })).toBeTruthy();
    expect(within(coming as HTMLElement).getByRole('button', { name: 'Cancel leave' })).toBeTruthy();
  });

  it('withdraws after a question, says so and moves the focus to the next row', async () => {
    const api = world({
      more: { 'POST /api/v1/bookings/{booking_id}/cancel': () => json({ ...JAN, status: 'cancelled', version: 5 }) },
    });
    renderApp('/o/a/leave', api);
    const waiting = (await rows())[1] as HTMLElement;
    fireEvent.click(within(waiting).getByRole('button', { name: 'Withdraw' }));
    fireEvent.click(within(waiting).getByRole('button', { name: 'Yes, withdraw it' }));
    await waitFor(async () => expect(await rows()).toHaveLength(2));
    const sent = api.requests.find((request) => request.path.endsWith('/cancel'));
    expect(sent?.path).toBe('/api/v1/bookings/b-jan/cancel');
    expect(sent?.headers.get('if-match')).toBe('"4"');
    expect(screen.getByText('Request withdrawn.')).toBeTruthy();
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Cancel leave'));
  });

  it('reads the list again when the leave changed meanwhile', async () => {
    const api = world({
      more: { 'POST /api/v1/bookings/{booking_id}/cancel': () => refused(412, 'booking.stale') },
    });
    renderApp('/o/a/leave', api);
    const waiting = (await rows())[1] as HTMLElement;
    const reads = () => api.requests.filter((r) => r.method === 'GET' && r.path === '/api/v1/bookings').length;
    const before = reads();
    fireEvent.click(within(waiting).getByRole('button', { name: 'Withdraw' }));
    fireEvent.click(within(waiting).getByRole('button', { name: 'Yes, withdraw it' }));
    expect(await screen.findByText(/changed meanwhile/)).toBeTruthy();
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
  });

  it('says so with nothing planned, in German too', async () => {
    renderApp('/o/a/leave', world({ language: 'de' }, []));
    expect(await screen.findByText('In den nächsten 400 Tagen ist nichts geplant.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Urlaub beantragen' })).toBeTruthy();
    expectLeaveWords(screen.getByRole('main'));
  });

  it('shows the read that failed, with a way to try again', async () => {
    renderApp('/o/a/leave', world({ more: { 'GET /api/v1/bookings': () => refused(500, 'internal') } }));
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy();
  });
});

describe('asking for leave', () => {
  async function send(api: ReturnType<typeof leaveWorld>, button: string, person?: string) {
    renderApp('/o/a/leave', api);
    fireEvent.click(await screen.findByRole('button', { name: button }));
    const dialog = within(await screen.findByRole('dialog'));
    if (person) {
      await dialog.findByRole('option', { name: person === 'p-cleo' ? 'Cleo' : 'Ben' });
      fireEvent.change(dialog.getByLabelText('For'), { target: { value: person } });
    }
    fireEvent.change(dialog.getByLabelText('First day'), { target: { value: '2027-03-01' } });
    fireEvent.click(dialog.getByRole('button', { name: /Request leave|Save/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  }

  it('opens the form, and reads the list again once it’s requested', async () => {
    const items = [FEB];
    const made = leave('p-alice', '2027-02-28T23:00:00Z', '2027-03-01T23:00:00Z', { id: 'b-new', status: 'requested' });
    const api = world(
      {
        more: {
          'POST /api/v1/bookings': (request) => {
            if (!isDryRun(request)) items.push(made);
            return json({ ...made, warnings: [], usage: [] }, 201);
          },
        },
      },
      items,
    );
    await send(api, 'Request leave');
    expect(await screen.findByText('Requested.')).toBeTruthy();
    await waitFor(async () => expect(await rows()).toHaveLength(2));
  });

  it('says for whom HR recorded leave', async () => {
    const made = leave('p-cleo', '2027-02-28T23:00:00Z', '2027-03-01T23:00:00Z', { id: 'b-cleo' });
    const api = world({
      held: HR,
      more: { 'POST /api/v1/bookings': () => json({ ...made, warnings: [], usage: [] }, 201) },
    });
    await send(api, 'Record leave', 'p-cleo');
    expect(await screen.findByText('Recorded for Cleo.')).toBeTruthy();
  });
});

describe('someone who isn’t in People', () => {
  it('is told so, without a button that would be refused', async () => {
    renderApp('/o/a/leave', world({ own: [] }));
    expect(await screen.findByText(/You’re not in People yet/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /leave/ })).toBeNull();
    expect(screen.queryByTestId('balances')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Open People' })).toBeNull();
  });

  it('can record leave for others as HR, and gets the way to People', async () => {
    renderApp('/o/a/leave', world({ own: [], held: HR, can: ['products.people_write'] }));
    expect(await screen.findByRole('button', { name: 'Record leave' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open People' }).getAttribute('href')).toBe('/o/a/people');
  });

  it('gets the way to the first person from the form, as HR of a company with nobody in People', async () => {
    renderApp('/o/a/leave', world({ own: [], people: [], held: HR, can: ['products.people_write'] }));
    fireEvent.click(await screen.findByRole('button', { name: 'Record leave' }));
    const add = await within(screen.getByRole('dialog')).findByRole('link', { name: 'Add a person' });
    expect(add.getAttribute('href')).toBe('/o/a/people/new');
    expect(document.activeElement).toBe(add);
  });
});

it('says that HR decides private leave, at the manager’s step too', async () => {
  const asked = { ...JAN, booking_type_id: SICK.id, approval_stage: 'manager' };
  const stages = VACATION.approval_stages;
  const types = [VACATION, { ...SICK, approval: 'required' as const, approval_stages: stages }];
  renderApp('/o/a/leave', world({ types }, [asked]));
  expect((await rows())[0]?.textContent).toMatch(/Waiting for: HR(?! \()/);
});

describe('Describe it', () => {
  const draft = (rule: string | null) => ({
    draft: {
      booking_type_id: SICK.id,
      resources: [{ resource_id: 'p-alice' }],
      start: '2027-01-12T00:00:00+01:00',
      end: '2027-01-14T00:00:00+01:00',
      description: 'Flu',
      fields: {},
      tentative: false,
      rule,
    },
    labels: { booking_type: 'Sick leave', granularity: 'half_day', resources: { 'p-alice': 'Alice' }, fields: {} },
    question: null,
    choices: [],
    check: null,
  });

  it('is there only when the organization’s AI books', async () => {
    renderApp('/o/a/leave', world());
    await rows();
    expect(screen.queryByLabelText('Describe your leave')).toBeNull();
  });

  it('fills the form in from a sentence, and says when only the first dates were taken', async () => {
    const api = world({
      aiBooks: true,
      more: {
        'POST /api/v1/plugins/ai/bookings/propose': () => json(draft('FREQ=WEEKLY;COUNT=3')),
        'POST /api/v1/bookings': () => json({ ...FEB, warnings: [], usage: [] }, 201),
      },
    });
    renderApp('/o/a/leave', api);
    fireEvent.change(await screen.findByLabelText('Describe your leave'), { target: { value: 'flu until wednesday' } });
    fireEvent.click(screen.getByRole('button', { name: 'Go' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText(/Sick leave for Alice, .*repeats.*Only the first dates were taken/)).toBeTruthy();
    expect((dialog.getByLabelText('Leave type') as HTMLSelectElement).value).toBe('t-sick');
    expect((dialog.getByLabelText('First day') as HTMLInputElement).value).toBe('2027-01-12');
    expect((dialog.getByLabelText('Last day') as HTMLInputElement).value).toBe('2027-01-13');
    expect((dialog.getByLabelText('Note') as HTMLTextAreaElement).value).toBe('Flu');
  });
});
