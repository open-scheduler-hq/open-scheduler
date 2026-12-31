/**
 * All bookings (M10 spec §6.3), the desk's and the admins' page: every item as a row of the timeline, the retired ones
 * and those of an archived category too, which take no new bookings; narrowed by category and by a part of a name, both
 * kept in the address; a drawn time opens Equipment's booking dialog, a booking its details; its file and its feed have
 * what is shown.
 */
import type { BookingContext, DialogOptions, Registry, ResourceContext, Schemas } from '@open-scheduler/core';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { forbiddenIn } from '../src/products/equipment/admin-words';
import { bookingChanged } from '../src/reads/booking-changed';
import { page as onePage, resourceOut } from './admin';
import {
  BOOKING_TYPES,
  BORROWER,
  DESK,
  EQUIPMENT_WORKSPACE,
  equipmentBooking,
  isDryRun,
  LOANS,
  MAINTENANCE,
  RESOURCE_TYPES,
  ROOMS,
  weekdays,
} from './equipment';
import { ADMIN_RESOURCES, adminWorld, pageText, resourcesAnswer } from './equipment-admin';
import { type Handler, json } from './fake-api';
import { besideTitle, exportedIn, subscribedIn, toolbarOf, viewContext } from './plan-buttons';
import { letsMove } from './plan-moves';
import { mediaOf, windowOf } from './pointer';
import { expectSaysRefusals } from './refusals';
import { renderApp } from './render';

/** What the page gave the timeline last, and how often it asked it to read again. */
const seen = vi.hoisted(() => ({ props: {} as Record<string, unknown>, reloads: 0 }));

vi.mock('@open-scheduler/react', async () => {
  const { forwardRef, useImperativeHandle } = await import('react');
  const view = (name: string) => () => <div data-testid={name} />;
  const Timeline = forwardRef<unknown, Record<string, unknown>>(function Timeline(props, ref) {
    seen.props = props;
    useImperativeHandle(ref, () => ({
      reload: async () => {
        seen.reloads += 1;
      },
    }));
    return <div data-testid="timeline" />;
  });
  return { Timeline, BookingList: view('list'), BookingForm: view('form'), Balances: view('b') };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div data-testid="calendar" /> }));

/** Monday 15 March 2027, 10:07 in Berlin. */
const NOW = new Date('2027-03-15T09:07:00Z');
const PAGE = '/o/a/equipment/all';

/**
 * What the timeline is asked to have a row for, in the tree's order: the microscope and the retired one in Main's lab,
 * the laptop in Main, the room at the top. Neither the cable in no place, nor the account.
 */
const EVERYTHING = ['r-microscope', 'r-old', 'r-laptop', 'r-ada'];
/** The category "Loan items", which takes no new bookings any more. */
const LOANS_ARCHIVED = {
  'GET /api/v1/booking-types': () =>
    onePage(BOOKING_TYPES.map((type) => (type.id === LOANS.id ? { ...type, archived: true } : type))),
};

/** Everything is open on weekdays, from 07:00 to 19:00. */
const OPEN = {
  more: {
    'GET /api/v1/resource-types': () => onePage(RESOURCE_TYPES.map((type) => ({ ...type, calendar_id: 'c-shop' }))),
    'GET /api/v1/calendars/{calendar_id}/working-time': weekdays('07:00', '19:00'),
  },
};

function world(options: { held?: string[]; language?: 'en' | 'de'; more?: Record<string, Handler> } = {}) {
  return adminWorld({
    held: options.held ?? DESK,
    ...(options.language ? { language: options.language } : {}),
    more: { 'POST /api/v1/bookings': (request) => json(made(request.body), 201), ...options.more },
  });
}

/** The library's answer to a booking: what was sent. */
function made(body: unknown) {
  const sent = body as { booking_type_id: string; start: string; end: string; resources: { resource_id: string }[] };
  return equipmentBooking({
    booking_type_id: sent.booking_type_id,
    start: sent.start,
    end: sent.end,
    resources: [{ resource_id: sent.resources[0]?.resource_id ?? '', amount: 1 }],
  });
}

const timeline = () => screen.findByTestId('timeline');
const registryShown = () => seen.props.registry as Registry;
const category = () => screen.getByLabelText('Category') as HTMLSelectElement;
const search = () => screen.getByRole('searchbox', { name: 'Search' }) as HTMLInputElement;
const pressed = (name: string) => screen.getByRole('button', { name }).getAttribute('aria-pressed');

/** What the timeline does when someone draws on `resource`'s row, or double-clicks there (end = start). */
function draw(resource: string, start: string, end: string) {
  const detail = { resources: [resource], start: new Date(start), end: new Date(end) };
  const event = new CustomEvent('os-new-booking', { cancelable: true, detail });
  act(() => (seen.props.onNewBooking as (event: Event) => void)(event));
  return event;
}

