/**
 * Find & book (M10 spec §6.3): a time in Equipment's zone, by category, site and how many; the list with what is free
 * then, or why not, in the words a refused booking has; and booking from it.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bookingChanged } from '../src/reads/booking-changed';
import { page as onePage } from './admin';
import { choose, dayOf, mouse } from './controls';
import {
  ADMIN,
  BORROWER,
  DESK,
  ENGINE_WORDS,
  type EquipmentWorld,
  equipmentBooking,
  equipmentWorld,
  foundItem,
  foundPage,
  HANDS_OVER,
  isDryRun,
  NODES,
  RESOURCE_TYPES,
  weekdays,
} from './equipment';
import { type FakeRequest, type Handler, json, refused } from './fake-api';
import { mediaOf } from './pointer';
import { renderApp } from './render';

vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => () => <div data-testid={name} />;
  return { Timeline: view('timeline'), BookingList: view('list'), BookingForm: view('form'), Balances: view('b') };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div data-testid="calendar" /> }));

const ZONE = process.env.TZ;
/** A Monday, 10:07 in Berlin. */
const NOW = new Date('2027-03-15T09:07:00Z');
const NEXT_WEEK = '?date=2027-03-22&from=10:00&until=2027-03-22&to=11:00';
const START = '2027-03-22T09:00:00Z';
const END = '2027-03-22T10:00:00Z';

const MICROSCOPE = foundItem({ resource_id: 'r-microscope', path: ['Main', 'Lab'] });
const LAPTOP = foundItem({ resource_id: 'r-laptop', left: 2, capacity: 5, path: ['Main'] });
const ADA = foundItem({
  resource_id: 'r-ada',
  left: 0,
  issues: [
    { code: 'booking.too_soon', params: { min: 'P1D' } },
    { code: 'products.not_back_yet', params: { resource_name: 'Room Ada' } },
  ],
});

type Finder = (request: FakeRequest) => Response | Promise<Response>;

function world(find: Finder = () => foundPage([MICROSCOPE, LAPTOP]), options: EquipmentWorld = {}) {
  return equipmentWorld({
    ...options,
    more: {
      'GET /api/v1/plugins/products/equipment/find': find,
      'POST /api/v1/bookings': () => json(equipmentBooking(), 201),
      'GET /api/app/v1/organization/people': () => json({ items: [], next_cursor: null }),
      ...options.more,
    },
  });
}

async function open(search = NEXT_WEEK, api = world()) {
  const view = renderApp(`/o/a/equipment${search}`, api);
  await screen.findByRole('switch');
  const finds = () => api.requests.filter((request) => request.path === '/api/v1/plugins/products/equipment/find');
  return { ...view, api, finds };
}

const items = async (name = 'Items') => within(await screen.findByRole('region', { name })).getAllByRole('listitem');
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
/** A category's button, or "All categories". */
const category = (name: string) =>
  within(screen.getByRole('group', { name: 'Category' })).getByRole('button', { name });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  window.localStorage.clear();
});
afterEach(() => {
  process.env.TZ = ZONE;
  vi.useRealTimers();
});

