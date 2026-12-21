/**
 * Today at the desk (M10 spec §6.3): overdue loans, what to hand over, what is due back today and what is out of
 * service, in Equipment's day; a return with a problem that takes the loan's units out of service; reopening.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Schemas } from '@open-scheduler/core';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page as onePage, sent } from './admin';
import {
  bookingsAnswer,
  DESK,
  ENGINE_WORDS,
  type EquipmentWorld,
  equipmentBooking,
  equipmentWorld,
  ITEMS,
  LOANS,
  outageOut,
  ROOMS,
  TRIPODS,
} from './equipment';
import { type FakeRequest, json, refused } from './fake-api';
import { renderApp } from './render';

vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => () => <div data-testid={name} />;
  return { Timeline: view('timeline'), BookingList: view('list'), BookingForm: view('form'), Balances: view('b') };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div data-testid="calendar" /> }));

type Booking = Schemas['BookingOut'];

/** A Monday, 11:00 in Berlin: Equipment's day runs from 2027-03-14T23:00Z to 2027-03-15T23:00Z. */
const NOW = '2027-03-15T10:00:00Z';
const DAY_START = '2027-03-14T23:00:00.000Z';
const DAY_END = '2027-03-15T23:00:00.000Z';
const ZONE = process.env.TZ;

const loan = (overrides: Partial<Booking>) =>
  equipmentBooking({ booking_type_id: LOANS.id, booked_for: 'u-bob', ...overrides });
const out = { checked_out_at: '2027-03-13T09:00:00Z', checked_out_by: 'u-carol' };

const LATE = loan({
  id: 'b-late',
  resources: [{ resource_id: 'r-laptop', amount: 1 }],
  start: '2027-03-10T09:00:00Z',
  end: '2027-03-14T16:00:00Z',
  overdue: true,
  ...out,
});
const READY = equipmentBooking({
  id: 'b-ready',
  start: '2027-03-15T13:00:00Z',
  end: '2027-03-15T15:00:00Z',
  booked_for: 'u-carol',
});
/** Yesterday's loan, not collected yet. */
const UNCOLLECTED = loan({
  id: 'b-uncollected',
  resources: [{ resource_id: 'r-laptop', amount: 2 }],
  start: '2027-03-14T09:00:00Z',
  end: '2027-03-16T09:00:00Z',
});
const WAITING = equipmentBooking({
  id: 'b-waiting',
  status: 'requested',
  start: '2027-03-15T14:00:00Z',
  end: '2027-03-15T16:00:00Z',
});
const ROOM = equipmentBooking({
  id: 'b-room',
  booking_type_id: ROOMS.id,
  resources: [{ resource_id: 'r-ada', amount: 1 }],
  start: '2027-03-15T12:00:00Z',
  end: '2027-03-15T13:00:00Z',
});
/** One of the five tripods, out since Saturday, due back at 17:00 in Berlin. */
const DUE = loan({
  id: 'b-due',
  resources: [{ resource_id: TRIPODS.id, amount: 1 }],
  start: '2027-03-13T09:00:00Z',
  end: '2027-03-15T16:00:00Z',
  version: 4,
  ...out,
});
const TOMORROW = loan({ id: 'b-tomorrow', start: '2027-03-13T09:00:00Z', end: '2027-03-16T16:00:00Z', ...out });

function allowedOf(booking: Booking): string[] {
  if (booking.status !== 'confirmed' || booking.returned_at) return [];
  if (booking.checked_out_at) return ['return'];
  return booking.booking_type_id === ROOMS.id ? [] : ['check_out'];
}

interface DeskWorld extends EquipmentWorld {
  bookings?: Booking[];
  outages?: ReturnType<typeof outageOut>[];
}

function world(options: DeskWorld = {}) {
  const bookings = options.bookings ?? [LATE, READY, UNCOLLECTED, WAITING, ROOM, DUE, TOMORROW];
  const outages = options.outages ?? [];
  return equipmentWorld({
    held: DESK,
    ...options,
    more: {
      'GET /api/v1/bookings': bookingsAnswer(bookings, { allowed: allowedOf }),
      'GET /api/v1/resources': (request) => {
        const type = request.query.get('resource_type_id');
        return onePage([...ITEMS, TRIPODS].filter((item) => !type || item.resource_type_id === type));
      },
      'GET /api/v1/plugins/products/equipment/outages': () => json({ items: outages, next_cursor: null }),
      ...options.more,
    },
  });
}

