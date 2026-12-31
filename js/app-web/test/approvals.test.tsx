import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { APPROVALS_LIST_PAGE } from '../src/pages/approvals';
import { bookingChanged } from '../src/reads/booking-changed';
import { booking, page, ROOM, series, VACATION, WORKSPACE } from './bookings';
import { type FakeRequest, json, refused } from './fake-api';
import { apiFor, renderApp, sessionOut } from './render';

const USERS = [
  { id: 'u-bob', display_name: 'Bob' },
  { id: 'u-carol', display_name: 'Carol' },
];

function api(routes: Parameters<typeof apiFor>[2] = {}) {
  return apiFor(sessionOut(), undefined, {
    'GET /api/v1/workspaces': () => json(page([WORKSPACE], null, { actions: { 'w-1': ['book', 'approve'] } })),
    'GET /api/v1/notices/count': () => json({ unread: 0 }),
    'GET /api/v1/booking-types': () => json(page([VACATION])),
    'GET /api/v1/resources': () => json(page([ROOM])),
    'GET /api/v1/series': () => json(page([series()])),
    'GET /api/v1/bookings': (request) => {
      if (request.query.get('series_id'))
        return json(page([booking({ id: 'o-1', series_id: 's-1' })], null, { users: USERS }));
      return json(
        page(
          [
            booking({ id: 'b-2', start: '2026-12-22T08:00:00Z', end: '2026-12-22T16:00:00Z' }),
            booking(),
            booking({ id: 'o-1', series_id: 's-1', created_by: 'u-carol', booked_for: 'u-carol' }),
          ],
          null,
          { users: USERS, allowed: { 'b-1': ['approve'], 'b-2': ['approve'] } },
        ),
      );
    },
    ...routes,
  });
}

const rows = () => screen.getAllByRole('listitem').filter((item) => item.classList.contains('decision'));