describe('the time', () => {
  it('starts at the next full step in Equipment’s zone, for an hour, asking only for what is free', async () => {
    process.env.TZ = 'America/Los_Angeles';
    const { finds } = await open('');
    await waitFor(() => expect(finds()).toHaveLength(1));
    expect([field('Start day').value, field('Start time').value]).toEqual(['2027-03-15', '10:30']);
    expect([field('End day').value, field('End time').value]).toEqual(['2027-03-15', '11:30']);
    const query = finds()[0]?.query;
    expect(query?.get('start')).toBe('2027-03-15T09:30:00.000Z');
    expect(query?.get('end')).toBe('2027-03-15T10:30:00.000Z');
    expect(query?.get('free')).toBe('true');
    expect(query?.has('category')).toBe(false);
    expect(query?.has('amount')).toBe(false);
  });

  it('steps by the category’s minutes, without one by the coarsest, and keeps the choice in the address', async () => {
    const view = await open('');
    expect(field('Start time').step).toBe('1800');
    fireEvent.click(category('Meeting rooms'));
    expect(field('Start time').step).toBe('900');
    expect(field('End time').step).toBe('900');
    await waitFor(() => expect(view.finds().at(-1)?.query.get('category')).toBe('rt-room'));
    expect(view.location()).toContain('category=rt-room');
    expect(view.location()).toContain('date=2027-03-15');
    expect(view.location()).toContain('from=10%3A30');
    expect(category('Meeting rooms').getAttribute('aria-pressed')).toBe('true');
    expect(category('All categories').getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(category('All categories'));
    await waitFor(() => expect(view.finds().at(-1)?.query.has('category')).toBe(false));
  });

  it('moves the end along with the start', async () => {
    await open();
    change('Start time', '14:00');
    expect([field('End day').value, field('End time').value]).toEqual(['2027-03-22', '15:00']);
  });

  it('keeps the end’s time by the clock where the clocks change in between', async () => {
    const { finds } = await open('?date=2027-03-22&from=10:00&until=2027-03-23&to=11:00');
    // Berlin goes forward on March 28 and back on October 31.
    for (const [day, until] of [
      ['2027-03-27', '2027-03-28'],
      ['2027-10-30', '2027-10-31'],
      ['2027-11-02', '2027-11-03'],
    ] as const) {
      change('Start day', day);
      expect([field('End day').value, field('End time').value]).toEqual([until, '11:00']);
    }
    await waitFor(() => expect(finds().at(-1)?.query.get('end')).toBe('2027-11-03T10:00:00.000Z'));
  });

  it('stays while another day is typed, key by key, and keeps the length', async () => {
    mouse();
    const { finds } = await open('?date=2027-03-22&from=10:00&until=2027-03-23&to=11:00');
    const start = screen.getByLabelText('Start day', { selector: '[role="group"]' });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    // Month, day, year; the page drawn after each key, as a person types.
    await user.click(within(start).getAllByRole('spinbutton')[0] as HTMLElement);
    for (const key of '03252028') {
      await user.keyboard(key);
      await act(async () => undefined);
    }
    expect(dayOf(start)).toBe('2028-03-25');
    expect(dayOf(screen.getByLabelText('End day', { selector: '[role="group"]' }))).toBe('2028-03-26');
    await waitFor(() => expect(finds().at(-1)?.query.get('start')).toBe('2028-03-25T09:00:00.000Z'));
  });

  it('reads the choice from the address', async () => {
    const { finds } = await open(`${NEXT_WEEK}&category=rt-loan&site=n-main&amount=2&all=1`);
    await waitFor(() => expect(finds()).toHaveLength(1));
    const query = finds()[0]?.query;
    expect(query?.get('start')).toBe('2027-03-22T09:00:00.000Z');
    expect(query?.get('end')).toBe('2027-03-22T10:00:00.000Z');
    expect([query?.get('category'), query?.get('site'), query?.get('amount')]).toEqual(['rt-loan', 'n-main', '2']);
    expect(query?.get('free')).toBe('false');
    expect((screen.getByRole('switch', { name: 'Only what is free' }) as HTMLInputElement).checked).toBe(false);
    expect((screen.getByLabelText('Site') as HTMLSelectElement).value).toBe('n-main');
  });

  it('opens on the day a link names', async () => {
    const { finds } = await open('?date=2027-03-22');
    await waitFor(() => expect(finds()).toHaveLength(1));
    expect(finds()[0]?.query.get('start')).toBe('2027-03-22T08:00:00.000Z');
  });

  it('says a time that is over, or an end before the start, beside the field, and asks nothing', async () => {
    const { finds } = await open();
    await waitFor(() => expect(finds()).toHaveLength(1));
    change('Start day', '2027-03-15');
    change('Start time', '09:00');
    expect(await screen.findByText('This time is over. Pick a later one.')).toBeTruthy();
    expect(field('Start time').getAttribute('aria-invalid')).toBe('true');
    expect(screen.queryByRole('region', { name: 'Items' })).toBeNull();
    expect(finds()).toHaveLength(1);
    change('Start day', '2027-03-22');
    await waitFor(() => expect(finds()).toHaveLength(2));
    change('End time', '08:30');
    expect(await screen.findByText('The end must be after the start.')).toBeTruthy();
    expect(field('End time').getAttribute('aria-invalid')).toBe('true');
    expect(screen.queryByRole('region', { name: 'Items' })).toBeNull();
    expect(finds()).toHaveLength(2);
  });
});

describe('the search by name', () => {
  it('asks the server once typing stops, and keeps what was typed in the address', async () => {
    const view = await open();
    await waitFor(() => expect(view.finds()).toHaveLength(1));
    expect(view.finds()[0]?.query.has('q')).toBe(false);
    change('Search', 'mic');
    change('Search', 'micro ');
    await waitFor(() => expect(view.finds().at(-1)?.query.get('q')).toBe('micro'));
    expect(view.finds()).toHaveLength(2);
    expect(view.location()).toContain('q=micro');
    expect(field('Search').value).toBe('micro '); // what is being typed stays as it is
    change('Search', '');
    await waitFor(() => expect(view.finds().at(-1)?.query.has('q')).toBe(false));
    expect(view.location()).not.toContain('q=');
  });

  it('keeps a letter typed after a pause, before the address has followed', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: NOW, shouldAdvanceTime: true });
    const view = await open();
    await waitFor(() => expect(view.finds()).toHaveLength(1));
    change('Search', 'mic');
    // The pause ends, and the next letter comes before the page is drawn with the new address.
    await act(async () => {
      vi.advanceTimersByTime(300);
      change('Search', 'micr');
    });
    expect(field('Search').value).toBe('micr');
    await waitFor(() => expect(view.finds().at(-1)?.query.get('q')).toBe('micr'));
    expect(field('Search').value).toBe('micr');
    expect(view.location()).toContain('q=micr');
  });

  it('reads the name from the address, and asks for it beside the other choices', async () => {
    const { finds } = await open(`${NEXT_WEEK}&q=tripod&category=rt-loan`);
    await waitFor(() => expect(finds()).toHaveLength(1));
    expect(field('Search').value).toBe('tripod');
    expect([finds()[0]?.query.get('q'), finds()[0]?.query.get('category')]).toEqual(['tripod', 'rt-loan']);
    fireEvent.click(category('Meeting rooms'));
    await waitFor(() => expect(finds().at(-1)?.query.get('category')).toBe('rt-room'));
    expect(finds().at(-1)?.query.get('q')).toBe('tripod');
  });

  it('takes the filters back where nothing matches, and leaves the time', async () => {
    const view = await open(
      `${NEXT_WEEK}&q=zzz&category=rt-loan&site=n-main&amount=3`,
      world((request) => foundPage(request.query.has('q') ? [] : [MICROSCOPE])),
    );
    expect(await screen.findByText('No item matches.')).toBeTruthy();
    // Nothing at all: no word of what is free then.
    expect(screen.queryByText(/Nothing is free then/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(await items()).toHaveLength(1);
    expect(field('Search').value).toBe('');
    expect(field('How many').value).toBe('');
    const query = view.finds().at(-1)?.query;
    expect(['q', 'category', 'site', 'amount'].filter((name) => query?.has(name))).toEqual([]);
    expect(query?.get('start')).toBe('2027-03-22T09:00:00.000Z');
    expect(view.location()).toContain('date=2027-03-22');
  });
});

