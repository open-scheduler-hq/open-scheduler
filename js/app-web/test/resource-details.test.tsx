/**
 * What an item is, over the page it was pressed in (`?resource=<id>`): from Find & book, from a booking's details and
 * from the reports. The page a QR code opens (`/r/<id>`) stays, with the same in it (resource-page.test.tsx,
 * equipment-item.test.tsx).
 */
import { createRegistry } from '@open-scheduler/core';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { BrowserRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { resourceTypeOut } from './admin';
import { page } from './bookings';
import {
  DESK,
  EQUIPMENT_SPACE,
  type EquipmentWorld,
  equipmentBooking,
  equipmentWorld,
  foundItem,
  foundPage,
  ITEMS,
  isDryRun,
} from './equipment';
import { type fakeApi, type Handler, json, refused } from './fake-api';

vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => () => <div data-testid={name} />;
  return { Timeline: view('timeline'), BookingList: view('list'), BookingForm: view('form'), Balances: view('b') };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div data-testid="calendar" /> }));

/** Monday 2027-03-15, 10:07 in Berlin. */
const NOW = new Date('2027-03-15T09:07:00Z');
const MICROSCOPE = ITEMS.find((item) => item.id === 'r-microscope');

/** The microscope's one booking of this week, which its agenda shows. */
const BOOKED = equipmentBooking({ id: 'b-1', start: '2027-03-16T09:00:00Z', end: '2027-03-16T10:00:00Z' });

function world(more: Record<string, Handler> = {}, held?: EquipmentWorld['held']) {
  return equipmentWorld({
    ...(held ? { held } : {}),
    more: {
      'GET /api/v1/plugins/products/equipment/find': () => foundPage([foundItem({ resource_id: 'r-microscope' })]),
      'GET /api/app/v1/organization/people': () => json({ items: [], next_cursor: null }),
      'POST /api/v1/bookings': () => json(equipmentBooking(), 201),
      'GET /api/v1/resources/{resource_id}': () => json(MICROSCOPE),
      'GET /api/v1/resource-types/{resource_type_id}': (request) =>
        json(resourceTypeOut({ id: request.params.resource_type_id ?? '', name: 'Instruments' })),
      'GET /api/v1/workspaces/{workspace_id}/timeline': () =>
        json({
          workspace: EQUIPMENT_SPACE,
          nodes: [],
          resources: [MICROSCOPE],
          resource_types: [],
          booking_types: [{ id: BOOKED.booking_type_id, name: 'Instrument booking', workspace_id: EQUIPMENT_SPACE.id }],
          bookings: [BOOKED],
          private_bookings: [],
          others: [],
          other_booking_types: [],
          other_workspaces: [],
          busy: [],
          non_working: [],
          blocked_periods: [],
        }),
      'GET /api/v1/plugins/products/equipment/items/{resource_id}': () =>
        json({
          category_id: MICROSCOPE?.resource_type_id,
          qualification_required: false,
          qualified: false,
          out_of_service: [],
        }),
      'GET /api/v1/bookings': () => json(page([BOOKED], null, { allowed: { 'b-1': ['cancel'] }, users: [] })),
      'GET /api/v1/bookings/{booking_id}': () => json(BOOKED),
      'GET /api/v1/bookings/{booking_id}/history': () => json(page([])),
      ...more,
    },
  });
}

function show(path: string, api: ReturnType<typeof fakeApi>) {
  window.history.replaceState(null, '', '/before');
  window.history.pushState(null, '', path);
  draw(api);
  return api;
}

function draw(api: ReturnType<typeof fakeApi>) {
  render(
    <BrowserRouter>
      <App fetchImpl={api.fetch} plugins={{ registry: createRegistry() }} />
    </BrowserRouter>,
  );
}

/** The browser's reload: everything is drawn anew, on the step of the history it was on. */
function reload(api: ReturnType<typeof fakeApi>) {
  cleanup();
  draw(api);
}

const where = () => `${window.location.pathname}${window.location.search}`;
const dialogs = () => screen.queryAllByRole('dialog', { hidden: true });
const named = (name: string) => screen.findByRole('dialog', { name });

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

/** Find & book, with the microscope's details open over it. */
async function opened(more: Record<string, Handler> = {}) {
  const api = show('/o/a/equipment', world(more));
  const list = await screen.findByRole('region', { name: 'Items' });
  const link = await within(list).findByRole('link', { name: 'Microscope' });
  const before = where();
  link.focus();
  fireEvent.click(link);
  const dialog = await named('Microscope');
  await within(dialog).findByRole('button', { name: 'Book' });
  return { api, link, before, dialog };
}