describe('approvals', () => {
  it('lists the series, then the bookings by start, with their names', async () => {
    const fake = api();
    renderApp('/o/a/approvals', fake);
    await screen.findByRole('heading', { level: 1, name: 'Approvals' });
    await waitFor(() => expect(rows()).toHaveLength(3));
    const [first, second, third] = rows() as [HTMLElement, HTMLElement, HTMLElement];
    expect(first.textContent).toContain('Carol');
    expect(first.textContent).toContain('Every week on Monday, 4 times');
    expect(second.textContent).toContain('Bob');
    expect(second.textContent).toContain('Vacation');
    expect(second.textContent).toContain('Alice');
    expect(second.textContent).toContain('Reason: Family');
    expect(within(second).getByRole('link', { name: 'Team' }).getAttribute('href')).toBe(
      '/o/a/w/w-1?view=timeline&date=2026-12-21',
    );
    expect(third.textContent).toContain('Dec 22');
    const read = fake.requests.find(
      (request) => request.path === '/api/v1/bookings' && !request.query.get('series_id'),
    );
    expect(read?.query.get('approvable')).toBe('true');
    expect(read?.query.has('from')).toBe(false);
    expect(read?.query.has('to')).toBe(false);
  });

  it('names what is booked, not who entered it, when a request is for nobody’s account', async () => {
    renderApp(
      '/o/a/approvals',
      api({
        'GET /api/v1/series': () => json(page([series({ booked_for: null })])),
        'GET /api/v1/bookings': (request) =>
          json(page(request.query.get('series_id') ? [] : [booking({ booked_for: null })], null, { users: USERS })),
      }),
    );
    await waitFor(() => expect(rows()).toHaveLength(2));
    const [repeating, once] = rows() as [HTMLElement, HTMLElement];
    expect(within(once).getByRole('heading', { name: 'Vacation: Alice' })).toBeTruthy();
    expect(within(repeating).getByRole('heading').textContent).toContain('Vacation: Alice');
    for (const row of [repeating, once]) {
      expect(row.textContent).not.toMatch(/Bob|Carol/);
      expect(within(row).queryByText('For')).toBeNull();
    }
  });

  it('lead to naming a stand-in, also when nothing waits', async () => {
    renderApp(
      '/o/a/approvals',
      api({ 'GET /api/v1/series': () => json(page([])), 'GET /api/v1/bookings': () => json(page([])) }),
    );
    const link = await screen.findByRole('link', { name: 'Away soon? Name a stand-in who approves for you' });
    expect(link.getAttribute('href')).toBe('/o/a/settings/substitutes');
  });

  it('approves with the version and the comment, and the row leaves', async () => {
    let seen: FakeRequest | null = null;
    const fake = api({
      'POST /api/v1/bookings/{booking_id}/approve': (request) => {
        seen = request;
        return json(booking({ status: 'confirmed', version: 4 }));
      },
    });
    renderApp('/o/a/approvals', fake);
    await waitFor(() => expect(rows()).toHaveLength(3));
    const row = rows()[1] as HTMLElement;
    fireEvent.change(within(row).getByLabelText('Comment (optional)'), { target: { value: 'ok' } });
    fireEvent.click(within(row).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(rows()).toHaveLength(2));
    const request = seen as FakeRequest | null;
    expect(request?.params.booking_id).toBe('b-1');
    expect(request?.headers.get('If-Match')).toBe('"3"');
    expect(request?.body).toEqual({ comment: 'ok' });
    expect(screen.getByRole('status').textContent).toContain('Approved');
  });

  it('reads the header badge again after a decision, and focuses the next row', async () => {
    let approved = false;
    const fake = api({
      'POST /api/v1/bookings/{booking_id}/approve': () => {
        approved = true;
        return json(booking({ status: 'confirmed', version: 4 }));
      },
    });
    fake.route('GET /api/v1/bookings', (request) => {
      if (request.query.get('series_id'))
        return json(page([booking({ id: 'o-1', series_id: 's-1' })], null, { users: USERS }));
      const later = booking({ id: 'b-2', start: '2026-12-22T08:00:00Z', end: '2026-12-22T16:00:00Z' });
      const own = booking({ id: 'o-1', series_id: 's-1', created_by: 'u-carol', booked_for: 'u-carol' });
      return json(page(approved ? [later, own] : [later, booking(), own], null, { users: USERS }));
    });
    renderApp('/o/a/approvals', fake);
    await screen.findByRole('link', { name: 'Approvals, 3 waiting' });
    await waitFor(() => expect(rows()).toHaveLength(3));
    fireEvent.click(within(rows()[1] as HTMLElement).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(rows()).toHaveLength(2));
    await screen.findByRole('link', { name: 'Approvals, 2 waiting' });
    await waitFor(() =>
      expect(document.activeElement).toBe(within(rows()[1] as HTMLElement).getByRole('button', { name: 'Approve' })),
    );
  });

  it('focuses the status line when the next row’s buttons are off, its own decision being sent', async () => {
    renderApp(
      '/o/a/approvals',
      api({
        'GET /api/v1/series': () => json(page([])),
        'GET /api/v1/bookings': () => json(page([booking(), booking({ id: 'b-2' })], null, { users: USERS })),
        'POST /api/v1/bookings/{booking_id}/approve': (request) =>
          request.params.booking_id === 'b-2'
            ? new Promise<Response>(() => undefined)
            : json(booking({ status: 'confirmed', version: 4 })),
      }),
    );
    await waitFor(() => expect(rows()).toHaveLength(2));
    const approve = (index: number) => within(rows()[index] as HTMLElement).getByRole('button', { name: 'Approve' });
    fireEvent.click(approve(1));
    await waitFor(() => expect((approve(1) as HTMLButtonElement).disabled).toBe(true));
    fireEvent.click(approve(0));
    await waitFor(() => expect(rows()).toHaveLength(1));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('status')));
  });

  it('focuses the status line when the last row leaves', async () => {
    renderApp(
      '/o/a/approvals',
      api({
        'GET /api/v1/series': () => json(page([])),
        'GET /api/v1/bookings': () => json(page([booking()], null, { users: USERS })),
        'POST /api/v1/bookings/{booking_id}/approve': () => json(booking({ status: 'confirmed', version: 4 })),
      }),
    );
    await waitFor(() => expect(rows()).toHaveLength(1));
    fireEvent.click(within(rows()[0] as HTMLElement).getByRole('button', { name: 'Approve' }));
    await screen.findByText('Nothing waits for your approval.');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('status')));
  });

  it('declines without a body when there is no comment', async () => {
    let seen: FakeRequest | null = null;
    renderApp(
      '/o/a/approvals',
      api({
        'POST /api/v1/series/{series_id}/decline': (request) => {
          seen = request;
          return json(series({ version: 3 }));
        },
      }),
    );
    await waitFor(() => expect(rows()).toHaveLength(3));
    fireEvent.click(within(rows()[0] as HTMLElement).getByRole('button', { name: 'Decline' }));
    await waitFor(() => expect((seen as FakeRequest | null)?.params.series_id).toBe('s-1'));
    expect((seen as FakeRequest | null)?.headers.get('If-Match')).toBe('"2"');
    expect((seen as FakeRequest | null)?.body).toBeUndefined();
    expect(await screen.findByRole('status')).toBeTruthy();
  });

  it('opens an item over the list, keeps a comment typed there, and shows what was done meanwhile', async () => {
    let answer = () =>
      json(page([booking(), booking({ id: 'b-2' })], null, { users: USERS, allowed: { 'b-1': ['approve'] } }));
    const fake = api({
      'GET /api/v1/series': () => json(page([])),
      // The item's own reads ask for its bookings, not for what waits.
      'GET /api/v1/bookings': (request) => (request.query.get('approvable') ? answer() : json(page([]))),
      'GET /api/v1/resources/{resource_id}': () => json(ROOM),
      'GET /api/v1/resource-types/{resource_type_id}': () => json({ id: ROOM.resource_type_id, name: 'People' }),
      'GET /api/v1/workspaces': () => json(page([])),
    });
    renderApp('/o/a/approvals', fake);
    await waitFor(() => expect(rows()).toHaveLength(2));
    const [first] = rows() as [HTMLElement];
    const comment = within(first).getByLabelText<HTMLTextAreaElement>('Comment (optional)');
    fireEvent.change(comment, { target: { value: 'Ask Ben first' } });
    const item = within(first).getByRole('link', { name: ROOM.name });
    item.focus();
    fireEvent.click(item);
    const dialog = await screen.findByRole('dialog', { name: ROOM.name });
    // One of them is cancelled in the dialog.
    answer = () => json(page([booking()], null, { users: USERS, allowed: { 'b-1': ['approve'] } }));
    act(() => bookingChanged(null, 'b-2'));
    await waitFor(() => expect(document.querySelectorAll('li.decision')).toHaveLength(1)); // hidden under the dialog
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(comment.isConnected).toBe(true);
    expect(comment.value).toBe('Ask Ben first');
    expect(document.activeElement).toBe(item);
    // An answer that fails leaves the requests, and what was typed.
    answer = () => refused(503, 'server.unavailable');
    act(() => bookingChanged(null, 'b-2'));
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(comment.isConnected).toBe(true);
  });

  it('reads the list again when a request changed meanwhile', async () => {
    let reads = 0;
    const fake = api({
      'POST /api/v1/bookings/{booking_id}/approve': () => refused(412, 'booking.stale'),
    });
    fake.route('GET /api/v1/series', (request) => {
      if (request.query.get('limit') === String(APPROVALS_LIST_PAGE)) reads += 1; // the header's count reads them too
      return json(page([series()]));
    });
    renderApp('/o/a/approvals', fake);
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(reads).toBe(1);
    fireEvent.click(within(rows()[1] as HTMLElement).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(reads).toBe(2));
    expect((await screen.findByRole('status')).textContent).toContain('changed meanwhile');
  });

  it('shows a refusal under its row', async () => {
    renderApp(
      '/o/a/approvals',
      api({
        'POST /api/v1/bookings/{booking_id}/approve': () =>
          refused(409, 'booking.invalid_transition', { params: { from: 'cancelled', to: 'confirmed' } }),
      }),
    );
    await waitFor(() => expect(rows()).toHaveLength(3));
    const row = rows()[1] as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Approve' }));
    expect((await within(row).findByRole('alert')).textContent).toContain('cancelled');
    expect(rows()).toHaveLength(3);
  });

  it.each(['half_day', 'day'])(
    'names half a day in the way of a type of %s in words, of the workspace’s day',
    async (granularity) => {
      const span = { start: '2026-12-21T11:00:00Z', end: '2026-12-21T23:00:00Z' }; // the afternoon in Berlin
      renderApp(
        '/o/a/approvals',
        api({
          'GET /api/v1/booking-types': () => json(page([{ ...VACATION, granularity }])),
          'POST /api/v1/bookings/{booking_id}/approve': () =>
            refused(409, 'booking.overlap', { params: { resource_name: 'Alice', ...span } }),
        }),
      );
      await waitFor(() => expect(rows()).toHaveLength(3));
      const row = rows()[1] as HTMLElement;
      fireEvent.click(within(row).getByRole('button', { name: 'Approve' }));
      expect((await within(row).findByRole('alert')).textContent).toContain('(Dec 21, 2026, the afternoon)');
    },
  );

  it('says when nothing waits', async () => {
    renderApp(
      '/o/a/approvals',
      api({
        'GET /api/v1/series': () => json(page([])),
        'GET /api/v1/bookings': () => json(page([], null, { users: [] })),
      }),
    );
    expect(await screen.findByText('Nothing waits for your approval.')).toBeTruthy();
  });
});