describe('with a mouse', () => {
  it('takes a site from its list, how many, and a time typed key by key, and asks for that', async () => {
    mouse();
    const { finds } = await open();
    await waitFor(() => expect(finds()).toHaveLength(1));
    const main = NODES.find((node) => node.id === 'n-main')?.label ?? '';
    await choose(screen.getByLabelText('Site'), main);
    fireEvent.change(screen.getByLabelText('How many'), { target: { value: '3' } });
    // An hour, minutes and AM or PM, in the field's own order.
    const start = screen.getByLabelText('Start time', { selector: '[role="group"]' });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(within(start).getAllByRole('spinbutton')[0] as HTMLElement);
    for (const key of '0230p') {
      await user.keyboard(key);
      await act(async () => undefined);
    }
    await waitFor(() => expect(finds().at(-1)?.query.get('start')).toBe('2027-03-22T13:30:00.000Z'));
    const query = finds().at(-1)?.query;
    expect(query?.get('end')).toBe('2027-03-22T14:30:00.000Z');
    expect([query?.get('site'), query?.get('amount')]).toEqual(['n-main', '3']);
  });
});

describe('on a phone', () => {
  const OVER = 'This time is over. Pick a later one.';
  let restore: () => void = () => undefined;
  beforeEach(() => {
    const media = vi.spyOn(window, 'matchMedia');
    media.mockImplementation(mediaOf((query) => query.includes('max-width')));
    restore = () => media.mockRestore();
  });
  afterEach(() => restore());

  const openSheet = async (button: string | RegExp) => {
    fireEvent.click(await screen.findByRole('button', { name: button }));
    return within(await screen.findByRole('dialog', { name: 'What and when' }));
  };

  it('has the time in short words, and the days, site and amount in a sheet', async () => {
    const api = world();
    renderApp(`/o/a/equipment${NEXT_WEEK}`, api);
    const finds = () => api.requests.filter((request) => request.path === '/api/v1/plugins/products/equipment/find');
    expect(await items()).toHaveLength(2);
    expect(screen.queryByLabelText('Start day')).toBeNull();
    const sheet = await openSheet(/Mar 22, 10:00.*11:00/);
    fireEvent.change(sheet.getByLabelText('Start time'), { target: { value: '14:00' } });
    fireEvent.change(sheet.getByLabelText('Site'), { target: { value: 'n-main' } });
    fireEvent.change(sheet.getByLabelText('How many'), { target: { value: '2' } });
    fireEvent.click(sheet.getByRole('switch', { name: 'Only what is free' }));
    await waitFor(() => expect(finds().at(-1)?.query.get('free')).toBe('false'));
    const query = finds().at(-1)?.query;
    expect([query?.get('start'), query?.get('end')]).toEqual(['2027-03-22T13:00:00.000Z', '2027-03-22T14:00:00.000Z']);
    expect([query?.get('site'), query?.get('amount')]).toEqual(['n-main', '2']);
    fireEvent.click(sheet.getByRole('button', { name: 'Show items' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('button', { name: /2:00/ })).toBeTruthy();
    // How many of the sheet's filters are on.
    expect(screen.getByRole('button', { name: 'Filters' }).parentElement?.textContent).toContain('2');
  });

  it('says a time that is over on its button', async () => {
    renderApp('/o/a/equipment?date=2027-03-15&from=09:00&until=2027-03-15&to=10:00', world());
    expect(await screen.findByRole('button', { name: OVER })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Items' })).toBeNull();
  });
});

describe('the time while the page stays open', () => {
  const MINUTE = 60_000;
  const later = (minutes: number) => act(() => vi.advanceTimersByTimeAsync(minutes * MINUTE));
  const OVER = 'This time is over. Pick a later one.';
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
      now: NOW,
      shouldAdvanceTime: true,
    });
  });

  it('moves a time still the default to the next step once it passes, and books it then', async () => {
    const { api, finds } = await open('');
    await waitFor(() => expect(finds()).toHaveLength(1));
    await later(24); // 10:31 in Berlin: 10:30 has passed
    await waitFor(() => expect(field('Start time').value).toBe('11:00'));
    expect([field('Start day').value, field('End day').value, field('End time').value]).toEqual([
      '2027-03-15',
      '2027-03-15',
      '12:00',
    ]);
    expect(screen.queryByText(OVER)).toBeNull();
    await waitFor(() => expect(finds().at(-1)?.query.get('start')).toBe('2027-03-15T10:00:00.000Z'));
    // A category chosen keeps the time the default, which moves on again.
    fireEvent.click(category('Loan items'));
    await waitFor(() => expect(finds().at(-1)?.query.get('category')).toBe('rt-loan'));
    expect(screen.queryByText(OVER)).toBeNull();
    await later(30); // 11:01
    await waitFor(() => expect(field('Start time').value).toBe('11:30'));
    expect(screen.queryByText(OVER)).toBeNull();
    await waitFor(() => expect(finds().at(-1)?.query.get('start')).toBe('2027-03-15T10:30:00.000Z'));
    expect(finds().at(-1)?.query.get('category')).toBe('rt-loan');
    const [microscope] = await items();
    fireEvent.click(within(microscope as HTMLElement).getByRole('button', { name: 'Book' }));
    const dialog = within(await screen.findByRole('dialog'));
    fireEvent.click(dialog.getByRole('button', { name: 'Book' }));
    await screen.findByText(/Booked: Microscope/);
    const sent = api.requests.filter((request) => request.method === 'POST' && !isDryRun(request)).at(-1);
    expect(sent?.body).toMatchObject({ start: '2027-03-15T10:30:00.000Z', end: '2027-03-15T11:30:00.000Z' });
  });

  it('keeps a time that was chosen, and says when it is over', async () => {
    const { finds } = await open('?date=2027-03-15&from=11:00&until=2027-03-15&to=12:00');
    await waitFor(() => expect(finds()).toHaveLength(1));
    await later(60); // 11:07
    expect(await screen.findByText(OVER)).toBeTruthy();
    expect(field('Start time').value).toBe('11:00');
  });

  it('says that the time is over beside the field when the server says so, not as a problem', async () => {
    await open(
      NEXT_WEEK,
      world(() =>
        refused(422, 'validation_failed', {
          errors: [{ code: 'value.invalid', path: ['start'], params: { reason: 'past' } }],
        }),
      ),
    );
    expect(await screen.findByText(OVER)).toBeTruthy();
    expect(field('Start time').getAttribute('aria-invalid')).toBe('true');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Items' })).toBeNull();
  });
});

