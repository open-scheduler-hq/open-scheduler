import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { booking, page, ROOM, series, VACATION, WORKSPACE } from './bookings';
import { EQUIPMENT_WORKSPACE, equipmentBooking, equipmentWorld, ITEMS } from './equipment';
import { type FakeRequest, type Handler, json, refused } from './fake-api';
import { ALLOCATIONS, PLANNING_WORKSPACE, planningWorld } from './planning';
import { apiFor, renderApp, sessionOut } from './render';
import { expectInFoot } from './ways-out';

const ZONE = process.env.TZ;
afterEach(() => {
  process.env.TZ = ZONE;
});

function api(routes: Parameters<typeof apiFor>[2] = {}) {
  return apiFor(sessionOut(), undefined, {
    'GET /api/v1/workspaces': () => json(page([WORKSPACE], null, { actions: { 'w-1': ['book'] } })),
    'GET /api/v1/notices/count': () => json({ unread: 0 }),
    'GET /api/v1/booking-types': () => json(page([VACATION])),
    'GET /api/v1/resources': () => json(page([ROOM])),
    'GET /api/v1/bookings/{booking_id}': () => json(booking()),
    'GET /api/v1/bookings': () =>
      json(page([booking()], null, { allowed: { 'b-1': ['approve', 'cancel'] }, users: [] })),
    'GET /api/v1/bookings/{booking_id}/history': () =>
      json(
        page([
          {
            id: 'h-1',
            booking_id: 'b-1',
            status: 'requested',
            comment: null,
            user_id: 'u-bob',
            created_at: '2026-12-01T09:00:00Z',
          },
          {
            id: 'h-2',
            booking_id: 'b-1',
            status: 'confirmed',
            comment: 'Enjoy',
            user_id: 'u-alice',
            created_at: '2026-12-02T09:00:00Z',
          },
        ]),
      ),
    'GET /api/v1/series/{series_id}': () => json(series({ allowed: ['approve', 'cancel'] })),
    ...routes,
  });
}

