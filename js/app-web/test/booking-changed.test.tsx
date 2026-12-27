/**
 * What was done in a booking's details over a page (`bookingChanged`): each page that lists bookings reads them again.
 * My bookings and Equipment's My bookings show the changed booking in its row: booking-details.test.tsx.
 */
import { act, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bookingChanged } from '../src/reads/booking-changed';
import { DESK, EQUIPMENT_SPACE, equipmentBooking, equipmentWorld, foundItem, foundPage, ITEMS } from './equipment';
import { type fakeApi, type Handler, json, refused } from './fake-api';
import { leaveWorld } from './leave';
import { renderApp } from './render';

const reload = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock('@open-scheduler/react', async () => {
  const { forwardRef, useImperativeHandle } = await import('react');
  const view = (name: string) => () => <div data-testid={name} />;
  const Timeline = forwardRef<unknown>(function Timeline(_, ref) {
    useImperativeHandle(ref, () => ({ reload }));
    return <div data-testid="timeline" />;
  });
  return { Timeline, BookingList: view('list'), BookingForm: view('form'), Balances: view('balances') };
});
vi.mock('@open-scheduler/react/calendar', async () => {
  const { forwardRef, useImperativeHandle } = await import('react');
  return {
    Calendar: forwardRef<unknown>(function Calendar(_, ref) {
      useImperativeHandle(ref, () => ({ reload }));
      return <div data-testid="calendar" />;
    }),
  };
});

const MICROSCOPE = ITEMS.find((item) => item.id === 'r-microscope');
const AGENDA: Record<string, Handler> = {
  'GET /api/v1/plugins/products/equipment/find': () => foundPage([foundItem({ resource_id: 'r-microscope' })]),
  'GET /api/v1/plugins/products/equipment/outages': () => json({ items: [], next_cursor: null }),
  'GET /api/v1/resources/{resource_id}': () => json(MICROSCOPE),
  'GET /api/v1/resource-types/{resource_type_id}': () => json({ id: 'rt-instrument', name: 'Instruments' }),
  'GET /api/v1/workspaces/{workspace_id}/timeline': () =>
    json({
      workspace: EQUIPMENT_SPACE,
      nodes: [],
      resources: [MICROSCOPE],
      resource_types: [],
      booking_types: [],
      bookings: [],
      private_bookings: [],
      others: [],
      other_booking_types: [],
      other_workspaces: [],
      busy: [],
      non_working: [],
      blocked_periods: [],
    }),
  'GET /api/v1/plugins/products/equipment/items/{resource_id}': () =>
    json({ category_id: 'rt-instrument', qualification_required: false, qualified: false, out_of_service: [] }),
};
const equipment = (held?: string[]) => equipmentWorld({ ...(held ? { held } : {}), more: AGENDA });

beforeEach(() => {
  reload.mockClear();
  window.localStorage.clear();
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-03-15T09:07:00Z') });
});
afterEach(() => vi.useRealTimers());

/** Nothing is asked for any more: an answer comes at most 100 ms late (fake-api.ts). */
async function quiet(api: ReturnType<typeof fakeApi>) {
  for (let count = -1; count !== api.requests.length; ) {
    count = api.requests.length;
    await act(() => new Promise((done) => setTimeout(done, 150)));
  }
}

describe('a booking changed in its details', () => {
  it.each<[page: string, path: string, api: () => ReturnType<typeof fakeApi>, read: string]>([
    ['the desk', '/o/a/equipment/desk', () => equipment(DESK), '/v1/bookings?'],
    ['Find & book', '/o/a/equipment', equipment, '/equipment/find?'],
    // The page itself reads the item's loans everywhere, not in Equipment's workspace alone.
    ['an item’s “At the desk”', '/o/a/r/r-microscope', () => equipment(DESK), '/v1/bookings?workspace_id='],
    ['an item’s page', '/o/a/r/r-microscope', equipment, '/timeline?'],
    ['My leave', '/o/a/leave', leaveWorld, '/v1/bookings?'],
    ['the Team calendar', '/o/a/leave/calendar', leaveWorld, '/timeline?'],
  ])('is read again by %s', async (_, path, world, read) => {
    const api = world();
    renderApp(path, api);
    await screen.findByRole('heading', { level: 1 });
    const reads = () =>
      api.requests.filter((request) => request.method === 'GET' && `${request.path}?${request.query}`.includes(read))
        .length;
    await waitFor(() => expect(reads()).toBeGreaterThan(0));
    await quiet(api);
    const before = reads();
    act(() => bookingChanged(null));
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
  });

  // The focus goes back to what was pressed there, when the details close.
  it.each([
    ['the desk', '/o/a/equipment/desk', 'Nothing is overdue.', 'GET /api/v1/bookings'],
    ['Find & book', '/o/a/equipment', 'Microscope', 'GET /api/v1/plugins/products/equipment/find'],
    ['Equipment’s My bookings', '/o/a/equipment/bookings', 'Microscope', 'GET /api/v1/bookings'],
    ['My bookings', '/o/a/my', 'Microscope', 'GET /api/v1/bookings'],
  ])('leaves what %s shows when that can’t be read again', async (_, path, shown, read) => {
    const api = equipment(DESK);
    const [now, later] = ['2027-03-16T09:00:00Z', '2027-03-16T10:00:00Z'];
    api.route('GET /api/v1/bookings', () =>
      json({
        items: path.endsWith('desk') ? [] : [equipmentBooking({ start: now, end: later, booked_for: 'u-alice' })],
        next_cursor: null,
        allowed: {},
        users: [],
      }),
    );
    renderApp(path, api);
    const row = await screen.findByText(shown);
    await quiet(api);
    api.route(read, () => refused(503, 'server.unavailable'));
    act(() => bookingChanged(null));
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(row.isConnected).toBe(true);
  });

  it.each(['calendar', 'timeline'])('is read again by Rooms’ %s', async (show) => {
    const api = equipment();
    renderApp(`/o/a/equipment/calendar?show=${show}`, api);
    await screen.findByTestId(show);
    await quiet(api);
    const before = reload.mock.calls.length;
    act(() => bookingChanged(null));
    expect(reload).toHaveBeenCalledTimes(before + 1);
  });
});