describe('an item’s details over Find & book', () => {
  it('say what it is, what is booked, and offer to book it; the list stays under them', async () => {
    const { before, dialog } = await opened();
    expect(where()).toBe(`${before}${before.includes('?') ? '&' : '?'}resource=r-microscope`);
    expect(within(dialog).getByText('Instruments')).toBeTruthy();
    expect(within(dialog).getByText('Instrument booking')).toBeTruthy();
    // Under the dialog's own title.
    expect(
      within(dialog)
        .getAllByRole('heading')
        .map((heading) => heading.tagName),
    ).toEqual(['H2', 'H3']);
    expect(screen.getByRole('heading', { level: 1, name: 'Find & book', hidden: true })).toBeTruthy();
    await waitFor(() => expect(document.title).toMatch(/^Find & book · /));
  });

  it.each(['Escape', 'its close button', 'Back'])('go with %s, and the focus is back on the item', async (way) => {
    const { before, dialog, link } = await opened();
    if (way === 'Escape') fireEvent.keyDown(dialog, { key: 'Escape' });
    else if (way === 'Back') await act(async () => window.history.back());
    else fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(dialogs()).toHaveLength(0));
    expect(where()).toBe(before);
    expect(document.activeElement).toBe(link);
  });

  it('give the focus back to the item also when a booking’s over them closes at the same time', async () => {
    const { before, dialog, link } = await opened();
    const booking = within(dialog).getByRole('link', { name: 'Instrument booking' });
    booking.focus();
    fireEvent.click(booking);
    await screen.findByRole('button', { name: 'Cancel booking' });
    await act(async () => window.history.go(-2));
    await waitFor(() => expect(dialogs()).toHaveLength(0));
    expect(where()).toBe(before);
    expect(document.activeElement).toBe(link);
  });

  it('offer to book it at the time searched for on Find & book', async () => {
    show('/o/a/equipment?date=2027-03-22&from=14:00&until=2027-03-23&to=11:00', world());
    fireEvent.click(await screen.findByRole('link', { name: 'Microscope' }));
    const dialog = within(await named('Microscope'));
    await dialog.findByRole('button', { name: 'Book' });
    const shown = ['Start day', 'Start time', 'End day', 'End time'].map(
      (label) => (dialog.getByLabelText(label) as HTMLInputElement).value,
    );
    expect(shown).toEqual(['2027-03-22', '14:00', '2027-03-23', '11:00']);
  });

  it('book it in their place, say so, and the list under them is read again', async () => {
    const { api, dialog, link } = await opened();
    const finds = () => api.requests.filter((request) => request.path.endsWith('/equipment/find')).length;
    const before = finds();
    // The list's next answer takes a moment.
    api.route('GET /api/v1/plugins/products/equipment/find', async () => {
      await new Promise((done) => setTimeout(done, 50));
      return foundPage([foundItem({ resource_id: 'r-microscope' })]);
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Book' }));
    const form = await named('Book Microscope');
    fireEvent.click(within(form).getByRole('button', { name: 'Book' }));
    expect(await within(dialog).findByText(/^Booked/)).toBeTruthy();
    expect(api.requests.some((request) => request.method === 'POST' && !isDryRun(request))).toBe(true);
    await waitFor(() => expect(finds()).toBeGreaterThan(before));
    expect(dialogs()).toEqual([dialog]);
    // The same list still, where the focus goes back to the item.
    await act(() => new Promise((done) => setTimeout(done, 100)));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(dialogs()).toHaveLength(0));
    expect(document.activeElement).toBe(link);
  });

  it('open a booking of it in their place, and are back when that closes', async () => {
    const { before, dialog } = await opened();
    fireEvent.click(within(dialog).getByRole('link', { name: 'Instrument booking' }));
    const booking = await waitFor(() => {
      const [on] = screen.getAllByRole('dialog').filter((each) => each !== dialog);
      expect(on).toBeTruthy();
      return on as HTMLElement;
    });
    await within(booking).findByRole('button', { name: 'Cancel booking' });
    expect(where()).toMatch(/[?&]resource=r-microscope&booking=b-1$/);
    fireEvent.click(within(booking).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(dialogs()).toEqual([dialog]));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(dialogs()).toHaveLength(0));
    expect(where()).toBe(before);
  });
});

