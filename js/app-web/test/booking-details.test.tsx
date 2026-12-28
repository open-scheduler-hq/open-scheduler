/**
 * What a booking is, over the list it was pressed in: a dialog with an address of its own (`?booking=`, `?series=`), its
 * buttons in view. The list stays drawn under it, and says what was done there. The links in emails go on to the page
 * (booking-page.test.tsx).
 */

import { createRegistry } from '@open-scheduler/core';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { BrowserRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { booking, page, ROOM, series, VACATION, WORKSPACE } from './bookings';
import { equipmentBooking, equipmentWorld, ITEMS } from './equipment';
import { type fakeApi, type Handler, json, refused } from './fake-api';
import { apiFor, sessionOut } from './render';
import { expectInFoot } from './ways-out';

vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => () => <div data-testid={name} />;
  return { Timeline: view('timeline'), BookingList: view('list'), BookingForm: view('form'), Balances: view('b') };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div data-testid="calendar" /> }));

const entry = (overrides: Record<string, unknown> = {}) => ({
  id: 'h-1',
  booking_id: 'b-1',
  status: 'requested',
  comment: null,
  user_id: 'u-bob',
  created_at: '2026-12-01T09:00:00Z',
  ...overrides,
});

/** One's own two bookings; what the server holds of the first changes as it is decided. */
function world(allowed: string[] = ['cancel'], more: Record<string, Handler> = {}) {
  let now = booking();
  const other = booking({
    id: 'b-2',
    booking_type_id: 't-2',
    start: '2026-12-28T08:00:00Z',
    end: '2026-12-28T16:00:00Z',
  });
  const decided = (status: string) => () => {
    now = booking({ status, version: 4 });
    return json(now);
  };
  return apiFor(sessionOut(), undefined, {
    'GET /api/v1/workspaces': () => json(page([WORKSPACE], null, { actions: { 'w-1': ['book'] } })),
    'GET /api/v1/notices/count': () => json({ unread: 0 }),
    'GET /api/v1/booking-types': () => json(page([VACATION, { ...VACATION, id: 't-2', name: 'Training' }])),
    'GET /api/v1/resources': () => json(page([ROOM])),
    'GET /api/v1/bookings': () =>
      json(page([now, other], null, { allowed: { 'b-1': now.version === 3 ? allowed : [] }, users: [] })),
    'GET /api/v1/bookings/{booking_id}': () => json(now),
    'GET /api/v1/bookings/{booking_id}/history': () => json(page([entry()])),
    'GET /api/v1/series/{series_id}': () => json(series({ allowed: ['cancel'] })),
    'POST /api/v1/bookings/{booking_id}/cancel': decided('cancelled'),
    'POST /api/v1/bookings/{booking_id}/approve': decided('confirmed'),
    ...more,
  });
}

/** The app at `path`, on the browser's own history: Back is part of it. */
function show(path: string, api: ReturnType<typeof fakeApi>) {
  window.history.replaceState(null, '', '/before');
  window.history.pushState(null, '', path);
  render(
    <BrowserRouter>
      <App fetchImpl={api.fetch} plugins={{ registry: createRegistry() }} />
    </BrowserRouter>,
  );
}
afterEach(() => window.history.replaceState(null, '', '/'));

const where = () => `${window.location.pathname}${window.location.search}`;
const settled = () => act(() => new Promise((done) => setTimeout(done, 20)));

/** My bookings, with the first one's details open. */
async function opened(api = world()) {
  show('/o/a/my', api);
  const link = (await screen.findAllByRole('link', { name: 'Alice' }))[0] as HTMLElement;
  link.focus();
  fireEvent.click(link);
  const dialog = await screen.findByRole('dialog', { name: 'Alice' });
  await within(dialog).findByText('History');
  return { api, link, dialog };
}

