/**
 * Equipment's My bookings (M10 spec §6.3): the person's own loans and bookings of its categories, the loans out first
 * with when they are due back, then what comes with its status and Cancel, then their qualifications; and on the
 * approvals, a request whose item is out of service in its time (D2 decision 5).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { booking, page } from './bookings';
import { BOOKING_TYPES, ENGINE_WORDS, EQUIPMENT_WORKSPACE, equipmentWorld } from './equipment';
import { type FakeRequest, json, refused } from './fake-api';
import { renderApp } from './render';

vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => () => <div data-testid={name} />;
  return { Timeline: view('timeline'), BookingList: view('list'), BookingForm: view('form'), Balances: view('b') };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div data-testid="calendar" /> }));

const NOW = new Date('2027-01-11T12:00:00Z'); // a Monday, 13:00 in Berlin
const ZONE = process.env.TZ;

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  process.env.TZ = 'Asia/Tokyo'; // the browser's zone never shows through
});

afterEach(() => {
  vi.useRealTimers();
  process.env.TZ = ZONE;
  vi.restoreAllMocks();
});

function equipmentBooking(id: string, overrides: Record<string, unknown> = {}) {
  return booking({
    id,
    workspace_id: EQUIPMENT_WORKSPACE,
    booking_type_id: 'bt-loan',
    resources: [{ resource_id: 'r-laptop', amount: 1 }],
    fields: {},
    created_by: 'u-alice',
    booked_for: 'u-alice',
    status: 'confirmed',
    start: '2027-01-20T08:00:00Z',
    end: '2027-01-20T16:00:00Z',
    handover: 'staff',
    checked_out_at: null,
    returned_at: null,
    overdue: false,
    ...overrides,
  });
}

interface Answers {
  window?: ReturnType<typeof equipmentBooking>[];
  overdue?: ReturnType<typeof equipmentBooking>[];
  allowed?: Record<string, string[]>;
  qualifications?: () => Response;
  more?: Parameters<typeof equipmentWorld>[0];
}

function world(answers: Answers = {}) {
  return equipmentWorld({
    ...answers.more,
    more: {
      'GET /api/v1/bookings': (request) => {
        const items = request.query.get('overdue') === 'true' ? (answers.overdue ?? []) : (answers.window ?? []);
        const allowed = Object.fromEntries(
          items.map((item) => [item.id, answers.allowed?.[item.id as string] ?? ['view']]),
        );
        return json(page(items, null, { allowed, users: [] }));
      },
      'GET /api/v1/plugins/products/equipment/qualifications/mine':
        answers.qualifications ?? (() => json({ items: [] })),
      ...answers.more?.more,
    },
  });
}

const rowsOf = (section: HTMLElement) =>
  within(section)
    .getAllByRole('listitem')
    .map((row) => row.textContent ?? '');

async function sectionNamed(name: string): Promise<HTMLElement> {
  const heading = await screen.findByRole('heading', { level: 2, name });
  const section = heading.closest('section');
  if (!section) throw new Error(`no section ${name}`);
  return section;
}

describe('My bookings', () => {
  it('reads the person’s own in Equipment, from today, and the loans out past their end', async () => {
    const fake = world({ window: [equipmentBooking('b-1')] });
    renderApp('/o/a/equipment/bookings', fake);
    await sectionNamed('Coming up');
    const reads = fake.requests.filter((request) => request.path === '/api/v1/bookings');
    const windowed = reads.find((request) => request.query.get('overdue') !== 'true');
    const overdue = reads.find((request) => request.query.get('overdue') === 'true');
    expect(windowed?.query.get('mine')).toBe('true');
    expect(windowed?.query.get('workspace_id')).toBe(EQUIPMENT_WORKSPACE);
    expect(windowed?.query.get('from')).toBe('2027-01-10T23:00:00.000Z'); // midnight in Berlin
    expect(overdue?.query.get('mine')).toBe('true');
    expect(overdue?.query.get('workspace_id')).toBe(EQUIPMENT_WORKSPACE);
    expect(overdue?.query.has('from')).toBe(false);
  });

  it('lists only bookings of a category that are for the person', async () => {
    renderApp(
      '/o/a/equipment/bookings',
      world({
        window: [
          equipmentBooking('b-mine', { start: '2027-01-21T08:00:00Z', end: '2027-01-21T16:00:00Z' }),
          equipmentBooking('b-for-bob', { booked_for: 'u-bob', resources: [{ resource_id: 'r-ada', amount: 1 }] }),
          equipmentBooking('b-by-desk', {
            created_by: 'u-desk',
            booking_type_id: 'bt-instrument',
            resources: [{ resource_id: 'r-microscope', amount: 1 }],
          }),
          equipmentBooking('b-maintenance', { booking_type_id: 'bt-maintenance', booked_for: null }),
          equipmentBooking('b-elsewhere', { booking_type_id: 't-other' }),
          equipmentBooking('b-made', { booked_for: null, booking_type_id: 'bt-room' }),
        ],
      }),
    );
    const coming = await sectionNamed('Coming up');
    await waitFor(() => expect(rowsOf(coming)).toHaveLength(3));
    const [first, second, third] = rowsOf(coming);
    expect(first).toContain('Microscope'); // Jan 20, for Alice by the desk
    expect(second).toContain('Laptop'); // Jan 20, made by Alice for nobody
    expect(third).toContain('Laptop'); // Jan 21
    expect(third).toContain('Jan 21, 2027, 9:00');
    expect(screen.queryByText(/Room Ada/)).toBeNull();
  });

  it('shows the loans out first, with when they are due back, in Equipment’s zone', async () => {
    renderApp(
      '/o/a/equipment/bookings',
      world({
        window: [
          equipmentBooking('b-out', {
            start: '2027-01-11T08:00:00Z',
            end: '2027-01-12T16:00:00Z',
            checked_out_at: '2027-01-11T08:05:00Z',
          }),
          equipmentBooking('b-back', {
            start: '2027-01-11T07:00:00Z',
            end: '2027-01-11T09:00:00Z',
            checked_out_at: '2027-01-11T07:00:00Z',
            returned_at: '2027-01-11T08:30:00Z',
          }),
        ],
        overdue: [
          equipmentBooking('b-late', {
            booking_type_id: 'bt-instrument',
            resources: [{ resource_id: 'r-microscope', amount: 1 }],
            start: '2027-01-04T08:00:00Z',
            end: '2027-01-08T16:00:00Z',
            checked_out_at: '2027-01-04T08:00:00Z',
            overdue: true,
          }),
        ],
      }),
    );
    const out = await sectionNamed('On loan');
    await waitFor(() => expect(rowsOf(out)).toHaveLength(2));
    const [late, due] = rowsOf(out);
    expect(late).toContain('Microscope');
    expect(late).toContain('Overdue since Jan 8, 2027, 5:00 PM');
    expect(due).toContain('Laptop');
    expect(due).toContain('Due back Jan 12, 2027, 5:00 PM');
    expect(within(out).queryByRole('button', { name: 'Cancel booking' })).toBeNull();
    const headings = screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent);
    expect(headings.indexOf('On loan')).toBeLessThan(headings.indexOf('Coming up'));
    // A loan given back isn't out, nor still to come.
    expect(screen.getByText('You have no bookings coming up.')).toBeTruthy();
  });

  it('cancels what comes where the server allows it, and says a refusal', async () => {
    const cancelled: FakeRequest[] = [];
    let refuse = true;
    renderApp(
      '/o/a/equipment/bookings',
      world({
        window: [equipmentBooking('b-1', { status: 'requested', booking_type_id: 'bt-instrument' })],
        allowed: { 'b-1': ['view', 'cancel'] },
        more: {
          more: {
            'POST /api/v1/bookings/{booking_id}/cancel': (request) => {
              cancelled.push(request);
              if (refuse) {
                refuse = false;
                return refused(409, 'booking.state_conflict');
              }
              return json(equipmentBooking('b-1', { status: 'cancelled', version: 4 }));
            },
          },
        },
      }),
    );
    const coming = await sectionNamed('Coming up');
    await waitFor(() => expect(within(coming).getByText('Requested')).toBeTruthy());
    const cancel = async () => {
      fireEvent.click(within(coming).getByRole('button', { name: 'Cancel booking' }));
      fireEvent.click(await within(coming).findByRole('button', { name: 'Yes, cancel it' }));
    };
    await cancel();
    expect(await within(coming).findByRole('alert')).toBeTruthy();
    await cancel();
    expect(await within(coming).findByText('Cancelled')).toBeTruthy();
    expect(cancelled.map((request) => request.params.booking_id)).toEqual(['b-1', 'b-1']);
  });

  it('lists the person’s qualifications with their last day, when they have any', async () => {
    const app = renderApp(
      '/o/a/equipment/bookings',
      world({
        qualifications: () =>
          json({
            items: [
              {
                id: 'q-1',
                user_id: 'u-alice',
                target_kind: 'item',
                target_id: 'r-microscope',
                valid_until: '2027-06-30',
              },
              { id: 'q-2', user_id: 'u-alice', target_kind: 'category', target_id: 'rt-loan', valid_until: null },
            ],
          }),
      }),
    );
    const held = await sectionNamed('Your qualifications');
    await waitFor(() => expect(rowsOf(held)).toHaveLength(2));
    const [microscope, loans] = rowsOf(held);
    expect(microscope).toContain('Microscope');
    expect(microscope).toContain('Until Jun 30, 2027');
    expect(loans).toContain('Loan items');
    expect(loans).toContain('No end date');
    app.unmount();
    renderApp('/o/a/equipment/bookings', world());
    await sectionNamed('Coming up');
    expect(screen.queryByRole('heading', { name: 'Your qualifications' })).toBeNull();
  });

  it('says when there is nothing, and never in the engine’s words', async () => {
    renderApp('/o/a/equipment/bookings', world());
    expect(await screen.findByText('You have no bookings coming up.')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'On loan' })).toBeNull();
    expect(ENGINE_WORDS.test(document.body.textContent ?? '')).toBe(false);
  });

  it('draws in German', async () => {
    renderApp(
      '/o/a/equipment/bookings',
      world({
        window: [equipmentBooking('b-out', { end: '2027-01-12T16:00:00Z', checked_out_at: '2027-01-11T08:05:00Z' })],
        more: { language: 'de' },
      }),
    );
    const out = await sectionNamed('Ausgeliehen');
    await waitFor(() => expect(rowsOf(out)[0]).toContain('Rückgabe bis'));
    expect(ENGINE_WORDS.test(document.body.textContent ?? '')).toBe(false);
  });
});

describe('the approvals', () => {
  const requests = [
    equipmentBooking('b-broken', { status: 'requested', booking_type_id: 'bt-instrument', booked_for: 'u-bob' }),
    equipmentBooking('b-fine', { status: 'requested', booking_type_id: 'bt-instrument', booked_for: 'u-bob' }),
    booking({ id: 'b-leave', workspace_id: 'w-1', start: '2027-02-01T08:00:00Z', end: '2027-02-01T16:00:00Z' }),
  ];

  function approvals(answer: () => Response, seen: FakeRequest[], more: Record<string, unknown> = {}) {
    return world({
      more: {
        held: ['workspace.view', 'booking.approve'],
        more: {
          'GET /api/v1/series': () => json(page([])),
          'GET /api/v1/booking-types': () => json(page(BOOKING_TYPES)),
          'GET /api/v1/bookings': () =>
            json(page(requests, null, { users: [{ id: 'u-bob', display_name: 'Bob' }], allowed: {} })),
          'GET /api/v1/plugins/products/equipment/out-of-service': (request) => {
            seen.push(request);
            return answer();
          },
          ...more,
        },
      },
    });
  }

  const decisions = () => screen.getAllByRole('listitem').filter((item) => item.classList.contains('decision'));

  it('say when an item of a request is out of service in its time, asking about Equipment’s only', async () => {
    const seen: FakeRequest[] = [];
    renderApp(
      '/o/a/approvals',
      approvals(() => json({ booking_ids: ['b-broken'] }), seen),
    );
    await waitFor(() => expect(decisions()).toHaveLength(3));
    await waitFor(() => expect(decisions()[0]?.textContent).toContain('The item is out of service during this time.'));
    expect(decisions()[1]?.textContent).not.toContain('out of service');
    expect(seen).toHaveLength(1);
    expect(seen[0]?.query.getAll('booking_id')).toEqual(['b-broken', 'b-fine']);
  });

  it('still list the requests when the question fails', async () => {
    const seen: FakeRequest[] = [];
    renderApp(
      '/o/a/approvals',
      approvals(() => refused(500, 'internal'), seen),
    );
    await waitFor(() => expect(decisions()).toHaveLength(3));
    await waitFor(() => expect(seen).toHaveLength(1));
    expect(screen.queryByText(/out of service/)).toBeNull();
  });

  it('ask nothing without Equipment', async () => {
    const seen: FakeRequest[] = [];
    renderApp(
      '/o/a/approvals',
      approvals(() => json({ booking_ids: ['b-broken'] }), seen, { 'GET /api/app/v1/products': () => json([]) }),
    );
    await waitFor(() => expect(decisions()).toHaveLength(3));
    expect(seen).toHaveLength(0);
  });
});

describe('the style sheet', () => {
  it('makes an overdue loan’s line stand out, as an item’s page does', () => {
    const css = readFileSync(join(import.meta.dirname, '..', 'src', 'styles', 'app.css'), 'utf8');
    const style = document.createElement('style');
    style.textContent = css;
    document.head.append(style);
    document.body.innerHTML = '<span class="loan-due overdue">Overdue</span><span class="loan-due">Due</span>';
    const [overdue, due] = [...document.querySelectorAll('.loan-due')].map((element) => getComputedStyle(element));
    expect(overdue?.fontWeight).toBe('600');
    expect(due?.fontWeight).not.toBe('600');
    // jsdom resolves no var(): the danger color, light and dark, is the rule's.
    expect(css).toMatch(/\.loan-due\.overdue \{[^}]*color: var\(--os-app-danger\);/);
    style.remove();
    document.body.innerHTML = '';
  });
});
