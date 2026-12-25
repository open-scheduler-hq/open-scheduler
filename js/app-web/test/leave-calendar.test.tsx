/** Leave's Team calendar (M10 spec §5.3): who is off today, and the timeline, which asks with Leave's own form. */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { leaveRegistry } from '../src/products/leave/words';
import { json } from './fake-api';
import { expectLeaveWords, HR, isDryRun, type LeaveWorld, leave, leaveWorld } from './leave';
import { renderApp } from './render';

const seen: { props: Record<string, unknown> } = { props: {} };
vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => () => <div data-testid={name} />;
  return {
    Timeline: (props: Record<string, unknown>) => {
      seen.props = props;
      return <div data-testid="timeline" />;
    },
    BookingList: view('list'),
    BookingForm: view('form'),
    Balances: view('balances'),
  };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div data-testid="calendar" /> }));

const MONDAY = { start: '2027-01-10T23:00:00Z', end: '2027-01-11T23:00:00Z' };
const ZONE = process.env.TZ;

function world(options: LeaveWorld = {}) {
  return leaveWorld({
    ...options,
    timeline: {
      bookings: [
        leave('p-ben', MONDAY.start, '2027-01-13T23:00:00Z'),
        leave('p-dan', MONDAY.start, MONDAY.end, { status: 'requested' }),
      ],
      private_bookings: [
        { id: 'x', resources: [{ resource_id: 'p-cleo', amount: 1 }], ...MONDAY, label: 'Away' },
      ] as never,
      ...options.timeline,
    },
  });
}

/** The page, on Monday 11 January 2027 at 00:30 in Berlin, seen from Los Angeles (where it's still Sunday). */
beforeEach(() => {
  process.env.TZ = 'America/Los_Angeles';
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-10T23:30:00Z') });
  seen.props = {};
  window.localStorage.clear();
});
afterEach(() => {
  process.env.TZ = ZONE;
  vi.useRealTimers();
});

const today = async () => {
  const list = await screen.findByRole('list', { name: 'Off today' });
  return within(list)
    .getAllByRole('listitem')
    .map((item) => item.textContent);
};

/** What the timeline does when someone draws on it. */
function draw(person: string, start: string, end: string) {
  const event = new CustomEvent('os-new-booking', {
    cancelable: true,
    detail: { resources: [person], start: new Date(start), end: new Date(end) },
  });
  act(() => (seen.props.onNewBooking as (event: Event) => void)(event));
  return event;
}

describe('Off today', () => {
  it('is the company’s today: who is away, a private absence only as its label, no mere requests', async () => {
    const api = world();
    renderApp('/o/a/leave/calendar', api);
    expect(await today()).toEqual(['Ben, Vacation, until Jan 13', 'Cleo, Away']);
    const query = api.requests.find((request) => request.path.endsWith('/timeline'))?.query;
    expect(query?.get('from')).toBe('2027-01-10T23:00:00.000Z');
    expect(query?.get('to')).toBe('2027-01-11T23:00:00.000Z');
    expectLeaveWords(screen.getByRole('main'));
  });

  it('says when everyone is in', async () => {
    renderApp('/o/a/leave/calendar', world({ language: 'de', timeline: { bookings: [], private_bookings: [] } }));
    expect(await screen.findByText('Heute sind alle da.')).toBeTruthy();
    expectLeaveWords(screen.getByRole('main'));
  });

  it('is read again after a save on the timeline', async () => {
    const api = world();
    renderApp('/o/a/leave/calendar', api);
    await today();
    const reads = () => api.requests.filter((request) => request.path.endsWith('/timeline')).length;
    const before = reads();
    act(() => (seen.props.onBookingSaved as (event: unknown) => void)(new CustomEvent('os-booking-saved')));
    await waitFor(() => expect(reads()).toBe(before + 1));
  });
});

describe('changes made elsewhere', () => {
  it('reach Off today from the timeline, once for a burst, without a stream of the page’s own', async () => {
    const api = world();
    renderApp('/o/a/leave/calendar', api);
    await today();
    const reads = () => api.requests.filter((request) => request.path.endsWith('/timeline')).length;
    const before = reads();
    act(() => {
      for (let count = 0; count < 3; count += 1) {
        (seen.props.onLiveChange as (event: unknown) => void)(new CustomEvent('os-live-change', { detail: {} }));
      }
    });
    await waitFor(() => expect(reads()).toBe(before + 1));
    expect(api.requests.filter((request) => request.path.endsWith('/stream'))).toEqual([]);
  });
});