describe("a booking's page", () => {
  it('shows the booking, its history and a link to its workspace at its date', async () => {
    renderApp('/o/a/bookings/b-1', api());
    expect(await screen.findByRole('heading', { level: 1, name: 'Alice' })).toBeTruthy();
    const comment = await screen.findByText('Enjoy');
    expect(comment.closest('blockquote')).toBeTruthy(); // somebody's own words
    // A list without its numbers: Safari reads it as one only when it says so.
    expect(comment.closest('ol')?.getAttribute('role')).toBe('list');
    expect(screen.getByText('Requested')).toBeTruthy();
    expect(within(screen.getByRole('main')).getByRole('link', { name: 'Team' }).getAttribute('href')).toBe(
      '/o/a/w/w-1?view=timeline&date=2026-12-21',
    );
    expect(screen.getByRole('button', { name: 'Approve' })).toBeTruthy();
  });

  it('is titled by what is booked, with its kind under it and beside it in the tab', async () => {
    renderApp('/o/a/bookings/b-1', api());
    const title = await screen.findByRole('heading', { level: 1, name: 'Alice' });
    expect(title.nextElementSibling?.textContent).toBe('Vacation');
    await waitFor(() => expect(document.title).toMatch(/^Alice · Vacation · /));
  });

  it('names up to three things in its title, and counts those after two of more', async () => {
    const things = ['Camera', 'Tripod', 'Lamp', 'Lens'].map((name, index) => ({ ...ROOM, id: `r-${index}`, name }));
    const of = (count: number) =>
      api({
        'GET /api/v1/resources': () => json(page(things)),
        'GET /api/v1/bookings/{booking_id}': () =>
          json({
            ...booking(),
            resources: things.slice(0, count).map((thing) => ({ resource_id: thing.id, amount: 1 })),
          }),
      });
    const three = renderApp('/o/a/bookings/b-1', of(3));
    expect(await screen.findByRole('heading', { level: 1, name: 'Camera, Tripod, Lamp' })).toBeTruthy();
    three.unmount();
    renderApp('/o/a/bookings/b-1', of(4));
    expect(await screen.findByRole('heading', { level: 1, name: 'Camera, Tripod and 2 more' })).toBeTruthy();
  });

  it('is titled by its kind to the person it is about, as in My bookings; a series’ page too', async () => {
    const own = () => json(page([{ ...ROOM, user_id: 'u-alice' }]));
    for (const path of ['bookings/b-1', 'series/s-1']) {
      const view = renderApp(`/o/a/${path}`, api({ 'GET /api/v1/resources': own }));
      const title = await screen.findByRole('heading', { level: 1, name: 'Vacation' });
      expect(title.nextElementSibling).toBeNull();
      await waitFor(() => expect(document.title).toMatch(/^Vacation · /));
      // Whose it is stands among its facts.
      expect(screen.getByRole('link', { name: 'Alice' })).toBeTruthy();
      view.unmount();
    }
  });

  it('is titled by its kind where the names of what is booked aren’t known', async () => {
    renderApp('/o/a/bookings/b-1', api({ 'GET /api/v1/resources': () => json(page([])) }));
    const title = await screen.findByRole('heading', { level: 1, name: 'Vacation' });
    expect(title.nextElementSibling).toBeNull();
    await waitFor(() => expect(document.title).toMatch(/^Vacation · /));
  });

  it('marks a tentative booking beside its status', async () => {
    renderApp(
      '/o/a/bookings/b-1',
      api({ 'GET /api/v1/bookings/{booking_id}': () => json({ ...booking(), tentative: true }) }),
    );
    expect(await screen.findByText('Tentative')).toBeTruthy();
  });

  it('marks nothing for a firm booking', async () => {
    renderApp('/o/a/bookings/b-1', api());
    await screen.findByText('Requested');
    expect(screen.queryByText('Tentative')).toBeNull();
  });

  it('links each resource to its details', async () => {
    renderApp('/o/a/bookings/b-1', api());
    const link = await screen.findByRole('link', { name: 'Alice' });
    expect(link.getAttribute('href')).toBe('/o/a/bookings/b-1?resource=r-1');
  });

  it('approves it with its version', async () => {
    let seen: FakeRequest | null = null;
    renderApp(
      '/o/a/bookings/b-1',
      api({
        'POST /api/v1/bookings/{booking_id}/approve': (request) => {
          seen = request;
          return json(booking({ status: 'confirmed', version: 4 }));
        },
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    await waitFor(() => expect((seen as FakeRequest | null)?.headers.get('If-Match')).toBe('"3"'));
    expect(await screen.findByText('Confirmed')).toBeTruthy();
  });

  it('offers only what the person may do: the requester cancels, and neither approves nor declines', async () => {
    const requester = api({
      'GET /api/v1/bookings': () => json(page([booking()], null, { allowed: { 'b-1': ['cancel'] }, users: [] })),
    });
    renderApp('/o/a/bookings/b-1', requester);
    expect(await screen.findByRole('button', { name: 'Cancel booking' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Decline' })).toBeNull();
    const around = requester.requests.find((request) => request.path === '/api/v1/bookings');
    expect(around?.query.get('include')).toBe('allowed,users');
  });

  it('offers no decision when what the person may do is unknown (the list around it refused)', async () => {
    renderApp('/o/a/bookings/b-1', api({ 'GET /api/v1/bookings': () => refused(403, 'forbidden') }));
    expect(await screen.findByRole('button', { name: 'Cancel booking' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  it("says when the person can't see it", async () => {
    renderApp('/o/a/bookings/b-1', api({ 'GET /api/v1/bookings/{booking_id}': () => refused(403, 'forbidden') }));
    expect(await screen.findByText("You can't see this booking.")).toBeTruthy();
    const title = screen.getByRole('heading', { level: 1, name: 'Booking' });
    expect(title.nextElementSibling).toBeNull();
    await waitFor(() => expect(document.title).toMatch(/^Booking · /));
  });

  it("says when it doesn't exist", async () => {
    renderApp('/o/a/bookings/b-1', api({ 'GET /api/v1/bookings/{booking_id}': () => refused(404, 'not_found') }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeTruthy();
  });
});

describe('while the booking is read again after a decision', () => {
  it.each(['Approve', 'Decline', 'Cancel booking'])(
    '“%s” waits for that read: a stage is decided once',
    async (name) => {
      let next = () => {};
      const waits = new Promise<void>((done) => {
        next = done;
      });
      let version = 3;
      const world = api({
        'GET /api/v1/bookings/{booking_id}': async () => {
          if (version > 3) await waits;
          return json({ ...booking(), version });
        },
        'POST /api/v1/bookings/{booking_id}/approve': () => {
          version = 4;
          return json({ ...booking(), version });
        },
      });
      renderApp('/o/a/bookings/b-1', world);
      fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
      await waitFor(() => expect(version).toBe(4));
      const button = () => screen.getByRole<HTMLButtonElement>('button', { name });
      // What the reader may do now comes with it. A second press, as a double click's, decides nothing.
      await new Promise((done) => setTimeout(done, 50));
      expect(button().disabled).toBe(true);
      fireEvent.click(button());
      next();
      await waitFor(() => expect(button().disabled).toBe(false));
      expect(world.requests.filter((request) => request.path.endsWith('/approve'))).toHaveLength(1);
    },
  );
});

describe('approval in stages', () => {
  const STAGED = {
    ...VACATION,
    approval_stages: [
      { key: 'lead', label: 'Team lead', approvers: { field: 'manager' } },
      { key: 'hr', label: 'HR', approvers: { permission: 'booking.approve' } },
    ],
  };
  const entry = (id: string, extra: Record<string, unknown>) => ({
    id,
    booking_id: 'b-1',
    comment: null,
    created_at: '2026-12-01T09:00:00Z',
    ...extra,
  });

  it('says whom the request waits for, and after an approval whom it waits for now', async () => {
    let stage = 'lead';
    const now = () => booking({ approval_stage: stage, version: stage === 'lead' ? 3 : 4 });
    renderApp(
      '/o/a/bookings/b-1',
      api({
        'GET /api/v1/booking-types': () => json(page([STAGED])),
        'GET /api/v1/bookings': () => json(page([now()], null, { allowed: { 'b-1': ['approve'] }, users: [] })),
        'POST /api/v1/bookings/{booking_id}/approve': () => {
          stage = 'hr';
          return json(now());
        },
      }),
    );
    expect(await screen.findByText('Waiting for: Team lead (1 of 2)')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('Approved, now waiting for HR.')).toBeTruthy();
    expect(await screen.findByText('Waiting for: HR (2 of 2)')).toBeTruthy();
  });

  it('says who approved which stage, and for whom a substitute acted', async () => {
    renderApp(
      '/o/a/bookings/b-1',
      api({
        'GET /api/v1/booking-types': () => json(page([STAGED])),
        // The history names the people who acted, whom the booking's own people don't include.
        'GET /api/v1/bookings/{booking_id}/history': (request) =>
          json(
            page(
              [
                entry('h-1', { status: 'requested', user_id: 'u-bob' }),
                entry('h-2', { status: 'requested', user_id: 'u-carol', stage: 'lead' }),
                entry('h-3', { status: 'confirmed', user_id: 'u-ed', stage: 'hr', on_behalf_of: 'u-dana' }),
              ],
              null,
              request.query.get('include') === 'users'
                ? {
                    users: [
                      { id: 'u-carol', display_name: 'Carol' },
                      { id: 'u-dana', display_name: 'Dana' },
                      { id: 'u-ed', display_name: 'Ed' },
                    ],
                  }
                : {},
            ),
          ),
      }),
    );
    expect(await screen.findByText(/Carol approved Team lead/)).toBeTruthy();
    expect(screen.getByText(/Ed approved HR/).textContent).toContain('for Dana');
  });
});

describe('the history of a type without stages', () => {
  it('says the plain status, never the implicit stage “approval”', async () => {
    renderApp(
      '/o/a/bookings/b-1',
      api({
        'GET /api/v1/bookings/{booking_id}/history': () =>
          json(
            page(
              [
                {
                  id: 'h-1',
                  booking_id: 'b-1',
                  status: 'confirmed',
                  user_id: 'u-carol',
                  stage: 'approval',
                  comment: null,
                  created_at: '2026-12-01T09:00:00Z',
                },
              ],
              null,
              { users: [{ id: 'u-carol', display_name: 'Carol' }] },
            ),
          ),
      }),
    );
    expect(await screen.findByText('Carol: Confirmed')).toBeTruthy();
    expect(screen.queryByText(/approved approval/)).toBeNull();
  });
});

describe("a series' page", () => {
  it('shows its rule in words and cancels it', async () => {
    let seen: FakeRequest | null = null;
    renderApp(
      '/o/a/series/s-1',
      api({
        'POST /api/v1/series/{series_id}/cancel': (request) => {
          seen = request;
          return json(series({ version: 3 }));
        },
      }),
    );
    expect(await screen.findByText('Every week on Monday, 4 times')).toBeTruthy();
    const title = screen.getByRole('heading', { level: 1, name: 'Alice' });
    expect(title.nextElementSibling?.textContent).toBe('Vacation');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel series' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, cancel it' }));
    await waitFor(() => expect((seen as FakeRequest | null)?.headers.get('If-Match')).toBe('"2"'));
  });

  it.each([
    ['a date still waits', 'approval', ['Cancel series', 'Decline', 'Approve']],
    ['none waits', null, ['Cancel series']],
  ])('offers to decide it while %s', async (_, approval_stage, offered) => {
    renderApp(
      '/o/a/series/s-1',
      api({
        'GET /api/v1/series/{series_id}': () => json(series({ allowed: ['approve', 'cancel'], approval_stage })),
      }),
    );
    await screen.findByRole('button', { name: 'Cancel series' });
    const shown = ['Cancel series', 'Decline', 'Approve'].filter((name) => screen.queryByRole('button', { name }));
    expect(shown).toEqual(offered);
  });

  it('says after an approval whom it waits for now, and which stage it waits at', async () => {
    let approval_stage: string | null = 'lead';
    const stages = [
      { key: 'lead', label: 'Team lead', approvers: { field: 'manager' } },
      { key: 'hr', label: 'HR', approvers: { permission: 'booking.approve' } },
    ];
    renderApp(
      '/o/a/series/s-1',
      api({
        'GET /api/v1/booking-types': () => json(page([{ ...VACATION, approval_stages: stages }])),
        'GET /api/v1/series/{series_id}': () => json(series({ allowed: ['approve'], approval_stage })),
        'POST /api/v1/series/{series_id}/approve': () => {
          approval_stage = approval_stage === 'lead' ? 'hr' : null;
          return json(series({ approval_stage, version: 3 }));
        },
      }),
    );
    expect(await screen.findByText('Waiting for: Team lead (1 of 2)')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('Approved, now waiting for HR.')).toBeTruthy();
    expect(await screen.findByText('Waiting for: HR (2 of 2)')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('The series was approved.')).toBeTruthy();
  });

  it('shows a rule it has no words for as the rule', async () => {
    renderApp(
      '/o/a/series/s-1',
      api({ 'GET /api/v1/series/{series_id}': () => json(series({ rule: 'FREQ=YEARLY;COUNT=3' })) }),
    );
    expect(await screen.findByText('FREQ=YEARLY;COUNT=3')).toBeTruthy();
  });
});

describe('handover on a booking’s page', () => {
  const LOAN = { ...VACATION, handover: 'staff' };
  const people = { users: [{ id: 'u-carol', display_name: 'Carol' }] };
  const out = booking({
    status: 'confirmed',
    checked_out_at: '2026-12-21T08:05:00Z',
    checked_out_by: 'u-carol',
    returned_at: null,
    returned_by: null,
    overdue: false,
    end: '2999-12-21T16:00:00Z',
  });
  const loanApi = (shown: Record<string, unknown>, allowed: string[], routes: Parameters<typeof apiFor>[2] = {}) =>
    api({
      'GET /api/v1/booking-types': () => json(page([LOAN])),
      'GET /api/v1/bookings/{booking_id}': () => json(shown),
      'GET /api/v1/bookings': () => json(page([shown], null, { allowed: { 'b-1': allowed }, ...people })),
      'GET /api/v1/bookings/{booking_id}/history': () =>
        json(
          page(
            [
              {
                id: 'h-9',
                booking_id: 'b-1',
                status: 'confirmed',
                comment: 'Charger included',
                user_id: 'u-carol',
                created_at: '2026-12-21T08:05:00Z',
                handover: 'check_out',
              },
            ],
            null,
            people,
          ),
        ),
      ...routes,
    });

  it('says it is checked out, when and by whom, and names the check-out in the history', async () => {
    renderApp('/o/a/bookings/b-1', loanApi(out, []));
    expect(await screen.findByText(/^Checked out .* by Carol$/)).toBeTruthy();
    expect(screen.getByText(/Carol checked it out/)).toBeTruthy();
    expect(screen.getByText('Charger included')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Return' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Check out' })).toBeNull();
  });

  it('checks it out only when allowed, with its version and a comment', async () => {
    let seen: FakeRequest | null = null;
    const soon = new Date(Date.now() + 3_600_000).toISOString();
    const ready = booking({
      status: 'confirmed',
      start: soon,
      end: '2999-12-21T16:00:00Z',
      checked_out_at: null,
      checked_out_by: null,
      overdue: false,
    });
    renderApp(
      '/o/a/bookings/b-1',
      loanApi(ready, ['check_out', 'cancel'], {
        'POST /api/v1/bookings/{booking_id}/check-out': (request) => {
          seen = request;
          return json(out);
        },
      }),
    );
    fireEvent.click(await screen.findByText('Add a comment'));
    fireEvent.change(screen.getAllByLabelText('Comment (optional)').at(-1) as HTMLElement, {
      target: { value: 'Charger included' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Check out' }));
    await waitFor(() => expect((seen as FakeRequest | null)?.body).toEqual({ comment: 'Charger included' }));
    expect((seen as FakeRequest | null)?.headers.get('If-Match')).toBe('"3"');
    expect(screen.queryByLabelText(/End the booking now/)).toBeNull();
  });

  it('offers Return after checking out, without leaving the page', async () => {
    const soon = new Date(Date.now() + 3_600_000).toISOString();
    let shown: Record<string, unknown> = booking({ status: 'confirmed', start: soon, end: '2999-12-21T16:00:00Z' });
    let allowed = ['check_out'];
    renderApp(
      '/o/a/bookings/b-1',
      api({
        'GET /api/v1/booking-types': () => json(page([LOAN])),
        'GET /api/v1/bookings/{booking_id}': () => json(shown),
        'GET /api/v1/bookings': () => json(page([shown], null, { allowed: { 'b-1': allowed }, ...people })),
        'POST /api/v1/bookings/{booking_id}/check-out': () => {
          shown = { ...shown, checked_out_at: '2026-12-21T08:05:00Z', checked_out_by: 'u-carol', version: 4 };
          allowed = ['return'];
          return json(shown);
        },
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Check out' }));
    expect(await screen.findByRole('button', { name: 'Return' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Check out' })).toBeNull();
  });

  it('offers Check out only from a day before the start', async () => {
    const later = booking({ status: 'confirmed', start: '2999-12-21T08:00:00Z', end: '2999-12-21T16:00:00Z' });
    renderApp('/o/a/bookings/b-1', loanApi(later, ['check_out', 'cancel']));
    expect(await screen.findByRole('button', { name: 'Cancel booking' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Check out' })).toBeNull();
  });

  it('returns it early with release, which it offers only before the end', async () => {
    let seen: FakeRequest | null = null;
    renderApp(
      '/o/a/bookings/b-1',
      loanApi(out, ['return'], {
        'POST /api/v1/bookings/{booking_id}/return': (request) => {
          seen = request;
          return json({ ...out, returned_at: '2026-12-21T09:00:00Z', returned_by: 'u-carol', version: 5 });
        },
      }),
    );
    fireEvent.click(await screen.findByLabelText(/End the booking now/));
    fireEvent.click(screen.getByRole('button', { name: 'Return' }));
    await waitFor(() => expect((seen as FakeRequest | null)?.body).toEqual({ release: true }));
    expect(await screen.findByText(/^Returned .* by Carol$/)).toBeTruthy();
  });

  it('says when a loan is overdue, and offers no release past its end', async () => {
    const late = { ...out, end: '2026-12-21T16:00:00Z', overdue: true };
    renderApp('/o/a/bookings/b-1', loanApi(late, ['return']));
    expect(await screen.findByText(/^Overdue: it was due back /)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Return' })).toBeTruthy();
    expect(screen.queryByLabelText(/End the booking now/)).toBeNull();
  });
});

describe('a product’s booking', () => {
  const pageOf = (item: { id: string }) => ({
    'GET /api/v1/bookings/{booking_id}': () => json(item),
    'GET /api/v1/bookings/{booking_id}/history': () =>
      json({
        items: [
          { id: 'h-1', booking_id: item.id, status: 'confirmed', user_id: null, created_at: '2027-03-01T23:30:00Z' },
        ],
        next_cursor: null,
        users: [],
      }),
  });
  const zoneReads = (api: { requests: FakeRequest[] }, workspace: string) =>
    api.requests.filter((request) => request.path === `/api/v1/workspaces/${workspace}`);
  const historyTime = () =>
    (screen.getByRole('heading', { level: 2, name: 'History' }).closest('section') as HTMLElement).querySelector('time')
      ?.textContent;

  it('shows an Equipment booking’s times and history in Equipment’s zone, not the browser’s', async () => {
    process.env.TZ = 'America/Los_Angeles';
    const item = equipmentBooking({ id: 'b-loan' }); // 10 to 11 on 22 March in Berlin; 2 to 3 AM in Los Angeles
    const api = equipmentWorld({ more: pageOf(item) });
    renderApp('/o/a/bookings/b-loan', api);
    expect(await screen.findByText(/^Mar 22, 2027, 10:00\s–\s11:00\sAM$/)).toBeTruthy();
    expect(historyTime()).toMatch(/^Mar 2, 2027, 12:30\sAM$/);
    expect(zoneReads(api, EQUIPMENT_WORKSPACE)).toHaveLength(1);
  });

  it('shows a Planning allocation’s days and history in Planning’s zone, not the browser’s', async () => {
    process.env.TZ = 'Asia/Tokyo';
    const [item] = ALLOCATIONS as [(typeof ALLOCATIONS)[number]]; // 8 to 12 March, whole days in Berlin
    const api = planningWorld({ more: pageOf(item) });
    renderApp(`/o/a/bookings/${item.id}`, api);
    expect(await screen.findByText(/^Mar 8\s–\s12, 2027$/)).toBeTruthy();
    expect(historyTime()).toMatch(/^Mar 2, 2027, 12:30\sAM$/);
    expect(zoneReads(api, PLANNING_WORKSPACE)).toHaveLength(1);
  });

  it('names the product’s zone to a reader in another one, as an item’s page does', async () => {
    process.env.TZ = 'America/Los_Angeles';
    renderApp('/o/a/bookings/b-loan', equipmentWorld({ more: pageOf(equipmentBooking({ id: 'b-loan' })) }));
    expect(await screen.findByText(/^Mar 22, 2027, 10:00\s–\s11:00\sAM$/)).toBeTruthy();
    expect(screen.getByText('Times here are in Europe/Berlin time.')).toBeTruthy();
  });

  it('names it for every product: a Planning allocation’s page, in German', async () => {
    process.env.TZ = 'Asia/Tokyo';
    const [item] = ALLOCATIONS as [(typeof ALLOCATIONS)[number]];
    renderApp(`/o/a/bookings/${item.id}`, planningWorld({ language: 'de', more: pageOf(item) }));
    expect(await screen.findByText('Die Zeiten hier gelten in der Zeitzone Europe/Berlin.')).toBeTruthy();
  });

  it('names no zone to a reader in the product’s own', async () => {
    process.env.TZ = 'Europe/Berlin';
    renderApp('/o/a/bookings/b-loan', equipmentWorld({ more: pageOf(equipmentBooking({ id: 'b-loan' })) }));
    expect(await screen.findByText(/^Mar 22, 2027, 10:00\s–\s11:00\sAM$/)).toBeTruthy();
    expect(screen.queryByText(/Times here are in/)).toBeNull();
  });

  it('reads no zone for a workspace without a product: its times stay in the viewer’s', async () => {
    process.env.TZ = 'Asia/Tokyo';
    const plain = api();
    renderApp('/o/a/bookings/b-1', plain);
    expect(await screen.findByText('Enjoy')).toBeTruthy();
    expect(zoneReads(plain, WORKSPACE.id)).toEqual([]);
    expect(historyTime()).toMatch(/^Dec 1, 2026, 6:00\sPM$/); // 09:00 UTC in Tokyo
    expect(screen.queryByText(/Times here are in/)).toBeNull();
  });

  const editable = (item: ReturnType<typeof equipmentBooking>, more: Record<string, Handler> = {}) =>
    equipmentWorld({
      more: {
        ...pageOf(item),
        'GET /api/v1/bookings': () =>
          json({ items: [item], next_cursor: null, allowed: { [item.id]: ['update', 'cancel'] }, users: [] }),
        ...more,
      },
    });

  const ADA = [{ resource_id: 'r-ada', amount: 1 }];

  it('offers to change an Equipment booking in Equipment’s form', async () => {
    const item = equipmentBooking({ id: 'b-loan', booking_type_id: 'bt-room', resources: ADA });
    let now = item;
    const api = editable(item, {
      'GET /api/v1/bookings/{booking_id}': () => json(now),
      'GET /api/v1/resources/{resource_id}': () => json(ITEMS[2]),
      'PATCH /api/v1/bookings/{booking_id}': (request) => {
        const answer = { ...item, ...(request.body as object), version: 2 };
        if (request.query.get('dry_run') !== 'true') now = answer;
        return json(answer);
      },
    });
    renderApp('/o/a/bookings/b-loan', api);
    fireEvent.click(await screen.findByRole('button', { name: 'Change' }));
    const form = within(await screen.findByRole('dialog', { name: 'Change booking' }));
    fireEvent.change(form.getByLabelText('Day'), { target: { value: '2027-03-23' } });
    fireEvent.click(form.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Changed.')).toBeTruthy();
    expect(await screen.findByText(/^Mar 23, 2027, 10:00\s–\s11:00\sAM$/)).toBeTruthy();
  });

  it('says why when what that form needs can’t be read, and opens it once it can', async () => {
    const item = equipmentBooking({ id: 'b-loan', booking_type_id: 'bt-room', resources: ADA });
    const api = editable(item, { 'GET /api/v1/resources/{resource_id}': () => refused(500, 'internal') });
    renderApp('/o/a/bookings/b-loan', api);
    fireEvent.click(await screen.findByRole('button', { name: 'Change' }));
    const dialog = await screen.findByRole('dialog', { name: 'Change booking' });
    expect(within(dialog).getByRole('alert')).toBeTruthy();
    expectInFoot(dialog, 'Cancel');
    api.route('GET /api/v1/resources/{resource_id}', () => json(ITEMS[2]));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Try again' }));
    // It stays while it is read again.
    expect(dialog.isConnected).toBe(true);
    expect(await screen.findByLabelText('Day')).toBeTruthy();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
  });

  it.each([
    ['cancelled', { status: 'cancelled' }],
    ['declined', { status: 'declined' }],
    ['returned', { checked_out_at: '2027-03-22T09:00:00Z', returned_at: '2027-03-22T09:40:00Z' }],
  ] as const)('offers no change of a booking that is %s', async (_, how) => {
    const item = equipmentBooking({ id: 'b-1', booking_type_id: 'bt-room', resources: ADA, ...how });
    const api = editable(item);
    renderApp('/o/a/bookings/b-1', api);
    expect(await screen.findByRole('heading', { level: 1, name: 'Room Ada' })).toBeTruthy();
    await waitFor(() => expect(api.requests.some((request) => request.path === '/api/v1/bookings')).toBe(true));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(screen.queryByRole('button', { name: 'Change' })).toBeNull();
  });

  it('offers no change of an item out of service, of a series, or of several items', async () => {
    for (const [item, words] of [
      [equipmentBooking({ id: 'b-out', booking_type_id: 'bt-maintenance', booked_for: null }), 'Microscope'],
      [equipmentBooking({ id: 'b-series', series_id: 's-1' }), 'Microscope'],
      [
        equipmentBooking({ id: 'b-two', resources: [...ADA, { resource_id: 'r-laptop', amount: 1 }] }),
        'Room Ada, Laptop',
      ],
    ] as const) {
      const api = editable(item);
      const view = renderApp(`/o/a/bookings/${item.id}`, api);
      expect(await screen.findByRole('heading', { level: 1, name: words })).toBeTruthy();
      expect(await screen.findByRole('button', { name: 'Cancel booking' })).toBeTruthy();
      await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
      expect(screen.queryByRole('button', { name: 'Change' })).toBeNull();
      view.unmount();
    }
  });
});