describe('the time within the opening hours', () => {
  const HOURS = '/api/v1/calendars/{calendar_id}/working-time';

  /** Equipment whose categories follow `calendars` (by category), each open as `hours` says (by calendar). */
  const withHours = (calendars: Record<string, string | null>, hours: Record<string, Handler>) =>
    world(undefined, {
      more: {
        'GET /api/v1/resource-types': () =>
          onePage(RESOURCE_TYPES.map((type) => ({ ...type, calendar_id: calendars[type.id] ?? null }))),
        [`GET ${HOURS}`]: (request) =>
          (hours[request.params.calendar_id ?? ''] ?? (() => refused(404, 'not_found')))(request),
      },
    });
  const OFFICE = { 'rt-instrument': 'c-office', 'rt-loan': 'c-office', 'rt-room': 'c-office' };
  const hoursRead = (api: { requests: FakeRequest[] }) =>
    api.requests
      .filter((request) => request.path.endsWith('/working-time'))
      .map((request) => request.params.calendar_id);

  it.each([
    ['17:30 on Monday, after closing', '2027-03-15T16:30:00Z', '2027-03-16', '2027-03-16T07:00:00.000Z'],
    ['16:20, whose next hour runs past closing', '2027-03-15T15:20:00Z', '2027-03-16', '2027-03-16T07:00:00.000Z'],
    ['6 in the morning, before opening', '2027-03-16T05:00:00Z', '2027-03-16', '2027-03-16T07:00:00.000Z'],
    ['Friday evening', '2027-03-19T17:00:00Z', '2027-03-22', '2027-03-22T07:00:00.000Z'],
  ])('starts at the next opening, for an hour, at %s', async (_, now, day, start) => {
    vi.setSystemTime(new Date(now));
    const api = withHours(OFFICE, { 'c-office': weekdays('08:00', '17:00') });
    const { finds } = await open('', api);
    await waitFor(() => expect(finds()).toHaveLength(1));
    expect([field('Start day').value, field('Start time').value]).toEqual([day, '08:00']);
    expect([field('End day').value, field('End time').value]).toEqual([day, '09:00']);
    expect(finds()[0]?.query.get('start')).toBe(start);
    expect(hoursRead(api)).toEqual(['c-office']); // one calendar, read once for the three categories
  });

  it('starts at the next full step while open, as without opening hours', async () => {
    const { finds } = await open('', withHours(OFFICE, { 'c-office': weekdays('08:00', '17:00') }));
    await waitFor(() => expect(finds()).toHaveLength(1));
    expect([field('Start time').value, field('End time').value]).toEqual(['10:30', '11:30']);
  });

  it('moves a time still the default, once it passes, to the next step whose hour is open', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: NOW, shouldAdvanceTime: true });
    const later = (minutes: number) => act(() => vi.advanceTimersByTimeAsync(minutes * 60_000));
    const { finds } = await open('', withHours(OFFICE, { 'c-office': weekdays('08:00', '12:00') }));
    await waitFor(() => expect(finds()).toHaveLength(1));
    expect(field('Start time').value).toBe('10:30');
    await later(24); // 10:31: 11:00 to 12:00 is open
    await waitFor(() => expect(field('Start time').value).toBe('11:00'));
    await later(30); // 11:01: 11:30 would run past noon, so the next morning
    await waitFor(() => expect([field('Start day').value, field('Start time').value]).toEqual(['2027-03-16', '08:00']));
    await waitFor(() => expect(finds().at(-1)?.query.get('start')).toBe('2027-03-16T07:00:00.000Z'));
  });

  // The office is open from 08:00 to 17:00, the rooms from 07:00 to 20:00. 20:30 on Monday: both are closed.
  it.each([
    ['the category the address names', '2027-03-15T19:30:00Z', '?category=rt-instrument', '2027-03-16T07:00:00.000Z'],
    [
      'the category the address names, its own',
      '2027-03-15T19:30:00Z',
      '?category=rt-room',
      '2027-03-16T06:00:00.000Z',
    ],
    ['any category without one: the first to open', '2027-03-15T19:30:00Z', '', '2027-03-16T06:00:00.000Z'],
    ['any category at 17:30, on the coarsest step', '2027-03-15T16:30:00Z', '', '2027-03-15T17:00:00.000Z'],
  ])('starts within the opening hours of %s', async (_, now, search, start) => {
    vi.setSystemTime(new Date(now));
    const api = withHours(
      { ...OFFICE, 'rt-room': 'c-rooms' },
      { 'c-office': weekdays('08:00', '17:00'), 'c-rooms': weekdays('07:00', '20:00') },
    );
    const { finds } = await open(search, api);
    await waitFor(() => expect(finds()).toHaveLength(1));
    expect(finds()[0]?.query.get('start')).toBe(start);
  });

  it('opens a day a link names at 09:00 when it is open all day, not at midnight', async () => {
    const { finds } = await open('?date=2027-03-22', withHours(OFFICE, { 'c-office': weekdays('00:00', '23:59') }));
    await waitFor(() => expect(finds()).toHaveLength(1));
    expect(finds()[0]?.query.get('start')).toBe('2027-03-22T08:00:00.000Z');
  });

  it('opens a day a link names at its opening, or at 09:00 when it is closed then', async () => {
    const hours = { 'c-office': weekdays('10:00', '16:00') };
    const view = await open('?date=2027-03-22', withHours(OFFICE, hours));
    await waitFor(() => expect(view.finds()).toHaveLength(1));
    expect(view.finds()[0]?.query.get('start')).toBe('2027-03-22T09:00:00.000Z');
    view.unmount();
    const saturday = await open('?date=2027-03-20', withHours(OFFICE, hours));
    await waitFor(() => expect(saturday.finds()).toHaveLength(1));
    expect(saturday.finds()[0]?.query.get('start')).toBe('2027-03-20T08:00:00.000Z');
  });

  it('keeps the next full step when a category has no opening hours, or they can’t be read', async () => {
    vi.setSystemTime(new Date('2027-03-15T16:30:00Z'));
    const none = await open('', withHours({ ...OFFICE, 'rt-loan': null }, { 'c-office': weekdays('08:00', '17:00') }));
    await waitFor(() => expect(none.finds()).toHaveLength(1));
    expect(none.finds()[0]?.query.get('start')).toBe('2027-03-15T17:00:00.000Z');
    none.unmount();
    const unread = await open('', withHours(OFFICE, {}));
    await waitFor(() => expect(unread.finds()).toHaveLength(1));
    expect(unread.finds()[0]?.query.get('start')).toBe('2027-03-15T17:00:00.000Z');
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('the list', () => {
  it('shows each item by category with its picture, place and what is free, or why not', async () => {
    await open(
      `${NEXT_WEEK}&all=1`,
      world(() => foundPage([MICROSCOPE, LAPTOP, ADA])),
    );
    const [microscope, laptop, ada] = await items();
    expect(microscope?.textContent).toMatch(/Microscope.*Main › Lab.*Free/);
    expect(laptop?.textContent).toMatch(/Laptop.*Main.*2 of 5 free/);
    expect(ada?.textContent).toContain('This booking starts too soon: book at least 1 day ahead.');
    expect(ada?.textContent).toContain("It isn't back yet from an earlier loan.");
    expect(within(microscope as HTMLElement).getByRole('button', { name: 'Book' })).toBeTruthy();
    expect(within(ada as HTMLElement).queryByRole('button', { name: 'Book' })).toBeNull();
    // In a word what the sentences say; an instrument's booking waits for an approval.
    expect(within(ada as HTMLElement).getByText('Taken')).toBeTruthy();
    expect(within(microscope as HTMLElement).getByText('Needs approval')).toBeTruthy();
    expect(within(laptop as HTMLElement).queryByText('Needs approval')).toBeNull();
    expect(
      within(microscope as HTMLElement)
        .getByRole('link', { name: 'Microscope' })
        .getAttribute('href'),
    ).toMatch(/^\/o\/a\/equipment\?.*&resource=r-microscope$/);
    expect(screen.getByRole('heading', { level: 2, name: 'Instruments' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'Meeting rooms' })).toBeTruthy();
    expect(screen.getByRole('main').textContent).not.toMatch(ENGINE_WORDS);
  });

  it('says how to see the rest while only what is free shows, and shows it once switched off', async () => {
    const { finds } = await open();
    await items();
    expect(screen.getByText(/Turn off “Only what is free” to see the rest/)).toBeTruthy();
    fireEvent.click(screen.getByRole('switch', { name: 'Only what is free' }));
    await waitFor(() => expect(finds().at(-1)?.query.get('free')).toBe('false'));
    expect(screen.queryByText(/Turn off “Only what is free”/)).toBeNull();
  });

  it('shows everything with its reasons when nothing is free', async () => {
    const { finds } = await open(
      '',
      world((request) => foundPage(request.query.get('free') === 'true' ? [] : [ADA])),
    );
    const [ada] = await items();
    expect(ada?.textContent).toContain('book at least 1 day ahead');
    expect(screen.getByText('Nothing is free then. Here is everything, with why.')).toBeTruthy();
    expect(finds().map((request) => request.query.get('free'))).toEqual(['true', 'false']);
  });

  it('reads more on “Show more”', async () => {
    const { finds } = await open(
      NEXT_WEEK,
      world((request) => (request.query.get('cursor') === '2' ? foundPage([ADA]) : foundPage([MICROSCOPE], '2'))),
    );
    expect(await items()).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(async () => expect(await items()).toHaveLength(2));
    expect(finds().at(-1)?.query.get('free')).toBe('true');
  });

  it('keeps “Book” for desk staff when only their own missing qualification is in the way', async () => {
    const refusedToMe = foundItem({
      resource_id: 'r-microscope',
      qualification_required: true,
      issues: [{ code: 'booking.refused', params: { resource_name: 'Microscope' } }],
    });
    const app = await open(
      `${NEXT_WEEK}&all=1`,
      world(() => foundPage([refusedToMe]), { held: DESK }),
    );
    const [desk] = await items();
    expect(desk?.textContent).toContain('You aren’t qualified for it yourself: find the person who will use it.');
    expect(within(desk as HTMLElement).getByRole('button', { name: 'Book' })).toBeTruthy();
    app.unmount();
    // A borrower has nobody to book it for, nor has who hands items over without booking for others.
    for (const held of [BORROWER, HANDS_OVER]) {
      const view = await open(
        `${NEXT_WEEK}&all=1`,
        world(() => foundPage([refusedToMe]), { held }),
      );
      const [borrower] = await items();
      expect(within(borrower as HTMLElement).queryByRole('button', { name: 'Book' })).toBeNull();
      expect(within(borrower as HTMLElement).getByText('Qualification needed')).toBeTruthy();
      view.unmount();
    }
  });

  it('asks the server for what is free, where the person books for nobody else', async () => {
    const { finds } = await open(
      NEXT_WEEK,
      world(() => foundPage([ADA]), { held: HANDS_OVER }),
    );
    await waitFor(async () => expect(await items()).toHaveLength(1));
    expect(finds().map((request) => request.query.get('free'))).toEqual(['true']);
  });

  it('says of an item closed then, or booked too soon, that it can’t be booked then, not that it’s taken', async () => {
    const soon = foundItem({
      resource_id: 'r-microscope',
      issues: [{ code: 'booking.too_soon', params: { min: 'P1D' } }],
    });
    await open(
      `${NEXT_WEEK}&all=1`,
      world(() => foundPage([soon])),
    );
    const [microscope] = await items();
    expect(within(microscope as HTMLElement).getByText('Not bookable then')).toBeTruthy();
  });

  it('is empty while the catalogue is, with the way to it for who looks after it', async () => {
    const admin = await open(
      '',
      world(() => foundPage([]), { held: ADMIN }),
    );
    // Nothing was looked for: the words of a search that found nothing would be wrong.
    expect(await screen.findByText('Nothing to book yet')).toBeTruthy();
    expect(screen.queryByText('No item matches.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
    const main = within(screen.getByRole('main'));
    expect(main.getByRole('link', { name: 'Open the catalogue' }).getAttribute('href')).toBe(
      '/o/a/equipment/catalogue',
    );
    admin.unmount();
    await open(
      '',
      world(() => foundPage([])),
    );
    expect(await screen.findByText('Nothing to book yet')).toBeTruthy();
    expect(within(screen.getByRole('main')).queryByRole('link', { name: 'Open the catalogue' })).toBeNull();
  });

  it('shows desk staff what they book for others, with only what is free on, and reads on', async () => {
    const refusedToMe = foundItem({
      resource_id: 'r-microscope',
      qualification_required: true,
      issues: [{ code: 'booking.refused', params: { resource_name: 'Microscope' } }],
    });
    // The server's `free` leaves out what is refused to the caller: desk staff ask for everything and choose.
    const { finds } = await open(
      NEXT_WEEK,
      world(
        (request) => {
          if (request.query.get('free') === 'true') return foundPage([]);
          return request.query.get('cursor') === '2' ? foundPage([LAPTOP]) : foundPage([refusedToMe, ADA], '2');
        },
        { held: DESK },
      ),
    );
    await waitFor(async () => expect(await items()).toHaveLength(2));
    const [microscope, laptop] = await items();
    expect(microscope?.textContent).toContain('Microscope');
    expect(within(microscope as HTMLElement).getByRole('button', { name: 'Book' })).toBeTruthy();
    expect(laptop?.textContent).toMatch(/Laptop.*2 of 5 free/);
    expect(screen.queryByText(/Room Ada/)).toBeNull();
    expect(screen.getByText(/Turn off “Only what is free” to see the rest/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
    expect(finds().map((request) => [request.query.get('free'), request.query.get('cursor')])).toEqual([
      ['false', null],
      ['false', '2'],
    ]);
  });

  it('pages desk staff’s list of what is free: a full page stops, “Show more” reads on from there', async () => {
    const many = Array.from({ length: 20 }, (_, index) =>
      foundItem({ resource_id: `r-room-${String(index).padStart(2, '0')}`, category_id: 'rt-room' }),
    );
    const { finds } = await open(
      NEXT_WEEK,
      world(
        (request) => {
          if (request.query.get('free') === 'true') return foundPage([]);
          return request.query.get('cursor') === '2' ? foundPage([ADA, LAPTOP]) : foundPage([...many, ADA], '2');
        },
        { held: DESK },
      ),
    );
    await waitFor(async () => expect(await items()).toHaveLength(20));
    expect(finds()).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(async () => expect(await items()).toHaveLength(21));
    expect(finds().at(-1)?.query.get('cursor')).toBe('2');
    expect(finds().at(-1)?.query.get('free')).toBe('false');
    expect(screen.queryByText(/Room Ada/)).toBeNull();
  });

  it.each([
    ['what is free after free items', true],
    ['everything after a first page of everything', false],
  ])('asks the next page for %s', async (_, free) => {
    const { finds } = await open(
      NEXT_WEEK,
      world((request) => {
        if (request.query.get('cursor')) return foundPage([LAPTOP]);
        if (request.query.get('free') === 'true') return foundPage(free ? [MICROSCOPE] : [], free ? '2' : null);
        return foundPage([ADA], '2');
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Show more' }));
    expect(await screen.findByText('Laptop')).toBeTruthy();
    expect(finds().at(-1)?.query.get('cursor')).toBe('2');
    expect(finds().at(-1)?.query.get('free')).toBe(String(free));
  });

  it('says that nothing is free as long as the list shows it, also while it is read again', async () => {
    let free = false;
    let rest = () => {};
    const second = new Promise<void>((resolve) => {
      rest = resolve;
    });
    const { finds } = await open(
      NEXT_WEEK,
      world(async (request) => {
        const onlyFree = request.query.get('free') === 'true';
        if (!free) return foundPage(onlyFree ? [] : [ADA, { ...ADA, resource_id: 'r-b', name: 'Room B' }]);
        if (request.query.get('cursor') === null) return foundPage([MICROSCOPE], '2');
        await second;
        return foundPage([LAPTOP]);
      }),
    );
    expect(await items()).toHaveLength(2);
    const note = 'Nothing is free then. Here is everything, with why.';
    expect(screen.getByText(note)).toBeTruthy();
    free = true;
    act(() => bookingChanged(null));
    await waitFor(() => expect(finds().at(-1)?.query.get('cursor')).toBe('2'));
    // The first page has come, the second hasn't: the list is still the old one.
    await act(() => new Promise((done) => setTimeout(done, 120)));
    expect(screen.getByText('Room B')).toBeTruthy();
    expect(screen.getByText(note)).toBeTruthy();
    await act(async () => rest());
    expect(await screen.findByText('Laptop')).toBeTruthy();
    expect(screen.queryByText(note)).toBeNull();
  });

  it('falls back to everything for desk staff too when nothing is free', async () => {
    await open(
      NEXT_WEEK,
      world((request) => foundPage(request.query.get('free') === 'true' ? [] : [ADA]), { held: DESK }),
    );
    const [ada] = await items();
    expect(ada?.textContent).toContain('book at least 1 day ahead');
    expect(screen.getByText('Nothing is free then. Here is everything, with why.')).toBeTruthy();
  });

  it('tells someone refused an item that needs a qualification what they need, not only that they can’t', async () => {
    const refusedToMe = foundItem({
      resource_id: 'r-microscope',
      qualification_required: true,
      issues: [
        { code: 'booking.refused', params: { resource_name: 'Microscope' } },
        { code: 'booking.too_soon', params: { min: 'P1D' } },
      ],
    });
    const notRequired = foundItem({
      resource_id: 'r-laptop',
      issues: [{ code: 'booking.refused', params: { resource_name: 'Laptop' } }],
    });
    await open(
      `${NEXT_WEEK}&all=1`,
      world(() => foundPage([refusedToMe, notRequired]), { held: BORROWER }),
    );
    const [microscope, laptop] = await items();
    expect(microscope?.textContent).toContain(
      'You need a qualification to book it. Ask the people who look after the equipment to give you one.',
    );
    expect(microscope?.textContent).not.toContain('You can’t book');
    expect(microscope?.textContent).toContain('book at least 1 day ahead');
    expect(laptop?.textContent).toContain('You can’t book Laptop.');
  });

  it('says how many there are of an item when more are asked for, and not that it is taken', async () => {
    const tooMany = foundItem({
      resource_id: 'r-laptop',
      name: 'Laptop',
      left: 5,
      capacity: 5,
      issues: [
        {
          code: 'booking.conflict',
          params: { resource_name: 'Laptop', start: START, end: END, amount: 6, capacity: 5 },
        },
      ],
    });
    await open(
      `${NEXT_WEEK}&all=1&amount=6`,
      world(() => foundPage([tooMany])),
    );
    const [laptop] = await items();
    expect(laptop?.textContent).toContain('You asked for 6, but Laptop has only 5 in all.');
    expect(laptop?.textContent).toContain('Not bookable then');
    expect(laptop?.textContent).not.toMatch(/Taken|already booked/);
  });

  it('says each of two issues with the same code', async () => {
    const errors = vi.spyOn(console, 'error');
    const twice = foundItem({
      resource_id: 'r-microscope',
      left: 0,
      issues: [
        { code: 'booking.conflict', params: { resource_name: 'Microscope', start: START, end: END } },
        {
          code: 'booking.conflict',
          params: { resource_name: 'Microscope', start: '2027-03-22T09:30:00Z', end: '2027-03-22T10:30:00Z' },
        },
      ],
    });
    await open(
      `${NEXT_WEEK}&all=1`,
      world(() => foundPage([twice])),
    );
    const [microscope] = await items();
    expect(within(microscope as HTMLElement).getAllByText(/Microscope is already booked/)).toHaveLength(2);
    expect(errors.mock.calls.flat().join(' ')).not.toMatch(/same key/);
    errors.mockRestore();
  });

  it('draws in German', async () => {
    await open(
      `${NEXT_WEEK}&all=1`,
      world(() => foundPage([MICROSCOPE, LAPTOP, ADA]), { language: 'de' }),
    );
    const [, laptop] = await items('Gegenstände');
    expect(laptop?.textContent).toContain('2 von 5 frei');
    expect(screen.getByRole('switch', { name: 'Nur was frei ist' })).toBeTruthy();
    expect(screen.getByRole('main').textContent).not.toMatch(ENGINE_WORDS);
  });
});

describe('booking from the list', () => {
  it('books, says so with a link, and reads the list again', async () => {
    const { api, finds } = await open();
    const [microscope] = await items();
    const before = finds().length;
    fireEvent.click(within(microscope as HTMLElement).getByRole('button', { name: 'Book' }));
    const dialog = within(await screen.findByRole('dialog'));
    fireEvent.click(dialog.getByRole('button', { name: 'Book' }));
    const status = await screen.findByText(/Booked: Microscope/);
    // The dialog that closes hides the page from roles a moment longer.
    expect((await within(status).findByRole('link')).getAttribute('href')).toMatch(/[?&]booking=b-new$/);
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(finds().length).toBeGreaterThan(before));
    const sent = api.requests.filter((request) => request.method === 'POST' && !isDryRun(request)).at(-1);
    expect(sent?.body).toMatchObject({
      booking_type_id: 'bt-instrument',
      start: '2027-03-22T09:00:00.000Z',
      end: '2027-03-22T10:00:00.000Z',
      resources: [{ resource_id: 'r-microscope' }],
    });
  });

  it('keeps the dialog with its sentence when someone else was quicker, and reads the list again', async () => {
    const taken = () =>
      refused(409, 'booking.conflict', {
        params: { resource_name: 'Laptop', start: '2027-03-22T09:00:00Z', end: '2027-03-22T10:00:00Z' },
      });
    const { finds } = await open(
      NEXT_WEEK,
      world(undefined, {
        more: {
          'POST /api/v1/bookings': (request) => (isDryRun(request) ? json(equipmentBooking(), 201) : taken()),
        },
      }),
    );
    const [, laptop] = await items();
    const before = finds().length;
    fireEvent.click(within(laptop as HTMLElement).getByRole('button', { name: 'Book' }));
    const dialog = within(await screen.findByRole('dialog'));
    fireEvent.click(dialog.getByRole('button', { name: 'Book' }));
    expect(await dialog.findByText(/Laptop is already booked/)).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
    await waitFor(() => expect(finds().length).toBeGreaterThan(before));
  });

  it('asks at most for what the list says is free of an item', async () => {
    await open();
    const [, laptop] = await items();
    fireEvent.click(within(laptop as HTMLElement).getByRole('button', { name: 'Book' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect((dialog.getByLabelText('How many') as HTMLInputElement).max).toBe('2');
    expect(screen.getByRole('dialog').textContent).toContain('2 of 5 free');
  });

  it.each([
    ['booking.conflict', /Microscope is already booked/],
    ['booking.over_capacity', /is over capacity/],
    ['booking.overlap', /Microscope is already booked/],
    ['products.out_of_service_then', /Microscope is out of service then/],
  ])('reads the list again when the dialog’s check shows that someone else was quicker (%s)', async (code, said) => {
    const params = { resource_name: 'Microscope', start: START, end: END, load: 2, capacity: 1 };
    let taken = false;
    const { finds } = await open(
      `${NEXT_WEEK}&all=1`,
      world(
        () => foundPage([taken ? { ...MICROSCOPE, left: 0, issues: [{ code, params: { ...params } }] } : MICROSCOPE]),
        { more: { 'POST /api/v1/bookings': () => refused(409, code, { params }) } },
      ),
    );
    const [microscope] = await items();
    expect(microscope?.textContent).toContain('Free');
    taken = true;
    const before = finds().length;
    fireEvent.click(within(microscope as HTMLElement).getByRole('button', { name: 'Book' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(await dialog.findByText(said)).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(finds().length).toBeGreaterThan(before));
    await waitFor(async () => expect((await items())[0]?.textContent).toMatch(said));
    const [after] = await items();
    expect(after?.textContent).not.toContain('Free');
    expect(within(after as HTMLElement).queryByRole('button', { name: 'Book' })).toBeNull();
  });
});