/** What the timeline does when someone clicks a booking once, or opens it (a tap, a double click, Enter). */
function press(
  what: 'onBookingClick' | 'onOpenBooking',
  booking: Schemas['BookingOut'],
  on = document.createElement('div'),
) {
  const cancelable = what === 'onOpenBooking';
  const event = new CustomEvent('told', { cancelable, detail: { booking, allowed: ['view'] } });
  on.addEventListener('told', (told) => (seen.props[what] as (event: Event) => void)(told), { once: true });
  act(() => void on.dispatchEvent(event));
  return event;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  seen.props = {};
  seen.reloads = 0;
  window.localStorage.clear();
});
afterEach(() => {
  fireEvent.click(document.body, { detail: 1 }); // the next test's clicks belong to no double click of this one's
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('who has the page', () => {
  it('is after “Today at the desk” in the menu, for the desk', async () => {
    renderApp(PAGE, world());
    expect(await screen.findByRole('heading', { level: 1, name: 'All bookings' })).toBeTruthy();
    const nav = screen.getByRole('navigation', { name: 'Navigation' });
    const names = within(nav)
      .getAllByRole('link')
      .map((link) => link.textContent);
    expect(names.indexOf('All bookings')).toBe(names.indexOf('Today at the desk') + 1);
    expect(names).toContain('All bookings');
  });

  it('is not there for a borrower', async () => {
    renderApp(PAGE, world({ held: BORROWER }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeTruthy();
  });
});

describe('the rows', () => {
  it('are the items of every category, in the tree’s order; it opens on today', async () => {
    renderApp(PAGE, world());
    await timeline();
    expect(seen.props).toMatchObject({
      workspace: EQUIPMENT_WORKSPACE,
      resources: EVERYTHING,
      controls: 'off',
      view: 'day',
      date: '2027-03-15',
      timeZone: 'Europe/Berlin',
      openResources: true,
    });
    expect(pageText()).toContain('Draw a time on a row to book it then. Row full? Press the item’s name, then “Book”.');
    expect([...category().options].map((option) => option.textContent)).toEqual([
      'All categories',
      'Instruments',
      'Loan items',
      'Meeting rooms',
    ]);
    const words = registryShown().list('messages');
    expect(words.some((item) => item.id === 'app.equipment.words.en')).toBe(true);
  });

  it('are narrowed by a category, which the address keeps', async () => {
    const view = renderApp(PAGE, world());
    await timeline();
    fireEvent.change(category(), { target: { value: 'rt-loan' } });
    await waitFor(() => expect(seen.props.resources).toEqual(['r-laptop']));
    expect(view.location()).toBe(`${PAGE}?category=rt-loan`);
    fireEvent.change(category(), { target: { value: '' } });
    await waitFor(() => expect(seen.props.resources).toEqual(EVERYTHING));
    expect(view.location()).toBe(PAGE);
    view.unmount();
    renderApp(`${PAGE}?category=rt-room`, world());
    await timeline();
    expect([category().value, seen.props.resources]).toEqual(['rt-room', ['r-ada']]);
  });

  it('are narrowed by a part of a name, whatever its case, once typing stops', async () => {
    const view = renderApp(PAGE, world());
    await timeline();
    fireEvent.change(search(), { target: { value: 'LAP' } });
    expect(seen.props.resources).toEqual(EVERYTHING);
    await waitFor(() => expect(seen.props.resources).toEqual(['r-laptop']));
    expect(view.location()).toBe(`${PAGE}?q=LAP`);
    view.unmount();
    const places = renderApp(`${PAGE}?q=main`, world()); // or of a place's name, as in Find & book
    await timeline();
    expect(seen.props.resources).toEqual(['r-microscope', 'r-old', 'r-laptop']);
    places.unmount();
    renderApp(`${PAGE}?q=ada&category=rt-room`, world());
    await timeline();
    expect([search().value, seen.props.resources]).toEqual(['ada', ['r-ada']]);
  });

  it('say of a retired item, and of one of an archived category, that they take no new bookings', async () => {
    const notes = () => {
      const [note] = registryShown().list('resourceNote', new Set());
      const of = (id: string) => note?.render({ resource: { id } } as ResourceContext) ?? null;
      return Object.fromEntries([...EVERYTHING, 'r-unknown'].map((id) => [id, of(id)]));
    };
    const none = { 'r-microscope': null, 'r-laptop': null, 'r-ada': null, 'r-unknown': null };
    const view = renderApp(PAGE, world());
    await timeline();
    expect(notes()).toEqual({ ...none, 'r-old': 'No longer offered' });
    // It has a row only while something is booked in it.
    expect([seen.props.resources, seen.props.resourcesIfBooked]).toEqual([EVERYTHING, ['r-old']]);
    view.unmount();
    const german = renderApp(PAGE, world({ language: 'de', more: LOANS_ARCHIVED }));
    await timeline();
    expect(notes()).toEqual({ ...none, 'r-old': 'Nicht mehr angeboten', 'r-laptop': 'Kategorie archiviert' });
    german.unmount();
    renderApp(`${PAGE}?category=rt-loan`, world({ more: LOANS_ARCHIVED }));
    await timeline();
    expect([seen.props.resources, seen.props.resourcesIfBooked]).toEqual([['r-laptop'], ['r-laptop']]);
    expect([category().value, category().selectedOptions[0]?.textContent]).toEqual([
      'rt-loan',
      'Loan items (archived)',
    ]);
  });

  it('leave out of the choice an archived category without an item', async () => {
    const more = {
      ...LOANS_ARCHIVED,
      'GET /api/v1/resources': resourcesAnswer(ADMIN_RESOURCES.filter(({ id }) => id !== 'r-laptop')),
    };
    renderApp(PAGE, world({ more }));
    await timeline();
    expect([...category().options].map((option) => option.textContent)).toEqual([
      'All categories',
      'Instruments',
      'Meeting rooms',
    ]);
  });

  it('are none where nothing matches: no timeline, which would show them all, but the way back', async () => {
    const view = renderApp(`${PAGE}?q=zeppelin&category=rt-room&view=week&date=2027-03-22`, world());
    expect(await screen.findByText('No item matches.')).toBeTruthy();
    expect(screen.queryByTestId('timeline')).toBeNull();
    expect(besideTitle()).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    await timeline();
    expect(seen.props.resources).toEqual(EVERYTHING);
    expect([category().value, search().value]).toEqual(['', '']);
    expect(view.location()).toBe(`${PAGE}?view=week&date=2027-03-22`);
  });

  it('are none too where all that matches is retired and not booked then: the timeline says why', async () => {
    /** What the timeline says in the rows' place, in the person's language: the text added last counts. */
    const empty = (locale = 'en') =>
      registryShown()
        .list('messages')
        .filter((item) => item.locale === locale)
        .flatMap(({ entries }) => entries['ui.timeline.empty'] ?? [])
        .at(-1);
    const view = renderApp(`${PAGE}?q=old`, world());
    await timeline();
    expect(seen.props.resources).toEqual(['r-old']); // the server may know of a booking of it
    expect(empty()).toBe('What matches is no longer offered, and none of it is booked in the days shown.');
    const registry = registryShown();
    fireEvent.change(search(), { target: { value: 'old m' } });
    await waitFor(() => expect(view.location()).toBe(`${PAGE}?q=old+m`));
    expect(registryShown()).toBe(registry); // nothing starts over while someone types
    fireEvent.change(search(), { target: { value: '' } });
    await waitFor(() => expect(seen.props.resources).toEqual(EVERYTHING));
    expect(empty()).toBe('There are no items here yet.');
    view.unmount();
    renderApp(`${PAGE}?category=rt-loan`, world({ language: 'de' }));
    await timeline();
    expect(empty('de')).toBe('Kein Gegenstand passt.');
    cleanup();
    renderApp(`${PAGE}?q=old`, world({ language: 'de' }));
    await timeline();
    expect(empty('de')).toBe('Was passt, wird nicht mehr angeboten und ist an den angezeigten Tagen nicht gebucht.');
  });

  it('say so too in the days after the last one of an item that is still offered today', async () => {
    const until = ADMIN_RESOURCES.map((item) =>
      item.id === 'r-laptop' ? { ...item, active_until: '2027-04-30' } : item,
    );
    const empty = () =>
      registryShown()
        .list('messages')
        .filter((item) => item.locale === 'en')
        .flatMap(({ entries }) => entries['ui.timeline.empty'] ?? [])
        .at(-1);
    const more = { 'GET /api/v1/resources': resourcesAnswer(until) };
    const view = renderApp(`${PAGE}?view=week&date=2027-05-05&q=laptop`, world({ more }));
    await timeline();
    expect(empty()).toBe('What matches is no longer offered, and none of it is booked in the days shown.');
    view.unmount();
    renderApp(`${PAGE}?view=week&date=2027-04-30&q=laptop`, world({ more }));
    await timeline();
    expect(empty()).toBe('No item matches.');
  });

  it('leave out a category that isn’t there any more, as if none was picked', async () => {
    renderApp(`${PAGE}?category=rt-gone`, world());
    await timeline();
    expect([category().value, seen.props.resources]).toEqual(['', EVERYTHING]);
  });

  it('say that there is no item yet, with the way to the Catalogue for an admin only', async () => {
    const none = { 'GET /api/v1/resources': resourcesAnswer([]) };
    const admin = renderApp(PAGE, adminWorld({ more: none }));
    expect(await screen.findByText('There are no items yet.')).toBeTruthy();
    const link = screen.getByRole('link', { name: 'Add one in the Catalogue' });
    expect(link.getAttribute('href')).toBe('/o/a/equipment/catalogue');
    expect(screen.queryByRole('searchbox')).toBeNull();
    admin.unmount();
    renderApp(PAGE, world({ more: none }));
    expect(await screen.findByText('There are no items yet.')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Add one in the Catalogue' })).toBeNull();
  });

  it('show an item’s details when its name is pressed', async () => {
    const view = renderApp(PAGE, world());
    await timeline();
    const event = new CustomEvent('os-open-resource', { detail: { resource: 'r-laptop' } });
    act(() => (seen.props.onOpenResource as (event: Event) => void)(event));
    await waitFor(() => expect(view.location()).toBe(`${PAGE}?resource=r-laptop`));
  });
});

describe('the period', () => {
  it('is a day, a week or a month, moved and named by the bar and kept in the address', async () => {
    const view = renderApp(`${PAGE}?date=2027-03-17`, world());
    await timeline();
    expect([pressed('Day'), pressed('Week'), pressed('Month')]).toEqual(['true', 'false', 'false']);
    fireEvent.click(screen.getByRole('button', { name: 'Month' }));
    await waitFor(() => expect(seen.props.view).toBe('month'));
    expect(screen.getByRole('heading', { level: 2, name: 'March 2027' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Forward' }));
    await waitFor(() => expect(seen.props.date).toBe('2027-04-01'));
    expect(screen.getByRole('heading', { level: 2, name: 'April 2027' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Today' }));
    await waitFor(() => expect(seen.props.date).toBe('2027-03-15'));
    expect(view.location()).toBe(`${PAGE}?date=2027-03-15&view=month`);
  });

  it('follows the timeline once it is scrolled away from the day asked for', async () => {
    const view = renderApp(`${PAGE}?view=week&date=2027-03-17&q=a`, world());
    await timeline();
    const scrolled = (date: string, from: string) =>
      act(() =>
        (seen.props.onViewChange as (event: unknown) => void)(
          new CustomEvent('os-view-change', {
            detail: {
              view: 'week',
              date,
              start: new Date('2027-03-13T23:00:00Z'),
              end: new Date('2027-03-20T23:00:00Z'),
              visibleStart: new Date(from),
              visibleEnd: new Date('2027-03-20T23:00:00Z'),
            },
          }),
        ),
      );
    scrolled('2027-03-16', '2027-03-15T23:00:00Z');
    expect(view.location()).toBe(`${PAGE}?view=week&date=2027-03-17&q=a`);
    scrolled('2027-03-18', '2027-03-17T23:00:00Z');
    await waitFor(() => expect(view.location()).toBe(`${PAGE}?view=week&date=2027-03-18&q=a`));
  });
});

describe('a time drawn on an item’s row', () => {
  it('opens Equipment’s dialog for that item, rounded to its category’s steps, for someone else too', async () => {
    const api = world();
    renderApp(PAGE, api);
    await timeline();
    const event = draw('r-laptop', '2027-03-22T09:07:00Z', '2027-03-24T14:50:00Z');
    expect(event.defaultPrevented).toBe(true);
    const dialog = within(await screen.findByRole('dialog', { name: 'Book Laptop' }));
    expect(dialog.getByLabelText('For')).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Book' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const [sent] = api.requests.filter(
      (request) => request.method === 'POST' && request.path === '/api/v1/bookings' && !isDryRun(request),
    );
    expect(sent?.body).toMatchObject({
      booking_type_id: LOANS.id,
      resources: [{ resource_id: 'r-laptop' }],
      start: '2027-03-22T09:00:00.000Z',
      end: '2027-03-24T15:00:00.000Z',
    });
    expect(seen.reloads).toBe(1);
    expect(screen.getByText(/^Booked: Laptop\./)).toBeTruthy();
  });

  it('is what was drawn in a day and a week: there the hours are wide enough to hit', async () => {
    renderApp(`${PAGE}?view=week`, world(OPEN));
    await timeline();
    draw('r-ada', '2027-03-22T09:07:00Z', '2027-03-22T10:20:00Z');
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.queryByLabelText('Day')).toBeNull();
    expect(dialog.getByText('Mar 22, 2027, 10:00 – 11:30 AM')).toBeTruthy();
  });
});

describe('a time drawn in the month, where an hour is a pixel or two', () => {
  /** The fields of the dialog that opens, by their labels; the page goes again. */
  async function proposed(
    options: Parameters<typeof world>[0],
    drawn: [resource: string, start: string, end: string],
  ): Promise<Record<string, string>> {
    const view = renderApp(`${PAGE}?view=month`, world(options));
    await timeline();
    draw(...drawn);
    const dialog = await screen.findByRole('dialog');
    const labels = ['Day', 'From', 'To', 'Start day', 'Start time', 'End day', 'End time'];
    const fields = labels.flatMap((label): [string, string][] => {
      const field = within(dialog).queryByLabelText<HTMLInputElement>(label);
      return field ? [[label, field.value]] : [];
    });
    view.unmount();
    return Object.fromEntries(fields);
  }
  const hour = (Day: string, From: string, To: string) => ({ Day, From, To });
  const days = (start: [string, string], end: [string, string]) => ({
    'Start day': start[0],
    'Start time': start[1],
    'End day': end[0],
    'End time': end[1],
  });

  it('within a day opens with the first hour the item is free that day', async () => {
    const asked: string[] = [];
    const free: Handler = ({ query }) => {
      asked.push(['resource_id', 'booking_type_id', 'from', 'to', 'step'].map((name) => query.get(name)).join(' '));
      return json({ slots: [{ start: '2027-03-22T13:15:00Z', end: '2027-03-22T14:15:00Z' }], cut: true, refused: [] });
    };
    const options = { more: { ...OPEN.more, 'GET /api/v1/availability/free': free } };
    // Drawn around midnight and noon, wherever the pixels are.
    for (const span of [
      ['2027-03-21T23:10:00Z', '2027-03-22T04:00:00Z'],
      ['2027-03-22T11:00:00Z', '2027-03-22T11:00:00Z'],
      ['2027-03-21T23:00:00Z', '2027-03-22T23:00:00Z'],
    ] as const) {
      expect(await proposed(options, ['r-ada', ...span])).toEqual(hour('2027-03-22', '14:15', '15:15'));
    }
    const all = `r-ada ${ROOMS.id} 2027-03-22T06:00:00.000Z 2027-03-22T23:00:00.000Z PT15M`;
    expect(asked).toEqual([all, all, all]);
  });

  it('within a day stays on that day, also where nothing is free or open then', async () => {
    // Nothing is free: the time it opens. Closed on Saturday: at nine. Today, closed already: the next step from now.
    expect(await proposed(OPEN, ['r-ada', '2027-03-22T09:00:00Z', '2027-03-22T09:00:00Z'])).toEqual(
      hour('2027-03-22', '07:00', '08:00'),
    );
    expect(await proposed(OPEN, ['r-ada', '2027-03-27T09:00:00Z', '2027-03-27T09:00:00Z'])).toEqual(
      hour('2027-03-27', '09:00', '10:00'),
    );
    vi.setSystemTime(new Date('2027-03-15T19:07:00Z'));
    expect(await proposed(OPEN, ['r-ada', '2027-03-15T09:00:00Z', '2027-03-15T09:00:00Z'])).toEqual(
      hour('2027-03-15', '20:15', '21:15'),
    );
  });

  it('over several days keeps the days: from the first one’s opening to the last one’s closing', async () => {
    const drawn = ['r-laptop', '2027-03-21T23:00:00Z', '2027-03-23T23:00:00Z'] as const; // Monday and Tuesday
    expect(await proposed(OPEN, [...drawn])).toEqual(days(['2027-03-22', '07:00'], ['2027-03-23', '19:00']));
    const within = ['r-laptop', '2027-03-22T15:20:00Z', '2027-03-24T02:40:00Z'] as const;
    expect(await proposed(OPEN, [...within])).toEqual(days(['2027-03-22', '07:00'], ['2027-03-24', '19:00']));
  });

  it('over several days takes a whole day where it is closed, or open at any time, and from now on today', async () => {
    // From Friday to Saturday, when it's closed.
    expect(await proposed(OPEN, ['r-laptop', '2027-03-25T23:00:00Z', '2027-03-27T10:00:00Z'])).toEqual(
      days(['2027-03-26', '07:00'], ['2027-03-28', '00:00']),
    );
    expect(await proposed({}, ['r-laptop', '2027-03-22T09:00:00Z', '2027-03-23T10:00:00Z'])).toEqual(
      days(['2027-03-22', '00:00'], ['2027-03-24', '00:00']),
    );
    expect(await proposed(OPEN, ['r-laptop', '2027-03-15T06:00:00Z', '2027-03-16T10:00:00Z'])).toEqual(
      days(['2027-03-15', '10:30'], ['2027-03-16', '19:00']),
    );
  });

  it('over several days can be set to other times, and is booked at them', async () => {
    const api = world(OPEN);
    renderApp(`${PAGE}?view=month`, api);
    await timeline();
    draw('r-laptop', '2027-03-21T23:00:00Z', '2027-03-24T10:00:00Z');
    const dialog = within(await screen.findByRole('dialog', { name: 'Book Laptop' }));
    fireEvent.change(dialog.getByLabelText('Start time'), { target: { value: '09:30' } });
    fireEvent.change(dialog.getByLabelText('End time'), { target: { value: '12:00' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Book' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const [sent] = api.requests.filter(
      (request) => request.method === 'POST' && request.path === '/api/v1/bookings' && !isDryRun(request),
    );
    expect(sent?.body).toMatchObject({ start: '2027-03-22T08:30:00.000Z', end: '2027-03-24T11:00:00.000Z' });
  });
});

describe('a time drawn on an item that takes no new bookings', () => {
  const alert = async () => (await screen.findByRole('alert')).textContent;

  it('is refused with a sentence: a retired one from the day after its last on', async () => {
    renderApp(PAGE, world());
    await timeline();
    const event = draw('r-old', '2027-03-22T09:00:00Z', '2027-03-22T10:00:00Z');
    expect(event.defaultPrevented).toBe(true); // nor does the library's own form open
    expect(await alert()).toBe('Old microscope takes no bookings after Jun 30, 2026: it is no longer offered then.');
    expect(screen.queryByRole('dialog')).toBeNull();
    draw('r-laptop', '2027-03-22T09:00:00Z', '2027-03-22T10:00:00Z');
    await screen.findByRole('dialog', { name: 'Book Laptop' });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('is booked until the end of its last day, and not past it', async () => {
    const until = ADMIN_RESOURCES.map((item) =>
      item.id === 'r-laptop' ? { ...item, active_until: '2027-03-22' } : item,
    );
    renderApp(PAGE, world({ language: 'de', more: { 'GET /api/v1/resources': resourcesAnswer(until) } }));
    await timeline();
    draw('r-laptop', '2027-03-22T21:00:00Z', '2027-03-22T23:30:00Z'); // half an hour into the 23rd, in Berlin
    expect(await alert()).toBe(
      'Laptop nimmt nach dem 22.03.2027 keine Buchungen mehr an und wird dann nicht mehr angeboten.',
    );
    draw('r-laptop', '2027-03-22T21:00:00Z', '2027-03-22T23:00:00Z');
    expect(await screen.findByRole('dialog')).toBeTruthy();
  });

  it('is refused where its category is archived', async () => {
    renderApp(PAGE, world({ more: LOANS_ARCHIVED }));
    await timeline();
    draw('r-laptop', '2027-03-22T09:00:00Z', '2027-03-22T10:00:00Z');
    expect(await alert()).toBe('Laptop takes no new bookings: its category “Loan items” is archived.');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('a booking dropped on the row of an item that takes no new bookings', () => {
  const MONDAY = ['2027-03-22T09:00:00Z', '2027-03-22T10:00:00Z'] as const;
  const alert = async () => (await screen.findByRole('alert')).textContent;
  const moves = (...given: [readonly [string, string], (readonly [string, string])?]) => letsMove(seen.props, ...given);

  it('goes back with the sentence that drawing there gives: a retired item, one of an archived category', async () => {
    renderApp(PAGE, world({ more: LOANS_ARCHIVED }));
    await timeline();
    expect(moves(MONDAY, ['r-microscope', 'r-old'])).toBe(false);
    expect(await alert()).toBe('Old microscope takes no bookings after Jun 30, 2026: it is no longer offered then.');
    expect(moves(MONDAY, ['r-microscope', 'r-laptop'])).toBe(false);
    expect(await alert()).toBe('Laptop takes no new bookings: its category “Loan items” is archived.');
    // One the page lets pass is asked about, and saved or not: what was said of the last one goes.
    expect(moves(MONDAY, ['r-microscope', 'r-ada'])).toBe(true);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('is let pass where the item is still offered at the new time, its last day included', async () => {
    renderApp(PAGE, world());
    await timeline();
    expect(moves(['2026-06-30T20:00:00Z', '2026-06-30T22:00:00Z'], ['r-ada', 'r-old'])).toBe(true);
    expect(moves(['2026-06-30T20:00:00Z', '2026-06-30T22:15:00Z'], ['r-ada', 'r-old'])).toBe(false);
  });

  it('moves within its own row as before: what was booked there can still be sorted out', async () => {
    renderApp(PAGE, world({ more: LOANS_ARCHIVED }));
    await timeline();
    // The timeline names no rows then, whichever row it is.
    expect(moves(MONDAY)).toBe(true);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('is kept in its own row from ending later than it did, past a retired item’s last day', async () => {
    renderApp(PAGE, world());
    await timeline();
    const old = { resources: [{ resource_id: 'r-old', amount: 1 }] }; // on Monday, for an hour
    expect(letsMove(seen.props, ['2027-03-22T09:00:00Z', '2027-03-22T11:00:00Z'], null, old)).toBe(false);
    expect(await alert()).toBe('Old microscope takes no bookings after Jun 30, 2026: it is no longer offered then.');
    expect(letsMove(seen.props, ['2027-03-22T09:00:00Z', '2027-03-22T09:30:00Z'], null, old)).toBe(true);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('a booking', () => {
  it('never moves without a question first, and its menu has no “Delete”: the details cancel it', async () => {
    renderApp(PAGE, world());
    await timeline();
    expect(seen.props).toMatchObject({ confirmMoves: true, deletable: false });
  });

  it.each(['onBookingClick', 'onOpenBooking'] as const)('opens its details over the page (%s)', async (what) => {
    const view = renderApp(`${PAGE}?category=rt-loan`, world());
    await timeline();
    const event = press(what, equipmentBooking({ id: 'b-loan' }));
    expect(event.defaultPrevented).toBe(what === 'onOpenBooking'); // else the library's own form would open too
    await waitFor(() => expect(view.location()).toBe(`${PAGE}?category=rt-loan&booking=b-loan`));
    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(seen.props.resources).toEqual(['r-laptop']); // the page stays under it
  });

  it('is read again once it was changed in its details', async () => {
    renderApp(PAGE, world());
    await timeline();
    expect(seen.reloads).toBe(0);
    act(() => bookingChanged(equipmentBooking({ id: 'b-loan' })));
    expect(seen.reloads).toBe(1);
  });

  it('opens them once for a double click, whose second click presses nothing in them', async () => {
    const view = renderApp(PAGE, world());
    await timeline();
    const booking = equipmentBooking({ id: 'b-loan' });
    const bar = document.body.appendChild(document.createElement('i'));
    bar.addEventListener('dblclick', () => press('onOpenBooking', booking)); // as the timeline does
    press('onBookingClick', booking);
    fireEvent.dblClick(bar, { detail: 2 }); // before anything is drawn
    bar.remove();
    await screen.findByRole('dialog');
    expect(view.visited()).toEqual([PAGE, `${PAGE}?booking=b-loan`]);
    const close = screen.getByRole('button', { name: 'Close' });
    fireEvent.mouseDown(close, { detail: 2 });
    fireEvent.click(close, { detail: 2 });
    fireEvent.dblClick(close, { detail: 2 });
    expect(view.location()).toBe(`${PAGE}?booking=b-loan`);
    fireEvent.click(close, { detail: 1 });
    await waitFor(() => expect(view.location()).toBe(PAGE));
  });

  it('gives the focus back to its bar when the details close', async () => {
    renderApp(PAGE, world());
    await timeline();
    const element = document.body.appendChild(document.createElement('div'));
    const bar = document.createElement('button');
    element.attachShadow({ mode: 'open' }).append(bar);
    bar.focus();
    press('onOpenBooking', equipmentBooking({ id: 'b-loan' }), element);
    await screen.findByRole('dialog');
    expect(element.shadowRoot?.activeElement).toBeNull();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(element.shadowRoot?.activeElement).toBe(bar);
    element.remove();
  });

  /** What a bar says, and its tooltip beside what every tooltip has; there are five laptops and one microscope. */
  async function said(overrides: Partial<Schemas['BookingOut']>, names: Record<string, string> = {}, language?: 'de') {
    const view = renderApp(PAGE, world(language ? { language } : {}));
    await timeline();
    const active = new Set(['csv', 'ics', 'open-scheduler-products']);
    const context = {
      booking: equipmentBooking({ booking_type_id: LOANS.id, description: null, ...overrides }),
      personName: (id: string | null) => (id === null ? '' : (names[id] ?? '')),
    } as unknown as BookingContext;
    const [bar] = registryShown().list('barName', active);
    const tooltip = registryShown()
      .list('tooltipLines', active)
      .filter(({ id }) => id.startsWith('app.equipment.'));
    const texts = [bar?.render(context), tooltip.flatMap((lines) => lines.render(context) ?? [])];
    view.unmount();
    return texts;
  }
  const of = (resource: string, amount: number | null) => ({ resources: [{ resource_id: resource, amount }] });
  const ada = { booked_for: 'u-ada' };
  const NAMES = { 'u-ada': 'Ada' };

  it('says whom it is for, then what for; without either its category names it', async () => {
    expect(await said({ ...of('r-microscope', 1), ...ada, description: ' Field course ' }, NAMES)).toEqual([
      'Ada · Field course',
      [['', 'Ada']],
    ]);
    expect(await said({ ...of('r-microscope', 1), booked_for: null, created_by: 'u-ada' }, NAMES)).toEqual([
      'Ada',
      [['', 'Ada']],
    ]);
    expect(await said({ ...of('r-microscope', 1), ...ada })).toEqual([null, []]);
  });

  it('says how many of an item with several pieces it takes, all of them where it names no number', async () => {
    expect(await said({ ...of('r-laptop', 2), ...ada }, NAMES)).toEqual([
      '2 of 5 · Ada',
      [
        ['', 'Ada'],
        ['', '2 of 5'],
      ],
    ]);
    expect((await said({ ...of('r-laptop', null) }))[0]).toBe('5 of 5');
    expect((await said({ ...of('r-laptop', 2), ...ada }, NAMES, 'de'))[0]).toBe('2 von 5 · Ada');
  });

  it('says that a loan is out, in the tooltip, and first of all when it is overdue', async () => {
    const out = { ...of('r-laptop', 2), ...ada, checked_out_at: '2027-03-14T08:00:00Z' };
    const [later, over] = [{ end: '2027-03-15T10:00:00Z' }, { end: '2027-03-15T09:00:00Z' }]; // it is 09:07
    const facts = [
      ['', 'Ada'],
      ['', '2 of 5'],
    ];
    expect(await said({ ...out, ...later }, NAMES)).toEqual(['2 of 5 · Ada', [['', 'On loan'], ...facts]]);
    expect(await said({ ...out, ...over }, NAMES)).toEqual(['Overdue · 2 of 5 · Ada', [['', 'Overdue'], ...facts]]);
    const back = { ...out, ...over, returned_at: '2027-03-15T09:05:00Z' };
    expect(await said(back, NAMES)).toEqual(['2 of 5 · Ada', facts]);
    expect((await said({ ...out, ...over }, NAMES, 'de'))[0]).toBe('Überfällig · 2 von 5 · Ada');
  });

  it('says that the item is out of service, and why, not who said so', async () => {
    const outage = { booking_type_id: MAINTENANCE.id, booked_for: null, created_by: 'u-ada' };
    expect(await said({ ...of('r-microscope', 1), ...outage, description: 'Lens broken' }, NAMES)).toEqual([
      'Out of service · Lens broken',
      [],
    ]);
    expect((await said({ ...of('r-laptop', 1), ...outage }, NAMES))[0]).toBe('1 of 5 · Out of service');
    expect((await said({ ...of('r-microscope', 1), ...outage }, NAMES, 'de'))[0]).toBe('Außer Betrieb');
  });
});

describe('the file and the feed', () => {
  it('stand beside the title once the timeline can run them', async () => {
    renderApp(PAGE, world());
    await timeline();
    expect(besideTitle()).toEqual([]);
    expect(toolbarOf(registryShown(), viewContext())).toEqual([]); // no toolbar of the timeline's own
    expect(besideTitle()).toEqual(['Export CSV', 'Subscribe']);
  });

  it.each([
    [390, true],
    [1024, false], // where they have a line with the title alone
    [1280, true],
    [1440, false],
  ])('are, in a window %i px wide, in one menu: %s', async (width, menu) => {
    vi.spyOn(window, 'matchMedia').mockImplementation(mediaOf(windowOf(width)));
    renderApp(PAGE, world());
    await timeline();
    toolbarOf(registryShown(), viewContext());
    expect(screen.queryByRole('button', { name: 'Export or subscribe' }) !== null).toBe(menu);
    expect(screen.queryByRole('button', { name: 'Export CSV' }) === null).toBe(menu);
  });

  it('are in that menu beside the title too, and what one opens has the focus', async () => {
    vi.spyOn(window, 'matchMedia').mockImplementation(mediaOf(windowOf(390)));
    renderApp(PAGE, world());
    await timeline();
    let focused: Element | null = null;
    const dialog = vi.fn(async () => {
      focused = document.activeElement;
      return null;
    });
    toolbarOf(registryShown(), viewContext({ dialog }));
    const button = screen.getByRole('button', { name: 'Export or subscribe' });
    expect(button.closest('[data-page-actions]')?.querySelectorAll('button')).toHaveLength(1);
    fireEvent.click(button);
    const entries = screen.getAllByRole('menuitem');
    expect(entries.map((entry) => entry.textContent)).toEqual(['Export CSV', 'Subscribe']);
    fireEvent.click(entries[1] as HTMLElement);
    await waitFor(() => expect(dialog).toHaveBeenCalledOnce());
    expect(focused).toBe(button); // which gets it back from the dialog
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  });

  it('exports the bookings of the items and the month shown', async () => {
    renderApp(`${PAGE}?view=month&date=2027-03-17`, world());
    await timeline();
    const month = { from: '2027-02-28T23:00:00.000Z', to: '2027-03-31T22:00:00.000Z' };
    expect(await exportedIn(registryShown())).toMatchObject({ ...month, resource_ids: EVERYTHING });
    fireEvent.change(category(), { target: { value: 'rt-loan' } });
    await waitFor(() => expect(seen.props.resources).toEqual(['r-laptop']));
    expect(await exportedIn(registryShown())).toMatchObject({ ...month, resource_ids: ['r-laptop'] });
  });

  it('makes a feed of all of Equipment, of items added later too, unless the page is narrowed', async () => {
    renderApp(PAGE, world());
    await timeline();
    const all = await subscribedIn(registryShown());
    expect(all.said).toBe(
      'Calendar apps can show the bookings of every item through a private address, those of items added later too. ' +
        'Without details, each booking shows as “Busy”.',
    );
    expect(all.sent).toMatchObject({ name: 'All bookings', workspace_ids: [EQUIPMENT_WORKSPACE] });
    expect(all.sent).not.toHaveProperty('resource_ids');
    expect([all.onlyMine, all.sent]).toMatchObject([false, { mine: false }]); // the desk's page is of everyone's
    fireEvent.change(category(), { target: { value: 'rt-instrument' } });
    await waitFor(() => expect(seen.props.resources).toEqual(['r-microscope', 'r-old']));
    const some = await subscribedIn(registryShown());
    expect(some.said).toMatch(
      /^Calendar apps can show the bookings of the items shown now through a private address\./,
    );
    expect(some.sent).toMatchObject({ name: 'Instruments', resource_ids: ['r-microscope', 'r-old'], mine: false });
  });

  it('says that a feed of more than 1,000 items can’t be: narrow further, or none of it', async () => {
    const many = (count: number) => {
      const items = Array.from({ length: count }, (_, index) =>
        resourceOut({ id: `r-${index}`, name: `Tripod ${index}`, resource_type_id: 'rt-loan' }),
      );
      const place = { workspace_id: EQUIPMENT_WORKSPACE, parent_id: null, label: null };
      const nodes = items.map(({ id }, position) => ({ id: `n-${id}`, ...place, resource_id: id, position }));
      return {
        'GET /api/v1/resources': resourcesAnswer(items),
        'GET /api/v1/workspaces/{workspace_id}/nodes': () => json(nodes),
      };
    };
    /** What the page's "Subscribe" opens, by its title, text and buttons. */
    const opens = async (address: string, count: number) => {
      const view = renderApp(`${PAGE}${address}`, world({ more: many(count) }));
      await timeline();
      const dialogs: DialogOptions[] = [];
      const dialog = async (options: DialogOptions) => {
        dialogs.push(options);
        return null;
      };
      toolbarOf(registryShown(), viewContext({ dialog }));
      fireEvent.click(screen.getByRole('button', { name: 'Subscribe' }));
      await waitFor(() => expect(dialogs).toHaveLength(1));
      view.unmount();
      const [shown] = dialogs;
      return [shown?.title, [shown?.body].flat()[0], shown?.actions.map(({ text }) => text).join(', ')];
    };
    expect(await opens('?q=tripod', 1001)).toEqual([
      'Subscribe in a calendar app',
      'A feed can have at most 1,000 items, and 1,001 are shown. Narrow them further, or clear the filters for a feed ' +
        'of every item.',
      'Close',
    ]);
    expect((await opens('?q=tripod', 1000))[2]).toBe('Cancel, Create');
    expect((await opens('', 1001))[2]).toBe('Cancel, Create'); // of every item: it names none
  });

  it('calls the feed by what the page is narrowed to', async () => {
    renderApp(`${PAGE}?q=micro&category=rt-instrument`, world());
    await timeline();
    expect((await subscribedIn(registryShown())).sent).toMatchObject({ name: 'Instruments · micro' });
  });
});

describe('the words', () => {
  it.each(['en', 'de'] as const)('never says the engine’s words (%s)', async (language) => {
    renderApp(PAGE, world({ language }));
    await timeline();
    expect(forbiddenIn(pageText(document.body), language)).toEqual([]);
  });

  it('says each refusal anew, and a failed read until the next that works', async () => {
    renderApp(PAGE, world());
    await timeline();
    await expectSaysRefusals(() => seen.props);
  });

  it.each(['onBookingRejected', 'onError'] as const)('says a refusal once, as a sentence (%s)', async (what) => {
    renderApp(PAGE, world());
    await timeline();
    const event = new CustomEvent('refused', {
      cancelable: true,
      detail: { problem: { status: 409, code: 'booking.conflict' }, message: 'Laptop is already booked.' },
    });
    await act(async () => {
      const said = (seen.props[what] as (event: Event) => Promise<void>)(event);
      expect(event.defaultPrevented).toBe(true); // at once: the timeline says nothing of its own then
      await said;
    });
    expect((await screen.findByRole('alert')).textContent).toBe('Laptop is already booked.');
  });
});
