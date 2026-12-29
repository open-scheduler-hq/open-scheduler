/**
 * Visitors in the app's own pages (M10 spec §6.5): a booking made through a booking link is for "Visitor" to everyone,
 * and for who may approve it, the desk and Equipment's admins the visitor's name, email address and note stand beside
 * it; an equipment admin saves a copy of what is kept, or deletes it.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { components } from '../src/api/products-schema';
import { VISITORS_ASKED } from '../src/visitors/people';
import { page, sent } from './admin';
import { bookingsAnswer, DESK, equipmentBooking, equipmentWorld, ITEMS, LOANS } from './equipment';
import { type FakeRequest, type Handler, json, refused } from './fake-api';
import { renderApp } from './render';

vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => () => <div data-testid={name} />;
  return { Timeline: view('timeline'), BookingList: view('list'), BookingForm: view('form'), Balances: view('b') };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div data-testid="calendar" /> }));
const saved = vi.hoisted(() => [] as { blob: Blob; name: string }[]);
vi.mock('@open-scheduler/elements/plugins', async (original) => ({
  ...(await original<typeof import('@open-scheduler/elements/plugins')>()),
  saveDownload: (blob: Blob, name: string) => saved.push({ blob, name }),
}));

type Visitor = components['schemas']['VisitorOut'];

const VISITORS = '/api/v1/plugins/products/equipment/visitors';
const GUEST = 'open-scheduler:guest:0b6f1b0e-2f0c-4a4e-9a51-0a4f7d1c2b3d';
const NOW = '2027-03-15T10:00:00Z';

const visitorOut = (more: Partial<Visitor> = {}): Visitor => ({
  booking_id: 'b-visit',
  name: 'Vera Example',
  email: 'vera@x.example',
  email_confirmed: true,
  note: 'For the open day',
  asked_at: '2027-03-15T08:00:00Z',
  kept_until: '2027-04-21T10:00:00Z',
  can_forget: false,
  ...more,
});

const VISIT = equipmentBooking({
  id: 'b-visit',
  status: 'requested',
  created_by: GUEST,
  booked_for: GUEST,
});
const HISTORY = [
  {
    id: 'h-1',
    booking_id: 'b-visit',
    status: 'requested',
    comment: null,
    user_id: GUEST,
    created_at: '2027-03-15T08:00:00Z',
  },
];

/** Equipment with the visitor's booking; `visitors`: what the plugin gives this reader. */
function world(visitors: Visitor[], more: Record<string, Handler> = {}, bookings = [VISIT]) {
  return equipmentWorld({
    held: DESK,
    more: {
      'GET /api/v1/series': () => page([]),
      'GET /api/v1/bookings': bookingsAnswer(bookings, { allowed: () => ['approve', 'check_out'] }),
      'GET /api/v1/bookings/{booking_id}': () => json(bookings[0]),
      'GET /api/v1/bookings/{booking_id}/history': () => page(HISTORY),
      'GET /api/v1/plugins/products/equipment/out-of-service': () => json({ booking_ids: [] }),
      'GET /api/v1/plugins/products/equipment/outages': () => page([]),
      [`GET ${VISITORS}`]: () => json({ items: visitors }),
      ...more,
    },
  });
}

const asked = (api: { requests: FakeRequest[] }) =>
  sent(api.requests, 'GET', VISITORS).map((request) => request.query.getAll('booking_id'));

beforeEach(() => {
  window.localStorage.clear();
  saved.length = 0;
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Approvals', () => {
  it('names the visitor, how to reach them and what they wrote', async () => {
    const api = world([visitorOut()]);
    renderApp('/o/a/approvals', api);
    expect(await screen.findByRole('heading', { level: 2, name: /Vera Example \(visitor\)/ })).toBeTruthy();
    const mail = screen.getByRole('link', { name: 'vera@x.example' });
    expect(mail.getAttribute('href')).toBe('mailto:vera@x.example');
    expect(screen.getByText('For the open day')).toBeTruthy();
    expect(screen.queryByText(/not confirmed/)).toBeNull();
    expect(asked(api)).toEqual([['b-visit']]);
  });

  it('says that nobody confirmed the address', async () => {
    renderApp('/o/a/approvals', world([visitorOut({ email_confirmed: false })]));
    expect(await screen.findByText(/address not confirmed/)).toBeTruthy();
  });

  it('says "Visitor" when who it is isn’t given or can’t be read, and asks nothing without a visitor', async () => {
    const view = renderApp('/o/a/approvals', world([], { [`GET ${VISITORS}`]: () => refused(500, 'internal') }));
    expect(await screen.findByRole('heading', { level: 2, name: /Visitor/ })).toBeTruthy();
    expect(screen.queryByText(/could|wrong/i)).toBeNull();
    view.unmount();
    const plain = equipmentBooking({ status: 'requested' });
    const api = world([], {}, [plain]);
    renderApp('/o/a/approvals', api);
    await screen.findByRole('button', { name: 'Approve' });
    expect(asked(api)).toEqual([]);
  });

  it('asks for many of them in parts', async () => {
    const many = Array.from({ length: VISITORS_ASKED + 1 }, (_, index) => ({ ...VISIT, id: `b-${index}` }));
    const api = world([], {}, many);
    renderApp('/o/a/approvals', api);
    await waitFor(() => expect(asked(api)).toHaveLength(2));
    expect(asked(api).map((ids) => ids.length)).toEqual([VISITORS_ASKED, 1]);
  });
});