describe('a booking’s details, over the list it is in', () => {
  it('open in a dialog with its facts, its history and its buttons, the list still under it', async () => {
    const { dialog } = await opened();
    expect(where()).toBe('/o/a/my?booking=b-1');
    expect(within(dialog).getByText('Reason: Family')).toBeTruthy();
    expect(within(dialog).getByText('Requested')).toBeTruthy();
    expect(within(dialog).getByRole('heading', { level: 3, name: 'History' })).toBeTruthy();
    expectInFoot(dialog, 'Cancel booking');
    // The same list, not one that is read or drawn again.
    expect(screen.getByRole('heading', { level: 1, name: 'My bookings', hidden: true })).toBeTruthy();
    expect(document.querySelectorAll('main li')).toHaveLength(2);
    await waitFor(() => expect(document.title).toMatch(/^My bookings · /));
  });

  it('keep the lines of a note apart', async () => {
    const note = 'Bring the badge.\nThe door is at the back.';
    const { dialog } = await opened(
      world(['cancel'], { 'GET /api/v1/bookings/{booking_id}': () => json(booking({ description: note })) }),
    );
    const said = within(dialog).getByText((_, element) => element?.tagName === 'DD' && element.textContent === note);
    expect(getComputedStyle(said).whiteSpace).toBe('pre-line');
  });

  it.each(['Escape', 'its close button', 'Back'])(
    'go with %s, and the focus is back on what opened them',
    async (way) => {
      const { dialog, link } = await opened();
      if (way === 'Escape') fireEvent.keyDown(dialog, { key: 'Escape' });
      else if (way === 'Back') await act(async () => window.history.back());
      else fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(where()).toBe('/o/a/my');
      expect(document.activeElement).toBe(link);
    },
  );

  it('are there at once when the address names them, and leave the list’s address behind', async () => {
    show('/o/a/my?booking=b-1', world());
    const dialog = await screen.findByRole('dialog', { name: 'Alice' });
    expect(await screen.findByRole('heading', { level: 1, name: 'My bookings', hidden: true })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(where()).toBe('/o/a/my');
  });

  it('cancel it there, and the list under them shows it, with the focus still in its place', async () => {
    const { dialog, link } = await opened();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel booking' }));
    // The question stands where the buttons were.
    expectInFoot(dialog, 'Yes, cancel it', 'Keep it');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Yes, cancel it' }));
    expect(await within(dialog).findByText('Cancelled')).toBeTruthy();
    const row = link.closest('li') as HTMLElement;
    await waitFor(() => expect(within(row).getByText('Cancelled')).toBeTruthy());
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(link);
  });

  it('decide it there, and its row offers only what is still allowed', async () => {
    const { dialog, link } = await opened(world(['approve', 'cancel']));
    const row = within(link.closest('li') as HTMLElement);
    expect(row.getByRole('button', { name: 'Cancel booking', hidden: true })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Approve' }));
    expect(await within(dialog).findByText('Confirmed')).toBeTruthy();
    await waitFor(() => expect(row.queryByRole('button', { name: 'Cancel booking', hidden: true })).toBeNull());
    expect(row.getByText('Confirmed')).toBeTruthy();
  });

  it('say that somebody else changed it, and its row stays in its place with how it is now', async () => {
    let now = booking();
    const { dialog, link } = await opened(
      world(['cancel'], {
        'GET /api/v1/bookings/{booking_id}': () => json(now),
        'POST /api/v1/bookings/{booking_id}/cancel': () => {
          now = booking({ status: 'confirmed', version: 5 });
          return refused(412, 'booking.stale');
        },
      }),
    );
    const row = link.closest('li') as HTMLElement;
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel booking' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Yes, cancel it' }));
    expect(await within(dialog).findByText('Confirmed')).toBeTruthy();
    await waitFor(() => expect(within(row).getByText('Confirmed')).toBeTruthy());
    expect(row.isConnected).toBe(true);
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(link);
  });

  it('ask before they drop a comment that was typed, on Escape and on Back', async () => {
    const { dialog } = await opened(world(['approve', 'cancel']));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add a comment' }));
    fireEvent.change(within(dialog).getByLabelText('Comment (optional)'), { target: { value: 'Not in that week' } });
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(within(dialog).getByRole('group', { name: 'Discard your changes?' })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep editing' }));
    expect(within(dialog).getByLabelText<HTMLTextAreaElement>('Comment (optional)').value).toBe('Not in that week');
    await act(async () => window.history.back());
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(where()).toBe('/o/a/my');
  });

  it('ask nothing once the comment was sent', async () => {
    const { api, dialog } = await opened(world(['approve']));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add a comment' }));
    fireEvent.change(within(dialog).getByLabelText('Comment (optional)'), { target: { value: 'Enjoy' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Approve' }));
    expect(await within(dialog).findByText('Confirmed')).toBeTruthy();
    expect(api.requests.find((request) => request.path.endsWith('/approve'))?.body).toEqual({ comment: 'Enjoy' });
    await settled();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it.each([
    [403, "You can't see this booking."],
    [404, 'This booking doesn’t exist any more.'],
  ])('say so when the server answers %s', async (status, text) => {
    show(
      '/o/a/my?booking=b-1',
      world([], {
        'GET /api/v1/bookings/{booking_id}': () => refused(status, status === 403 ? 'forbidden' : 'not_found'),
      }),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Booking' });
    expect(await within(dialog).findByText(text)).toBeTruthy();
    expect(where()).toBe('/o/a/my?booking=b-1');
  });

  it('have no buttons before there is anything to read', async () => {
    let answer = () => {};
    const zone = new Promise<void>((done) => {
      answer = done;
    });
    const api = equipmentWorld({
      more: {
        'GET /api/v1/bookings': () =>
          json(page([equipmentBooking()], null, { allowed: { 'b-1': ['update', 'cancel'] }, users: [] })),
        'GET /api/v1/bookings/{booking_id}': () => json(equipmentBooking()),
        'GET /api/v1/bookings/{booking_id}/history': () => json(page([entry()])),
        'GET /api/v1/workspaces/{workspace_id}': async (request) => {
          await zone;
          return json({ ...WORKSPACE, id: request.params.workspace_id, time_zone: 'Asia/Tokyo' });
        },
      },
    });
    show('/o/a/equipment/bookings?booking=b-1', api);
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(api.requests.some((request) => /\/workspaces\/[^/]+$/.test(request.path))).toBe(true));
    await settled();
    expect(within(dialog).queryByText('History')).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Cancel booking' })).toBeNull();
    answer();
    expect(await within(dialog).findByText('History')).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Cancel booking' })).toBeTruthy();
  });

  it('say what went wrong, and read again', async () => {
    const api = world([], { 'GET /api/v1/bookings/{booking_id}': () => refused(500, 'internal') });
    show('/o/a/my?booking=b-1', api);
    const dialog = await screen.findByRole('dialog', { name: 'Booking' });
    const again = await within(dialog).findByRole('button', { name: 'Try again' });
    api.route('GET /api/v1/bookings/{booking_id}', () => json(booking()));
    fireEvent.click(again);
    expect(await screen.findByRole('dialog', { name: 'Alice' })).toBeTruthy();
  });

  it('give their place to those of the person or item in them', async () => {
    const { dialog } = await opened(
      world(['cancel'], { 'GET /api/v1/resources/{resource_id}': () => refused(404, 'not_found') }),
    );
    fireEvent.click(within(dialog).getByRole('link', { name: 'Alice' }));
    expect(await screen.findByText('This doesn’t exist any more.')).toBeTruthy();
    expect(where()).toBe('/o/a/my?resource=r-1');
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
  });
});

describe('a series’ details', () => {
  it('open over any page of the organization, and cancel it, which the list under them shows', async () => {
    let cancelled = false;
    const status = () => (cancelled ? 'cancelled' : 'confirmed');
    show(
      '/o/a/my?series=s-1',
      world([], {
        'GET /api/v1/series/{series_id}': () => json(series({ allowed: cancelled ? [] : ['cancel'] })),
        'GET /api/v1/bookings': () =>
          json(page([booking({ series_id: 's-1', status: status() })], null, { allowed: {}, users: [] })),
        'POST /api/v1/series/{series_id}/cancel': () => {
          cancelled = true;
          return json(series({ version: 3 }));
        },
      }),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Alice' });
    expect(within(dialog).getByText('Every week on Monday, 4 times')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel series' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Yes, cancel it' }));
    expect(await within(dialog).findByText('The series was cancelled.')).toBeTruthy();
    await waitFor(() => expect(within(dialog).queryByRole('button', { name: 'Cancel series' })).toBeNull());
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(await within(await screen.findByRole('main')).findByText('Cancelled')).toBeTruthy();
  });
});

describe('Equipment’s My bookings', () => {
  const ADA = [{ resource_id: 'r-ada', amount: 1 }];

  it('opens a booking’s details; “Change” there takes their place, and what was changed is said in them', async () => {
    const item = equipmentBooking({ id: 'b-loan', booking_type_id: 'bt-room', resources: ADA, status: 'confirmed' });
    let now = item;
    const api = equipmentWorld({
      more: {
        'GET /api/v1/bookings': () =>
          json(page([now], null, { allowed: { 'b-loan': ['update', 'cancel'] }, users: [] })),
        'GET /api/v1/bookings/{booking_id}': () => json(now),
        'GET /api/v1/bookings/{booking_id}/history': () => json(page([entry({ booking_id: 'b-loan' })])),
        'GET /api/v1/resources/{resource_id}': () => json(ITEMS[2]),
        'PATCH /api/v1/bookings/{booking_id}': (request) => {
          const answer = { ...item, ...(request.body as object), version: 2 };
          if (request.query.get('dry_run') !== 'true') now = answer;
          return json(answer);
        },
      },
    });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-03-20T12:00:00Z'));
    try {
      show('/o/a/equipment/bookings', api);
      const link = await screen.findByRole('link', { name: 'Room Ada' });
      fireEvent.click(link);
      const details = await screen.findByRole('dialog', { name: 'Room Ada' });
      expect(where()).toBe('/o/a/equipment/bookings?booking=b-loan');
      fireEvent.click(await within(details).findByRole('button', { name: 'Change' }));
      const form = await screen.findByRole('dialog', { name: 'Change booking' });
      // One dialog at a time: the details wait, out of sight and out of reach.
      expect(screen.getAllByRole('dialog')).toEqual([form]);
      const aside = details.closest('[aria-hidden="true"]');
      expect(aside && getComputedStyle(aside).visibility).toBe('hidden');
      fireEvent.change(within(form).getByLabelText('Day'), { target: { value: '2027-03-23' } });
      fireEvent.click(within(form).getByRole('button', { name: 'Save changes' }));
      await waitFor(() => expect(screen.getAllByRole('dialog')).toEqual([details]));
      expect(await within(details).findByText('Changed.')).toBeTruthy();
      expect(await within(details).findByText(/^Mar 23, 2027, 10:00\s–\s11:00\sAM$/)).toBeTruthy();
      const row = link.closest('li') as HTMLElement;
      await waitFor(() => expect(within(row).getByText(/^Mar 23, 2027, 10:00\s–\s11:00\sAM$/)).toBeTruthy());
    } finally {
      vi.useRealTimers();
    }
  });
});
