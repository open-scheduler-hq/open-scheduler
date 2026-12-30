/**
 * Rooms (M10 spec §6.3): a meeting room's day or week on the calendar, or all rooms' on the timeline, picked in the
 * page's own bar and kept in the address; a drawn time, or "Book", opens Equipment's booking dialog at the room
 * category's step, in Equipment's zone.
 */
import {
  type BookingContext,
  createRegistry,
  type Registry,
  type ResourceContext,
  type Schemas,
  type ViewContext,
} from '@open-scheduler/core';
import { csvUi } from '@open-scheduler/elements/plugins';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { forbiddenIn } from '../src/products/equipment/admin-words';
import type { equipmentRegistry } from '../src/products/equipment/words';
import { page as onePage, pluginOut, resourceOut, resourceTypeOut } from './admin';
import {
  BOOKING_TYPES,
  BORROWER,
  EQUIPMENT_STATE,
  EQUIPMENT_WORKSPACE,
  equipmentBooking,
  isDryRun,
  RESOURCE_TYPES,
  ROOMS,
  weekdays,
} from './equipment';
import { ADMIN_NODES, ADMIN_RESOURCES, adminWorld, pageText, resourcesAnswer } from './equipment-admin';
import { csvMessages, type Handler, json, productsMessages, refused } from './fake-api';
import { besideTitle, exportedIn, subscribedIn, toolbarOf, viewContext } from './plan-buttons';
import { letsMove } from './plan-moves';
import { mediaOf, windowOf } from './pointer';
import { expectSaysRefusals } from './refusals';
import { renderApp } from './render';

/** What the page gave the calendar or the timeline last, and how often it asked the one shown to read again. */
const seen = vi.hoisted(() => ({ props: {} as Record<string, unknown>, reloads: 0, opened: [] as string[] }));

vi.mock('@open-scheduler/react', async () => {
  const { forwardRef, useImperativeHandle } = await import('react');
  const view = (name: string) => () => <div data-testid={name} />;
  const Timeline = forwardRef<unknown, Record<string, unknown>>(function Timeline(props, ref) {
    seen.props = props;
    useImperativeHandle(ref, () => ({
      reload: async () => {
        seen.reloads += 1;
      },
      openBooking: (id: string) => seen.opened.push(id),
    }));
    return <div data-testid="timeline" />;
  });
  return { Timeline, BookingList: view('list'), BookingForm: view('form'), Balances: view('b') };
});
vi.mock('@open-scheduler/react/calendar', async () => {
  const { forwardRef, useImperativeHandle } = await import('react');
  return {
    Calendar: forwardRef<unknown, Record<string, unknown>>(function Calendar(props, ref) {
      seen.props = props;
      useImperativeHandle(ref, () => ({
        reload: async () => {
          seen.reloads += 1;
        },
        openBooking: (id: string) => seen.opened.push(id),
      }));
      return <div data-testid="calendar" />;
    }),
  };
});

const ZONE = process.env.TZ;
/** Monday 15 March 2027, 10:07 in Berlin. */
const NOW = new Date('2027-03-15T09:07:00Z');

const room = (id: string, name: string, activeUntil: string | null = null) =>
  resourceOut({ id, name, resource_type_id: 'rt-room', ...(activeUntil ? { active_until: activeUntil } : {}) });
const node = (id: string, parent: string, resource: string, position: number): Schemas['NodeOut'] => ({
  id,
  workspace_id: EQUIPMENT_WORKSPACE,
  parent_id: parent,
  resource_id: resource,
  label: null,
  position,
});

/** Room Ada at the top level; Turing, Zuse and Lovelace (retiring this year) at Main; Babbage at North; one retired. */
const ROOM_RESOURCES = [
  room('r-turing', 'Turing'),
  room('r-zuse', 'Zuse'),
  room('r-lovelace', 'Lovelace', '2027-12-31'),
  room('r-babbage', 'Babbage'),
  room('r-gone', 'Gone room', '2026-06-30'),
];
const ROOM_NODES = [
  node('n-zuse', 'n-main', 'r-zuse', 2),
  node('n-turing', 'n-main', 'r-turing', 3),
  node('n-lovelace', 'n-lab', 'r-lovelace', 5),
  node('n-babbage', 'n-north', 'r-babbage', 1),
  node('n-gone', 'n-main', 'r-gone', 4),
];

function world(
  options: {
    held?: string[];
    language?: 'en' | 'de';
    resources?: Schemas['ResourceOut'][];
    answer?: Handler;
    more?: Record<string, Handler>;
  } = {},
) {
  return adminWorld({
    ...(options.held ? { held: options.held } : {}),
    ...(options.language ? { language: options.language } : {}),
    more: {
      'GET /api/v1/workspaces/{workspace_id}/nodes': () => json([...ADMIN_NODES, ...ROOM_NODES]),
      'GET /api/v1/resources': resourcesAnswer(options.resources ?? [...ADMIN_RESOURCES, ...ROOM_RESOURCES]),
      'POST /api/v1/bookings': options.answer ?? ((request) => json(roomBooking(request.body), 201)),
      ...options.more,
    },
  });
}

/** The library's answer to a room's booking: what was sent. */
function roomBooking(body: unknown) {
  const sent = body as { start: string; end: string; resources: { resource_id: string }[] };
  return equipmentBooking({
    booking_type_id: ROOMS.id,
    start: sent.start,
    end: sent.end,
    resources: [{ resource_id: sent.resources[0]?.resource_id ?? '', amount: 1 }],
  });
}

const HALLS = { ...ROOMS, id: 'bt-hall', name: 'Halls', archived: true };
/** A second category of rooms, "Halls", archived since; "Hall" at Main is in it. */
const HALLS_ARCHIVED = {
  resources: [...ADMIN_RESOURCES, ...ROOM_RESOURCES, { ...room('r-hall', 'Hall'), resource_type_id: 'rt-hall' }],
  more: {
    'GET /api/v1/booking-types': () => onePage([...BOOKING_TYPES, HALLS]),
    'GET /api/v1/resource-types': () => onePage([...RESOURCE_TYPES, resourceTypeOut({ id: 'rt-hall', name: 'Halls' })]),
    'GET /api/v1/workspaces/{workspace_id}/nodes': () =>
      json([...ADMIN_NODES, ...ROOM_NODES, node('n-hall', 'n-main', 'r-hall', 6)]),
    'GET /api/v1/plugins/products/equipment': () => {
      const rooms = EQUIPMENT_STATE.categories.filter(({ preset }) => preset === 'room');
      const halls = rooms.map((category) => ({ ...category, resource_type_id: 'rt-hall', booking_type_id: HALLS.id }));
      return json({ ...EQUIPMENT_STATE, categories: [...EQUIPMENT_STATE.categories, ...halls] });
    },
  } satisfies Record<string, Handler>,
};

const calendar = () => screen.findByTestId('calendar');
const timeline = () => screen.findByTestId('timeline');
const pressed = (name: string) => screen.getByRole('button', { name }).getAttribute('aria-pressed');
const roomSelect = () => screen.getByLabelText('Room') as HTMLSelectElement;

/** What the calendar and the timeline do when someone draws on them, or double-clicks (end = start). */
function draw(start: string, end: string, resources = ['r-ada']) {
  const event = new CustomEvent('os-new-booking', {
    cancelable: true,
    detail: { resources, start: new Date(start), end: new Date(end) },
  });
  act(() => (seen.props.onNewBooking as (event: Event) => void)(event));
  return event;
}

/** The registry the calendar or the timeline that shows has, whose buttons stand beside the page's title. */
const registryShown = () => seen.props.registry as Registry;
const toolbar = (context: ViewContext) => toolbarOf(registryShown(), context);
const subscribed = () => subscribedIn(registryShown());
const exported = (name?: string, language?: 'en' | 'de') => exportedIn(registryShown(), name, language);

/** What the calendar and the timeline do when someone clicks a booking once, or opens it (a tap, a double click). */
function press(
  what: 'onBookingClick' | 'onOpenBooking',
  booking: Schemas['BookingOut'],
  allowed: string[] = ['view', 'update', 'cancel'],
  element = document.createElement('div'),
) {
  const event = new CustomEvent('told', { cancelable: what === 'onOpenBooking', detail: { booking, allowed } });
  element.addEventListener('told', (told) => (seen.props[what] as (event: Event) => void)(told), { once: true });
  act(() => void element.dispatchEvent(event));
  return event;
}

