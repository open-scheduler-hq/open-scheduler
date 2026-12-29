import { fromWallClock, wallClock } from '@open-scheduler/core';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatWhen } from '../src/ui/when';
import { type FakeRequest, json, refused } from './fake-api';
import { apiFor, renderApp, sessionOut } from './render';

const DAY = 24 * 60 * 60 * 1000;
const at = (days: number) => new Date(Date.now() + days * DAY).toISOString();

const MICROSCOPE = {
  id: 'r-1',
  name: 'Microscope 1',
  resource_type_id: 'rt-1',
  capacity: 1,
  fields: { serial: 'MS-1001', photo: 'f-1' },
};
const DEVICE = {
  id: 'rt-1',
  name: 'Device',
  field_defs: [
    { key: 'photo', label: 'Photo', type: 'image' },
    { key: 'serial', label: 'Serial number', type: 'text' },
  ],
};
const LAB = { id: 'w-1', name: 'Lab A', time_zone: 'Europe/Berlin', metadata: {} };

function loan(overrides: Record<string, unknown> = {}) {
  return {
    id: 'b-1',
    workspace_id: 'w-1',
    booking_type_id: 't-1',
    start: at(-1),
    end: at(2),
    resources: [{ resource_id: 'r-1', amount: 1 }],
    fields: {},
    status: 'confirmed',
    version: 1,
    created_by: 'u-bob',
    booked_for: null,
    handover: 'checked_out',
    checked_out_at: at(-1),
    checked_out_by: 'u-bob',
    returned_at: null,
    returned_by: null,
    overdue: false,
    ...overrides,
  };
}

function timeline(bookings: unknown[], busy: unknown[] = []) {
  return {
    workspace: LAB,
    nodes: [],
    resources: [MICROSCOPE],
    resource_types: [DEVICE],
    booking_types: [{ id: 't-1', name: 'Loan', workspace_id: 'w-1' }],
    bookings,
    private_bookings: [],
    others: [],
    other_booking_types: [],
    other_workspaces: [],
    busy,
    non_working: [],
    blocked_periods: [],
  };
}

const BOB = { id: 'u-bob', display_name: 'Bob' };

function routesOf(): NonNullable<Parameters<typeof apiFor>[2]> {
  return {
    'GET /api/v1/notices/count': () => json({ unread: 0 }),
    'GET /api/v1/resources/{resource_id}': () => json(MICROSCOPE),
    'GET /api/v1/resource-types/{resource_type_id}': () => json(DEVICE),
    'GET /api/v1/files/{file_id}': () =>
      new Response(new Uint8Array([137, 80, 78, 71]), { headers: { 'content-type': 'image/png' } }),
    'GET /api/v1/workspaces': () => json({ items: [LAB], next_cursor: null, actions: { 'w-1': ['book'] } }),
    'GET /api/v1/workspaces/{workspace_id}/timeline': () =>
      json(timeline([loan()], [{ resource_id: 'r-1', start: at(4), end: at(5), load: 1 }])),
    'GET /api/v1/bookings': (request) =>
      json({
        items: request.query.get('overdue') === 'true' ? [] : [loan()],
        next_cursor: null,
        users: [BOB],
      }),
  };
}

const api = (routes: Parameters<typeof apiFor>[2] = {}) =>
  apiFor(sessionOut(), undefined, { ...routesOf(), ...routes });

