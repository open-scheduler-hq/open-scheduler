/**
 * An item's page (M10 spec §6.3): the page a QR code opens (`/o/:org/r/:resource`) as Equipment shows it, when the
 * organization has Equipment and the person may view it: what the item is, before the rest is read; what is out of
 * service, with the desk's note; what the person needs to book it; "Book" with Equipment's own dialog; the agenda
 * without Maintenance; Equipment's zone named when it isn't the reader's; and for desk staff the loans out, returned
 * with the desk's Return dialog, today's hand-overs and "Take out of service" (§6.2). Without Equipment, or without
 * access to it, the page is any resource's, and nothing asks Equipment's routes (review focus 5).
 */
import type { Schemas } from '@open-scheduler/core';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { forbiddenIn } from '../src/products/equipment/admin-words';
import { page as onePage, pluginOut, resourceTypeOut, sent } from './admin';
import { dayOf, mouse, setDay, setTime } from './controls';
import {
  ADMIN,
  BORROWER,
  DESK,
  ENGINE_WORDS,
  EQUIPMENT,
  EQUIPMENT_SPACE,
  EQUIPMENT_WORKSPACE,
  type EquipmentWorld,
  equipmentBooking,
  equipmentWorld,
  ITEMS,
  isDryRun,
  LOANS,
  MAINTENANCE,
  NODES,
  outageOut,
  RESOURCE_TYPES,
  TRIPODS,
  weekdays,
} from './equipment';
import { pageText } from './equipment-admin';
import { csvMessages, type FakeRequest, type Handler, json, productsMessages, refused } from './fake-api';
import { mediaOf } from './pointer';
import { renderApp } from './render';
import { ALL_WAYS, expectAsks, expectCloses, expectInFoot } from './ways-out';

const ZONE = process.env.TZ;
/** Monday 2027-03-15, 10:07 in Berlin. */
const NOW = new Date('2027-03-15T09:07:00Z');

type Booking = Schemas['BookingOut'];
type OutOfService = {
  booking_id: string;
  start: string;
  end: string;
  until_reopened: boolean;
  amount: number;
  note: string | null;
};

const LAB = { ...EQUIPMENT_SPACE, id: 'w-lab', name: 'Lab A', product: null };

const PEOPLE = [
  { id: 'u-bob', display_name: 'Bob' },
  { id: 'u-carol', display_name: 'Carol' },
  { id: 'u-dave', display_name: 'Dave' },
  { id: 'u-erin', display_name: 'Erin' },
];

/** A loan of tripods for `person`; out (checked out) unless `out` is false. */
function loan(id: string, person: string, overrides: Partial<Booking> = {}, out = true): Booking {
  return equipmentBooking({
    id,
    booking_type_id: LOANS.id,
    start: '2027-03-14T09:00:00Z',
    end: '2027-03-16T09:00:00Z',
    resources: [{ resource_id: 'r-tripods', amount: 1 }],
    created_by: person,
    booked_for: person,
    ...(out
      ? { handover: 'checked_out', checked_out_at: '2027-03-14T09:00:00Z', checked_out_by: 'u-carol' }
      : { handover: 'pending', checked_out_at: null }),
    returned_at: null,
    overdue: false,
    ...overrides,
  } as Partial<Booking>);
}

const MAINTENANCE_NOW = equipmentBooking({
  id: 'o-now',
  booking_type_id: MAINTENANCE.id,
  start: '2027-03-15T08:00:00Z',
  end: '2037-03-15T08:00:00Z',
  resources: [{ resource_id: 'r-tripods', amount: 2 }],
  description: 'Two legs are loose.',
});

function timeline(bookings: Booking[]) {
  return {
    workspace: EQUIPMENT_SPACE,
    nodes: [],
    resources: [TRIPODS],
    resource_types: [],
    booking_types: [LOANS, MAINTENANCE],
    bookings,
    private_bookings: [],
    others: [],
    other_booking_types: [],
    other_workspaces: [],
    busy: [],
    non_working: [],
    blocked_periods: [],
  };
}

/** The plugin's texts, with the one written over two lines there, which the fake's reader leaves out. */
const PLUGINS = () =>
  json([
    pluginOut('csv', { builtin: true, messages: csvMessages() }),
    pluginOut('open-scheduler-products', {
      builtin: true,
      routes: true,
      messages: {
        ...productsMessages(),
        'products.already_out_of_service':
          '{left, plural, =0 {This is already out of service in that time.} one {Only one piece is still in ' +
          'service in that time.} other {Only # pieces are still in service in that time.}}',
      },
    }),
  ]);

/** English with 24 hours, for typing a time key by key. */
const hours24 = () => vi.spyOn(window.navigator, 'languages', 'get').mockReturnValue(['en-GB']);

interface ItemWorld extends EquipmentWorld {
  /** The item the page shows; the tripods by default. */
  item?: Schemas['ResourceOut'];
  /** The item route's answer. */
  page?: { qualification_required?: boolean; qualified?: boolean; out_of_service?: OutOfService[] } | Handler;
  bookings?: Booking[];
  agenda?: Booking[];
}

function world(options: ItemWorld = {}) {
  const item = options.item ?? TRIPODS;
  const bookings = options.bookings ?? [];
  const page = options.page ?? {};
  return equipmentWorld({
    ...options,
    more: {
      'GET /api/v1/plugins': PLUGINS,
      'GET /api/v1/resources/{resource_id}': () => json(item),
      'GET /api/v1/resource-types/{resource_type_id}': (request) =>
        json(resourceTypeOut({ id: request.params.resource_type_id ?? '', name: 'Loan items' })),
      'GET /api/v1/workspaces/{workspace_id}/timeline': () => json(timeline(options.agenda ?? [])),
      'GET /api/v1/bookings': (request) => {
        const statuses = request.query.getAll('status');
        const from = request.query.get('from');
        const to = request.query.get('to');
        const items = bookings.filter(
          (booking) =>
            (statuses.length === 0 || statuses.includes(booking.status)) &&
            (request.query.get('overdue') === 'true'
              ? Boolean(booking.checked_out_at) && !booking.returned_at && Date.parse(booking.end) <= Date.now()
              : !from || !to || (booking.start < to && booking.end > from)),
        );
        return json({
          items,
          next_cursor: null,
          allowed: Object.fromEntries(items.map((b) => [b.id, b.checked_out_at ? ['return'] : ['check_out']])),
          users: PEOPLE,
        });
      },
      'GET /api/v1/plugins/products/equipment/items/{resource_id}':
        typeof page === 'function'
          ? page
          : () =>
              json({
                category_id: item.resource_type_id,
                qualification_required: page.qualification_required ?? false,
                qualified: page.qualified ?? false,
                out_of_service: page.out_of_service ?? [],
              }),
      ...options.more,
    },
  });
}

const equipmentAsked = (api: { requests: FakeRequest[] }) =>
  api.requests.filter((request) => request.path.startsWith('/api/v1/plugins/products/equipment'));