describe('my bookings', () => {
  it('reads my bookings of the next 400 days at most, and cancels where allowed', async () => {
    let cancelled: FakeRequest | null = null;
    const fake = api({
      'GET /api/v1/bookings': () =>
        json(
          page(
            [
              booking({ status: 'confirmed' }),
              booking({ id: 'b-2', start: '2026-12-22T08:00:00Z', end: '2026-12-22T16:00:00Z' }),
            ],
            null,
            {
              users: USERS,
              allowed: { 'b-1': ['cancel'], 'b-2': [] },
            },
          ),
        ),
      'POST /api/v1/bookings/{booking_id}/cancel': (request) => {
        cancelled = request;
        return json(booking({ status: 'cancelled', version: 4 }));
      },
    });
    renderApp('/o/a/my', fake);
    await screen.findByRole('heading', { level: 1, name: 'My bookings' });
    const items = await waitFor(() => {
      // The header's menu has list items too, before the bookings are read.
      const found = within(screen.getByRole('main')).getAllByRole('listitem');
      expect(found).toHaveLength(2);
      return found;
    });
    const read = fake.requests.find((request) => request.path === '/api/v1/bookings');
    expect(read?.query.get('mine')).toBe('true');
    const from = Date.parse(read?.query.get('from') ?? '');
    const to = Date.parse(read?.query.get('to') ?? '');
    expect(to - from).toBeLessThanOrEqual(400 * 86_400_000);
    expect(to - from).toBeGreaterThan(300 * 86_400_000);
    const [first, second] = items as [HTMLElement, HTMLElement];
    expect(within(second).queryByRole('button', { name: 'Cancel booking' })).toBeNull();
    fireEvent.click(within(first).getByRole('button', { name: 'Cancel booking' }));
    fireEvent.click(within(first).getByRole('button', { name: 'Yes, cancel it' }));
    await waitFor(() => expect((cancelled as FakeRequest | null)?.params.booking_id).toBe('b-1'));
    expect((cancelled as FakeRequest | null)?.headers.get('If-Match')).toBe('"3"');
    expect(await within(first).findByText('Cancelled')).toBeTruthy();
  });

  it('show the days of a whole-day type as its workspace has them, whatever the person’s own zone', async () => {
    const days = { start: '2027-01-24T23:00:00Z', end: '2027-01-27T23:00:00Z' };
    const session = sessionOut();
    const fake = apiFor({ ...session, user: { ...session.user, time_zone: 'America/New_York' } }, undefined, {
      'GET /api/v1/workspaces': () => json(page([WORKSPACE])),
      'GET /api/v1/notices/count': () => json({ unread: 0 }),
      'GET /api/v1/booking-types': () =>
        json(
          page([
            { ...VACATION, granularity: 'half_day' },
            { ...VACATION, id: 't-2', granularity: 'any' },
          ]),
        ),
      'GET /api/v1/resources': () => json(page([ROOM])),
      'GET /api/v1/bookings': () =>
        json(
          page(
            [
              booking(days),
              booking({ ...days, id: 'b-2', booking_type_id: 't-2' }),
              booking({ id: 'b-3', start: '2027-02-08T11:00:00Z', end: '2027-02-08T23:00:00Z' }),
            ],
            null,
            { users: USERS },
          ),
        ),
    });
    renderApp('/o/a/my', fake);
    expect(await screen.findByText('Jan 25 – 27, 2027')).toBeTruthy();
    // Half a day is a half of the workspace's day.
    expect(screen.getByText('Feb 8, 2027, the afternoon')).toBeTruthy();
    expect(screen.getByText(/^Jan 24, 2027, 6:00\s?PM – Jan 27, 2027, 6:00\s?PM$/)).toBeTruthy();
  });

  it('are called what is booked, with its kind under it; the person’s own time by its kind alone', async () => {
    const of = (id: string, resource: string) =>
      booking({ id, resources: [{ ...booking().resources[0], resource_id: resource }] as never });
    renderApp(
      '/o/a/my',
      api({
        'GET /api/v1/resources': () =>
          json(page([ROOM, { ...ROOM, id: 'r-me', name: 'Alice Archer', user_id: 'u-alice' }])),
        'GET /api/v1/bookings': () =>
          json(page([of('b-room', ROOM.id), of('b-own', 'r-me'), of('b-gone', 'r-gone')], null, { users: USERS })),
      }),
    );
    await screen.findByRole('heading', { level: 1, name: 'My bookings' });
    const link = (id: string) =>
      within(screen.getByRole('main'))
        .getAllByRole('link')
        .find((item) => item.getAttribute('href') === `/o/a/my?booking=${id}`);
    await waitFor(() => expect(link('b-room')?.textContent).toBe(ROOM.name));
    expect(link('b-room')?.closest('li')?.textContent).toContain('Vacation');
    for (const id of ['b-own', 'b-gone']) expect(link(id)?.textContent, id).toBe('Vacation');
    expect(screen.getByRole('main').textContent).not.toContain('Alice Archer');
  });
});