beforeEach(() => {
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:microscope');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe("a resource's page", () => {
  it('shows its picture and its fields', async () => {
    renderApp('/o/a/r/r-1', api());
    expect(await screen.findByRole('heading', { level: 1, name: 'Microscope 1' })).toBeTruthy();
    const picture = (await screen.findByRole('img', { name: 'Microscope 1' })) as HTMLImageElement;
    expect(picture.src).toBe('blob:microscope');
    expect(screen.getByText('Serial number')).toBeTruthy();
    expect(screen.getByText('MS-1001')).toBeTruthy();
    expect(screen.queryByText('Photo')).toBeNull(); // the picture is its own
  });

  it("has its type's name under its own, and no box where it has neither a picture nor fields", async () => {
    const plain = { ...MICROSCOPE, fields: {} };
    renderApp('/o/a/r/r-1', api({ 'GET /api/v1/resources/{resource_id}': () => json(plain) }));
    const title = await screen.findByRole('heading', { level: 1, name: 'Microscope 1' });
    const type = await screen.findByText('Device');
    expect(title.nextElementSibling).toBe(type);
    expect(screen.queryByRole('img', { name: 'Microscope 1' })).toBeNull();
    await screen.findByRole('heading', { level: 2, name: 'Lab A' });
    expect(document.querySelector('main .MuiCard-root')).toBeNull();
  });

  it('names the resources and the location its fields keep by id, and leaves out one without a name', async () => {
    const [BOSS, GONE, SITE] = [1, 2, 3].map((n) => `0193a0a0-0000-7000-8000-00000000000${n}`);
    const person = { ...MICROSCOPE, name: 'Anna', fields: { manager: BOSS, deputy: GONE, location: SITE } };
    const type = {
      ...DEVICE,
      name: 'Person',
      field_defs: [
        { key: 'manager', label: 'Manager', type: 'resource' },
        { key: 'deputy', label: 'Deputy', type: 'resource' },
        { key: 'location', label: 'Location', type: 'products.location' },
      ],
    };
    const shown = (routes: Parameters<typeof apiFor>[2] = {}) =>
      renderApp(
        '/o/a/r/r-1',
        api({
          'GET /api/v1/resources/{resource_id}': ({ path }) =>
            path.endsWith('/r-1')
              ? json(person)
              : path.endsWith(`/${BOSS}`)
                ? json({ ...MICROSCOPE, id: BOSS, name: 'Bob' })
                : refused(404, 'resource.not_found'),
          'GET /api/v1/resource-types/{resource_type_id}': () => json(type),
          'GET /api/v1/plugins/products/locations': () => json({ items: [{ id: SITE, name: 'Munich' }] }),
          ...routes,
        }),
      );
    const facts = () => [...document.querySelectorAll('main dt, main dd')].map((part) => part.textContent);
    const { unmount } = shown();
    await screen.findByRole('heading', { level: 1, name: 'Anna' });
    await waitFor(() => expect(facts()).toEqual(['Manager', 'Bob', 'Location', 'Munich']));
    unmount();
    shown({ 'GET /api/v1/plugins/products/locations': () => refused(404, 'http.not_found') });
    await waitFor(() => expect(facts()).toEqual(['Manager', 'Bob']));
  });

  it('doesn’t wait for those names: they come when they are read', async () => {
    const SITE = '0193a0a0-0000-7000-8000-000000000003';
    let answer: (response: Response) => void = () => undefined;
    const late = new Promise<Response>((resolve) => {
      answer = resolve;
    });
    const defs = [...DEVICE.field_defs, { key: 'location', label: 'Location', type: 'products.location' }];
    renderApp(
      '/o/a/r/r-1',
      api({
        'GET /api/v1/resources/{resource_id}': () =>
          json({ ...MICROSCOPE, fields: { ...MICROSCOPE.fields, location: SITE } }),
        'GET /api/v1/resource-types/{resource_type_id}': () => json({ ...DEVICE, field_defs: defs }),
        'GET /api/v1/plugins/products/locations': () => late,
      }),
    );
    expect(await screen.findByText('MS-1001')).toBeTruthy();
    expect(screen.queryByText('Location')).toBeNull();
    answer(json({ items: [{ id: SITE, name: 'Munich' }] }));
    expect(await screen.findByText('Munich')).toBeTruthy();
  });

  it('shows its description before its fields, and in a box of its own where it has nothing else', async () => {
    const description = 'Stands by the window.\nThe lamp takes a minute to warm up.';
    const described = { ...MICROSCOPE, description };
    const { unmount } = renderApp('/o/a/r/r-1', api({ 'GET /api/v1/resources/{resource_id}': () => json(described) }));
    const text = await screen.findByText(/^Stands by the window/);
    expect(text.textContent).toBe(description);
    expect(getComputedStyle(text).whiteSpace).toBe('pre-line');
    const serial = screen.getByText('MS-1001');
    expect(text.compareDocumentPosition(serial)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(text.closest('.MuiCard-root')).toBe(serial.closest('.MuiCard-root'));
    unmount();

    const alone = { ...described, fields: {} };
    renderApp('/o/a/r/r-1', api({ 'GET /api/v1/resources/{resource_id}': () => json(alone) }));
    const card = (await screen.findByText(/^Stands by the window/)).closest('.MuiCard-root');
    expect(card?.textContent).toBe(description);
  });

  it.each([
    ['folds a long description to its first lines, and shows all of it once asked', 200, 'Show more'],
    ['shows a short one as it is, with no button', 80, null],
  ])('%s', async (_, height, more) => {
    // a test’s page has no layout: four lines fit, and the text is `height` high.
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(80);
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(height);
    const described = { ...MICROSCOPE, description: 'Stands by the window.\n'.repeat(20) };
    renderApp('/o/a/r/r-1', api({ 'GET /api/v1/resources/{resource_id}': () => json(described) }));
    const text = await screen.findByText(/^Stands by the window/);
    const button = screen.queryByRole('button', { name: 'Show more' });
    expect(button?.textContent ?? null).toBe(more);
    if (!button) return;
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(getComputedStyle(text).overflow).toBe('hidden');
    fireEvent.click(button);
    expect(getComputedStyle(text).overflow).not.toBe('hidden');
    const less = screen.getByRole('button', { name: 'Show less' });
    expect(less.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(less);
    expect(screen.getByRole('button', { name: 'Show more' })).toBeTruthy();
  });

  it('folds a description that grows past its first lines as the page’s font arrives', async () => {
    const fonts = new EventTarget();
    const added = vi.spyOn(fonts, 'addEventListener');
    const removed = vi.spyOn(fonts, 'removeEventListener');
    Object.defineProperty(document, 'fonts', { value: fonts, configurable: true });
    try {
      vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(80);
      const height = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(80);
      const described = { ...MICROSCOPE, description: 'Stands by the window.\n'.repeat(20) };
      const { unmount } = renderApp(
        '/o/a/r/r-1',
        api({ 'GET /api/v1/resources/{resource_id}': () => json(described) }),
      );
      await screen.findByText(/^Stands by the window/);
      expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
      height.mockReturnValue(100);
      act(() => void fonts.dispatchEvent(new Event('loadingdone')));
      expect(screen.getByRole('button', { name: 'Show more' })).toBeTruthy();
      unmount();
      expect(added).toHaveBeenCalled();
      expect(removed.mock.calls).toEqual(added.mock.calls);
    } finally {
      Reflect.deleteProperty(document, 'fonts');
    }
  });

  it('has no box for a description of blanks only', async () => {
    const blank = { ...MICROSCOPE, fields: {}, description: ' \n ' };
    renderApp('/o/a/r/r-1', api({ 'GET /api/v1/resources/{resource_id}': () => json(blank) }));
    await screen.findByRole('heading', { level: 2, name: 'Lab A' });
    expect(document.querySelector('main .MuiCard-root')).toBeNull();
  });

  it('shows its picture under StrictMode, as main.tsx renders the app', async () => {
    renderApp('/o/a/r/r-1', api(), { strict: true });
    const picture = (await screen.findByRole('img', { name: 'Microscope 1' })) as HTMLImageElement;
    expect(picture.src).toBe('blob:microscope');
  });

  it("says who has a loan that's out", async () => {
    renderApp('/o/a/r/r-1', api());
    expect((await screen.findByText(/^Out with Bob since/)).textContent).toMatch(/, due /);
  });

  it('names the person the loan is for, not the desk that made the booking and handed it over', async () => {
    const lent = loan({ created_by: 'u-carol', booked_for: 'u-bob', checked_out_by: 'u-carol' });
    const users = [{ id: 'u-carol', display_name: 'Carol' }, BOB];
    renderApp(
      '/o/a/r/r-1',
      api({
        'GET /api/v1/bookings': (request) =>
          json({ items: request.query.get('overdue') === 'true' ? [] : [lent], next_cursor: null, users }),
      }),
    );
    expect(await screen.findByText(/^Out with Bob since/)).toBeTruthy();
  });

  it('shows the days of a whole-day type as its workspace has them, whatever the person’s own zone', async () => {
    const wall = wallClock(new Date(), LAB.time_zone);
    wall.setHours(0, 0, 0, 0);
    const midnight = (days: number) => {
      const day = new Date(wall);
      day.setDate(day.getDate() + days);
      return fromWallClock(day, LAB.time_zone).toISOString();
    };
    const session = sessionOut();
    const read = timeline([loan({ start: midnight(2), end: midnight(4), checked_out_at: null })]);
    const fake = apiFor({ ...session, user: { ...session.user, time_zone: 'America/New_York' } }, undefined, {
      ...routesOf(),
      'GET /api/v1/bookings': () => json({ items: [], next_cursor: null, users: [] }),
      'GET /api/v1/workspaces/{workspace_id}/timeline': () =>
        json({ ...read, booking_types: [{ ...read.booking_types[0], granularity: 'day' }] }),
    });
    renderApp('/o/a/r/r-1', fake);
    const days = formatWhen(midnight(2), midnight(4), 'en-US', LAB.time_zone);
    expect(await screen.findByText(days.replace(/\s/g, ' '))).toBeTruthy();
  });

  it('says the halves of days in words, for a type that books them', async () => {
    const wall = wallClock(new Date(), LAB.time_zone);
    const noon = (days: number) => {
      const day = new Date(wall.getFullYear(), wall.getMonth(), wall.getDate() + days, 12);
      return fromWallClock(day, LAB.time_zone).toISOString();
    };
    const read = timeline([loan({ start: noon(2), end: noon(4), checked_out_at: null })]);
    const session = sessionOut();
    // Times show in the person's zone, and the test must not depend on the computer's.
    const typed = (granularity: string) =>
      apiFor({ ...session, user: { ...session.user, time_zone: LAB.time_zone } }, undefined, {
        ...routesOf(),
        'GET /api/v1/bookings': () => json({ items: [], next_cursor: null, users: [] }),
        'GET /api/v1/workspaces/{workspace_id}/timeline': () =>
          json({ ...read, booking_types: [{ ...read.booking_types[0], granularity }] }),
      });
    const { unmount } = renderApp('/o/a/r/r-1', typed('half_day'));
    const days = new Intl.DateTimeFormat('en-US', { timeZone: LAB.time_zone, dateStyle: 'medium' });
    const range = days.formatRange(new Date(noon(2)), new Date(noon(4))).replace(/\s/g, ' ');
    expect(await screen.findByText(`${range}, from midday to midday`)).toBeTruthy();
    unmount();
    renderApp('/o/a/r/r-1', typed('any'));
    expect(await screen.findByText(/12:00\sPM – .*12:00\sPM$/)).toBeTruthy();
  });

  describe('in two workspaces, of which each reads the other’s bookings of it too', () => {
    const PLAN = { ...LAB, id: 'w-2', name: 'Plan' };
    const training = loan({
      id: 'b-2',
      workspace_id: 'w-2',
      booking_type_id: 't-2',
      start: at(5),
      end: at(6),
      checked_out_at: null,
    });
    const elsewhere = loan({
      id: 'b-3',
      workspace_id: 'w-3',
      booking_type_id: 't-3',
      start: at(8),
      end: at(9),
      checked_out_at: null,
    });
    const LOAN = { id: 't-1', name: 'Loan', workspace_id: 'w-1' };
    const TRAINING = { id: 't-2', name: 'Training', workspace_id: 'w-2' };
    const FAIR = { id: 't-3', name: 'Trade fair', workspace_id: 'w-3' };
    const reads: Record<string, unknown> = {
      'w-1': { ...timeline([loan()]), others: [training, elsewhere], other_booking_types: [TRAINING, FAIR] },
      'w-2': {
        ...timeline([training]),
        workspace: PLAN,
        booking_types: [TRAINING],
        others: [loan(), elsewhere],
        other_booking_types: [LOAN, FAIR],
      },
    };
    const both = (answer: (id: string) => Response = (id) => json(reads[id])) =>
      api({
        'GET /api/v1/workspaces': () => json({ items: [LAB, PLAN], next_cursor: null, actions: {} }),
        'GET /api/v1/workspaces/{workspace_id}/timeline': (request) => answer(request.params.workspace_id ?? ''),
      });
    const listed = async (name: string) => {
      const section = (await screen.findByRole('heading', { level: 2, name })).closest('section') as HTMLElement;
      return within(section)
        .queryAllByRole('listitem')
        .map((row) => row.lastElementChild?.textContent);
    };

    it('lists each booking once, under its own, and one of a workspace not shown here under both', async () => {
      renderApp('/o/a/r/r-1', both());
      expect(await listed('Lab A')).toEqual(['Loan', 'Trade fair']);
      expect(await listed('Plan')).toEqual(['Training', 'Trade fair']);
    });

    it('lists one under the other where its own couldn’t be read, so it never looks free', async () => {
      renderApp(
        '/o/a/r/r-1',
        both((id) => (id === 'w-1' ? json(reads[id]) : refused(500, 'internal_error'))),
      );
      expect(await listed('Lab A')).toEqual(['Loan', 'Training', 'Trade fair']);
      expect(screen.getByText(/^This workspace's bookings couldn't be read/)).toBeTruthy();
    });

    it('says of one with only the other’s bookings that nothing is booked there', async () => {
      const only = { ...(reads['w-2'] as object), bookings: [], others: [loan()] };
      renderApp(
        '/o/a/r/r-1',
        both((id) => json(id === 'w-2' ? only : reads[id])),
      );
      expect(await screen.findByText('Nothing booked here in the next 14 days.')).toBeTruthy();
      expect(await listed('Plan')).toEqual([]);
    });
  });

  it('says since when a loan is overdue, finding one that ended before the agenda', async () => {
    let asked: FakeRequest | null = null;
    renderApp(
      '/o/a/r/r-1',
      api({
        'GET /api/v1/bookings': (request) => {
          if (request.query.get('overdue') === 'true') {
            asked = request;
            return json({
              items: [loan({ start: at(-10), end: at(-7), overdue: true })],
              next_cursor: null,
              users: [BOB],
            });
          }
          return json({ items: [], next_cursor: null, users: [] });
        },
      }),
    );
    expect(await screen.findByText(/^Overdue since .*, out with Bob$/)).toBeTruthy();
    const query = (asked as FakeRequest | null)?.query;
    expect(query?.get('resource_id')).toBe('r-1');
    expect(query?.get('include')).toBe('users');
  });

  it("shows each workspace's next 14 days, with busy blocks, and Book", async () => {
    const app = api();
    renderApp('/o/a/r/r-1', app);
    expect(await screen.findByRole('heading', { level: 2, name: 'Lab A' })).toBeTruthy();
    expect(await screen.findByText('Loan')).toBeTruthy();
    expect(screen.getByText('Busy')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Book in Lab A' })).toBeTruthy();
    const workspaces = app.requests.filter((request) => request.path === '/api/v1/workspaces');
    const own = workspaces.find((request) => request.query.get('resource_id') === 'r-1');
    expect(own?.query.get('include')).toBe('actions'); // else no `actions`, and no "Book" (the e2e found it)
    const read = app.requests.find((request) => request.path === '/api/v1/workspaces/w-1/timeline');
    const from = Date.parse(read?.query.get('from') ?? '');
    const to = Date.parse(read?.query.get('to') ?? '');
    expect(Math.round((to - from) / DAY)).toBe(14);
  });

  it("says so when a workspace's bookings or the loans can't be read, never that it's free", async () => {
    renderApp(
      '/o/a/r/r-1',
      api({
        'GET /api/v1/workspaces/{workspace_id}/timeline': () => refused(503, 'unavailable'),
        'GET /api/v1/bookings': () => refused(503, 'unavailable'),
      }),
    );
    await screen.findByRole('heading', { level: 2, name: 'Lab A' });
    const alerts = await screen.findAllByRole('alert');
    expect(alerts.map((alert) => alert.textContent)).toEqual([
      "Whether it's lent out couldn't be read. Reload the page to try again.",
      "This workspace's bookings couldn't be read. Reload the page to try again.",
    ]);
    expect(screen.queryByText('Nothing booked here in the next 14 days.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Book in Lab A' })).toBeTruthy(); // the list's actions still say so
  });

  it('offers no Book where the person may not book', async () => {
    renderApp(
      '/o/a/r/r-1',
      api({ 'GET /api/v1/workspaces': () => json({ items: [LAB], next_cursor: null, actions: { 'w-1': [] } }) }),
    );
    await screen.findByRole('heading', { level: 2, name: 'Lab A' });
    await waitFor(() => expect(screen.queryByText('Loan')).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Book in Lab A' })).toBeNull();
  });

  it('says so when no workspace the person sees has it', async () => {
    renderApp('/o/a/r/r-1', api({ 'GET /api/v1/workspaces': () => json({ items: [], next_cursor: null }) }));
    expect(await screen.findByText('No workspace you can see has this resource.')).toBeTruthy();
  });

  it("is the not-found page for a resource that isn't there", async () => {
    renderApp('/o/a/r/r-9', api({ 'GET /api/v1/resources/{resource_id}': () => refused(404, 'not_found') }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeTruthy();
  });
});
