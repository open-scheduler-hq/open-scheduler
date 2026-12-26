/** Leave's Approvals (M10 spec §5.3): this product's requests, each with who else in the team is away then. */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { windowsOf } from '../src/products/leave/approvals';
import { json, refused } from './fake-api';
import { expectLeaveWords, HR, LEAVE_WORKSPACE, type LeaveWorld, leave, leaveWorld } from './leave';
import { renderApp } from './render';

vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => () => <div data-testid={name} />;
  return { Timeline: view('timeline'), BookingList: view('list'), BookingForm: view('form'), Balances: view('b') };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div data-testid="calendar" /> }));

const ALICE = leave('p-alice', '2027-01-17T23:00:00Z', '2027-01-20T11:00:00Z', {
  id: 'b-alice',
  status: 'requested',
  approval_stage: 'manager',
  description: 'Skiing',
  version: 3,
});
/** HR recorded it for Cleo, who has no account. */
const CLEO = leave('p-cleo', '2027-02-07T23:00:00Z', '2027-02-08T23:00:00Z', {
  id: 'b-cleo',
  status: 'requested',
  approval_stage: 'hr',
  created_by: 'u-hana',
  booked_for: null,
});
const AWAY = {
  bookings: [
    leave('p-ben', '2027-01-18T23:00:00Z', '2027-01-21T23:00:00Z', { status: 'requested' }),
    leave('p-dan', '2027-01-18T23:00:00Z', '2027-01-21T23:00:00Z'),
    ALICE,
  ],
};

function world(items = [CLEO, ALICE], options: LeaveWorld = {}) {
  return leaveWorld({
    held: HR,
    timeline: AWAY,
    ...options,
    more: {
      'GET /api/v1/bookings': () =>
        json({
          items,
          next_cursor: null,
          allowed: {},
          users: [
            { id: 'u-alice', display_name: 'Alice A.' },
            { id: 'u-hana', display_name: 'Hana HR' },
          ],
        }),
      ...options.more,
    },
  });
}

const row = async (name: string) =>
  within((await screen.findByRole('heading', { level: 2, name })).closest('li') as HTMLElement);

const ZONE = process.env.TZ;

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  process.env.TZ = ZONE;
  vi.useRealTimers();
});

describe('windowsOf', () => {
  const at = (start: string, end: string) => ({ start, end });
  it('groups what fits 400 days together, by start', () => {
    const [a, b, c] = [
      at('2027-01-01T00:00:00Z', '2027-01-05T00:00:00Z'),
      at('2027-06-01T00:00:00Z', '2027-06-05T00:00:00Z'),
      at('2028-06-01T00:00:00Z', '2028-06-05T00:00:00Z'),
    ];
    expect(windowsOf([c, a, b])).toEqual([
      { start: a.start, end: b.end },
      { start: c.start, end: c.end },
    ]);
    expect(windowsOf([])).toEqual([]);
  });

  it('keeps a longer one that starts earlier whole', () => {
    const long = at('2027-01-01T00:00:00Z', '2027-09-01T00:00:00Z');
    const short = at('2027-02-01T00:00:00Z', '2027-02-02T00:00:00Z');
    expect(windowsOf([long, short])).toEqual([{ start: long.start, end: long.end }]);
  });
});