const section = async (name: string) =>
  within((await screen.findByRole('heading', { level: 2, name })).closest('section') as HTMLElement);

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(NOW));
});
afterEach(() => {
  process.env.TZ = ZONE;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the four lists', () => {
  it('lists overdue loans, what to hand over and what is due back, in Equipment’s day, and no request', async () => {
    const api = world();
    renderApp('/o/a/equipment/desk', api);
    const overdue = await section('Overdue');
    expect(await overdue.findByRole('link', { name: 'Laptop' })).toBeTruthy();
    expect(overdue.getByText(/Bob/)).toBeTruthy();
    expect(overdue.getByText(/^Overdue since /)).toBeTruthy();
    const handOver = await section('To hand over');
    expect(await handOver.findByRole('link', { name: 'Microscope' })).toBeTruthy();
    expect(handOver.getByRole('link', { name: '2 × Laptop' })).toBeTruthy(); // yesterday's, still not collected
    expect(handOver.queryByRole('link', { name: 'Room Ada' })).toBeNull(); // nobody hands a room over
    expect(handOver.getAllByRole('button', { name: 'Check out' })).toHaveLength(2);
    const dueBack = await section('Due back today');
    expect(await dueBack.findByRole('link', { name: 'Tripod' })).toBeTruthy();
    expect(dueBack.getAllByRole('listitem')).toHaveLength(1); // not tomorrow's
    expect(screen.queryByText(/b-waiting/)).toBeNull();
    const reads = sent(api.requests, 'GET', '/api/v1/bookings');
    expect(reads.find((read) => read.query.get('overdue') === 'true')).toBeTruthy();
    const windows = reads.filter((read) => read.query.get('to') === DAY_END);
    expect(windows.map((read) => read.query.get('from')).sort()).toEqual([DAY_START, new Date(NOW).toISOString()]);
    for (const read of windows) expect(read.query.getAll('status')).toEqual(['confirmed']);
    const all = within(screen.getByRole('main'));
    expect(all.getAllByRole('link').some((link) => link.getAttribute('href') === '/o/a/bookings/b-waiting')).toBe(
      false,
    );
    expect(screen.getByRole('main').textContent).not.toMatch(ENGINE_WORDS);
  });

  it('says so when a list is empty', async () => {
    renderApp('/o/a/equipment/desk', world({ bookings: [] }));
    expect(await screen.findByText('Nothing is overdue.')).toBeTruthy();
    expect(screen.getByText('Nothing to hand over today.')).toBeTruthy();
    expect(screen.getByText('Nothing is due back today.')).toBeTruthy();
    expect(screen.getByText('Every item is in service.')).toBeTruthy();
  });

  it('speaks German, without the engine’s words', async () => {
    renderApp('/o/a/equipment/desk', world({ language: 'de', outages: [outageOut('r-ada')] }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Überfällig' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'Heute auszugeben' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'Heute fällige Rückgaben' })).toBeTruthy();
    expect(await screen.findByText(/^Rückgabe fällig: /)).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'Außer Betrieb' })).toBeTruthy();
    await screen.findByRole('link', { name: 'Room Ada' });
    expect(screen.getByRole('main').textContent).not.toMatch(ENGINE_WORDS);
  });

  it('says beside Check out when the item is out of service then, and keeps the button', async () => {
    renderApp('/o/a/equipment/desk', world({ outages: [outageOut('r-microscope')] }));
    const handOver = await section('To hand over');
    const row = within((await handOver.findByRole('link', { name: 'Microscope' })).closest('li') as HTMLElement);
    expect(row.getByText('Microscope is out of service then.')).toBeTruthy();
    expect(row.getByRole('button', { name: 'Check out' })).toBeTruthy();
    const laptops = within(handOver.getByRole('link', { name: '2 × Laptop' }).closest('li') as HTMLElement);
    expect(laptops.queryByText(/out of service/)).toBeNull();
  });

  it('hands a loan over, and it leaves the list', async () => {
    const bookings = [READY];
    renderApp(
      '/o/a/equipment/desk',
      world({
        bookings,
        more: {
          'POST /api/v1/bookings/{booking_id}/check-out': () => {
            bookings[0] = { ...READY, checked_out_at: NOW, checked_out_by: 'u-alice', version: 2 };
            return json(bookings[0]);
          },
        },
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Check out' }));
    expect(await screen.findByText('Nothing to hand over today.')).toBeTruthy();
    expect(await (await section('Due back today')).findByRole('link', { name: 'Microscope' })).toBeTruthy();
  });
});

describe('a return', () => {
  function returning(options: { outage?(request: FakeRequest): Response } = {}) {
    const bookings = [DUE];
    const api = world({
      bookings,
      more: {
        'POST /api/v1/bookings/{booking_id}/return': () => {
          bookings[0] = { ...DUE, returned_at: NOW, returned_by: 'u-alice', version: 5 };
          return json(bookings[0]);
        },
        'POST /api/v1/plugins/products/equipment/items/{resource_id}/out-of-service': (request) =>
          options.outage?.(request) ?? json(outageOut(TRIPODS.id).booking, 201),
      },
    });
    renderApp('/o/a/equipment/desk', api);
    return api;
  }

  const open = async () => {
    const dueBack = await section('Due back today');
    fireEvent.click(await dueBack.findByRole('button', { name: 'Return' }));
    return dueBack;
  };

  it('frees the rest of the loan when it comes back early, ticked already', async () => {
    const api = returning();
    const dueBack = await open();
    const release = dueBack.getByLabelText('It’s free again from now') as HTMLInputElement;
    expect(release.checked).toBe(true);
    fireEvent.click(dueBack.getByRole('button', { name: 'Confirm return' }));
    expect(await screen.findByText('Nothing is due back today.')).toBeTruthy();
    const [returned] = sent(api.requests, 'POST', '/api/v1/bookings/b-due/return');
    expect(returned?.body).toEqual({ release: true });
    expect(returned?.headers.get('If-Match')).toBe('"4"');
    expect(sent(api.requests, 'POST', `/api/v1/plugins/products/equipment/items/${TRIPODS.id}/out-of-service`)).toEqual(
      [],
    );
  });

  it('takes one of five tripods out of service when it comes back broken, and four stay', async () => {
    const api = returning();
    const dueBack = await open();
    fireEvent.change(dueBack.getByLabelText('A problem with it (optional)'), { target: { value: 'A leg is bent' } });
    fireEvent.click(dueBack.getByLabelText('Take it out of service'));
    expect(dueBack.queryByLabelText(/How many/)).toBeNull(); // the loan had one: that one
    fireEvent.click(dueBack.getByRole('button', { name: 'Confirm return' }));
    expect(await screen.findByText('Nothing is due back today.')).toBeTruthy();
    const returned = sent(api.requests, 'POST', '/api/v1/bookings/b-due/return');
    const taken = sent(api.requests, 'POST', `/api/v1/plugins/products/equipment/items/${TRIPODS.id}/out-of-service`);
    expect(returned.map((request) => request.body)).toEqual([{ comment: 'A leg is bent', release: true }]);
    expect(taken.map((request) => request.body)).toEqual([{ amount: 1 }]); // the problem stays on the loan
    expect(api.requests.indexOf(returned[0] as FakeRequest)).toBeLessThan(
      api.requests.indexOf(taken[0] as FakeRequest),
    );
  });

  it('gives the outage its own note, said to be read by everyone who sees the item, and keeps the problem private', async () => {
    const api = returning();
    const dueBack = await open();
    const hint = 'Everyone who can see this item can read this.';
    expect(dueBack.queryByText(hint)).toBeNull();
    expect(dueBack.queryByLabelText('Note on the item (optional)')).toBeNull();
    fireEvent.change(dueBack.getByLabelText('A problem with it (optional)'), { target: { value: 'Bob dropped it' } });
    fireEvent.click(dueBack.getByLabelText('Take it out of service'));
    const outageNote = dueBack.getByLabelText('Note on the item (optional)') as HTMLTextAreaElement;
    expect(outageNote.value).toBe(''); // nothing private moves over by accident
    expect(dueBack.getByText(hint)).toBeTruthy();
    expect(outageNote.getAttribute('aria-describedby')).toBe(dueBack.getByText(hint).id);
    fireEvent.change(outageNote, { target: { value: 'A leg is bent' } });
    fireEvent.click(dueBack.getByRole('button', { name: 'Confirm return' }));
    expect(await screen.findByText('Nothing is due back today.')).toBeTruthy();
    const returned = sent(api.requests, 'POST', '/api/v1/bookings/b-due/return');
    const taken = sent(api.requests, 'POST', `/api/v1/plugins/products/equipment/items/${TRIPODS.id}/out-of-service`);
    expect(returned.map((request) => request.body)).toEqual([{ comment: 'Bob dropped it', release: true }]);
    expect(taken.map((request) => request.body)).toEqual([{ amount: 1, note: 'A leg is bent' }]);
  });

  it('says a refusal’s times in Equipment’s zone, not the browser’s', async () => {
    process.env.TZ = 'America/Los_Angeles';
    returning({
      outage: () =>
        refused(409, 'booking.over_capacity', {
          params: { start: '2027-03-15T16:00:00Z', end: '2027-03-15T17:00:00Z', load: 6, capacity: 5 },
        }),
    });
    const dueBack = await open();
    fireEvent.click(dueBack.getByLabelText('Take it out of service'));
    fireEvent.click(dueBack.getByRole('button', { name: 'Confirm return' }));
    const alert = await dueBack.findByRole('alert');
    expect(alert.textContent).toMatch(/5:00\s?PM/); // 17:00 in Berlin
    expect(alert.textContent).not.toMatch(/9:00\s?AM/); // in Los Angeles
  });

  it('asks how many when the loan had several, at most its own', async () => {
    const bookings = [{ ...DUE, resources: [{ resource_id: TRIPODS.id, amount: 3 }] }];
    const api = world({
      bookings,
      more: {
        'POST /api/v1/bookings/{booking_id}/return': () => json({ ...bookings[0], returned_at: NOW }),
        'POST /api/v1/plugins/products/equipment/items/{resource_id}/out-of-service': () =>
          json(outageOut(TRIPODS.id).booking, 201),
      },
    });
    renderApp('/o/a/equipment/desk', api);
    const dueBack = await open();
    fireEvent.click(dueBack.getByLabelText('Take it out of service'));
    const amount = dueBack.getByLabelText('How many of the 3 to take out of service') as HTMLInputElement;
    expect([amount.value, amount.max]).toEqual(['3', '3']);
    fireEvent.change(amount, { target: { value: '1' } });
    fireEvent.click(dueBack.getByRole('button', { name: 'Confirm return' }));
    await waitFor(() =>
      expect(
        sent(api.requests, 'POST', `/api/v1/plugins/products/equipment/items/${TRIPODS.id}/out-of-service`).map(
          (request) => request.body,
        ),
      ).toEqual([{ amount: 1 }]),
    );
  });

  it('says when the second step fails, and offers it again without returning twice', async () => {
    let tries = 0;
    const api = returning({
      outage: () => {
        tries += 1;
        return tries === 1
          ? refused(409, 'products.already_out_of_service', { params: { left: 0 } })
          : json(outageOut(TRIPODS.id).booking, 201);
      },
    });
    const dueBack = await open();
    fireEvent.click(dueBack.getByLabelText('Take it out of service'));
    fireEvent.click(dueBack.getByRole('button', { name: 'Confirm return' }));
    const alert = await dueBack.findByRole('alert');
    expect(alert.textContent).toMatch(/^It’s returned, but Tripod is still in service: /);
    fireEvent.click(dueBack.getByRole('button', { name: 'Take it out of service' }));
    expect(await screen.findByText('Nothing is due back today.')).toBeTruthy();
    expect(sent(api.requests, 'POST', '/api/v1/bookings/b-due/return')).toHaveLength(1);
    expect(tries).toBe(2);
  });

  it('keeps offering the second step when the lists are read again meanwhile', async () => {
    const bookings = [DUE, READY];
    let tries = 0;
    const api = world({
      bookings,
      more: {
        'POST /api/v1/bookings/{booking_id}/return': () => {
          bookings[0] = { ...DUE, returned_at: NOW, returned_by: 'u-alice', version: 5 };
          return json(bookings[0]);
        },
        'POST /api/v1/bookings/{booking_id}/check-out': () => {
          bookings[1] = { ...READY, checked_out_at: NOW, checked_out_by: 'u-alice', version: 2 };
          return json(bookings[1]);
        },
        'POST /api/v1/plugins/products/equipment/items/{resource_id}/out-of-service': () => {
          tries += 1;
          return tries === 1 ? refused(503, 'service.unavailable') : json(outageOut(TRIPODS.id).booking, 201);
        },
      },
    });
    renderApp('/o/a/equipment/desk', api);
    const dueBack = await open();
    fireEvent.click(dueBack.getByLabelText('Take it out of service'));
    fireEvent.click(dueBack.getByRole('button', { name: 'Confirm return' }));
    expect(await dueBack.findByRole('alert')).toBeTruthy();
    fireEvent.click((await section('To hand over')).getByRole('button', { name: 'Check out' }));
    expect(await screen.findByText('Nothing to hand over today.')).toBeTruthy();
    expect(await dueBack.findByRole('link', { name: 'Microscope' })).toBeTruthy(); // read again
    expect(dueBack.getByRole('alert').textContent).toMatch(/Tripod is still in service/);
    fireEvent.click(dueBack.getByRole('button', { name: 'Take it out of service' }));
    await waitFor(() => expect(dueBack.queryByRole('link', { name: 'Tripod' })).toBeNull());
    expect(sent(api.requests, 'POST', '/api/v1/bookings/b-due/return')).toHaveLength(1);
    expect(tries).toBe(2);
  });

  it('stops at a refused return, and takes nothing out of service', async () => {
    const api = world({
      bookings: [DUE],
      more: {
        'POST /api/v1/bookings/{booking_id}/return': () => refused(409, 'booking.checked_out'),
      },
    });
    renderApp('/o/a/equipment/desk', api);
    const dueBack = await open();
    fireEvent.click(dueBack.getByLabelText('Take it out of service'));
    fireEvent.click(dueBack.getByRole('button', { name: 'Confirm return' }));
    expect(await dueBack.findByRole('alert')).toBeTruthy();
    expect(sent(api.requests, 'POST', `/api/v1/plugins/products/equipment/items/${TRIPODS.id}/out-of-service`)).toEqual(
      [],
    );
  });

  it('offers no “free again” for an overdue loan', async () => {
    renderApp('/o/a/equipment/desk', world({ bookings: [LATE] }));
    const overdue = await section('Overdue');
    fireEvent.click(await overdue.findByRole('button', { name: 'Return' }));
    expect(overdue.queryByLabelText('It’s free again from now')).toBeNull();
    expect(overdue.getByLabelText('Take it out of service')).toBeTruthy();
  });
});

describe('out of service', () => {
  const inTheWay = equipmentBooking({
    id: 'b-in-the-way',
    booking_type_id: ROOMS.id,
    resources: [{ resource_id: 'r-ada', amount: 1 }],
    start: '2027-03-16T09:00:00Z',
    end: '2027-03-16T10:00:00Z',
  });

  it('lists each item with its note and the bookings in the way, which link to the booking', async () => {
    const outages = [
      outageOut('r-ada', { description: 'The screen is broken' }, { overlapping: [inTheWay], overlapping_count: 3 }),
      outageOut('r-laptop', { resources: [{ resource_id: 'r-laptop', amount: 2 }] }, { until_reopened: false }),
    ];
    renderApp('/o/a/equipment/desk', world({ outages }));
    const list = await section('Out of service');
    const ada = within((await list.findByRole('link', { name: 'Room Ada' })).closest('li') as HTMLElement);
    expect(ada.getByText('The screen is broken')).toBeTruthy();
    expect(ada.getByText(/until it’s back in service/)).toBeTruthy();
    const link = ada.getAllByRole('link').find((found) => found.getAttribute('href') === '/o/a/bookings/b-in-the-way');
    expect(link).toBeTruthy();
    expect(ada.getByText('and 2 more')).toBeTruthy();
    const laptops = within(list.getByRole('link', { name: 'Laptop' }).closest('li') as HTMLElement);
    expect(laptops.getByText('2 of 5')).toBeTruthy();
  });

  it('reads every page of them', async () => {
    const api = world({
      more: {
        'GET /api/v1/plugins/products/equipment/outages': (request) =>
          request.query.get('cursor')
            ? json({ items: [outageOut('r-laptop')], next_cursor: null })
            : json({ items: [outageOut('r-ada')], next_cursor: 'next' }),
      },
    });
    renderApp('/o/a/equipment/desk', api);
    const list = await section('Out of service');
    expect(await list.findByRole('link', { name: 'Laptop' })).toBeTruthy();
    expect(list.getByRole('link', { name: 'Room Ada' })).toBeTruthy();
  });

  it('asks once before reopening, then the row goes', async () => {
    const outages = [outageOut('r-ada'), outageOut('r-laptop')];
    const api = world({
      outages,
      more: {
        'POST /api/v1/plugins/products/equipment/outages/{booking_id}/reopen': () =>
          new Response(null, { status: 204 }),
      },
    });
    renderApp('/o/a/equipment/desk', api);
    const list = await section('Out of service');
    const ada = within((await list.findByRole('link', { name: 'Room Ada' })).closest('li') as HTMLElement);
    fireEvent.click(ada.getByRole('button', { name: 'Back in service' }));
    expect(sent(api.requests, 'POST', '/api/v1/plugins/products/equipment/outages/o-r-ada/reopen')).toEqual([]);
    fireEvent.click(ada.getByRole('button', { name: 'Yes, it’s back in service' }));
    await waitFor(() => expect(list.queryByRole('link', { name: 'Room Ada' })).toBeNull());
    expect(list.getByRole('link', { name: 'Laptop' })).toBeTruthy();
    expect(sent(api.requests, 'POST', '/api/v1/plugins/products/equipment/outages/o-r-ada/reopen')).toHaveLength(1);
  });

  it('says why a reopening was refused, and keeps the row', async () => {
    renderApp(
      '/o/a/equipment/desk',
      world({
        outages: [outageOut('r-ada')],
        more: {
          'POST /api/v1/plugins/products/equipment/outages/{booking_id}/reopen': () =>
            refused(409, 'products.outage_over'),
        },
      }),
    );
    const list = await section('Out of service');
    const ada = within((await list.findByRole('link', { name: 'Room Ada' })).closest('li') as HTMLElement);
    fireEvent.click(ada.getByRole('button', { name: 'Back in service' }));
    fireEvent.click(ada.getByRole('button', { name: 'Yes, it’s back in service' }));
    expect(await ada.findByRole('alert')).toBeTruthy();
    expect(list.getByRole('link', { name: 'Room Ada' })).toBeTruthy();
  });
});

describe('the style sheet', () => {
  function styled(html: string) {
    const style = document.createElement('style');
    style.textContent = readFileSync(join(import.meta.dirname, '..', 'src', 'styles', 'app.css'), 'utf8');
    document.head.append(style);
    document.body.innerHTML = html;
    return (selector: string) => getComputedStyle(document.querySelector(selector) as Element);
  }
  afterEach(() => {
    document.head.innerHTML = '';
    document.body.innerHTML = '';
  });

  it('lays the desk’s and an item’s lists out as the other lists of bookings', () => {
    const of = styled('<ul class="booking-rows"></ul><ul class="booking-list"></ul>');
    for (const property of ['display', 'listStyleType', 'paddingLeft', 'rowGap'] as const) {
      expect(of('.booking-rows')[property]).toBe(of('.booking-list')[property]);
    }
    expect(of('.booking-rows').display).toBe('grid');
  });

  it('puts an item’s out of service notice at the start, not centered', () => {
    const of = styled('<div class="equipment-on-item"><div class="notice equipment-out-of-service"></div></div>');
    expect([of('.equipment-out-of-service').marginLeft, of('.equipment-out-of-service').marginRight]).toEqual([
      '0px',
      '0px',
    ]);
  });

  it('gives Equipment’s booking dialog its content’s height on a phone, not the screen’s', () => {
    const css = readFileSync(join(import.meta.dirname, '..', 'src', 'styles', 'app.css'), 'utf8');
    const phone = [...css.matchAll(/@media \(max-width: 599\.98px\) \{([\s\S]*?)\n\}/g)].map((found) => found[1]);
    expect(phone.some((block) => /\.dialog\.equipment-book \{[^}]*height: auto;/.test(block ?? ''))).toBe(true);
  });
});