describe('a booking’s details', () => {
  it('say "Visitor" to who isn’t given more, in its history too', async () => {
    renderApp('/o/a/bookings/b-visit', world([]));
    expect(await screen.findByText('Visitor')).toBeTruthy();
    expect(screen.getByText('Visitor: Requested')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save a copy' })).toBeNull();
  });

  it('give an approver who it is, and nothing to copy or to delete', async () => {
    renderApp('/o/a/bookings/b-visit', world([visitorOut({ can_forget: false })]));
    expect(await screen.findByText('Vera Example (visitor)')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'vera@x.example' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save a copy' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete the visitor’s data' })).toBeNull();
  });

  it('give an equipment admin a copy of what is kept, and delete it when asked twice', async () => {
    let kept = [visitorOut({ can_forget: true })];
    const api = world([], {
      [`GET ${VISITORS}`]: () => json({ items: kept }),
      [`DELETE ${VISITORS}/{booking_id}`]: () => {
        kept = [];
        return new Response(null, { status: 204 });
      },
    });
    renderApp('/o/a/bookings/b-visit', api);
    expect(await screen.findByText('Vera Example (visitor)')).toBeTruthy();
    expect(screen.getByText('The visitor’s data is deleted on Apr 21, 2027.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save a copy' }));
    const [file] = saved;
    expect(file?.name).toBe('visitor.json');
    const copy = JSON.parse((await file?.blob.text()) ?? '{}') as Record<string, unknown>;
    expect(copy).toMatchObject({ name: 'Vera Example', email: 'vera@x.example', note: 'For the open day' });
    expect(copy).not.toHaveProperty('can_forget');
    fireEvent.click(screen.getByRole('button', { name: 'Delete the visitor’s data' }));
    expect(sent(api.requests, 'DELETE', `${VISITORS}/b-visit`)).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete it' }));
    expect(await screen.findByText('The visitor’s data is deleted.')).toBeTruthy();
    expect(sent(api.requests, 'DELETE', `${VISITORS}/b-visit`)).toHaveLength(1);
    await waitFor(() => expect(screen.queryByText('Vera Example (visitor)')).toBeNull());
    expect(await screen.findByText('Visitor')).toBeTruthy();
  });

  it('say why it can’t be deleted while the item is out', async () => {
    renderApp(
      '/o/a/bookings/b-visit',
      world([visitorOut({ can_forget: true })], {
        [`DELETE ${VISITORS}/{booking_id}`]: () => refused(409, 'products.visit_out'),
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Delete the visitor’s data' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete it' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/return/i);
    expect(screen.getByText('Vera Example (visitor)')).toBeTruthy();
  });
});

describe('the desk', () => {
  const READY = equipmentBooking({
    ...VISIT,
    status: 'confirmed',
    booking_type_id: LOANS.id,
    resources: [{ resource_id: 'r-laptop', amount: 1 }],
    start: '2027-03-15T13:00:00Z',
    end: '2027-03-15T15:00:00Z',
  });

  it('reads whom it hands a loan to', async () => {
    const api = world([visitorOut()], { 'GET /api/v1/resources': () => page(ITEMS) }, [READY]);
    renderApp('/o/a/equipment/desk', api);
    const heading = await screen.findByRole('heading', { level: 2, name: 'To hand over' });
    const list = within(heading.closest('section') as HTMLElement);
    expect(await list.findByText('For Vera Example (visitor)')).toBeTruthy();
    expect(asked(api)).toEqual([['b-visit']]);
  });
});