describe('approvals waiting at a stage', () => {
  it('say of a loan that is back that it is returned, with nothing to cancel', async () => {
    const back = booking({
      id: 'b-1',
      status: 'confirmed',
      checked_out_at: '2027-01-25T09:00:00Z',
      returned_at: '2027-01-26T09:00:00Z',
    });
    renderApp(
      '/o/a/my',
      api({ 'GET /api/v1/bookings': () => json(page([back], null, { allowed: { 'b-1': ['view', 'cancel'] } })) }),
    );
    expect(await screen.findByText('Returned')).toBeTruthy();
    expect(screen.queryByText('Confirmed')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel booking' })).toBeNull();
  });

  it('says which stage each request waits at', async () => {
    const staged = {
      ...VACATION,
      approval_stages: [
        { key: 'lead', label: 'Team lead', approvers: { field: 'manager' } },
        { key: 'hr', label: 'HR', approvers: { permission: 'booking.approve' } },
      ],
    };
    renderApp(
      '/o/a/approvals',
      api({
        'GET /api/v1/booking-types': () => json(page([staged])),
        'GET /api/v1/series': () => json(page([])),
        'GET /api/v1/bookings': () =>
          json(page([booking({ approval_stage: 'hr' })], null, { users: USERS, allowed: { 'b-1': ['approve'] } })),
      }),
    );
    expect(await screen.findByText('Waiting for: HR (2 of 2)')).toBeTruthy();
  });

  it('says after the first approval whom the request waits for now, not that it is approved', async () => {
    const staged = {
      ...VACATION,
      approval_stages: [
        { key: 'lead', label: 'Team lead', approvers: { field: 'manager' } },
        { key: 'hr', label: 'HR', approvers: { permission: 'booking.approve' } },
      ],
    };
    let stage: string | null = 'lead';
    const now = () =>
      booking({ status: stage ? 'requested' : 'confirmed', approval_stage: stage, version: stage === 'lead' ? 3 : 4 });
    renderApp(
      '/o/a/approvals',
      api({
        'GET /api/v1/booking-types': () => json(page([staged])),
        'GET /api/v1/series': () => json(page([])),
        'GET /api/v1/bookings': () => json(page([now()], null, { users: USERS, allowed: { 'b-1': ['approve'] } })),
        'POST /api/v1/bookings/{booking_id}/approve': () => {
          stage = stage === 'lead' ? 'hr' : null;
          return json(now());
        },
      }),
    );
    expect(await screen.findByText('Waiting for: Team lead (1 of 2)')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText(/^Approved, now waiting for HR: Vacation for/)).toBeTruthy();
    expect(screen.queryByText(/^Approved: /)).toBeNull();
    expect(await screen.findByText('Waiting for: HR (2 of 2)')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText(/^Approved: Vacation for/)).toBeTruthy();
  });

  it('says which stage a series waits at', async () => {
    const staged = {
      ...VACATION,
      approval_stages: [
        { key: 'lead', label: 'Team lead', approvers: { field: 'manager' } },
        { key: 'hr', label: 'HR', approvers: { permission: 'booking.approve' } },
      ],
    };
    renderApp(
      '/o/a/approvals',
      api({
        'GET /api/v1/booking-types': () => json(page([staged])),
        'GET /api/v1/series': () => json(page([{ ...series(), approval_stage: 'hr' }])),
      }),
    );
    await screen.findAllByText('Waiting for: Team lead (1 of 2)'); // the bookings, at the first stage
    const row = rows().find((item) =>
      within(item).getByRole('heading', { level: 2 }).textContent?.startsWith('Series'),
    );
    expect(row && within(row).getByText('Waiting for: HR (2 of 2)')).toBeTruthy();
  });
});