const bookings = (api: ReturnType<typeof world>) =>
  api.requests.filter((request) => request.method === 'POST' && request.path === '/api/v1/bookings');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  seen.props = {};
  seen.reloads = 0;
  seen.opened = [];
  window.localStorage.clear();
});
afterEach(() => {
  process.env.TZ = ZONE;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the rooms', () => {
  it('are the meeting rooms by site, then name, without retired ones; the first shows on the calendar', async () => {
    renderApp('/o/a/equipment/calendar', world());
    await calendar();
    const select = roomSelect();
    expect([...select.options].map((option) => option.textContent)).toEqual([
      'Room Ada',
      'Lovelace',
      'Turing',
      'Zuse',
      'Babbage',
    ]);
    expect([...select.querySelectorAll('optgroup')].map((group) => group.label)).toEqual(['Main', 'North']);
    expect(select.value).toBe('r-ada');
    expect(seen.props).toMatchObject({
      workspace: EQUIPMENT_WORKSPACE,
      resources: 'r-ada',
      controls: 'off',
      view: 'week',
      date: '2027-03-15',
      timeZone: 'Europe/Berlin',
    });
    const words = (seen.props.registry as ReturnType<typeof equipmentRegistry>).list('messages');
    expect(words.some((item) => item.id === 'app.equipment.words.en')).toBe(true);
  });

  it('has “Export CSV” and “Subscribe” beside “Book”, and no toolbar for them', async () => {
    renderApp('/o/a/equipment/calendar', world());
    await calendar();
    const registry = seen.props.registry as ReturnType<typeof equipmentRegistry>;
    const buttons = (...plugins: string[]) => registry.list('toolbarActions', new Set(plugins)).map(({ id }) => id);
    expect(buttons('csv', 'ics')).toEqual(['csv.export', 'ics.subscribe']);
    expect(buttons('csv')).toEqual(['csv.export']); // a server without the feeds
    expect(besideTitle()).toEqual(['Book']); // the calendar hasn't read what it needs yet
    expect(toolbar(viewContext({ range: null }))).toEqual([]);
    expect(besideTitle()).toEqual(['Subscribe', 'Book']); // nor which days it shows
    expect(toolbar(viewContext())).toEqual([]);
    expect(besideTitle()).toEqual(['Export CSV', 'Subscribe', 'Book']);
    // The rest is the app's registry's, Equipment's words too; the same one at each draw.
    expect(registry.list('messages').some((item) => item.id === 'app.equipment.words.en')).toBe(true);
    fireEvent.change(roomSelect(), { target: { value: 'r-babbage' } });
    await waitFor(() => expect(seen.props.resources).toBe('r-babbage'));
    expect(seen.props.registry).toBe(registry);
    // The timeline shows them once it can run them itself: the calendar they came from is gone.
    fireEvent.click(screen.getByRole('button', { name: 'Timeline' }));
    await timeline();
    expect(besideTitle()).toEqual(['Book']);
    toolbar(viewContext());
    expect(besideTitle()).toEqual(['Export CSV', 'Subscribe', 'Book']);
  });

  it('exports the bookings of the room and the period its bar names, whatever part of it is on screen', async () => {
    renderApp('/o/a/equipment/calendar?room=r-turing&date=2027-03-24', world({ language: 'de' }));
    await calendar();
    // A German week, in which the clocks change: Monday to Sunday, in Equipment's zone.
    expect(await exported('CSV exportieren', 'de')).toEqual({
      workspace_id: EQUIPMENT_WORKSPACE,
      from: '2027-03-21T23:00:00.000Z',
      to: '2027-03-28T22:00:00.000Z',
      locale: 'de',
      delimiter: 'semicolon',
      time_zone: 'Europe/Berlin',
      resource_ids: ['r-turing'],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Tag' }));
    await waitFor(() => expect(seen.props.view).toBe('day'));
    expect(await exported('CSV exportieren', 'de')).toMatchObject({
      from: '2027-03-23T23:00:00.000Z',
      to: '2027-03-24T23:00:00.000Z',
      resource_ids: ['r-turing'],
    });
  });

  it.each([
    ['beside the title', 1440, 16, ['Room', 'Export CSV', 'Subscribe', 'Book']],
    ['under the title and its buttons', 1024, 16, ['Export CSV', 'Subscribe', 'Book', 'Room']],
    ['under them where the text is twice as large', 1440, 32, ['Export CSV', 'Subscribe', 'Book', 'Room']],
  ])('has the room %s, and Tab goes the way one reads', async (_, width, text, order) => {
    vi.spyOn(window, 'matchMedia').mockImplementation(mediaOf(windowOf(width, text)));
    renderApp('/o/a/equipment/calendar', world());
    await calendar();
    toolbar(viewContext());
    const parts: [string, HTMLElement][] = [
      ['Book', screen.getByRole('button', { name: 'Book' })],
      ['Room', roomSelect()],
      ['Subscribe', screen.getByRole('button', { name: 'Subscribe' })],
      ['Export CSV', screen.getByRole('button', { name: 'Export CSV' })],
    ];
    parts.sort(([, a], [, b]) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    expect(parts.map(([name]) => name)).toEqual(order);
  });

  it('runs Subscribe with what the view knew last, and says when that fails', async () => {
    renderApp('/o/a/equipment/calendar', world());
    await calendar();
    const asked: string[] = [];
    const told: string[] = [];
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const as = (name: string) =>
      viewContext({
        dialog: async () => {
          asked.push(name);
          throw new Error('broken');
        },
        toast: (message, kind) => told.push(`${kind}: ${message}`),
      });
    toolbar(as('first'));
    toolbar(as('second'));
    fireEvent.click(screen.getByRole('button', { name: 'Subscribe' }));
    await waitFor(() => expect(told).toEqual(['error: Something went wrong.']));
    expect(asked).toEqual(['second']);
    // For who looks into it: the page only says that it didn't work.
    expect(logged.mock.calls).toEqual([[new Error('broken')]]);
  });

  it('makes a feed of the room the calendar shows, called like it', async () => {
    renderApp('/o/a/equipment/calendar', world());
    await calendar();
    const first = await subscribed();
    expect(first.said).toBe(
      'Calendar apps can show the bookings of “Room Ada” through a private address. ' +
        'Without details, each booking shows as “Busy”.',
    );
    expect(first.sent).toEqual({
      name: 'Room Ada',
      workspace_ids: [EQUIPMENT_WORKSPACE],
      resource_ids: ['r-ada'],
      mine: true,
      for_me: true,
      details: false,
      locale: 'en',
    });
    fireEvent.change(roomSelect(), { target: { value: 'r-babbage' } });
    await waitFor(() => expect(seen.props.resources).toBe('r-babbage'));
    expect((await subscribed()).sent).toMatchObject({ name: 'Babbage', resource_ids: ['r-babbage'] });
  });

  it('names a booking on the calendar by its note, else whom it is for when the read named them, else not', async () => {
    renderApp('/o/a/equipment/calendar', world());
    await calendar();
    const registry = seen.props.registry as ReturnType<typeof equipmentRegistry>;
    const [name, ...more] = registry.list('barName', new Set(['csv', 'ics', 'open-scheduler-products']));
    expect(more).toEqual([]);
    const named = (overrides: Partial<Schemas['BookingOut']>, names: Record<string, string> = {}) =>
      name?.render({
        booking: equipmentBooking({ booking_type_id: ROOMS.id, ...overrides }),
        personName: (id: string | null) => (id === null ? '' : (names[id] ?? '')),
      } as unknown as BookingContext);
    expect(named({ description: 'Team sync', booked_for: 'u-ada' }, { 'u-ada': 'Ada' })).toBe('Team sync');
    expect(named({ description: '  ', booked_for: 'u-ada' }, { 'u-ada': 'Ada' })).toBe('Ada');
    expect(named({ booked_for: null, created_by: 'u-ben' }, { 'u-ben': 'Ben' })).toBe('Ben');
    // Nobody the read named (another's booking the reader may not see the people of): the category names it.
    expect(named({ booked_for: 'u-ada' })).toBeNull();
  });

  it('says in a booking’s tooltip whom it is for, when the bar has no room for it; not what the tooltip has', async () => {
    renderApp('/o/a/equipment/calendar', world());
    await calendar();
    const registry = seen.props.registry as ReturnType<typeof equipmentRegistry>;
    const active = new Set(['csv', 'ics', 'open-scheduler-products']);
    const added = registry.list('tooltipLines', active).filter((item) => item.id.startsWith('app.equipment.plan.'));
    expect(added).toHaveLength(1);
    const lines = (overrides: Partial<Schemas['BookingOut']>, names: Record<string, string> = {}) =>
      added[0]?.render({
        booking: equipmentBooking({ booking_type_id: ROOMS.id, ...overrides }),
        personName: (id: string | null) => (id === null ? '' : (names[id] ?? '')),
      } as unknown as BookingContext);
    expect(lines({ description: 'Team sync', booked_for: 'u-ada' }, { 'u-ada': 'Ada' })).toEqual([['', 'Ada']]);
    expect(lines({ booked_for: null, created_by: 'u-ben' }, { 'u-ben': 'Ben' })).toEqual([['', 'Ben']]);
    // Nobody the read named.
    expect(lines({ booked_for: 'u-ada' })).toEqual([]);
  });

  it('keeps the room picked in the address', async () => {
    const view = renderApp('/o/a/equipment/calendar', world());
    await calendar();
    fireEvent.change(roomSelect(), { target: { value: 'r-babbage' } });
    await waitFor(() => expect(view.location()).toBe('/o/a/equipment/calendar?room=r-babbage'));
    expect(roomSelect().value).toBe('r-babbage');
    expect(seen.props.resources).toBe('r-babbage');
  });

  it('opens at the address’s room, view and day; a retired or unknown room is the first', async () => {
    const view = renderApp('/o/a/equipment/calendar?room=r-turing&view=day&date=2027-03-22', world());
    await calendar();
    expect(roomSelect().value).toBe('r-turing');
    expect(seen.props).toMatchObject({ resources: 'r-turing', view: 'day', date: '2027-03-22' });
    view.unmount();
    renderApp('/o/a/equipment/calendar?room=r-gone', world());
    await calendar();
    expect(roomSelect().value).toBe('r-ada');
    expect(seen.props.resources).toBe('r-ada');
  });

  it('says there are none yet, with the way to the Catalogue for an admin only', async () => {
    const none = ADMIN_RESOURCES.filter((resource) => resource.resource_type_id !== 'rt-room');
    const admin = renderApp('/o/a/equipment/calendar', world({ resources: none }));
    expect(await screen.findByText('There are no meeting rooms yet.')).toBeTruthy();
    const link = screen.getByRole('link', { name: 'Add one in the Catalogue' });
    expect(link.getAttribute('href')).toBe('/o/a/equipment/catalogue');
    expect(screen.queryByTestId('calendar')).toBeNull();
    admin.unmount();
    renderApp('/o/a/equipment/calendar', world({ held: BORROWER, resources: none }));
    expect(await screen.findByText('There are no meeting rooms yet.')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Add one in the Catalogue' })).toBeNull();
  });
});

describe('the page’s bar', () => {
  it('moves by the period, switches day and week, comes back to today, and names the period', async () => {
    const view = renderApp('/o/a/equipment/calendar?view=week&date=2027-03-17', world());
    await calendar();
    // English weeks start on Sunday, as the calendar's do.
    expect(screen.getByRole('heading', { level: 2, name: /^Mar 14\s*–\s*20, 2027$/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Forward' }));
    // The next week from its first day on: seven days after the Wednesday, its Sunday could be off the screen.
    await waitFor(() => expect(seen.props.date).toBe('2027-03-21'));
    expect(screen.getByRole('heading', { level: 2, name: /^Mar 21\s*–\s*27, 2027$/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Day' }));
    await waitFor(() => expect(seen.props.view).toBe('day'));
    expect(screen.getByRole('button', { name: 'Day' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('heading', { level: 2, name: 'Sunday, March 21, 2027' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(seen.props.date).toBe('2027-03-20'));
    fireEvent.click(screen.getByRole('button', { name: 'Today' }));
    await waitFor(() => expect(seen.props.date).toBe('2027-03-15'));
    expect(view.location()).toBe('/o/a/equipment/calendar?view=day&date=2027-03-15');
  });

  it('follows the calendar when it moves by itself', async () => {
    const view = renderApp('/o/a/equipment/calendar', world());
    await calendar();
    act(() =>
      (seen.props.onViewChange as (event: unknown) => void)(
        new CustomEvent('os-view-change', { detail: { view: 'day', date: '2027-03-18' } }),
      ),
    );
    await waitFor(() => expect(view.location()).toBe('/o/a/equipment/calendar?view=day&date=2027-03-18'));
  });

  it('says each refusal of the calendar anew, and a failed read until the next that works', async () => {
    renderApp('/o/a/equipment/calendar', world());
    await calendar();
    await expectSaysRefusals(() => seen.props);
  });

  it('says a refusal of the calendar’s as a sentence', async () => {
    renderApp('/o/a/equipment/calendar', world());
    await calendar();
    await act(async () => {
      await (seen.props.onBookingRejected as (event: unknown) => Promise<void>)(
        new CustomEvent('os-booking-rejected', {
          detail: { problem: { status: 409, code: 'booking.conflict' }, message: 'Room Ada is already booked.' },
        }),
      );
    });
    expect((await screen.findByRole('alert')).textContent).toBe('Room Ada is already booked.');
  });
});

describe('the timeline', () => {
  /** Every room, the retired one too: the server leaves it out of a period without a booking of it. */
  const ALL_ROOMS = ['r-ada', 'r-gone', 'r-lovelace', 'r-turing', 'r-zuse', 'r-babbage'];

  /** What the timeline says when it moves: the period around `date`, its first day on screen, and what is on screen. */
  const moved = (view: string, date: string, period: [string, string], visible: [string, string]) =>
    act(() =>
      (seen.props.onViewChange as (event: unknown) => void)(
        new CustomEvent('os-view-change', {
          detail: {
            view,
            date,
            start: new Date(period[0]),
            end: new Date(period[1]),
            visibleStart: new Date(visible[0]),
            visibleEnd: new Date(visible[1]),
          },
        }),
      ),
    );

  it('shows every offered room as a row, and nothing else, with the bar the calendar has', async () => {
    const view = renderApp('/o/a/equipment/calendar', world());
    await calendar();
    expect([pressed('Calendar'), pressed('Timeline')]).toEqual(['true', 'false']);
    const [zone, headers] = [seen.props.timeZone, seen.props.getHeaders];
    fireEvent.click(screen.getByRole('button', { name: 'Timeline' }));
    await timeline();
    expect(screen.queryByTestId('calendar')).toBeNull();
    expect([pressed('Calendar'), pressed('Timeline')]).toEqual(['false', 'true']);
    expect(view.location()).toBe('/o/a/equipment/calendar?show=timeline');
    expect(seen.props).toMatchObject({
      workspace: EQUIPMENT_WORKSPACE,
      resources: ALL_ROOMS,
      controls: 'off',
      utilization: 'none',
      view: 'day',
      date: '2027-03-15',
      timeZone: zone,
      getHeaders: headers,
    });
    const registry = seen.props.registry as ReturnType<typeof equipmentRegistry>;
    const buttons = registry.list('toolbarActions', new Set(['csv', 'ics'])).map(({ id }) => id);
    expect(buttons).toEqual(['csv.export', 'ics.subscribe']);
    expect(registry.list('barName', new Set(['open-scheduler-products']))).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Calendar' }));
    await calendar();
    expect(view.location()).toBe('/o/a/equipment/calendar?show=calendar');
  });

  it('says of a room that is no longer offered that it takes no new bookings; the list leaves it out', async () => {
    const notes = () => {
      const [note] = registryShown().list('resourceNote', new Set());
      const of = (id: string) => note?.render({ resource: { id } } as ResourceContext) ?? null;
      return Object.fromEntries(['r-ada', 'r-lovelace', 'r-gone', 'r-hall'].map((id) => [id, of(id)]));
    };
    const offered = ['Room Ada', 'Lovelace', 'Turing', 'Zuse', 'Babbage'];
    const view = renderApp('/o/a/equipment/calendar?show=timeline', world());
    await timeline();
    expect(notes()).toEqual({ 'r-ada': null, 'r-lovelace': null, 'r-gone': 'No longer offered', 'r-hall': null });
    expect([...roomSelect().options].map((option) => option.textContent)).toEqual(offered);
    view.unmount();
    renderApp('/o/a/equipment/calendar?show=timeline', world({ language: 'de', ...HALLS_ARCHIVED }));
    await timeline();
    expect(seen.props.resources).toEqual([
      'r-ada',
      'r-gone',
      'r-hall',
      'r-lovelace',
      'r-turing',
      'r-zuse',
      'r-babbage',
    ]);
    expect(notes()).toMatchObject({ 'r-gone': 'Nicht mehr angeboten', 'r-hall': 'Kategorie archiviert' });
    const raum = screen.getByLabelText('Raum') as HTMLSelectElement;
    expect([...raum.options].map((option) => option.textContent)).toEqual(offered);
  });

  it('has a row for such a room only while something is booked in it, retired or of an archived category', async () => {
    const view = renderApp('/o/a/equipment/calendar?show=timeline', world());
    await timeline();
    expect(seen.props.resourcesIfBooked).toEqual(['r-gone']); // one with a last day to come has its row until then
    view.unmount();
    renderApp('/o/a/equipment/calendar?show=timeline', world(HALLS_ARCHIVED));
    await timeline();
    expect(seen.props.resourcesIfBooked).toEqual(['r-gone', 'r-hall']);
  });

  it('has no row for such a room that was taken out of the tree', async () => {
    const lost = room('r-lost', 'Lost room', '2026-06-30');
    renderApp(
      '/o/a/equipment/calendar?show=timeline',
      world({ resources: [...ADMIN_RESOURCES, ...ROOM_RESOURCES, lost] }),
    );
    await timeline();
    expect(seen.props.resources).toEqual(ALL_ROOMS);
  });

  it('refuses a time drawn on the row of such a room, and a booking dropped there from another', async () => {
    renderApp('/o/a/equipment/calendar?show=timeline', world(HALLS_ARCHIVED));
    await timeline();
    const alert = async () => (await screen.findByRole('alert')).textContent;
    const monday = ['2027-03-22T09:00:00Z', '2027-03-22T10:00:00Z'] as const;
    const retired = 'Gone room takes no bookings after Jun 30, 2026: it is no longer offered then.';
    const archived = 'Hall takes no new bookings: its category “Halls” is archived.';
    expect(draw(...monday, ['r-gone']).defaultPrevented).toBe(true); // nor does the library's own form open
    expect(await alert()).toBe(retired);
    draw(...monday, ['r-hall']);
    expect(await alert()).toBe(archived);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(letsMove(seen.props, monday, ['r-ada', 'r-gone'])).toBe(false);
    expect(await alert()).toBe(retired);
    expect(letsMove(seen.props, monday, ['r-ada', 'r-hall'])).toBe(false);
    expect(await alert()).toBe(archived);
    // Within its row it moves as before, and to a room that is offered.
    expect([letsMove(seen.props, monday), letsMove(seen.props, monday, ['r-gone', 'r-ada'])]).toEqual([true, true]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each(['timeline', 'calendar'])(
    'refuses to end a booking of a room later than it did, past the room’s last day: longer or moved, on the %s',
    async (show) => {
      renderApp(`/o/a/equipment/calendar?show=${show}&room=r-lovelace`, world(HALLS_ARCHIVED));
      await screen.findByTestId(show);
      const moves = (resource: string, was: [string, string], to: [string, string]) =>
        letsMove(seen.props, to, null, {
          booking_type_id: ROOMS.id,
          resources: [{ resource_id: resource, amount: 1 }],
          start: was[0],
          end: was[1],
        });
      const alert = () => screen.queryByRole('alert')?.textContent ?? null;
      // New Year's Eve is Lovelace's last day, to midnight in Berlin.
      const eve = '2027-12-31T';
      const evening: [string, string] = [`${eve}19:00:00Z`, `${eve}21:00:00Z`];
      expect(moves('r-lovelace', evening, [`${eve}19:00:00Z`, `${eve}23:00:00Z`])).toBe(true);
      expect(moves('r-lovelace', evening, [`${eve}19:00:00Z`, `${eve}23:30:00Z`])).toBe(false);
      expect(alert()).toBe('Lovelace takes no bookings after Dec 31, 2027: it is no longer offered then.');
      expect(moves('r-lovelace', evening, ['2028-01-03T19:00:00Z', '2028-01-03T21:00:00Z'])).toBe(false);
      // What was booked past it before can end earlier, and begin at another time: that sorts it out.
      const over: [string, string] = [`${eve}19:00:00Z`, '2028-01-05T12:00:00Z'];
      expect(moves('r-lovelace', over, [`${eve}19:00:00Z`, '2028-01-04T12:00:00Z'])).toBe(true);
      expect(alert()).toBeNull();
      expect(moves('r-lovelace', over, ['2028-01-03T08:00:00Z', '2028-01-05T12:00:00Z'])).toBe(true);
      expect(moves('r-gone', evening, ['2027-12-30T19:00:00Z', '2027-12-30T21:00:00Z'])).toBe(true);
      expect(moves('r-gone', evening, [`${eve}19:00:00Z`, `${eve}21:15:00Z`])).toBe(false);
      // An archived category has no last day: what is booked there moves as it did.
      expect(moves('r-hall', evening, ['2028-01-03T19:00:00Z', '2028-01-03T21:00:00Z'])).toBe(true);
    },
  );

  it('takes back what it refused with what it was of: another view, another room', async () => {
    renderApp('/o/a/equipment/calendar?show=timeline', world());
    await timeline();
    const refuse = async () => {
      draw('2028-01-03T09:00:00Z', '2028-01-03T10:00:00Z', ['r-lovelace']);
      expect(await screen.findByRole('alert')).toBeTruthy();
    };
    await refuse();
    fireEvent.click(screen.getByRole('button', { name: 'Calendar' }));
    await calendar();
    expect(screen.queryByRole('alert')).toBeNull();
    await refuse();
    fireEvent.change(roomSelect(), { target: { value: 'r-turing' } });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('refuses a time drawn past the last day of a room still offered, as the calendar does', async () => {
    const view = renderApp('/o/a/equipment/calendar?show=timeline', world());
    await timeline();
    const said = 'Lovelace takes no bookings after Dec 31, 2027: it is no longer offered then.';
    draw('2028-01-03T09:00:00Z', '2028-01-03T10:00:00Z', ['r-lovelace']);
    expect((await screen.findByRole('alert')).textContent).toBe(said);
    view.unmount();
    window.localStorage.clear();
    renderApp('/o/a/equipment/calendar?room=r-lovelace', world());
    await calendar();
    draw('2028-01-03T09:00:00Z', '2028-01-03T10:00:00Z', ['r-lovelace']);
    expect((await screen.findByRole('alert')).textContent).toBe(said);
    draw('2027-12-31T09:00:00Z', '2027-12-31T10:00:00Z', ['r-lovelace']);
    expect(await screen.findByRole('dialog', { name: 'Book Lovelace' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('starts over with no draw: its registry is the same one', async () => {
    renderApp('/o/a/equipment/calendar?show=timeline', world());
    await timeline();
    const registry = registryShown();
    fireEvent.change(roomSelect(), { target: { value: 'r-babbage' } });
    await waitFor(() => expect(roomSelect().value).toBe('r-babbage'));
    expect(registryShown()).toBe(registry);
  });

  it('makes a feed of every room it shows, called like the page', async () => {
    renderApp('/o/a/equipment/calendar?show=timeline', world());
    await timeline();
    const { said, sent } = await subscribed();
    expect(said).toMatch(/^Calendar apps can show the bookings of these rooms through a private address\./);
    expect(sent).toMatchObject({ name: 'Rooms', resource_ids: ALL_ROOMS, workspace_ids: [EQUIPMENT_WORKSPACE] });
  });

  it('exports the bookings of every room it shows', async () => {
    renderApp('/o/a/equipment/calendar?show=timeline', world());
    await timeline();
    expect(await exported()).toMatchObject({
      from: '2027-03-14T23:00:00.000Z',
      to: '2027-03-15T23:00:00.000Z',
      locale: 'en',
      resource_ids: ALL_ROOMS,
    });
  });

  it('says in German what the feed has, for one room and for all', async () => {
    renderApp('/o/a/equipment/calendar', world({ language: 'de' }));
    await calendar();
    expect((await subscribed()).said).toBe(
      'Kalender-Apps können die Buchungen von „Room Ada“ über eine private Adresse anzeigen. ' +
        'Ohne Details erscheint jede Buchung als „Belegt“.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Zeitleiste' }));
    await timeline();
    const { said, sent } = await subscribed();
    expect(said).toMatch(/^Kalender-Apps können die Buchungen dieser Räume über eine private Adresse anzeigen\./);
    expect(sent).toMatchObject({ resource_ids: ALL_ROOMS });
  });

  it('opens in a day until a view is picked, while the calendar opens in a week; the one picked stays in both', async () => {
    const view = renderApp('/o/a/equipment/calendar', world());
    await calendar();
    expect(seen.props.view).toBe('week');
    const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
    click('Timeline');
    await timeline();
    expect([seen.props.view, pressed('Day'), pressed('Week')]).toEqual(['day', 'true', 'false']);
    expect(screen.getByRole('heading', { level: 2, name: 'Monday, March 15, 2027' })).toBeTruthy();
    // Moved to another day, by the bar and by a scroll: no view was picked by that.
    click('Forward');
    await waitFor(() => expect(seen.props.date).toBe('2027-03-16'));
    const WEDNESDAY: [string, string] = ['2027-03-16T23:00:00Z', '2027-03-17T23:00:00Z'];
    moved('day', '2027-03-17', WEDNESDAY, WEDNESDAY);
    await waitFor(() => expect(seen.props.date).toBe('2027-03-17'));
    expect(view.location()).toBe('/o/a/equipment/calendar?show=timeline&date=2027-03-17');
    click('Calendar');
    await calendar();
    expect(seen.props).toMatchObject({ view: 'week', date: '2027-03-17' });
    // Picked: the calendar's week is the timeline's too, and the timeline's day the calendar's.
    click('Week');
    click('Timeline');
    await timeline();
    expect(seen.props.view).toBe('week');
    click('Day');
    await waitFor(() => expect(seen.props.view).toBe('day'));
    click('Calendar');
    await calendar();
    expect(seen.props.view).toBe('day');
    expect(view.location()).toBe('/o/a/equipment/calendar?show=calendar&date=2027-03-17&view=day');
  });

  it('opens in a day by its link and as this person’s last choice too; a view in the address wins', async () => {
    const linked = renderApp('/o/a/equipment/calendar?show=timeline', world());
    await timeline();
    expect(seen.props.view).toBe('day');
    linked.unmount();
    const again = renderApp('/o/a/equipment/calendar', world());
    await timeline();
    expect(seen.props.view).toBe('day');
    again.unmount();
    renderApp('/o/a/equipment/calendar?view=week', world());
    await timeline();
    expect(seen.props.view).toBe('week');
  });

  it('is never drawn without a room to show: naming none would show everything', async () => {
    const none = ADMIN_RESOURCES.filter((resource) => resource.resource_type_id !== 'rt-room');
    renderApp('/o/a/equipment/calendar?show=timeline', world({ resources: none }));
    expect(await screen.findByText('There are no meeting rooms yet.')).toBeTruthy();
    expect(screen.queryByTestId('timeline')).toBeNull();
  });

  it('is remembered for the person in this browser; the address wins', async () => {
    const first = renderApp('/o/a/equipment/calendar', world());
    await calendar();
    fireEvent.click(screen.getByRole('button', { name: 'Timeline' }));
    await timeline();
    first.unmount();
    const again = renderApp('/o/a/equipment/calendar', world());
    await timeline();
    again.unmount();
    const linked = renderApp('/o/a/equipment/calendar?show=calendar', world());
    await calendar();
    linked.unmount();
    // A link that says which is a choice too, as it is for a workspace's views.
    renderApp('/o/a/equipment/calendar', world());
    await calendar();
    // The workspace's own page remembers another choice, by another name.
    expect(Object.keys(window.localStorage).filter((key) => key.startsWith('os.view.'))).toEqual([]);
  });

  it('drops a view the address can’t mean', async () => {
    renderApp('/o/a/equipment/calendar?show=gantt', world());
    await calendar();
    expect(pressed('Calendar')).toBe('true');
  });

  it('moves with the page’s bar', async () => {
    renderApp('/o/a/equipment/calendar?show=timeline&view=week&date=2027-03-17', world());
    await timeline();
    fireEvent.click(screen.getByRole('button', { name: 'Forward' }));
    // The next week from its first day on: seven days after the Wednesday, its Sunday could be off the screen.
    await waitFor(() => expect(seen.props.date).toBe('2027-03-21'));
    expect(screen.getByRole('heading', { level: 2, name: /^Mar 21\s*–\s*27, 2027$/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Day' }));
    await waitFor(() => expect(seen.props.view).toBe('day'));
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(seen.props.date).toBe('2027-03-20'));
    fireEvent.click(screen.getByRole('button', { name: 'Today' }));
    await waitFor(() => expect(seen.props.date).toBe('2027-03-15'));
    expect(screen.getByTestId('timeline')).toBeTruthy();
  });

  it('keeps both of two choices made before the page has drawn the first', async () => {
    const view = renderApp('/o/a/equipment/calendar?view=week&date=2027-03-17', world());
    await calendar();
    act(() => {
      screen.getByRole('button', { name: 'Forward' }).click();
      screen.getByRole('button', { name: 'Timeline' }).click();
    });
    await timeline();
    expect(view.location()).toBe('/o/a/equipment/calendar?view=week&date=2027-03-21&show=timeline');
  });

  it('keeps the day asked for while it’s on screen in the period shown, and follows a scroll from it', async () => {
    const view = renderApp('/o/a/equipment/calendar?show=timeline&view=week&date=2027-03-17', world());
    await timeline();
    const at = '/o/a/equipment/calendar?show=timeline&view=week&date=';
    const WEEK: [string, string] = ['2027-03-13T23:00:00Z', '2027-03-20T23:00:00Z'];
    // The week opened on its Sunday: the Wednesday asked for is on screen, so Day would still open it.
    moved('week', '2027-03-14', WEEK, ['2027-03-13T23:00:00Z', '2027-03-22T23:00:00Z']);
    expect(view.location()).toBe(`${at}2027-03-17`);
    // Scrolled past it, in the same week: the first day on screen, which moves nothing, and lets Today come back.
    moved('week', '2027-03-18', WEEK, ['2027-03-17T23:00:00Z', '2027-03-26T23:00:00Z']);
    await waitFor(() => expect(view.location()).toBe(`${at}2027-03-18`));
    // Scrolled back into the week before, the day still on screen: the title names the week the scroll is in.
    moved('week', '2027-03-12', ['2027-03-06T23:00:00Z', WEEK[0]], ['2027-03-11T23:00:00Z', '2027-03-20T23:00:00Z']);
    await waitFor(() => expect(view.location()).toBe(`${at}2027-03-12`));
    expect(screen.getByRole('heading', { level: 2, name: /^Mar 7\s*–\s*13, 2027$/ })).toBeTruthy();
  });

  it('books the room whose row was drawn on, rounded as on the calendar, and reads the timeline again', async () => {
    const api = world();
    renderApp('/o/a/equipment/calendar?show=timeline', api);
    await timeline();
    expect(draw('2027-03-22T09:10:00Z', '2027-03-22T09:50:00Z', ['r-turing']).defaultPrevented).toBe(true);
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByRole('heading', { name: 'Book Turing' })).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Book' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(bookings(api).at(-1)?.body).toMatchObject({
      start: '2027-03-22T09:00:00.000Z',
      end: '2027-03-22T10:00:00.000Z',
      resources: [{ resource_id: 'r-turing' }],
    });
    expect(seen.reloads).toBe(1);
    expect(screen.getByText(/^Booked: Turing\./)).toBeTruthy();
  });

  it('gives a double click on a row an hour from its step', async () => {
    const api = world();
    renderApp('/o/a/equipment/calendar?show=timeline', api);
    await timeline();
    draw('2027-03-22T09:10:00Z', '2027-03-22T09:10:00Z', ['r-zuse']);
    expect(within(await screen.findByRole('dialog')).getByRole('heading', { name: 'Book Zuse' })).toBeTruthy();
    await waitFor(() => expect(bookings(api)).toHaveLength(1));
    expect(bookings(api)[0]?.body).toMatchObject({
      start: '2027-03-22T09:00:00.000Z',
      end: '2027-03-22T10:00:00.000Z',
    });
  });

  it('keeps the list of rooms and “Book”, for whoever can’t draw', async () => {
    renderApp('/o/a/equipment/calendar?show=timeline', world());
    await timeline();
    fireEvent.change(roomSelect(), { target: { value: 'r-babbage' } });
    await waitFor(() => expect(roomSelect().value).toBe('r-babbage'));
    // The rows stay: the list only says which room “Book” means.
    expect(seen.props.resources).toEqual(ALL_ROOMS);
    fireEvent.click(screen.getByRole('button', { name: 'Book' }));
    expect(within(await screen.findByRole('dialog')).getByRole('heading', { name: 'Book Babbage' })).toBeTruthy();
  });

  it('says what one draws on in each view', async () => {
    renderApp('/o/a/equipment/calendar', world());
    await calendar();
    expect(screen.getByText(/^Draw a time on the calendar to book the room/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Timeline' }));
    await timeline();
    expect(screen.queryByText(/^Draw a time on the calendar/)).toBeNull();
    expect(screen.getByText(/^Draw a time on a room’s row to book it then/)).toBeTruthy();
  });

  it.each(['calendar', 'timeline'])('asks before a booking moves, and offers no “Delete” (%s)', async (show) => {
    renderApp(`/o/a/equipment/calendar?show=${show}`, world());
    await screen.findByTestId(show);
    expect(seen.props).toMatchObject({ confirmMoves: true, deletable: false });
  });

  it('says a refusal of the timeline’s as a sentence', async () => {
    renderApp('/o/a/equipment/calendar?show=timeline', world());
    await timeline();
    await act(async () => {
      await (seen.props.onBookingRejected as (event: unknown) => Promise<void>)(
        new CustomEvent('os-booking-rejected', {
          detail: { problem: { status: 409, code: 'booking.conflict' }, message: 'Turing is already booked.' },
        }),
      );
    });
    const said = await screen.findByRole('alert');
    expect(said.textContent).toBe('Turing is already booked.');
    // Over the rows, as in Leave and Planning: under them it could be out of sight.
    const rows = screen.getByTestId('timeline');
    expect(said.compareDocumentPosition(rows) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('a booking on Rooms', () => {
  const MINE = equipmentBooking({
    id: 'b-mine',
    booking_type_id: ROOMS.id,
    resources: [{ resource_id: 'r-ada', amount: 1 }],
    description: 'Team sync',
    version: 3,
  });
  const patching = (answer: Partial<Schemas['BookingOut']> = {}) => ({
    more: {
      'PATCH /api/v1/bookings/{booking_id}': ((request) =>
        json({ ...MINE, ...(request.body as object), version: 4, ...answer })) as Handler,
    },
  });
  const dialog = () => screen.findByRole('dialog', { name: 'Change booking' });

  for (const show of ['calendar', 'timeline'] as const) {
    it(`of one’s own opens in Equipment’s form with one click, as with a tap, on the ${show}`, async () => {
      renderApp(`/o/a/equipment/calendar?show=${show}`, world(patching()));
      await screen.findByTestId(show);
      press('onBookingClick', MINE);
      const form = within(await dialog());
      expect((form.getByLabelText('Note') as HTMLInputElement).value).toBe('Team sync');
      expect(form.getByRole('link', { name: 'All about this booking' }).getAttribute('href')).toMatch(
        /[?&]booking=b-mine$/,
      );
      fireEvent.click(form.getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(press('onOpenBooking', MINE).defaultPrevented).toBe(true); // not the library's form too
      await dialog();
      expect(seen.opened).toEqual([]);
    });

    it(`has the focus again once the form closes, on the ${show}`, async () => {
      renderApp(`/o/a/equipment/calendar?show=${show}`, world(patching()));
      await screen.findByTestId(show);
      const element = document.body.appendChild(document.createElement('div'));
      const bar = document.createElement('button');
      element.attachShadow({ mode: 'open' }).append(bar);
      bar.focus();
      press('onBookingClick', MINE, ['update'], element);
      const form = await dialog();
      await waitFor(() => expect(element.shadowRoot?.activeElement).not.toBe(bar));
      fireEvent.keyDown(form, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      await waitFor(() => expect(element.shadowRoot?.activeElement).toBe(bar));
      element.remove();
    });

    it(`opened by a double click’s first click takes no press for the second one, on the ${show}`, async () => {
      renderApp(`/o/a/equipment/calendar?show=${show}`, world(patching()));
      await screen.findByTestId(show);
      press('onBookingClick', MINE);
      const form = within(await dialog());
      const cancel = form.getByRole('button', { name: 'Cancel' });
      const click = (detail: number) => {
        const kept = fireEvent.mouseDown(cancel, { detail });
        fireEvent.click(cancel, { detail });
        return kept;
      };
      expect(click(2)).toBe(false);
      expect(screen.getByRole('dialog')).toBeTruthy();
      click(1);
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });
  }

  it('of one’s own in a room no longer offered opens there too: it can be moved out of the way', async () => {
    renderApp('/o/a/equipment/calendar?show=timeline', world(patching()));
    await timeline();
    press('onBookingClick', { ...MINE, resources: [{ resource_id: 'r-gone', amount: 1 }] });
    expect(await dialog()).toBeTruthy();
    expect(seen.opened).toEqual([]);
  });

  it('of one’s own ends no later in the form either, past the room’s last day', async () => {
    const api = world();
    renderApp('/o/a/equipment/calendar?show=timeline', api);
    await timeline();
    const mine = { booking_type_id: ROOMS.id, resources: [{ resource_id: 'r-gone', amount: 1 }] };
    press('onBookingClick', equipmentBooking(mine)); // Mar 22, 10:00 to 11:00 in Berlin
    const dialog = within(await screen.findByRole('dialog', { name: 'Change booking' }));
    fireEvent.change(dialog.getByLabelText('To'), { target: { value: '12:00' } });
    const said = 'Gone room takes no bookings after Jun 30, 2026: it is no longer offered then.';
    await waitFor(() => expect(dialog.getByRole('status').textContent).toBe(said));
    fireEvent.click(dialog.getByRole('button', { name: 'Save changes' }));
    // Said there already, it isn't said twice: the focus goes to it.
    await waitFor(() => expect(document.activeElement).toBe(dialog.getByText(said).closest('[role="status"]')));
    expect(document.activeElement?.textContent).toBe(said);
    expect(dialog.queryByRole('alert')).toBeNull();
    expect(api.requests.filter(({ method }) => method === 'PATCH')).toEqual([]);
    fireEvent.change(dialog.getByLabelText('To'), { target: { value: '10:30' } });
    await waitFor(() => expect(dialog.getByRole('status').textContent).not.toContain(said));
  });

  it('is read again once changed, and the page says so', async () => {
    renderApp('/o/a/equipment/calendar', world(patching()));
    await calendar();
    press('onBookingClick', MINE);
    const form = within(await dialog());
    fireEvent.change(form.getByLabelText('To'), { target: { value: '12:00' } });
    fireEvent.click(form.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(/^Changed\./)).toBeTruthy();
    // The page is out of reach until the form is gone, a moment after it says so.
    const link = await screen.findByRole('link', { name: 'Open the booking' });
    expect(link.getAttribute('href')).toMatch(/[?&]booking=b-mine$/);
    expect(seen.reloads).toBe(1);
  });

  it('that somebody changed meanwhile is read again, and the page says so', async () => {
    renderApp(
      '/o/a/equipment/calendar',
      world({ more: { 'PATCH /api/v1/bookings/{booking_id}': () => refused(412, 'booking.stale') } }),
    );
    await calendar();
    press('onBookingClick', MINE);
    const form = within(await dialog());
    fireEvent.change(form.getByLabelText('Note'), { target: { value: 'Mine' } });
    fireEvent.click(form.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(/changed meanwhile/)).toBeTruthy();
    expect(seen.reloads).toBe(1);
  });

  it('of one’s own with several rooms or in a series opens the library’s form with one click', async () => {
    renderApp('/o/a/equipment/calendar', world());
    await calendar();
    const series = { ...MINE, id: 'b-weekly', series_id: 's-1' };
    const two = {
      ...MINE,
      id: 'b-two',
      resources: [...MINE.resources, { resource_id: 'r-zuse', amount: 1 }],
    } as Schemas['BookingOut'];
    press('onBookingClick', series);
    press('onBookingClick', two);
    expect(seen.opened).toEqual(['b-weekly', 'b-two']);
    expect(press('onOpenBooking', series).defaultPrevented).toBe(false);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('of someone else, or one that can’t be changed, stays as it was', async () => {
    renderApp('/o/a/equipment/calendar', world());
    await calendar();
    const theirs = { ...MINE, id: 'b-theirs', booked_for: 'u-bob' };
    press('onBookingClick', theirs);
    expect(press('onOpenBooking', theirs).defaultPrevented).toBe(false);
    expect(seen.opened).toEqual([]);
    // One's own that is over opens as it does with a tap: to read.
    press('onBookingClick', MINE, ['view']);
    expect(seen.opened).toEqual(['b-mine']);
    expect(press('onOpenBooking', MINE, ['view']).defaultPrevented).toBe(false);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('booking a room', () => {
  it('opens the dialog for the room at the drawn time, rounded to its step in Equipment’s zone', async () => {
    process.env.TZ = 'America/Los_Angeles';
    const api = world();
    renderApp('/o/a/equipment/calendar', api);
    await calendar();
    // Berlin 10:10 to 10:50, in 15-minute steps: 10:00 to 11:00.
    const event = draw('2027-03-22T09:10:00Z', '2027-03-22T09:50:00Z');
    expect(event.defaultPrevented).toBe(true);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Book Room Ada' })).toBeTruthy();
    expect(dialog.textContent).toMatch(/Mar 22, 2027.*10:00.*11:00/);
    expect(within(dialog).queryByLabelText('From')).toBeNull();
    await waitFor(() => expect(bookings(api)).toHaveLength(1));
    expect(bookings(api)[0]?.body).toEqual({
      booking_type_id: 'bt-room',
      start: '2027-03-22T09:00:00.000Z',
      end: '2027-03-22T10:00:00.000Z',
      resources: [{ resource_id: 'r-ada' }],
    });
  });

  it('gives a double click an hour from its step', async () => {
    const api = world();
    renderApp('/o/a/equipment/calendar?room=r-turing', api);
    await calendar();
    draw('2027-03-22T09:10:00Z', '2027-03-22T09:10:00Z', ['r-turing']);
    expect(within(await screen.findByRole('dialog')).getByRole('heading', { name: 'Book Turing' })).toBeTruthy();
    await waitFor(() => expect(bookings(api)).toHaveLength(1));
    expect(bookings(api)[0]?.body).toMatchObject({
      start: '2027-03-22T09:00:00.000Z',
      end: '2027-03-22T10:00:00.000Z',
      resources: [{ resource_id: 'r-turing' }],
    });
  });

  it('“Book” opens it with times to pick, the next step for an hour, checked again as they change', async () => {
    process.env.TZ = 'America/Los_Angeles';
    const api = world();
    renderApp('/o/a/equipment/calendar', api);
    await calendar();
    fireEvent.click(screen.getByRole('button', { name: 'Book' }));
    const dialog = within(await screen.findByRole('dialog'));
    const day = dialog.getByLabelText('Day') as HTMLInputElement;
    const from = dialog.getByLabelText('From') as HTMLInputElement;
    const to = dialog.getByLabelText('To') as HTMLInputElement;
    expect([day.value, from.value, to.value]).toEqual(['2027-03-15', '10:15', '11:15']);
    expect(from.step).toBe('900');
    await waitFor(() => expect(bookings(api)).toHaveLength(1));
    expect(bookings(api)[0]?.body).toMatchObject({
      start: '2027-03-15T09:15:00.000Z',
      end: '2027-03-15T10:15:00.000Z',
    });
    fireEvent.change(to, { target: { value: '12:00' } });
    await waitFor(() => expect(bookings(api)).toHaveLength(2));
    expect(bookings(api)[1]?.body).toMatchObject({ end: '2027-03-15T11:00:00.000Z' });
  });

  describe('at a time within the opening hours', () => {
    /** The rooms are open 07:00 to 19:00 on weekdays, but for Zuse, whose own hours are 10:00 to 12:00. */
    const open = {
      resources: [...ADMIN_RESOURCES, ...ROOM_RESOURCES].map((item) =>
        item.id === 'r-zuse' ? { ...item, calendar_id: 'c-zuse' } : item,
      ),
      more: {
        'GET /api/v1/resource-types': () =>
          onePage(RESOURCE_TYPES.map((type) => ({ ...type, calendar_id: 'c-rooms' }))),
        'GET /api/v1/calendars/{calendar_id}/working-time': ((request) =>
          (request.params.calendar_id === 'c-zuse' ? weekdays('10:00', '12:00') : weekdays('07:00', '19:00'))(
            request,
          )) as Handler,
      },
    };
    const proposed = async (address: string) => {
      const view = renderApp(`/o/a/equipment/calendar${address}`, world(open));
      await calendar();
      fireEvent.click(screen.getByRole('button', { name: 'Book' }));
      const dialog = within(await screen.findByRole('dialog'));
      const times = ['Day', 'From', 'To'].map((label) => (dialog.getByLabelText(label) as HTMLInputElement).value);
      view.unmount();
      return times;
    };

    it('“Book” starts at the next time the room is open, on Monday for a Saturday evening', async () => {
      vi.setSystemTime(new Date('2027-03-20T18:05:00Z'));
      expect(await proposed('')).toEqual(['2027-03-22', '07:00', '08:00']);
    });

    it('“Book” keeps to the room’s own hours', async () => {
      expect(await proposed('?room=r-zuse')).toEqual(['2027-03-15', '10:15', '11:15']);
      vi.setSystemTime(new Date('2027-03-15T10:20:00Z')); // 11:20: the next hour runs past noon
      expect(await proposed('?room=r-zuse')).toEqual(['2027-03-16', '10:00', '11:00']);
    });

    it('“Book” on a later day starts as the room opens then, on a closed one as it opens next', async () => {
      expect(await proposed('?view=day&date=2027-03-18')).toEqual(['2027-03-18', '07:00', '08:00']);
      expect(await proposed('?view=day&date=2027-03-20')).toEqual(['2027-03-22', '07:00', '08:00']);
    });
  });

  it('“Book” starts with the first hour the room is free, on the day shown when that is a later one', async () => {
    const asked: string[] = [];
    const free = (start: string): Handler => {
      return ({ query }) => {
        asked.push(['resource_id', 'booking_type_id', 'from', 'to', 'step'].map((name) => query.get(name)).join(' '));
        const end = new Date(Date.parse(start) + 3_600_000).toISOString();
        return json({ slots: [{ start, end }], cut: true, refused: [] });
      };
    };
    const proposed = async (address: string, start: string) => {
      const view = renderApp(
        `/o/a/equipment/calendar${address}`,
        world({ more: { 'GET /api/v1/availability/free': free(start) } }),
      );
      await calendar();
      fireEvent.click(screen.getByRole('button', { name: 'Book' }));
      const dialog = within(await screen.findByRole('dialog'));
      const times = ['Day', 'From', 'To'].map((label) => (dialog.getByLabelText(label) as HTMLInputElement).value);
      view.unmount();
      return times;
    };
    expect(await proposed('', '2027-03-16T12:15:00Z')).toEqual(['2027-03-16', '13:15', '14:15']);
    expect(await proposed('?view=day&date=2027-03-22', '2027-03-22T14:00:00Z')).toEqual([
      '2027-03-22',
      '15:00',
      '16:00',
    ]);
    expect(asked).toEqual([
      `r-ada ${ROOMS.id} 2027-03-15T09:15:00.000Z 2027-04-15T09:15:00.000Z PT15M`,
      `r-ada ${ROOMS.id} 2027-03-22T08:00:00.000Z 2027-03-22T23:00:00.000Z PT15M`,
    ]);
  });

  it('“Book” starts on the day shown when that is later than today', async () => {
    renderApp('/o/a/equipment/calendar?view=day&date=2027-03-22', world());
    await calendar();
    fireEvent.click(screen.getByRole('button', { name: 'Book' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect((dialog.getByLabelText('Day') as HTMLInputElement).value).toBe('2027-03-22');
    expect((dialog.getByLabelText('From') as HTMLInputElement).value).toBe('09:00');
  });

  it('“Book” refuses a day past the room’s last one, as a time drawn there, and forgets that when it opens', async () => {
    const view = renderApp('/o/a/equipment/calendar?view=day&date=2028-01-03&room=r-lovelace', world());
    await calendar();
    const book = () => fireEvent.click(screen.getByRole('button', { name: 'Book' }));
    book();
    const said = 'Lovelace takes no bookings after Dec 31, 2027: it is no longer offered then.';
    expect((await screen.findByRole('alert')).textContent).toBe(said);
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Back' })); // Jan 2
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(view.location()).toContain('date=2027-12-31'));
    book();
    expect(await screen.findByRole('dialog', { name: 'Book Lovelace' })).toBeTruthy();
    expect(screen.queryByRole('alert', { hidden: true })).toBeNull();
  });

  it('refuses in the dialog too to go past the room’s last day, once or by repeating', async () => {
    const api = world();
    renderApp('/o/a/equipment/calendar?view=day&date=2027-12-20&room=r-lovelace', api);
    await calendar();
    fireEvent.click(screen.getByRole('button', { name: 'Book' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Book Lovelace' }));
    const said = 'Lovelace takes no bookings after Dec 31, 2027: it is no longer offered then.';
    fireEvent.change(dialog.getByLabelText('Repeat'), { target: { value: 'weekly' } });
    const until = dialog.getByLabelText('Until') as HTMLInputElement;
    expect([until.value, until.max]).toEqual(['2027-12-31', '2027-12-31']);
    fireEvent.change(until, { target: { value: '2028-01-10' } });
    expect(await dialog.findByText(said)).toBeTruthy();
    fireEvent.change(dialog.getByLabelText('Repeat'), { target: { value: 'none' } });
    await waitFor(() => expect(dialog.queryByText(said)).toBeNull());

    fireEvent.change(dialog.getByLabelText('Day'), { target: { value: '2028-01-03' } });
    expect(await dialog.findByText(said)).toBeTruthy();
    const before = bookings(api).length;
    fireEvent.click(dialog.getByRole('button', { name: 'Book' }));
    // Said there already, it isn't said twice: the focus goes to it.
    await waitFor(() => expect(document.activeElement).toBe(dialog.getByText(said).closest('[role="status"]')));
    expect(document.activeElement?.textContent).toBe(said);
    expect(dialog.queryByRole('alert')).toBeNull();
    expect(bookings(api)).toHaveLength(before); // neither checked nor sent
  });

  it('reloads the calendar once booked, and says so', async () => {
    const api = world();
    renderApp('/o/a/equipment/calendar', api);
    await calendar();
    draw('2027-03-22T09:00:00Z', '2027-03-22T10:00:00Z');
    const dialog = within(await screen.findByRole('dialog'));
    fireEvent.click(dialog.getByRole('button', { name: 'Book' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(bookings(api).filter((request) => !isDryRun(request))).toHaveLength(1);
    expect(seen.reloads).toBe(1);
    expect(screen.getByText(/^Booked: Room Ada\./)).toBeTruthy();
  });

  it('says that the room is out of service then', async () => {
    const api = world({
      answer: () =>
        refused(409, 'booking.conflict', {
          params: { resource_name: 'Room Ada', start: '2027-03-22T08:00:00Z', end: '2027-03-22T16:00:00Z' },
        }),
      more: {
        'GET /api/v1/plugins/products/equipment/items/{resource_id}': () =>
          json({
            category_id: 'rt-room',
            qualification_required: false,
            qualified: false,
            out_of_service: [
              {
                booking_id: 'o-ada',
                start: '2027-03-22T08:00:00Z',
                end: '2027-03-22T16:00:00Z',
                until_reopened: false,
                amount: 1,
                note: null,
              },
            ],
          }),
      },
    });
    renderApp('/o/a/equipment/calendar', api);
    await calendar();
    draw('2027-03-22T09:00:00Z', '2027-03-22T10:00:00Z');
    const dialog = within(await screen.findByRole('dialog'));
    expect(await dialog.findByText('Room Ada is out of service then.')).toBeTruthy();
    expect(dialog.queryByText(/already booked/)).toBeNull();
  });
});

describe('the page, as the plugins’ texts come', () => {
  /** Room Ada's loan of last week, not back: the dialog says so in the products plugin's text. */
  const notBack = equipmentBooking({
    id: 'b-out',
    booking_type_id: ROOMS.id,
    start: '2027-03-12T09:00:00Z',
    end: '2027-03-12T10:00:00Z',
    resources: [{ resource_id: 'r-ada', amount: 1 }],
  });
  const NOT_BACK = "It isn't back yet from an earlier loan.";
  const pluginsAnswer = () =>
    json([
      pluginOut('csv', { builtin: true, messages: csvMessages() }),
      pluginOut('open-scheduler-products', { builtin: true, routes: true, messages: productsMessages() }),
    ]);

  /** A world whose plugins answer once `release` is called. */
  function late() {
    let release: () => void = () => undefined;
    const arrived = new Promise<void>((resolve) => {
      release = resolve;
    });
    const api = world({
      more: {
        'GET /api/v1/plugins': async () => {
          await arrived;
          return pluginsAnswer();
        },
        'GET /api/v1/bookings': (request) =>
          json({
            items: request.query.get('overdue') === 'true' ? [notBack] : [],
            next_cursor: null,
            allowed: {},
            users: [],
          }),
      },
    });
    return { api, release };
  }

  /** The page's reads: the product's state, the catalogue's tree and its items. */
  const reads = (api: ReturnType<typeof world>) =>
    ['/api/v1/plugins/products/equipment', `/api/v1/workspaces/${EQUIPMENT_WORKSPACE}/nodes`, '/api/v1/resources'].map(
      (path) => api.requests.filter((request) => request.method === 'GET' && request.path === path).length,
    );

  async function typedInDialog() {
    await calendar();
    draw('2027-03-22T09:00:00Z', '2027-03-22T10:00:00Z');
    const dialog = within(await screen.findByRole('dialog'));
    fireEvent.change(dialog.getByLabelText('Note'), { target: { value: 'Team sync' } });
    return dialog;
  }

  it('is loading until they are there, and has them all from its first drawing on', async () => {
    const { api, release } = late();
    renderApp('/o/a/equipment/calendar', api);
    await waitFor(() => expect(screen.getByRole('main').textContent).toContain('Loading'));
    await new Promise((resolve) => setTimeout(resolve, 150)); // every other read has answered
    expect(screen.queryByTestId('calendar')).toBeNull();
    expect(reads(api)).toEqual([0, 0, 0]);
    release();
    const dialog = await typedInDialog();
    expect(await dialog.findByText(NOT_BACK)).toBeTruthy();
    expect((dialog.getByLabelText('Note') as HTMLTextAreaElement).value).toBe('Team sync');
  });

  it('keeps them when the plugins’ registry changes (the calendar’s own UI plugins come)', async () => {
    const { api, release } = late();
    release();
    const registry = createRegistry();
    renderApp('/o/a/equipment/calendar', api, { plugins: { registry } });
    const dialog = await typedInDialog();
    expect(await dialog.findByText(NOT_BACK)).toBeTruthy();
    const before = reads(api);
    act(() => registry.use(csvUi));
    expect(screen.queryByRole('dialog')).not.toBeNull();
    expect((dialog.getByLabelText('Note') as HTMLTextAreaElement).value).toBe('Team sync');
    expect(dialog.getByText(NOT_BACK)).toBeTruthy();
    expect(reads(api)).toEqual(before);
  });
});

describe('the words', () => {
  it.each(['en', 'de'] as const)('never says the engine’s words (%s), the dialog open too', async (language) => {
    renderApp('/o/a/equipment/calendar', world({ language }));
    await calendar();
    expect(forbiddenIn(pageText(document.body), language)).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: language === 'en' ? 'Book' : 'Buchen' }));
    await screen.findByRole('dialog');
    expect(forbiddenIn(pageText(document.body), language)).toEqual([]);
  });

  it.each(['en', 'de'] as const)('never says them over the timeline either (%s)', async (language) => {
    renderApp('/o/a/equipment/calendar?show=timeline', world({ language }));
    await timeline();
    expect(forbiddenIn(pageText(document.body), language)).toEqual([]);
  });

  /** The library's texts that say "resource", "booking type" or "workspace", as Equipment says them. */
  const LIBRARY = {
    'field.not_unique': {
      en: '“serial” must be unique: another item of this category already has this value.',
      de: '„serial“ muss eindeutig sein: Ein anderer Gegenstand dieser Kategorie hat schon diesen Wert.',
    },
    'field.in_use': {
      en:
        'A category’s booking limit groups by “serial”, so it can’t be removed or hold another kind of value. ' +
        'Change that limit first.',
      de:
        'Eine Buchungsgrenze einer Kategorie gruppiert nach „serial“, daher kann das Feld nicht entfernt werden ' +
        'oder eine andere Art von Wert enthalten. Ändern Sie zuerst diese Grenze.',
    },
    'node.duplicate_resource': {
      en: 'This item already has a place in the catalogue.',
      de: 'Dieser Gegenstand hat schon einen Platz im Katalog.',
    },
    'node.in_use': {
      en: 'An item in this part of the catalogue still has bookings.',
      de: 'Ein Gegenstand in diesem Teil des Katalogs hat noch Buchungen.',
    },
  } as const;

  it.each(Object.keys(LIBRARY).flatMap((code) => (['en', 'de'] as const).map((language) => [code, language] as const)))(
    'says the library’s %s in Equipment’s words (%s)',
    async (code, language) => {
      renderApp(
        '/o/a/equipment/calendar',
        world({
          language,
          more: {
            'GET /api/v1/plugins/products/equipment': () => refused(409, code, { params: { key: 'serial' } }),
          },
        }),
      );
      expect(await screen.findByText(LIBRARY[code as keyof typeof LIBRARY][language])).toBeTruthy();
      expect(forbiddenIn(pageText(document.body), language)).toEqual([]);
    },
  );

  it('says there are none in German, without the engine’s words', async () => {
    const none = ADMIN_RESOURCES.filter((resource) => resource.resource_type_id !== 'rt-room');
    renderApp('/o/a/equipment/calendar', world({ language: 'de', resources: none }));
    expect(await screen.findByText('Es gibt noch keine Besprechungsräume.')).toBeTruthy();
    expect(forbiddenIn(pageText(document.body), 'de')).toEqual([]);
  });
});

describe('how the bar looks', () => {
  it('groups the period’s moves without the box a field set has, as the view switch beside them', async () => {
    renderApp('/o/a/equipment/calendar', world());
    const moves = await screen.findByRole('group', { name: 'Period' });
    const views = screen.getByRole('group', { name: 'View' });
    // A `fieldset` has a margin, a frame and a padding of the browser's own, which no style sheet here shows.
    expect([moves.localName, views.localName]).toEqual(['div', 'div']);
    expect(getComputedStyle(moves).display).toBe('flex');
  });
});