describe('Approvals', () => {
  it('asks only for this product’s requests, and says who else in the team is away then', async () => {
    const api = world();
    renderApp('/o/a/leave/approvals', api);
    const alice = await row('Vacation for Alice');
    expect(alice.getByText(/Jan 18.*20, 2027, to midday/)).toBeTruthy();
    expect(alice.getByText('Skiing')).toBeTruthy();
    expect(alice.getByText('Waiting for: Manager (1 of 2)')).toBeTruthy();
    const also = await alice.findByRole('list', { name: 'Also away then' });
    // Ben is in Alice's team; Dan is in none, and Alice's own request isn't "someone else".
    expect(
      within(also)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Ben, Vacation, until Jan 21 (requested)']);
    // The page's lists, of bookings and of series; the header's count is of the whole organization.
    const asked = api.requests.filter(
      (request) => request.query.get('approvable') === 'true' && request.query.get('limit') === '200',
    );
    expect(asked.map((request) => request.path).sort()).toEqual(['/api/v1/bookings', '/api/v1/series']);
    expect(asked.every((request) => request.query.get('workspace_id') === LEAVE_WORKSPACE)).toBe(true);
    expect(api.requests.filter((request) => request.path.endsWith('/timeline'))).toHaveLength(1);
    expectLeaveWords(screen.getByRole('main'));
  });

  it('names the person whose leave it is, not HR who recorded it', async () => {
    renderApp('/o/a/leave/approvals', world());
    const cleo = await row('Vacation for Cleo');
    expect(await cleo.findByText('Nobody else in the team.')).toBeTruthy();
    expect(screen.queryByText(/Hana/)).toBeNull();
  });

  it('shows a colleague’s private leave as “Away”', async () => {
    const block = { id: 'x', resources: [{ resource_id: 'p-ben', amount: 1 }], start: ALICE.start, end: ALICE.end };
    renderApp(
      '/o/a/leave/approvals',
      world([ALICE], { timeline: { private_bookings: [{ ...block, label: 'Away' }] as never } }),
    );
    expect(await (await row('Vacation for Alice')).findByText('Ben, Away, until Jan 20')).toBeTruthy();
  });

  it('keeps the buttons when the calendar can’t be read', async () => {
    const api = world([ALICE], {
      more: { 'GET /api/v1/workspaces/{workspace_id}/timeline': () => refused(500, 'internal') },
    });
    renderApp('/o/a/leave/approvals', api);
    const alice = await row('Vacation for Alice');
    await waitFor(() => expect(api.requests.some((request) => request.path.endsWith('/timeline'))).toBe(true));
    expect(alice.getByRole('button', { name: 'Approve' })).toBeTruthy();
    expect(alice.queryByText('Also away then')).toBeNull();
  });

  it('approves with a comment, says so, and moves the focus to the next request', async () => {
    const api = world(undefined, {
      more: { 'POST /api/v1/bookings/{booking_id}/approve': () => json({ ...ALICE, status: 'confirmed' }) },
    });
    renderApp('/o/a/leave/approvals', api);
    const alice = await row('Vacation for Alice');
    fireEvent.change(alice.getByLabelText('Comment (optional)'), { target: { value: 'Enjoy' } });
    fireEvent.click(alice.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('Approved: Vacation for Alice')).toBeTruthy();
    const sent = api.requests.find((request) => request.path.endsWith('/approve'));
    expect(sent?.body).toEqual({ comment: 'Enjoy' });
    expect(sent?.headers.get('if-match')).toBe('"3"');
    const cleo = await row('Vacation for Cleo');
    await waitFor(() => expect(document.activeElement).toBe(cleo.getByRole('button', { name: 'Approve' })));
  });

  it('shows a request again when its next step is the same person’s', async () => {
    let answer: typeof CLEO = { ...CLEO, approval_stage: 'manager' };
    const api = world([], {
      more: {
        'GET /api/v1/bookings': () => json({ items: [answer, ALICE], next_cursor: null, allowed: {}, users: [] }),
        'POST /api/v1/bookings/{booking_id}/approve': () => {
          answer = { ...CLEO, version: 2 };
          return json(answer);
        },
      },
    });
    renderApp('/o/a/leave/approvals', api);
    const first = await row('Vacation for Cleo');
    expect(first.getByText('Waiting for: Manager (1 of 2)')).toBeTruthy();
    fireEvent.click(first.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('Approved: Vacation for Cleo')).toBeTruthy();
    expect(await (await row('Vacation for Cleo')).findByText('Waiting for: HR (2 of 2)')).toBeTruthy();
    fireEvent.click((await row('Vacation for Cleo')).getByRole('button', { name: 'Approve' }));
    await waitFor(() =>
      expect(
        api.requests
          .filter((request) => request.path.endsWith('/approve'))
          .at(-1)
          ?.headers.get('if-match'),
      ).toBe('"2"'),
    );
  });

  it('says when nothing waits, in German', async () => {
    renderApp('/o/a/leave/approvals', world([], { language: 'de' }));
    expect(await screen.findByText('Nichts wartet auf Ihre Genehmigung.')).toBeTruthy();
    expectLeaveWords(screen.getByRole('main'));
  });
});

describe('a leave’s own page', () => {
  const pageOf = (item: typeof ALICE, language: 'en' | 'de' = 'en') =>
    world([item], {
      language,
      more: {
        'GET /api/v1/bookings/{booking_id}': () => json(item),
        'GET /api/v1/bookings/{booking_id}/history': () => json({ items: [], next_cursor: null, users: [] }),
      },
    });

  it.each(['en', 'de'] as const)('speaks of leave and its person (%s)', async (language) => {
    renderApp('/o/a/bookings/b-cleo', pageOf(CLEO, language));
    const title = await screen.findByRole('heading', { level: 1, name: 'Cleo' });
    expect(title.nextElementSibling?.textContent).toBe('Vacation');
    const link = await screen.findByRole('link', { name: 'Cleo' });
    expect(link.closest('dd')?.previousElementSibling?.textContent).toBe('Person');
    expect(screen.getByRole('main').textContent).not.toMatch(/Hana/);
    expectLeaveWords(screen.getByRole('main'));
  });

  it('leaves another workspace’s booking page as it is', async () => {
    renderApp('/o/a/bookings/b-alice', pageOf({ ...ALICE, workspace_id: 'w-other' }));
    expect(await screen.findByText('Workspace')).toBeTruthy();
    expect(screen.getByText('Resources')).toBeTruthy();
  });

  it('shows its days, its history and a refusal in Leave’s zone, not the browser’s', async () => {
    process.env.TZ = 'America/Los_Angeles';
    const api = world([CLEO], {
      more: {
        'GET /api/v1/bookings/{booking_id}': () => json(CLEO),
        'GET /api/v1/bookings/{booking_id}/history': () =>
          json({
            items: [
              {
                id: 'h-1',
                booking_id: CLEO.id,
                status: 'requested',
                user_id: 'u-hana',
                created_at: '2027-01-05T23:30:00Z',
              },
            ],
            next_cursor: null,
            users: [],
          }),
        'GET /api/v1/bookings': () =>
          json({ items: [CLEO], next_cursor: null, allowed: { [CLEO.id]: ['approve', 'cancel'] }, users: [] }),
        'POST /api/v1/bookings/{booking_id}/approve': () =>
          refused(409, 'booking.overlap', {
            params: { resource_name: 'Cleo', start: '2027-02-07T23:00:00Z', end: '2027-02-08T23:00:00Z' },
          }),
      },
    });
    renderApp('/o/a/bookings/b-cleo', api);
    await screen.findByRole('heading', { level: 1, name: 'Cleo' });
    // Monday 8 February in Berlin, the company's zone: in Los Angeles it would start on the 7th at 3 PM.
    const when = await screen.findByText('Feb 8, 2027');
    expect(when.closest('dd')?.previousElementSibling?.textContent).toBe('When');
    const history = (
      screen.getByRole('heading', { level: 2, name: 'History' }).closest('section') as HTMLElement
    ).querySelector('time');
    expect(history?.textContent).toMatch(/^Jan 6, 2027, 12:30\sAM$/);
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(
      /from Feb 8, 2027 12:00\sAM to Feb 9, 2027 12:00\sAM/,
    );
  });
});