const heading = (name: string) => screen.findByRole('heading', { level: 1, name });

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
});
afterEach(() => {
  process.env.TZ = ZONE;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** The tripods with a field and a picture, in the Lab of the Main site. */
const CAMERA = { ...TRIPODS, fields: { image: 'f-1', serial: 'CN-1' } };
const PLACED: Schemas['NodeOut'][] = [
  ...NODES,
  {
    id: 'n-tripods',
    workspace_id: EQUIPMENT_WORKSPACE,
    parent_id: 'n-lab',
    resource_id: 'r-tripods',
    label: null,
    position: 1,
  },
];

describe('what the item is', () => {
  /** The camera's organization; `more` are other answers. */
  function cameras(options: ItemWorld = {}) {
    return world({
      item: CAMERA,
      ...options,
      more: {
        'GET /api/v1/workspaces/{workspace_id}/timeline': () => json({ ...timeline([]), nodes: PLACED }),
        'GET /api/v1/resource-types/{resource_type_id}': () =>
          json(
            resourceTypeOut({
              id: 'rt-loan',
              name: 'Loan items',
              field_defs: [
                { key: 'image', label: 'Picture', type: 'image' },
                { key: 'serial', label: 'Serial number', type: 'text' },
              ] as Schemas['ResourceTypeOut']['field_defs'],
            }),
          ),
        'GET /api/v1/files/{file_id}': () =>
          new Response(new Uint8Array([137, 80, 78, 71]), { headers: { 'content-type': 'image/png' } }),
        ...options.more,
      },
    });
  }
  const head = () => document.querySelector('.item-head') as HTMLElement;

  beforeEach(() => {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:camera');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  });

  it('has its picture, and beside it its category, its place, how many there are and its fields', async () => {
    renderApp('/o/a/r/r-tripods', cameras());
    await screen.findByRole('button', { name: 'Book' });
    await waitFor(() => expect(head().querySelector('img')?.src).toBe('blob:camera'));
    const beside = within(head());
    expect(beside.getByText('Loan items')).toBeTruthy();
    expect(beside.getByText('Main › Lab')).toBeTruthy();
    expect(beside.getByText('There are 5 in all.')).toBeTruthy();
    expect(beside.getByText('Serial number')).toBeTruthy();
    expect(beside.getByText('CN-1')).toBeTruthy();
    expect(beside.queryByText('Picture')).toBeNull();
  });

  it('has its category’s icon without a picture, and nothing of what it has not', async () => {
    const plain = { ...TRIPODS, name: 'Label printer', capacity: 1 };
    renderApp('/o/a/r/r-tripods', world({ item: plain }));
    await screen.findByRole('button', { name: 'Book' });
    expect(head().querySelector('img')).toBeNull();
    expect(head().querySelectorAll('svg')).toHaveLength(1); // the icon: no place, no number
    expect(head().textContent).toBe('Loan items');
    expect(head().querySelector('dl')).toBeNull();
  });

  it('has its description after its number and before its fields, with its line breaks', async () => {
    const description = 'For portraits and events.\n\nPlease charge both batteries before you return it.';
    renderApp('/o/a/r/r-tripods', cameras({ item: { ...CAMERA, description } }));
    await screen.findByRole('button', { name: 'Book' });
    const text = within(head()).getByText(/^For portraits/);
    expect(text.textContent).toBe(description);
    expect(getComputedStyle(text).whiteSpace).toBe('pre-line');
    expect(getComputedStyle(text).overflowWrap).toBe('anywhere');
    const [number, serial] = ['There are 5 in all.', 'CN-1'].map((words) => within(head()).getByText(words));
    expect(text.compareDocumentPosition(number as Node)).toBe(Node.DOCUMENT_POSITION_PRECEDING);
    expect(text.compareDocumentPosition(serial as Node)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('has no place for a description of blanks only', async () => {
    const blank = { ...TRIPODS, name: 'Label printer', capacity: 1, description: ' \n ' };
    renderApp('/o/a/r/r-tripods', world({ item: blank }));
    await screen.findByRole('button', { name: 'Book' });
    expect(head().textContent).toBe('Loan items');
    expect((head().lastElementChild as Element).children).toHaveLength(1);
  });

  it('says it while the rest is read, and keeps it as that comes', async () => {
    let answer: ((response: Response) => void) | undefined;
    const page = () => new Promise<Response>((resolve) => (answer = resolve));
    const item = { category_id: 'rt-loan', qualification_required: false, qualified: false, out_of_service: [] };
    renderApp('/o/a/r/r-tripods', cameras({ page: page as unknown as Handler, bookings: [loan('b-bob', 'u-bob')] }));
    await waitFor(() => expect(head()).not.toBeNull());
    const parts = [head(), head().querySelector('img'), within(head()).getByText('Main › Lab')];
    await waitFor(() => expect(head().querySelector('img')).not.toBeNull());
    parts[1] = head().querySelector('img');
    expect(within(head()).getByText('CN-1')).toBeTruthy();
    // Nothing that would be another workspace's way to say it, and no time in a zone that may be another's.
    expect(document.querySelector('.resource-agenda')).toBeNull();
    expect(screen.queryByText(/^Out with /)).toBeNull();
    expect(document.querySelector('main [aria-busy="true"]')).not.toBeNull();
    await waitFor(() => expect(answer).toBeTruthy()); // it has been asked for
    answer?.(json(item));
    await screen.findByRole('button', { name: 'Book' });
    expect([head(), head().querySelector('img'), within(head()).getByText('Main › Lab')]).toEqual(parts);
    expect(document.querySelector('main [aria-busy="true"]')).toBeNull();
    expect(screen.getByText(/^Out with Bob/)).toBeTruthy();
  });

  it('waits for the organization’s products, rather than show it as any resource first', async () => {
    let answer: (response: Response) => void = () => undefined;
    const products = () => new Promise<Response>((resolve) => (answer = resolve));
    const api = cameras({ more: { 'GET /api/app/v1/products': products as unknown as Handler } });
    renderApp('/o/a/r/r-tripods', api);
    await heading('Tripod');
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(api.requests.some((request) => request.path.endsWith('/timeline'))).toBe(true);
    expect(document.querySelector('.resource-agenda')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Book in Equipment & rooms' })).toBeNull();
    answer(json([EQUIPMENT]));
    expect(await screen.findByRole('button', { name: 'Book' })).toBeTruthy();
  });

  it('has "Book" before its fields on a phone, where they stand under each other', async () => {
    vi.spyOn(window, 'matchMedia').mockImplementation(mediaOf((query) => query.includes('max-width')));
    renderApp('/o/a/r/r-tripods', cameras());
    const book = await screen.findByRole('button', { name: 'Book' });
    expect(within(head()).queryByText('CN-1')).toBeNull();
    expect(book.compareDocumentPosition(screen.getByText('CN-1')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(head().compareDocumentPosition(book) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('has its description after "Book" on a phone, before its fields, and in a card of its own without any', async () => {
    vi.spyOn(window, 'matchMedia').mockImplementation(mediaOf((query) => query.includes('max-width')));
    const description = 'For portraits and events.';
    const { unmount } = renderApp('/o/a/r/r-tripods', cameras({ item: { ...CAMERA, description } }));
    const book = await screen.findByRole('button', { name: 'Book' });
    const text = screen.getByText(description);
    expect(head().contains(text)).toBe(false);
    expect(text.compareDocumentPosition(book)).toBe(Node.DOCUMENT_POSITION_PRECEDING);
    expect(text.compareDocumentPosition(screen.getByText('CN-1'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(text.closest('.MuiCard-root')).toBe(screen.getByText('CN-1').closest('.MuiCard-root'));
    unmount();

    renderApp('/o/a/r/r-tripods', world({ item: { ...TRIPODS, description } }));
    await screen.findByRole('button', { name: 'Book' });
    expect(screen.getByText(description).closest('.MuiCard-root')).not.toBeNull();
    expect(document.querySelector('main dl')).toBeNull();
  });

  it('has the time in short words on a phone, and its days and times once that is pressed', async () => {
    process.env.TZ = 'America/Los_Angeles';
    vi.spyOn(window, 'matchMedia').mockImplementation(mediaOf((query) => query.includes('max-width')));
    renderApp('/o/a/r/r-tripods', cameras());
    // The next half hour in Berlin, for an hour.
    const when = await screen.findByRole('button', { name: /^Mar 15, 10:30.*11:30\sAM$/ });
    expect(within(screen.getByRole('group', { name: 'When to book it' })).getByRole('button')).toBe(when);
    /** Whether the days and times show, and what the button says of it. */
    const shown = () => [
      screen.getByLabelText('Start day').closest('[hidden]') === null,
      when.getAttribute('aria-expanded'),
    ];
    expect(shown()).toEqual([false, 'false']);
    fireEvent.click(when);
    expect(shown()).toEqual([true, 'true']);
    fireEvent.change(screen.getByLabelText('Start time'), { target: { value: '14:00' } });
    expect(when.textContent).toMatch(/^Mar 15, 2:00.*3:00\sPM$/);
    fireEvent.change(screen.getByLabelText('End time'), { target: { value: '13:00' } });
    expect(screen.getAllByText('The end must be after the start.')).toHaveLength(1); // under its field
    fireEvent.click(when);
    expect(shown()).toEqual([false, 'false']);
    expect(when.textContent).toBe('The end must be after the start.');
    expect((screen.getByRole('button', { name: 'Book' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('is in German, formally', async () => {
    renderApp('/o/a/r/r-tripods', cameras({ language: 'de' }));
    await screen.findByRole('button', { name: 'Buchen' });
    expect(within(head()).getByText('Insgesamt gibt es 5.')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'Die nächsten 14 Tage' })).toBeTruthy();
    expect(forbiddenIn(pageText(screen.getByRole('main')), 'de')).toEqual([]);
  });
});

describe("Equipment's section on an item's page", () => {
  it('says what is out of service, with the note, and leaves Maintenance out of the agenda', async () => {
    process.env.TZ = 'America/Los_Angeles';
    const api = world({
      page: {
        out_of_service: [
          {
            booking_id: 'o-now',
            start: '2027-03-15T08:00:00Z',
            end: '2037-03-15T08:00:00Z',
            until_reopened: true,
            amount: 2,
            note: 'Two legs are loose.',
          },
          {
            booking_id: 'o-later',
            start: '2027-03-20T08:00:00Z',
            end: '2027-03-20T16:00:00Z',
            until_reopened: false,
            amount: 5,
            note: null,
          },
        ],
      },
      agenda: [MAINTENANCE_NOW, loan('b-bob', 'u-bob')],
    });
    renderApp('/o/a/r/r-tripods', api);
    await heading('Tripod');
    expect(await screen.findByText('2 of 5 out of service until reopened')).toBeTruthy();
    expect(screen.getByText('Two legs are loose.')).toBeTruthy();
    // The notice stands at the start, not centered.
    const notice = getComputedStyle(document.querySelector('.equipment-out-of-service') as HTMLElement);
    expect([notice.marginLeft, notice.marginRight]).not.toContain('auto');
    // In Equipment's zone (Berlin), not the browser's.
    expect(screen.getByText(/^Out of service from Mar 20, 2027, 9:00\sAM until Mar 20, 2027, 5:00\sPM$/)).toBeTruthy();
    // Under what it is, not the product's name, which the header has.
    expect(await screen.findByRole('heading', { level: 2, name: 'The next 14 days' })).toBeTruthy();
    const main = within(screen.getByRole('main'));
    expect(main.queryByRole('heading', { name: 'Equipment & rooms' })).toBeNull();
    const agenda = within(document.querySelector('.resource-agenda') as HTMLElement);
    expect(await agenda.findByText('Loan items')).toBeTruthy();
    expect(agenda.queryByText('Maintenance')).toBeNull();
    // Equipment's own "Book", not the workspace's dialog.
    expect(screen.queryByRole('button', { name: 'Book in Equipment & rooms' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Book' })).toBeTruthy();
    expect(screen.getByRole('main').textContent).not.toMatch(ENGINE_WORDS);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says that a qualification is needed, and offers no "Book" to a borrower without one', async () => {
    const microscope = ITEMS.find((item) => item.id === 'r-microscope') as Schemas['ResourceOut'];
    renderApp('/o/a/r/r-microscope', world({ item: microscope, page: { qualification_required: true } }));
    await heading('Microscope');
    expect(
      await screen.findByText(
        'You need a qualification to book it. Ask the people who look after the equipment to give you one.',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Book' })).toBeNull();
  });

  it('says that the person is qualified, and offers "Book"', async () => {
    const microscope = ITEMS.find((item) => item.id === 'r-microscope') as Schemas['ResourceOut'];
    renderApp(
      '/o/a/r/r-microscope',
      world({ item: microscope, page: { qualification_required: true, qualified: true } }),
    );
    expect(await screen.findByText('You’re qualified to use it.')).toBeTruthy();
    // It comes with the item's next open time, which is another read.
    expect(await screen.findByRole('button', { name: 'Book' })).toBeTruthy();
  });

  it('books it at a time picked in Equipment’s zone, with Equipment’s dialog', async () => {
    process.env.TZ = 'America/Los_Angeles';
    const api = world({ more: { 'POST /api/v1/bookings': () => json(equipmentBooking({ id: 'b-made' }), 201) } });
    renderApp('/o/a/r/r-tripods', api);
    await screen.findByRole('button', { name: 'Book' });
    // The next half hour in Berlin, for an hour.
    expect((screen.getByLabelText('Start day') as HTMLInputElement).value).toBe('2027-03-15');
    expect((screen.getByLabelText('Start time') as HTMLInputElement).value).toBe('10:30');
    expect((screen.getByLabelText('End time') as HTMLInputElement).value).toBe('11:30');
    fireEvent.change(screen.getByLabelText('Start time'), { target: { value: '14:00' } });
    expect((screen.getByLabelText('End time') as HTMLInputElement).value).toBe('15:00'); // keeps the length
    fireEvent.click(screen.getByRole('button', { name: 'Book' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByRole('heading', { name: 'Book Tripod' })).toBeTruthy();
    expect(dialog.getByText(/Mar 15, 2027.*2:00.*3:00/)).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Book' }));
    expect(await screen.findByText('Booked: Tripod.')).toBeTruthy();
    const sent = api.requests.find((request) => request.method === 'POST' && !isDryRun(request));
    expect(sent?.body).toMatchObject({
      booking_type_id: LOANS.id,
      start: '2027-03-15T13:00:00.000Z',
      end: '2027-03-15T14:00:00.000Z',
      resources: [{ resource_id: 'r-tripods', amount: 1 }],
    });
    // Behind the dialog until that is gone.
    const link = await screen.findByRole('link', { name: 'Open the booking' });
    expect(link.getAttribute('href')).toMatch(/[?&]booking=b-made$/);
  });

  it.each([
    // A day alone, as Rooms has it: from its opening on.
    ['?date=2027-03-22', ['2027-03-22', '09:00', '2027-03-22', '10:00']],
    ['?date=2027-03-22&from=14:00&until=2027-03-22', ['2027-03-22', '09:00', '2027-03-22', '10:00']],
    // Over, turned round, or no time at all: the next half hour.
    ['?date=2027-03-08&from=14:00&until=2027-03-08&to=15:00', ['2027-03-15', '10:30', '2027-03-15', '11:30']],
    ['?date=2027-03-08', ['2027-03-15', '10:30', '2027-03-15', '11:30']],
    ['?date=2027-02-30&from=14:00&until=2027-02-30&to=15:00', ['2027-03-15', '10:30', '2027-03-15', '11:30']],
    ['?date=2027-03-22&from=14:00&until=2027-03-21&to=15:00', ['2027-03-22', '09:00', '2027-03-22', '10:00']],
  ])('starts with what the address says of a time: %s', async (search, times) => {
    renderApp(`/o/a/r/r-tripods${search}`, world());
    await screen.findByRole('button', { name: 'Book' });
    const shown = ['Start day', 'Start time', 'End day', 'End time'].map(
      (label) => (screen.getByLabelText(label) as HTMLInputElement).value,
    );
    expect(shown).toEqual(times);
  });

  it('with a mouse, books it at a day and a time typed key by key', async () => {
    mouse();
    hours24();
    process.env.TZ = 'Europe/Berlin';
    const api = world({ more: { 'POST /api/v1/bookings': () => json(equipmentBooking({ id: 'b-made' }), 201) } });
    renderApp('/o/a/r/r-tripods', api);
    await screen.findByRole('button', { name: 'Book' });
    await setDay(screen.getByLabelText('Start day'), '2027-03-17');
    expect(dayOf(screen.getByLabelText('End day'))).toBe('2027-03-17'); // keeps the length
    await setTime(screen.getByLabelText('End time'), '12:30');
    fireEvent.click(screen.getByRole('button', { name: 'Book' }));
    const dialog = within(await screen.findByRole('dialog'));
    fireEvent.click(dialog.getByRole('button', { name: 'Book' }));
    expect(await screen.findByText('Booked: Tripod.')).toBeTruthy();
    const sent = api.requests.find((request) => request.method === 'POST' && !isDryRun(request));
    expect(sent?.body).toMatchObject({ start: '2027-03-17T09:30:00.000Z', end: '2027-03-17T11:30:00.000Z' });
  });

  it('says a time that is over or an end before the start, and opens no dialog', async () => {
    renderApp('/o/a/r/r-tripods', world());
    await screen.findByRole('button', { name: 'Book' });
    fireEvent.change(screen.getByLabelText('Start time'), { target: { value: '08:00' } });
    expect(screen.getByText('This time is over. Pick a later one.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Start time'), { target: { value: '12:00' } });
    fireEvent.change(screen.getByLabelText('End time'), { target: { value: '11:00' } });
    expect(screen.getByText('The end must be after the start.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Book' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('moves a time still the default to the next step once it passes; a time picked stays, said over', async () => {
    vi.useFakeTimers({
      toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
      now: NOW,
      shouldAdvanceTime: true,
    });
    const later = (minutes: number) => act(() => vi.advanceTimersByTimeAsync(minutes * 60_000));
    const api = world({ more: { 'POST /api/v1/bookings': () => json(equipmentBooking({ id: 'b-made' }), 201) } });
    renderApp('/o/a/r/r-tripods', api);
    await screen.findByRole('button', { name: 'Book' });
    expect((screen.getByLabelText('Start time') as HTMLInputElement).value).toBe('10:30');
    await later(24); // 10:31 in Berlin
    await waitFor(() => expect((screen.getByLabelText('Start time') as HTMLInputElement).value).toBe('11:00'));
    expect((screen.getByLabelText('End time') as HTMLInputElement).value).toBe('12:00');
    expect(screen.queryByText('This time is over. Pick a later one.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Book' }));
    const dialog = within(await screen.findByRole('dialog'));
    fireEvent.click(dialog.getByRole('button', { name: 'Book' }));
    expect(await screen.findByText('Booked: Tripod.')).toBeTruthy();
    const sent = api.requests.find((request) => request.method === 'POST' && !isDryRun(request));
    expect(sent?.body).toMatchObject({ start: '2027-03-15T10:00:00.000Z', end: '2027-03-15T11:00:00.000Z' });
    fireEvent.change(screen.getByLabelText('Start time'), { target: { value: '11:30' } });
    await later(60); // 11:31
    expect(await screen.findByText('This time is over. Pick a later one.')).toBeTruthy();
    expect((screen.getByLabelText('Start time') as HTMLInputElement).value).toBe('11:30');
    expect((screen.getByRole('button', { name: 'Book' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('moves on also from a time of the address, such as Find & book’s own first one, once that passes', async () => {
    vi.useFakeTimers({
      toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
      now: NOW,
      shouldAdvanceTime: true,
    });
    const later = (minutes: number) => act(() => vi.advanceTimersByTimeAsync(minutes * 60_000));
    const times = () =>
      ['Start time', 'End time'].map((label) => (screen.getByLabelText(label) as HTMLInputElement).value);
    renderApp('/o/a/r/r-tripods?date=2027-03-15&from=10:30&until=2027-03-15&to=12:30', world());
    await screen.findByRole('button', { name: 'Book' });
    expect(times()).toEqual(['10:30', '12:30']);
    await later(24); // 10:31 in Berlin
    await waitFor(() => expect(times()).toEqual(['11:00', '12:00']));
    expect(screen.queryByText('This time is over. Pick a later one.')).toBeNull();
    expect((screen.getByRole('button', { name: 'Book' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('starts at the next time the item is open, by its own hours or its category’s', async () => {
    vi.setSystemTime(new Date('2027-03-19T17:05:00Z')); // Friday, 18:05
    const hours = {
      'GET /api/v1/resource-types': () => onePage(RESOURCE_TYPES.map((type) => ({ ...type, calendar_id: 'c-office' }))),
      'GET /api/v1/calendars/{calendar_id}/working-time': ((request) =>
        (request.params.calendar_id === 'c-own' ? weekdays('13:00', '17:00') : weekdays('08:00', '17:00'))(
          request,
        )) as Handler,
    };
    const times = async () => {
      await screen.findByRole('button', { name: 'Book' });
      return ['Start day', 'Start time', 'End day', 'End time'].map(
        (label) => (screen.getByLabelText(label) as HTMLInputElement).value,
      );
    };
    const byCategory = renderApp('/o/a/r/r-tripods', world({ more: hours }));
    expect(await times()).toEqual(['2027-03-22', '08:00', '2027-03-22', '09:00']);
    byCategory.unmount();
    renderApp('/o/a/r/r-tripods', world({ item: { ...TRIPODS, calendar_id: 'c-own' }, more: hours }));
    expect(await times()).toEqual(['2027-03-22', '13:00', '2027-03-22', '14:00']);
  });

  describe('at the first hour that is free', () => {
    const FREE = 'GET /api/v1/availability/free';
    const slots = (...starts: string[]) =>
      json({
        slots: starts.map((start) => ({ start, end: new Date(Date.parse(start) + 3_600_000).toISOString() })),
        cut: false,
        refused: [],
      });
    const times = () =>
      ['Start day', 'Start time', 'End day', 'End time'].map(
        (label) => (screen.getByLabelText(label) as HTMLInputElement).value,
      );
    const asked = (api: ReturnType<typeof world>) =>
      api.requests.filter(({ path }) => path === '/api/v1/availability/free');

    it('starts there when the first open one is booked, and asks as a booking of the category would be', async () => {
      const api = world({ more: { [FREE]: () => slots('2027-03-15T13:00:00Z', '2027-03-15T13:30:00Z') } });
      renderApp('/o/a/r/r-tripods', api);
      await screen.findByRole('button', { name: 'Book' });
      expect(times()).toEqual(['2027-03-15', '14:00', '2027-03-15', '15:00']);
      const [request] = asked(api);
      expect(Object.fromEntries(request?.query ?? [])).toEqual({
        workspace_id: EQUIPMENT_WORKSPACE,
        resource_id: 'r-tripods',
        booking_type_id: LOANS.id,
        from: '2027-03-15T09:30:00.000Z',
        to: '2027-04-15T09:30:00.000Z',
        length: 'PT60M',
        step: 'PT30M',
      });
    });

    it('stays on the day the address names, at its first open hour when none is free then', async () => {
      const api = world({ more: { [FREE]: () => slots() } });
      renderApp('/o/a/r/r-tripods?date=2027-03-22', api);
      await screen.findByRole('button', { name: 'Book' });
      expect(times()).toEqual(['2027-03-22', '09:00', '2027-03-22', '10:00']);
      const [request] = asked(api);
      expect([request?.query.get('from'), request?.query.get('to')]).toEqual([
        '2027-03-22T08:00:00.000Z',
        '2027-03-22T23:00:00.000Z',
      ]);
    });

    it('keeps to the first open hour when the free ones can’t be read', async () => {
      renderApp('/o/a/r/r-tripods', world({ more: { [FREE]: () => refused(503, 'server.busy') } }));
      await screen.findByRole('button', { name: 'Book' });
      expect(times()).toEqual(['2027-03-15', '10:30', '2027-03-15', '11:30']);
    });

    it('moves on to the next free one once it passes', async () => {
      vi.useFakeTimers({
        toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
        now: NOW,
        shouldAdvanceTime: true,
      });
      const free = () => slots('2027-03-15T09:30:00Z', '2027-03-15T13:00:00Z');
      renderApp('/o/a/r/r-tripods', world({ more: { [FREE]: free } }));
      await screen.findByRole('button', { name: 'Book' });
      expect(times()[1]).toBe('10:30');
      await act(() => vi.advanceTimersByTimeAsync(24 * 60_000)); // 10:31 in Berlin
      await waitFor(() => expect(times()[1]).toBe('14:00'));
    });

    it('is asked for again before the ones it knows are over, on a page left open for long', async () => {
      vi.useFakeTimers({
        toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
        now: NOW,
        shouldAdvanceTime: true,
      });
      const known = ['2027-03-15T09:30:00Z', '2027-03-15T13:00:00Z', '2027-03-16T14:00:00Z', '2027-03-18T10:00:00Z'];
      // Two at a time, those still to come.
      const free = () => slots(...known.filter((at) => Date.parse(at) > Date.now()).slice(0, 2));
      const api = world({ more: { [FREE]: free } });
      renderApp('/o/a/r/r-tripods', api);
      await screen.findByRole('button', { name: 'Book' });
      expect(times().slice(0, 2)).toEqual(['2027-03-15', '10:30']);
      expect(asked(api)).toHaveLength(1);
      await act(() => vi.advanceTimersByTimeAsync(24 * 60_000)); // 10:31 in Berlin
      await waitFor(() => expect(times().slice(0, 2)).toEqual(['2027-03-15', '14:00']));
      await waitFor(() => expect(asked(api)).toHaveLength(2));
      await act(() => vi.advanceTimersByTimeAsync(210 * 60_000)); // 14:01
      await waitFor(() => expect(times().slice(0, 2)).toEqual(['2027-03-16', '15:00']));
      await act(() => vi.advanceTimersByTimeAsync(25 * 60 * 60_000)); // the day after, 15:01
      await waitFor(() => expect(times().slice(0, 2)).toEqual(['2027-03-18', '11:00']));
      expect(screen.queryByText('This time is over. Pick a later one.')).toBeNull();
    });

    it('looks further than the day the address names once that day is over', async () => {
      vi.useFakeTimers({
        toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
        now: NOW,
        shouldAdvanceTime: true,
      });
      const free = (request: FakeRequest) =>
        request.query.get('to') === '2027-03-16T23:00:00.000Z'
          ? slots('2027-03-16T13:00:00Z')
          : slots('2027-03-17T10:00:00Z');
      renderApp('/o/a/r/r-tripods?date=2027-03-16', world({ more: { [FREE]: free } }));
      await screen.findByRole('button', { name: 'Book' });
      expect(times().slice(0, 2)).toEqual(['2027-03-16', '14:00']);
      await act(() => vi.advanceTimersByTimeAsync(28 * 60 * 60_000)); // 14:07 on that day
      await waitFor(() => expect(times().slice(0, 2)).toEqual(['2027-03-17', '11:00']));
    });

    it('is asked for again once the item was booked', async () => {
      let first = '2027-03-15T13:00:00Z';
      const made = () => json(equipmentBooking({ id: 'b-made' }), 201);
      renderApp('/o/a/r/r-tripods', world({ more: { [FREE]: () => slots(first), 'POST /api/v1/bookings': made } }));
      fireEvent.click(await screen.findByRole('button', { name: 'Book' }));
      const dialog = within(await screen.findByRole('dialog'));
      first = '2027-03-15T14:00:00Z';
      fireEvent.click(dialog.getByRole('button', { name: 'Book' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      await waitFor(() => expect(times()[1]).toBe('15:00'));
      expect(screen.getByText(/^Booked: /)).toBeTruthy();
    });
  });

  it('starts at the opening of the day the address names, however far ahead', async () => {
    const more = {
      'GET /api/v1/resource-types': () => onePage(RESOURCE_TYPES.map((type) => ({ ...type, calendar_id: 'c-office' }))),
      'GET /api/v1/calendars/{calendar_id}/working-time': weekdays('07:30', '17:00'),
    };
    renderApp('/o/a/r/r-tripods?date=2027-06-07', world({ more }));
    await screen.findByRole('button', { name: 'Book' });
    expect((screen.getByLabelText('Start day') as HTMLInputElement).value).toBe('2027-06-07');
    expect((screen.getByLabelText('Start time') as HTMLInputElement).value).toBe('07:30');
  });

  it('starts at the next step when its opening hours can’t be read', async () => {
    const api = world({
      more: {
        'GET /api/v1/resource-types': () =>
          onePage(RESOURCE_TYPES.map((type) => ({ ...type, calendar_id: 'c-office' }))),
        'GET /api/v1/calendars/{calendar_id}/working-time': () => refused(503, 'server.busy'),
      },
    });
    renderApp('/o/a/r/r-tripods', api);
    await screen.findByRole('button', { name: 'Book' });
    expect((screen.getByLabelText('Start time') as HTMLInputElement).value).toBe('10:30');
  });

  it('names Equipment’s zone when the reader’s is another', async () => {
    process.env.TZ = 'America/Los_Angeles';
    renderApp('/o/a/r/r-tripods', world());
    await screen.findByRole('button', { name: 'Book' });
    expect(await screen.findByText('Times here are in Europe/Berlin time.')).toBeTruthy();
    expect(forbiddenIn(pageText(screen.getByRole('main')), 'en')).toEqual([]);
  });

  it('names no zone when the reader’s is Equipment’s', async () => {
    process.env.TZ = 'Europe/Berlin';
    renderApp('/o/a/r/r-tripods', world());
    await screen.findByRole('button', { name: 'Book' });
    expect(screen.queryByText(/^Times here are in /)).toBeNull();
  });

  it('names Equipment’s zone in German', async () => {
    process.env.TZ = 'America/Los_Angeles';
    renderApp('/o/a/r/r-tripods', world({ language: 'de' }));
    await screen.findByRole('button', { name: 'Buchen' });
    expect(await screen.findByText('Die Zeiten hier gelten in der Zeitzone Europe/Berlin.')).toBeTruthy();
    expect(forbiddenIn(pageText(screen.getByRole('main')), 'de')).toEqual([]);
  });

  it('offers no "Book" for an item retired before today, and says since when', async () => {
    const retired = { ...TRIPODS, active_until: '2027-03-10' };
    renderApp('/o/a/r/r-tripods', world({ item: retired }));
    expect(await screen.findByText('No longer offered since Mar 11, 2027.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Book' })).toBeNull();
    expect(screen.queryByLabelText('Start day')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Book in Equipment & rooms' })).toBeNull();
  });

  it('still offers "Book" on an item’s last day', async () => {
    renderApp('/o/a/r/r-tripods', world({ item: { ...TRIPODS, active_until: '2027-03-15' } }));
    expect(await screen.findByRole('button', { name: 'Book' })).toBeTruthy();
    expect(screen.queryByText(/^No longer offered/)).toBeNull();
  });

  it('reads the last day in Equipment’s day, not the browser’s', async () => {
    process.env.TZ = 'America/Los_Angeles';
    vi.setSystemTime(new Date('2027-03-16T03:00:00Z')); // the 16th in Berlin, still the 15th in Los Angeles
    renderApp('/o/a/r/r-tripods', world({ item: { ...TRIPODS, active_until: '2027-03-15' } }));
    expect(await screen.findByText('No longer offered since Mar 16, 2027.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Book' })).toBeNull();
  });

  it('says a retired item in German, and keeps the desk’s part for desk staff', async () => {
    renderApp(
      '/o/a/r/r-tripods',
      world({ held: DESK, language: 'de', item: { ...TRIPODS, active_until: '2027-03-10' } }),
    );
    expect(await screen.findByText('Wird seit 11.03.2027 nicht mehr angeboten.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Buchen' })).toBeNull();
    expect(await screen.findByRole('button', { name: 'Außer Betrieb nehmen' })).toBeTruthy();
    expect(forbiddenIn(pageText(screen.getByRole('main')), 'de')).toEqual([]);
  });

  it('says the item is out of service then in its dialog, not that it is already booked', async () => {
    const out: OutOfService[] = [
      {
        booking_id: 'o-now',
        start: '2027-03-15T08:00:00Z',
        end: '2037-03-15T08:00:00Z',
        until_reopened: true,
        amount: 5,
        note: null,
      },
    ];
    const conflict = () =>
      refused(409, 'booking.conflict', {
        params: { resource_name: 'Tripod', start: '2027-03-15T09:30:00Z', end: '2027-03-15T10:30:00Z' },
      });
    renderApp(
      '/o/a/r/r-tripods',
      world({ page: { out_of_service: out }, more: { 'POST /api/v1/bookings': conflict } }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Book' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(await dialog.findByText('Tripod is out of service then.')).toBeTruthy();
    expect(dialog.queryByText(/already booked/)).toBeNull();
  });

  it('offers no "Take out of service" and no desk lists to a borrower', async () => {
    const api = world({ held: BORROWER, bookings: [loan('b-bob', 'u-bob')] });
    renderApp('/o/a/r/r-tripods', api);
    await screen.findByRole('button', { name: 'Book' });
    expect(screen.queryByRole('button', { name: 'Take out of service' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'At the desk' })).toBeNull();
  });

  it.each([
    ['products.equipment_out_of_service', true, false],
    ['booking.handover', false, true],
  ])('gives someone with only %s that part of the desk', async (right, takes, handsOver) => {
    renderApp('/o/a/r/r-tripods', world({ held: [...BORROWER, right], bookings: [loan('b-bob', 'u-bob')] }));
    const desk = within(await screen.findByRole('region', { name: 'At the desk' }));
    if (handsOver) await desk.findByRole('heading', { name: 'On loan' });
    expect(desk.queryByRole('button', { name: 'Take out of service' }) !== null).toBe(takes);
    expect(desk.queryByRole('heading', { name: 'On loan' }) !== null).toBe(handsOver);
  });
});

describe('“Book” in the details of an item that needs a qualification the person hasn’t', () => {
  it.each([
    ['desk staff, who book for someone who has it', DESK, true],
    ['someone who hands items over but may not book for others', [...BORROWER, 'booking.handover'], false],
    ['a borrower', BORROWER, false],
  ])('for %s: %s', async (_, held, offered) => {
    const item = ITEMS.find(({ id }) => id === 'r-microscope') as Schemas['ResourceOut'];
    renderApp('/o/a/r/r-microscope', world({ held, item, page: { qualification_required: true, qualified: false } }));
    await screen.findByText(/^You need a qualification to book it/);
    // It would come with the item's next open time, which is another read.
    if (offered) await screen.findByRole('button', { name: 'Book' });
    else await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(screen.queryByRole('button', { name: 'Book' }) !== null).toBe(offered);
  });
});

describe('the item’s booking link', () => {
  it('is made here by an equipment admin, and by nobody else', async () => {
    const name = 'Booking link';
    const view = renderApp('/o/a/r/r-tripods', world({ held: ADMIN }));
    fireEvent.click(await screen.findByRole('button', { name }));
    expect(await screen.findByRole('dialog', { name: `Booking link: ${TRIPODS.name}` })).toBeTruthy();
    view.unmount();
    renderApp('/o/a/r/r-tripods', world({ held: DESK }));
    await screen.findByRole('button', { name: 'Book' });
    expect(screen.queryByRole('button', { name })).toBeNull();
  });
});

describe('every time of the page in Equipment’s zone', () => {
  const OUT = loan('b-bob', 'u-bob');
  const LATE = loan('b-dave', 'u-dave', { end: '2027-03-14T16:00:00Z', overdue: true });

  it('says whose loan is out, not who handed it over, in Equipment’s zone, after naming the zone', async () => {
    process.env.TZ = 'America/Los_Angeles';
    renderApp('/o/a/r/r-tripods', world({ bookings: [OUT] }));
    const line = await screen.findByText(/^Out with Bob since /);
    expect(line.textContent).toMatch(/^Out with Bob since Mar 14, 2027, 10:00\sAM, due Mar 16, 2027, 10:00\sAM$/);
    const zone = screen.getByText('Times here are in Europe/Berlin time.');
    expect(zone.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getAllByText(/^Times here are in /)).toHaveLength(1);
  });

  it('says an overdue loan in Equipment’s zone, in German', async () => {
    process.env.TZ = 'America/Los_Angeles';
    renderApp('/o/a/r/r-tripods', world({ bookings: [LATE], language: 'de' }));
    const line = await screen.findByText(/^Überfällig seit /);
    expect(line.textContent).toContain('14.03.2027, 17:00');
    expect(screen.getByText('Die Zeiten hier gelten in der Zeitzone Europe/Berlin.')).toBeTruthy();
  });

  it('keeps the reader’s zone for something in Equipment’s tree that isn’t an item', async () => {
    process.env.TZ = 'America/Los_Angeles';
    const api = world({ bookings: [OUT], page: () => refused(404, 'products.not_an_item') });
    renderApp('/o/a/r/r-tripods', api);
    expect(await screen.findByRole('button', { name: 'Book in Equipment & rooms' })).toBeTruthy();
    const line = await screen.findByText(/^Out with Bob since /);
    expect(line.textContent).toMatch(/^Out with Bob since Mar 14, 2027, 1:00\sAM, due Mar 16, 2027, 2:00\sAM$/);
    expect(screen.queryByText(/^Times here are in /)).toBeNull();
  });
});

describe('without Equipment, or without access to it (review focus 5)', () => {
  const lab = (request: FakeRequest) =>
    request.query.get('resource_id')
      ? json({ items: [LAB], next_cursor: null, actions: { 'w-lab': ['book'] } })
      : json({ items: [], next_cursor: null, actions: {} });
  const labRoutes = {
    'GET /api/v1/workspaces': lab,
    'GET /api/v1/workspaces/{workspace_id}/timeline': () => json({ ...timeline([]), workspace: LAB }),
  };

  it('is the page as it was in an organization without Equipment, and asks none of its routes', async () => {
    const api = world({ more: { ...labRoutes, 'GET /api/app/v1/products': () => json([]) } });
    renderApp('/o/a/r/r-tripods', api);
    await heading('Tripod');
    expect(await screen.findByRole('button', { name: 'Book in Lab A' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(equipmentAsked(api)).toEqual([]);
  });

  it('is the page as it was for someone who may not view Equipment, and asks none of its routes', async () => {
    const api = world({
      more: { ...labRoutes, 'GET /api/app/v1/products': () => json([{ ...EQUIPMENT, workspace_id: null }]) },
    });
    renderApp('/o/a/r/r-tripods', api);
    await heading('Tripod');
    expect(await screen.findByRole('button', { name: 'Book in Lab A' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(equipmentAsked(api)).toEqual([]);
  });

  it('is the page as it was when Equipment was removed after the app was read', async () => {
    const gone = () => refused(409, 'products.equipment_not_active');
    const api = world({ page: gone, more: { 'GET /api/v1/plugins/products/equipment': gone } });
    renderApp('/o/a/r/r-tripods', api);
    await heading('Tripod');
    expect(await screen.findByRole('button', { name: 'Book in Equipment & rooms' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it("is the page as it was for something in Equipment's tree that isn't an item", async () => {
    const api = world({ page: () => refused(404, 'products.not_an_item') });
    renderApp('/o/a/r/r-tripods', api);
    await heading('Tripod');
    expect(await screen.findByRole('button', { name: 'Book in Equipment & rooms' })).toBeTruthy();
    const main = within(screen.getByRole('main'));
    expect(main.getByRole('heading', { level: 2, name: 'Equipment & rooms' })).toBeTruthy();
    expect(main.getByText('Loan items')).toBeTruthy(); // its type, under its name
    expect(document.querySelector('.item-head')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says so when Equipment’s part can’t be read, and shows the page of any resource', async () => {
    renderApp('/o/a/r/r-tripods', world({ page: () => refused(503, 'unavailable') }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/^Whether this item is out of service, /);
    expect(screen.getByRole('button', { name: 'Book in Equipment & rooms' })).toBeTruthy();
    expect(document.querySelector('.item-head')).toBeNull();
  });
});

describe('for desk staff', () => {
  const BOB = loan('b-bob', 'u-bob');
  const CAROL = loan('b-carol', 'u-carol', { end: '2027-03-15T16:00:00Z' });
  const DAVE = loan('b-dave', 'u-dave', { end: '2027-03-14T16:00:00Z', overdue: true });
  const ERIN = loan('b-erin', 'u-erin', { start: '2027-03-15T12:00:00Z', end: '2027-03-15T15:00:00Z' }, false);
  const TOMORROW = loan('b-later', 'u-bob', { start: '2027-03-16T12:00:00Z', end: '2027-03-17T15:00:00Z' }, false);

  it('lists every loan that is out and every hand-over due today, each with its person and its button', async () => {
    const api = world({ held: DESK, bookings: [BOB, CAROL, DAVE, ERIN, TOMORROW] });
    renderApp('/o/a/r/r-tripods', api);
    const desk = within(
      (await screen.findByRole('heading', { level: 2, name: 'At the desk' })).closest('section') as HTMLElement,
    );
    const out = within(await desk.findByRole('list', { name: 'On loan' }));
    await waitFor(() => expect(out.getAllByRole('listitem')).toHaveLength(3)); // three of five out
    for (const name of ['Bob', 'Carol', 'Dave']) {
      const row = within(out.getByText(`For ${name}`).closest('li') as HTMLElement);
      expect(row.getByRole('button', { name: 'Return' })).toBeTruthy();
    }
    expect(within(out.getByText('For Dave').closest('li') as HTMLElement).getByText(/^Overdue since /)).toBeTruthy();
    const handOver = within(desk.getByRole('list', { name: 'To hand over today' }));
    expect(handOver.getAllByRole('listitem')).toHaveLength(1);
    expect(handOver.getByText('For Erin')).toBeTruthy();
    expect(handOver.getByRole('button', { name: 'Check out' })).toBeTruthy();
    const reads = api.requests.filter(
      (request) => request.path === '/api/v1/bookings' && request.query.get('include') === 'allowed,users',
    );
    expect(reads.length).toBeGreaterThanOrEqual(2);
    for (const read of reads) {
      expect(read.query.get('resource_id')).toBe('r-tripods');
      expect(read.query.get('workspace_id')).toBe(EQUIPMENT_WORKSPACE);
    }
  });

  it('lists a loan checked out a day before its start, with Return and its out-of-service step', async () => {
    const early = loan('b-early', 'u-bob', {
      start: '2027-03-16T08:00:00Z',
      end: '2027-03-16T18:00:00Z',
      checked_out_at: '2027-03-15T09:00:00Z',
    });
    renderApp('/o/a/r/r-tripods', world({ held: DESK, bookings: [early, TOMORROW] }));
    const desk = within(
      (await screen.findByRole('heading', { level: 2, name: 'At the desk' })).closest('section') as HTMLElement,
    );
    const out = within(await desk.findByRole('list', { name: 'On loan' }));
    expect(out.getAllByRole('listitem')).toHaveLength(1);
    expect(out.getByText('For Bob')).toBeTruthy();
    fireEvent.click(out.getByRole('button', { name: 'Return' }));
    expect(out.getByLabelText('Take it out of service')).toBeTruthy();
    // Tomorrow's, not checked out, isn't today's to hand over.
    expect(desk.getByText('Nothing to hand over today.')).toBeTruthy();
  });

  /** Bob's loan, due back tomorrow, returned now; `outage` answers the out-of-service step. */
  function returning(outage: () => Response = () => json(outageOut('r-tripods').booking, 201)) {
    const bookings = [BOB];
    const api = world({
      held: DESK,
      bookings,
      more: {
        'POST /api/v1/bookings/{booking_id}/return': () => {
          bookings[0] = { ...BOB, returned_at: NOW.toISOString(), returned_by: 'u-alice', version: 2 };
          return json(bookings[0]);
        },
        'POST /api/v1/plugins/products/equipment/items/{resource_id}/out-of-service': outage,
      },
    });
    renderApp('/o/a/r/r-tripods', api);
    return api;
  }

  /** The "On loan" list, once Bob's loan is in it, with its Return form open. */
  async function openReturn() {
    const desk = within(
      (await screen.findByRole('heading', { level: 2, name: 'At the desk' })).closest('section') as HTMLElement,
    );
    await desk.findByText('For Bob');
    fireEvent.click(desk.getByRole('button', { name: 'Return' }));
    return desk;
  }

  it('returns a loan with the desk’s Return dialog, freeing the rest of it', async () => {
    const api = returning();
    const desk = await openReturn();
    const release = desk.getByLabelText('It’s free again from now') as HTMLInputElement;
    expect(release.checked).toBe(true);
    fireEvent.change(desk.getByLabelText('A problem with it (optional)'), { target: { value: 'Muddy' } });
    fireEvent.click(desk.getByRole('button', { name: 'Confirm return' }));
    expect(await desk.findByText('Not on loan.')).toBeTruthy();
    const returned = sent(api.requests, 'POST', '/api/v1/bookings/b-bob/return');
    expect(returned.map((request) => request.body)).toEqual([{ comment: 'Muddy', release: true }]);
    expect(sent(api.requests, 'POST', '/api/v1/plugins/products/equipment/items/r-tripods/out-of-service')).toEqual([]);
  });

  it('takes the loan’s tripod out of service at its return, with the item’s note', async () => {
    const api = returning();
    const desk = await openReturn();
    fireEvent.click(desk.getByLabelText('Take it out of service'));
    expect(desk.getByText('Everyone who can see this item can read this.')).toBeTruthy();
    fireEvent.change(desk.getByLabelText('Note on the item (optional)'), { target: { value: 'A leg is bent' } });
    fireEvent.click(desk.getByRole('button', { name: 'Confirm return' }));
    expect(await desk.findByText('Not on loan.')).toBeTruthy();
    const returned = sent(api.requests, 'POST', '/api/v1/bookings/b-bob/return');
    const taken = sent(api.requests, 'POST', '/api/v1/plugins/products/equipment/items/r-tripods/out-of-service');
    expect(taken.map((request) => request.body)).toEqual([{ amount: 1, note: 'A leg is bent' }]);
    expect(api.requests.indexOf(returned[0] as FakeRequest)).toBeLessThan(
      api.requests.indexOf(taken[0] as FakeRequest),
    );
  });

  it('says when the out-of-service step fails, and offers it again without returning twice', async () => {
    let tries = 0;
    const api = returning(() => {
      tries += 1;
      return tries === 1
        ? refused(409, 'products.already_out_of_service', { params: { left: 0 } })
        : json(outageOut('r-tripods').booking, 201);
    });
    const desk = await openReturn();
    fireEvent.click(desk.getByLabelText('Take it out of service'));
    fireEvent.click(desk.getByRole('button', { name: 'Confirm return' }));
    const alert = await desk.findByRole('alert');
    expect(alert.textContent).toBe(
      'It’s returned, but Tripod is still in service: This is already out of service in that time.',
    );
    fireEvent.click(desk.getByRole('button', { name: 'Take it out of service' }));
    expect(await desk.findByText('Not on loan.')).toBeTruthy();
    expect(sent(api.requests, 'POST', '/api/v1/bookings/b-bob/return')).toHaveLength(1);
    expect(tries).toBe(2);
  });

  it('asks how many of the loan’s tripods, at most its own, and only of this item', async () => {
    const both = loan('b-both', 'u-bob', {
      resources: [
        { resource_id: 'r-tripods', amount: 3 },
        { resource_id: 'r-laptop', amount: 1 },
      ],
    });
    const api = world({
      held: DESK,
      bookings: [both],
      more: {
        'POST /api/v1/bookings/{booking_id}/return': () => json({ ...both, returned_at: NOW.toISOString() }),
        'POST /api/v1/plugins/products/equipment/items/{resource_id}/out-of-service': () =>
          json(outageOut('r-tripods').booking, 201),
      },
    });
    renderApp('/o/a/r/r-tripods', api);
    const desk = within(
      (await screen.findByRole('heading', { level: 2, name: 'At the desk' })).closest('section') as HTMLElement,
    );
    fireEvent.click(await desk.findByRole('button', { name: 'Return' }));
    fireEvent.click(desk.getByLabelText('Take it out of service'));
    const amount = desk.getByLabelText('How many of the 3 to take out of service') as HTMLInputElement;
    expect([amount.value, amount.max]).toEqual(['3', '3']);
    fireEvent.change(amount, { target: { value: '2' } });
    fireEvent.click(desk.getByRole('button', { name: 'Confirm return' }));
    await waitFor(() =>
      expect(
        api.requests
          .filter((request) => request.method === 'POST' && request.path.endsWith('/out-of-service'))
          .map((request) => [request.params.resource_id, request.body]),
      ).toEqual([['r-tripods', { amount: 2 }]]),
    );
  });

  it('says that Return takes back the whole loan, naming its every item, when it has more than this one', async () => {
    const both = loan('b-both', 'u-bob', {
      resources: [
        { resource_id: 'r-tripods', amount: 1 },
        { resource_id: 'r-laptop', amount: 1 },
      ],
    });
    const api = world({ held: DESK, bookings: [both] });
    renderApp('/o/a/r/r-tripods', api);
    const desk = within(
      (await screen.findByRole('heading', { level: 2, name: 'At the desk' })).closest('section') as HTMLElement,
    );
    fireEvent.click(await desk.findByRole('button', { name: 'Return' }));
    expect(desk.getByText('This returns the whole loan: Tripod and Laptop.')).toBeTruthy();
    const names = api.requests.filter((request) => request.path === '/api/v1/resources');
    expect(names.map((request) => request.query.getAll('id'))).toEqual([['r-laptop']]);
  });

  it('says nothing of a whole loan when the loan is of this item alone', async () => {
    const api = returning();
    const desk = await openReturn();
    expect(desk.queryByText(/whole loan/)).toBeNull();
    expect(api.requests.filter((request) => request.path === '/api/v1/resources')).toEqual([]);
  });

  it('takes some of it out of service from now until reopened, with a note, and lists the bookings in the way', async () => {
    let taken = false;
    const made = outageOut(
      'r-tripods',
      { id: 'o-made', start: '2027-03-15T09:07:00Z', resources: [{ resource_id: 'r-tripods', amount: 2 }] },
      { overlapping: [CAROL], overlapping_count: 3 },
    );
    const api = world({
      held: DESK,
      bookings: [BOB, CAROL],
      page: () =>
        json({
          category_id: 'rt-loan',
          qualification_required: false,
          qualified: false,
          out_of_service: taken
            ? [
                {
                  booking_id: 'o-made',
                  start: made.booking.start,
                  end: made.booking.end,
                  until_reopened: true,
                  amount: 2,
                  note: 'Legs broken',
                },
              ]
            : [],
        }),
      more: {
        'POST /api/v1/plugins/products/equipment/items/{resource_id}/out-of-service': () => {
          taken = true;
          return json(made.booking, 201);
        },
        'GET /api/v1/plugins/products/equipment/outages': (request) =>
          request.query.get('cursor') === 'next'
            ? json({ items: [made], next_cursor: null })
            : json({ items: [outageOut('r-microscope')], next_cursor: 'next' }),
      },
    });
    renderApp('/o/a/r/r-tripods', api);
    fireEvent.click(await screen.findByRole('button', { name: 'Take out of service' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByRole('heading', { name: 'Take Tripod out of service' })).toBeTruthy();
    expect((dialog.getByRole('radio', { name: 'Now' }) as HTMLInputElement).checked).toBe(true);
    expect((dialog.getByRole('radio', { name: 'Until it’s back in service' }) as HTMLInputElement).checked).toBe(true);
    expect(dialog.queryByLabelText('Start day')).toBeNull();
    const note = dialog.getByLabelText('Note');
    expect(note.getAttribute('aria-describedby')).toBeTruthy();
    expect(document.getElementById(note.getAttribute('aria-describedby')?.split(' ')[0] ?? '')?.textContent).toBe(
      'Everyone who can see this item can read this.',
    );
    fireEvent.change(dialog.getByLabelText('How many'), { target: { value: '2' } });
    fireEvent.change(note, { target: { value: 'Legs broken' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Take out of service' }));
    expect(await screen.findByText('Taken out of service: Tripod.')).toBeTruthy();
    const posted = api.requests.find((request) => request.method === 'POST' && request.path.endsWith('out-of-service'));
    expect(posted?.params.resource_id).toBe('r-tripods');
    expect(posted?.body).toEqual({ amount: 2, note: 'Legs broken' });
    const inTheWay = within(await screen.findByRole('list', { name: 'Bookings in the way' }));
    expect(inTheWay.getByRole('link').getAttribute('href')).toMatch(/[?&]booking=b-carol$/);
    expect(screen.getByText('and 2 more')).toBeTruthy();
    expect(await screen.findByText('2 of 5 out of service until reopened')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  describe('what was entered as it is taken out of service', () => {
    const taking = async () => {
      renderApp('/o/a/r/r-tripods', world({ held: DESK }));
      const button = await screen.findByRole('button', { name: 'Take out of service' });
      button.focus();
      fireEvent.click(button);
      return screen.findByRole('dialog', { name: 'Take Tripod out of service' });
    };

    it.each(ALL_WAYS)('is nothing yet as it opens: %s closes it', async (way) => {
      await expectCloses(await taking(), way);
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Take out of service' }));
    });

    it.each([
      ['a planned start', () => fireEvent.click(screen.getByRole('radio', { name: 'A planned start' }))],
      ['how many', () => fireEvent.change(screen.getByLabelText('How many'), { target: { value: '2' } })],
      ['a note', () => fireEvent.change(screen.getByLabelText('Note'), { target: { value: 'Legs broken' } })],
    ])('isn’t dropped without a question: %s', async (_, enter) => {
      const dialog = await taking();
      expectInFoot(dialog, 'Take out of service', 'Cancel');
      enter();
      await expectAsks(dialog);
    });
  });

  it('takes it out of service for a planned window, and says a refusal as a sentence', async () => {
    process.env.TZ = 'America/Los_Angeles';
    let answer: () => Response = () => refused(409, 'products.already_out_of_service', { params: { left: 0 } });
    const microscope = ITEMS.find((item) => item.id === 'r-microscope') as Schemas['ResourceOut'];
    const api = world({
      held: DESK,
      item: microscope,
      more: {
        'POST /api/v1/plugins/products/equipment/items/{resource_id}/out-of-service': () => answer(),
        'GET /api/v1/plugins/products/equipment/outages': () =>
          json({ items: [outageOut('r-microscope', { id: 'o-planned' })], next_cursor: null }),
      },
    });
    renderApp('/o/a/r/r-microscope', api);
    fireEvent.click(await screen.findByRole('button', { name: 'Take out of service' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.queryByLabelText('How many')).toBeNull(); // one piece
    fireEvent.click(dialog.getByRole('radio', { name: 'A planned start' }));
    fireEvent.change(dialog.getByLabelText('Start day'), { target: { value: '2027-03-20' } });
    fireEvent.change(dialog.getByLabelText('Start time'), { target: { value: '10:00' } });
    fireEvent.click(dialog.getByRole('radio', { name: 'An end' }));
    fireEvent.change(dialog.getByLabelText('End day'), { target: { value: '2027-03-19' } });
    fireEvent.change(dialog.getByLabelText('End time'), { target: { value: '18:00' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Take out of service' }));
    expect(await dialog.findByText('The end must be after the start.')).toBeTruthy();
    expect(api.requests.some((request) => request.method === 'POST')).toBe(false);
    fireEvent.change(dialog.getByLabelText('End day'), { target: { value: '2027-03-21' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Take out of service' }));
    expect(await dialog.findByText('This is already out of service in that time.')).toBeTruthy();
    const posted = api.requests.find((request) => request.method === 'POST');
    expect(posted?.body).toEqual({ start: '2027-03-20T09:00:00.000Z', end: '2027-03-21T17:00:00.000Z' });
    answer = () => json(outageOut('r-microscope', { id: 'o-planned' }).booking, 201);
    fireEvent.click(dialog.getByRole('button', { name: 'Take out of service' }));
    expect(await screen.findByText('Taken out of service: Microscope.')).toBeTruthy();
    expect(await screen.findByText('No booking is in the way.')).toBeTruthy();
  });

  it('with a mouse, takes days and times typed key by key, and says one emptied by its clear button', async () => {
    mouse();
    hours24();
    process.env.TZ = 'America/Los_Angeles';
    const microscope = ITEMS.find((item) => item.id === 'r-microscope') as Schemas['ResourceOut'];
    const api = world({
      held: DESK,
      item: microscope,
      more: {
        'POST /api/v1/plugins/products/equipment/items/{resource_id}/out-of-service': () =>
          json(outageOut('r-microscope', { id: 'o-planned' }).booking, 201),
        'GET /api/v1/plugins/products/equipment/outages': () =>
          json({ items: [outageOut('r-microscope', { id: 'o-planned' })], next_cursor: null }),
      },
    });
    renderApp('/o/a/r/r-microscope', api);
    fireEvent.click(await screen.findByRole('button', { name: 'Take out of service' }));
    const dialog = within(await screen.findByRole('dialog'));
    fireEvent.click(dialog.getByRole('radio', { name: 'A planned start' }));
    fireEvent.click(dialog.getByRole('radio', { name: 'An end' }));
    /** Presses the clear button of the field `label`. */
    const clear = (label: string) => {
      const field = dialog.getByLabelText(label).closest('[data-field]') as HTMLElement;
      fireEvent.click(within(field).getByRole('button', { name: 'Clear' }));
      expect(dayOf(dialog.getByLabelText(label))).toBe('');
    };
    const send = () => fireEvent.click(dialog.getByRole('button', { name: 'Take out of service' }));
    const posted = () => api.requests.filter((request) => request.method === 'POST');

    await setDay(dialog.getByLabelText('Start day'), '2027-03-20');
    await setTime(dialog.getByLabelText('Start time'), '10:00');
    await setDay(dialog.getByLabelText('End day'), '2027-03-21');
    await setTime(dialog.getByLabelText('End time'), '18:00');
    // Emptied, each stays empty: the form says so and sends nothing.
    clear('Start time');
    send();
    expect(await dialog.findByText('Pick a day and a time.')).toBeTruthy();
    await setTime(dialog.getByLabelText('Start time'), '10:15');
    clear('End day');
    send();
    expect(await dialog.findByText('Pick a day and a time.')).toBeTruthy();
    expect(posted()).toEqual([]);
    await setDay(dialog.getByLabelText('End day'), '2027-03-22');
    send();
    expect(await screen.findByText('Taken out of service: Microscope.')).toBeTruthy();
    expect(posted().map((request) => request.body)).toEqual([
      { start: '2027-03-20T09:15:00.000Z', end: '2027-03-22T17:00:00.000Z' },
    ]);
  });

  it('says it in German, formally', async () => {
    const api = world({
      held: DESK,
      language: 'de',
      bookings: [BOB],
      page: {
        out_of_service: [
          {
            booking_id: 'o-now',
            start: '2027-03-15T08:00:00Z',
            end: '2037-03-15T08:00:00Z',
            until_reopened: true,
            amount: 2,
            note: null,
          },
        ],
      },
    });
    renderApp('/o/a/r/r-tripods', api);
    expect(await screen.findByText('2 von 5 außer Betrieb bis zur Wiederinbetriebnahme')).toBeTruthy();
    expect(await screen.findByRole('heading', { level: 2, name: 'An der Ausgabe' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Außer Betrieb nehmen' })).toBeTruthy();
    expect(await screen.findByText('Für Bob')).toBeTruthy();
  });
});