describe('a booking’s details over an item’s, both drawn on the same step of the history', () => {
  /** The booking's dialog, which is on top, and the item's under it. */
  const both = async () => {
    await screen.findByRole('button', { name: 'Cancel booking' });
    expect(dialogs()).toHaveLength(2);
    return dialogs() as [HTMLElement, HTMLElement];
  };
  const close = async (way: string, dialog: HTMLElement) => {
    if (way === 'Escape') fireEvent.keyDown(dialog, { key: 'Escape' });
    else if (way === 'Back') await act(async () => window.history.back());
    else fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
  };

  it.each(['Escape', 'its close button', 'Back'])('after a reload, each goes by itself with %s', async (way) => {
    const { api, before, dialog } = await opened();
    fireEvent.click(within(dialog).getByRole('link', { name: 'Instrument booking' }));
    await both();
    reload(api);
    const [item, booking] = await both();
    await close(way, booking);
    await waitFor(() => expect(dialogs()).toEqual([item]));
    expect(where()).toMatch(/[?&]resource=r-microscope$/);
    await close(way, item);
    await waitFor(() => expect(dialogs()).toHaveLength(0));
    expect(where()).toBe(before);
  });

  it('after a link in it was followed and Back led there again', async () => {
    const { dialog } = await opened();
    fireEvent.click(within(dialog).getByRole('link', { name: 'Instrument booking' }));
    const [, first] = await both();
    fireEvent.click(within(first).getByRole('link', { name: 'Equipment & rooms' }));
    await waitFor(() => expect(dialogs()).toHaveLength(0));
    await act(async () => window.history.back());
    const [item, booking] = await both();
    await close('Close', booking);
    await waitFor(() => expect(dialogs()).toEqual([item]));
  });
});