describe('the timeline', () => {
  it('shows the month, in the company’s zone and Leave’s words, at the address’s day', async () => {
    const view = renderApp('/o/a/leave/calendar?date=2027-03-08', world());
    await screen.findByTestId('timeline');
    expect(seen.props).toMatchObject({
      workspace: 'w-leave',
      view: 'month',
      date: '2027-03-08',
      timeZone: 'Europe/Berlin',
    });
    const words = (seen.props.registry as ReturnType<typeof leaveRegistry>).list('messages');
    expect(words.some((item) => item.id === 'app.leave.words.en')).toBe(true);
    act(() =>
      (seen.props.onViewChange as (event: unknown) => void)(
        new CustomEvent('os-view-change', { detail: { view: 'year', date: '2027-05-01' } }),
      ),
    );
    await waitFor(() => expect(view.location()).toBe('/o/a/leave/calendar?scale=year&date=2027-05-01'));
  });

  it('offers no Utilization in its toolbar: that is Planning’s (its strip stays off too)', async () => {
    renderApp('/o/a/leave/calendar', world());
    await screen.findByTestId('timeline');
    expect(seen.props.utilization).toBe('none');
  });

  it('asks with Leave’s form for the person and days drawn; leave without an account isn’t HR’s own', async () => {
    const api = world({
      held: HR,
      more: {
        'POST /api/v1/bookings': () =>
          json({ ...leave('p-cleo', MONDAY.start, MONDAY.end), warnings: [], usage: [] }, 201),
      },
    });
    renderApp('/o/a/leave/calendar', api);
    await screen.findByTestId('timeline');
    const event = draw('p-cleo', '2027-01-18T23:00:00Z', '2027-01-20T23:00:00Z');
    expect(event.defaultPrevented).toBe(true);
    const dialog = within(await screen.findByRole('dialog'));
    await dialog.findByRole('option', { name: 'Cleo' });
    expect((dialog.getByLabelText('For') as HTMLSelectElement).value).toBe('p-cleo');
    expect((dialog.getByLabelText('First day') as HTMLInputElement).value).toBe('2027-01-19');
    expect((dialog.getByLabelText('Last day') as HTMLInputElement).value).toBe('2027-01-20');
    fireEvent.click(dialog.getByRole('button', { name: 'Request leave' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const sent = api.requests.filter((r) => r.method === 'POST' && r.path === '/api/v1/bookings' && !isDryRun(r));
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toMatchObject({ resources: [{ resource_id: 'p-cleo' }], booked_for: null });
    expect(screen.getByText(/^(Recorded|Requested) for Cleo\.$/)).toBeTruthy();
  });

  it('takes a double click as that one day', async () => {
    renderApp('/o/a/leave/calendar', world());
    await screen.findByTestId('timeline');
    draw('p-alice', '2027-01-18T23:00:00Z', '2027-01-18T23:00:00Z');
    const dialog = within(await screen.findByRole('dialog'));
    expect((dialog.getByLabelText('First day') as HTMLInputElement).value).toBe('2027-01-19');
    expect((dialog.getByLabelText('Last day') as HTMLInputElement).value).toBe('2027-01-19');
  });

  it('asks for the person themself when they may not book for the one drawn on', async () => {
    renderApp('/o/a/leave/calendar', world());
    await screen.findByTestId('timeline');
    draw('p-ben', '2027-01-18T23:00:00Z', '2027-01-20T23:00:00Z');
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.queryByLabelText('For')).toBeNull();
    expect((dialog.getByLabelText('First day') as HTMLInputElement).value).toBe('2027-01-19');
  });

  it('opens no form for someone who isn’t in People and can’t record for others, and says why', async () => {
    renderApp('/o/a/leave/calendar', world({ own: [] }));
    await screen.findByTestId('timeline');
    expect(draw('p-ben', MONDAY.start, MONDAY.end).defaultPrevented).toBe(true);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(await screen.findByText(/You’re not in People yet/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Request leave' })).toBeNull();
  });
});