describe('what desk staff type in an item’s details', () => {
  const out = equipmentBooking({
    id: 'b-2',
    start: '2027-03-15T08:00:00Z',
    end: '2027-03-15T18:00:00Z',
    created_by: 'u-bob',
    checked_out_at: '2027-03-15T08:00:00Z',
  });
  const desk = () =>
    world(
      {
        'GET /api/v1/bookings': () => json(page([out], null, { allowed: { 'b-2': ['return'] }, users: [] })),
        'GET /api/v1/bookings/{booking_id}': () => json(out),
      },
      DESK,
    );
  /** What is typed at "Return" in the item's dialog. */
  const remark = async (dialog: HTMLElement) => {
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Return' }));
    const problem = within(dialog).getByLabelText<HTMLTextAreaElement>('A problem with it (optional)');
    problem.focus();
    fireEvent.change(problem, { target: { value: 'Muddy' } });
    return problem;
  };
  const loan = (dialog: HTMLElement) =>
    within(dialog)
      .getAllByRole('link')
      .find((link) => link.getAttribute('href')?.endsWith('booking=b-2')) as HTMLElement;

  it('stays while its booking’s details stand over it, without a question', async () => {
    show('/o/a/equipment/bookings?resource=r-microscope', desk());
    const dialog = await named('Microscope');
    const problem = await remark(dialog);
    fireEvent.click(loan(dialog));
    await waitFor(() => expect(dialogs()).toHaveLength(2));
    expect(within(dialog).queryByRole('group', { name: 'Discard your changes?', hidden: true })).toBeNull();
    fireEvent.click(within(dialogs()[1] as HTMLElement).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(dialogs()).toEqual([dialog]));
    expect(problem.isConnected).toBe(true);
    expect(problem.value).toBe('Muddy');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(within(dialog).getByRole('group', { name: 'Discard your changes?' })).toBeTruthy();
  });

  it('isn’t asked about where another booking’s details come over them than the first', async () => {
    show('/o/a/equipment/bookings?resource=r-microscope&booking=b-9', desk());
    await waitFor(() => expect(dialogs()).toHaveLength(2));
    const [item, booking] = dialogs() as [HTMLElement, HTMLElement];
    // Nothing was before it: closed, its address is replaced.
    fireEvent.click(within(booking).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(dialogs()).toEqual([item]));
    const problem = await remark(item);
    fireEvent.click(loan(item));
    await waitFor(() => expect(dialogs()).toHaveLength(2));
    expect(within(item).queryByRole('group', { name: 'Discard your changes?', hidden: true })).toBeNull();
    expect(problem.value).toBe('Muddy');
  });

  /** The item's details over My bookings, with a remark typed and the loan's details over them. */
  async function under() {
    show('/o/a/equipment/bookings', desk());
    const [row] = await screen.findAllByRole('link', { name: 'Microscope' });
    fireEvent.click(row as HTMLElement);
    fireEvent.click(await within(await named('Microscope')).findByRole('link', { name: 'Microscope' }));
    await waitFor(() => expect(where()).toBe('/o/a/equipment/bookings?resource=r-microscope'));
    const item = await named('Microscope');
    const problem = await remark(item);
    fireEvent.click(loan(item));
    await waitFor(() => expect(dialogs()).toHaveLength(2));
    const booking = dialogs()[1] as HTMLElement;
    await within(booking).findByRole('link', { name: 'Equipment & rooms' });
    return { item, booking, problem };
  }
  const OVER = '/o/a/equipment/bookings?resource=r-microscope&booking=b-2';
  const question = (dialog: HTMLElement) =>
    within(dialog).queryByRole('group', { name: 'Discard your changes?', hidden: true });

  it.each([
    ['a link that leads away', 'link'],
    ['Back over both at once', 'back'],
  ])('is asked about in its booking’s details, by %s', async (_, way) => {
    const { item, booking, problem } = await under();
    const leads = within(booking).getByRole('link', { name: 'Equipment & rooms' });
    leads.focus();
    const go = async () => {
      if (way === 'link') fireEvent.click(leads);
      else await act(async () => window.history.go(-2));
      await waitFor(() => expect(question(booking)).toBeTruthy());
    };
    await go();
    expect(question(item)).toBeNull();
    expect(where()).toBe(OVER);
    fireEvent.click(within(booking).getByRole('button', { name: 'Keep editing' }));
    expect(question(booking)).toBeNull();
    expect(problem.value).toBe('Muddy');
    // The text is under it, out of reach: the focus is where it was.
    expect(document.activeElement).toBe(leads);
    await go();
    fireEvent.click(within(booking).getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(problem.isConnected).toBe(false));
    expect(where()).not.toMatch(/resource=/);
  });

  it('is asked about where another item of the same booking takes the first one’s place', async () => {
    const two = { ...out, resources: [...out.resources, { resource_id: 'r-laptop', amount: 1 }] };
    const api = world(
      {
        'GET /api/v1/bookings': () => json(page([two], null, { allowed: { 'b-2': ['return'] }, users: [] })),
        'GET /api/v1/bookings/{booking_id}': () => json(two),
        'GET /api/v1/resources/{resource_id}': (request) =>
          json(ITEMS.find((item) => item.id === request.params.resource_id)),
      },
      DESK,
    );
    show('/o/a/equipment/bookings?resource=r-microscope', api);
    const item = await named('Microscope');
    const problem = await remark(item);
    fireEvent.click(loan(item));
    await waitFor(() => expect(dialogs()).toHaveLength(2));
    const booking = dialogs()[1] as HTMLElement;
    fireEvent.click(await within(booking).findByRole('link', { name: 'Laptop' }));
    expect(question(booking)).toBeTruthy();
    expect(problem.value).toBe('Muddy');
    fireEvent.click(within(booking).getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(where()).toMatch(/[?&]resource=r-laptop$/));
    expect(problem.isConnected).toBe(false);
  });

  it('isn’t asked about where it stays: the item’s name in its booking’s details, Back and Forward', async () => {
    const { item, booking, problem } = await under();
    fireEvent.click(within(booking).getByRole('link', { name: 'Microscope' }));
    await waitFor(() => expect(dialogs()).toEqual([item]));
    await act(async () => window.history.forward());
    await waitFor(() => expect(dialogs()).toHaveLength(2));
    expect(where()).toBe(OVER);
    await act(async () => window.history.back());
    await waitFor(() => expect(dialogs()).toEqual([item]));
    expect(question(item)).toBeNull();
    expect(problem.value).toBe('Muddy');
    fireEvent.keyDown(item, { key: 'Escape' });
    expect(question(item)).toBeTruthy();
  });

  it('is asked about by Back where the item’s step is, also after a reload with a booking over it', async () => {
    const api = show('/o/a/equipment/bookings', desk());
    const [row] = await screen.findAllByRole('link', { name: 'Microscope' });
    fireEvent.click(row as HTMLElement);
    fireEvent.click(await within(await named('Microscope')).findByRole('link', { name: 'Microscope' }));
    await waitFor(() => expect(where()).toBe('/o/a/equipment/bookings?resource=r-microscope'));
    await within(await named('Microscope')).findByRole('button', { name: 'Return' });
    fireEvent.click(loan(await named('Microscope')));
    await waitFor(() => expect(dialogs()).toHaveLength(2));
    reload(api);
    await waitFor(() => expect(dialogs()).toHaveLength(2));
    const [item, booking] = dialogs() as [HTMLElement, HTMLElement];
    fireEvent.click(within(booking).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(dialogs()).toEqual([item]));
    const problem = await remark(item);
    await act(async () => window.history.back());
    expect(await within(item).findByRole('group', { name: 'Discard your changes?' })).toBeTruthy();
    expect(dialogs()).toEqual([item]);
    expect(problem.value).toBe('Muddy');
    expect(where()).toBe('/o/a/equipment/bookings?resource=r-microscope');
  });

  it('isn’t dropped without a question, and “Keep editing” leads back to it', async () => {
    show('/o/a/equipment/bookings?resource=r-microscope', desk());
    const dialog = await named('Microscope');
    const problem = await remark(dialog);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(within(dialog).getByRole('group', { name: 'Discard your changes?' })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep editing' }));
    expect(problem.value).toBe('Muddy');
    expect(document.activeElement).toBe(problem);
    fireEvent.keyDown(dialog, { key: 'Escape' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(dialogs()).toHaveLength(0));
  });
});

describe('an item’s details elsewhere', () => {
  it('open from a booking’s details, and Back leads to those', async () => {
    show('/o/a/equipment/bookings?booking=b-1', world());
    const booking = await named('Microscope');
    fireEvent.click(await within(booking).findByRole('link', { name: 'Microscope' }));
    await waitFor(() => expect(where()).toBe('/o/a/equipment/bookings?resource=r-microscope'));
    expect(await screen.findByRole('button', { name: 'Book' })).toBeTruthy();
    expect(dialogs()).toHaveLength(1);
    await act(async () => window.history.back());
    expect(await screen.findByRole('button', { name: 'Cancel booking' })).toBeTruthy();
    expect(where()).toBe('/o/a/equipment/bookings?booking=b-1');
  });

  it('are on the item’s own page already: a booking’s details there only close', async () => {
    show('/o/a/r/r-microscope?booking=b-1', world());
    const booking = await named('Microscope');
    fireEvent.click(await within(booking).findByRole('link', { name: 'Microscope' }));
    await waitFor(() => expect(dialogs()).toHaveLength(0));
    expect(where()).toBe('/o/a/r/r-microscope');
    expect(screen.getByRole('heading', { level: 1, name: 'Microscope' })).toBeTruthy();
  });

  it('are under a booking of it already: the item’s name in that one uncovers them', async () => {
    const { before, dialog } = await opened();
    fireEvent.click(within(dialog).getByRole('link', { name: 'Instrument booking' }));
    await screen.findByRole('button', { name: 'Cancel booking' });
    const booking = screen.getAllByRole('dialog').find((each) => each !== dialog) as HTMLElement;
    fireEvent.click(within(booking).getByRole('link', { name: 'Microscope' }));
    await waitFor(() => expect(dialogs()).toEqual([dialog]));
    expect(where()).toMatch(/[?&]resource=r-microscope$/);
    // One step back is the list: the way there left no extra steps.
    await act(async () => window.history.back());
    await waitFor(() => expect(dialogs()).toHaveLength(0));
    expect(where()).toBe(before);
  });

  it('are called what everyone calls them, never “Resource”, while they are read and when that fails', async () => {
    let answer = () => {};
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const api = world({
      'GET /api/v1/resources/{resource_id}': async () => {
        await answered;
        return refused(403, 'permission.denied');
      },
    });
    show('/o/a/equipment?resource=r-microscope', api);
    const dialog = await named('Details');
    await act(async () => answer());
    await within(dialog).findByRole('button', { name: 'Try again' });
    expect(dialog.textContent).not.toMatch(/resource/i);
  });

  it('say so when it is gone', async () => {
    show(
      '/o/a/equipment?resource=r-gone',
      world({ 'GET /api/v1/resources/{resource_id}': () => refused(404, 'not_found') }),
    );
    expect(await screen.findByText('This doesn’t exist any more.')).toBeTruthy();
    expect(await screen.findByRole('heading', { level: 1, name: 'Find & book', hidden: true })).toBeTruthy();
  });
});
