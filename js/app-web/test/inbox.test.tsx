import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { booking, page, ROOM, VACATION, WORKSPACE } from './bookings';
import { type FakeRequest, json } from './fake-api';
import { apiFor, renderApp, sessionOut } from './render';

function notice(overrides: Record<string, unknown> = {}) {
  return {
    id: 'n-1',
    kind: 'booking.approved',
    created_at: new Date(Date.now() - 5 * 60_000).toISOString(),
    read_at: null,
    workspace_id: 'w-1',
    subject_kind: 'booking',
    subject_id: 'b-1',
    level: 'full',
    subject: booking(),
    title: 'Your vacation was approved',
    lines: ['Dec 21, 2026'],
    actor_name: 'Carol',
    comment: 'Enjoy',
    ...overrides,
  };
}

function api(routes: Parameters<typeof apiFor>[2] = {}, session = sessionOut()) {
  return apiFor(session, undefined, {
    'GET /api/v1/workspaces': () => json(page([WORKSPACE], null, { actions: { 'w-1': ['book'] } })),
    'GET /api/v1/notices/count': () => json({ unread: 2 }),
    'GET /api/v1/notices': () =>
      json(
        page([
          notice(),
          notice({ id: 'n-2', level: 'private', subject: null, title: 'A booking changed', comment: null }),
        ]),
      ),
    'POST /api/v1/notices/read': () => new Response(null, { status: 204 }),
    'GET /api/v1/booking-types': () => json(page([VACATION])),
    'GET /api/v1/resources': () => json(page([ROOM])),
    'GET /api/v1/bookings': () => json(page([], null, { users: [] })),
    'GET /api/v1/bookings/{booking_id}': () => json(booking()),
    'GET /api/v1/bookings/{booking_id}/history': () => json(page([])),
    ...routes,
  });
}

const items = () => within(screen.getByRole('list', { name: 'Notifications' })).getAllByRole('listitem');

describe('the inbox', () => {
  it("reads the notices in the person's language and zone", async () => {
    const user = { ...sessionOut().user, locale: 'de-DE', time_zone: 'Europe/Vienna' };
    const fake = api({}, sessionOut({ user }));
    renderApp('/o/a/inbox', fake);
    await screen.findByText('Your vacation was approved');
    const read = fake.requests.find((request) => request.path === '/api/v1/notices');
    expect(Object.fromEntries(read?.query ?? [])).toEqual({ limit: '50', locale: 'de-DE', time_zone: 'Europe/Vienna' });
  });

  it('says a comment once when the notice’s own lines hold it already', async () => {
    renderApp(
      '/o/a/inbox',
      api({
        'GET /api/v1/notices': () =>
          json(
            page([notice({ lines: ['Dec 21, 2026', 'Comment: Enjoy, and tell Ben'], comment: 'Enjoy, and tell Ben' })]),
          ),
      }),
    );
    expect(await screen.findAllByText(/Enjoy, and tell Ben/)).toHaveLength(1);
  });

  it('says a short comment that a line only happens to contain', async () => {
    renderApp(
      '/o/a/inbox',
      api({ 'GET /api/v1/notices': () => json(page([notice({ lines: ['What: Room booking'], comment: 'ok' })])) }),
    );
    expect(await screen.findByText('ok')).toBeTruthy();
  });

  it('shows a notice: its title, lines, who, the comment, how long ago, and that it is unread', async () => {
    renderApp('/o/a/inbox', api());
    await screen.findByText('Your vacation was approved');
    const [first] = items() as [HTMLElement];
    expect(first.textContent).toContain('Dec 21, 2026');
    expect(first.textContent).toContain('Carol');
    expect(first.textContent).toContain('Enjoy');
    expect(first.textContent).toContain('5 minutes ago');
    expect(within(first).getByText('Unread')).toBeTruthy();
  });

  it('opens the workspace of a notice about one', async () => {
    const about = { subject_kind: 'workspace', subject_id: 'w-1', subject: null, title: 'A certificate ends' };
    const app = renderApp('/o/a/inbox', api({ 'GET /api/v1/notices': () => json(page([notice(about)])) }));
    fireEvent.click(await screen.findByText('A certificate ends'));
    await waitFor(() => expect(app.location()).toBe('/o/a/w/w-1'));
  });

  it('marks a notice read when it is opened, and goes to its booking', async () => {
    let read: FakeRequest | null = null;
    const app = renderApp(
      '/o/a/inbox',
      api({
        'POST /api/v1/notices/read': (request) => {
          read = request;
          return new Response(null, { status: 204 });
        },
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: /Your vacation was approved/ }));
    await waitFor(() => expect(app.location()).toBe('/o/a/inbox?booking=b-1'));
    // The list stays, with the booking's details over it.
    expect(await screen.findByRole('dialog', { name: 'Alice' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'Notifications', hidden: true })).toBeTruthy();
    expect((read as FakeRequest | null)?.body).toEqual({ ids: ['n-1'] });
  });

  it('opens the series of a notice about one', async () => {
    const about = notice({ subject_kind: 'series', subject_id: 's-1' });
    const app = renderApp(
      '/o/a/inbox',
      api({ 'GET /api/v1/notices': () => json({ items: [about], next_cursor: null }) }),
    );
    fireEvent.click(await screen.findByRole('button', { name: /Your vacation was approved/ }));
    await waitFor(() => expect(app.location()).toBe('/o/a/inbox?series=s-1'));
  });

  it('only marks a private notice read, staying on the inbox', async () => {
    let read: FakeRequest | null = null;
    const app = renderApp(
      '/o/a/inbox',
      api({
        'POST /api/v1/notices/read': (request) => {
          read = request;
          return new Response(null, { status: 204 });
        },
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: /A booking changed/ }));
    await waitFor(() => expect((read as FakeRequest | null)?.body).toEqual({ ids: ['n-2'] }));
    await waitFor(() => expect(app.location()).toBe('/o/a/inbox'));
    await waitFor(() => expect(within(items()[1] as HTMLElement).queryByText('Unread')).toBeNull());
  });

  it('shows more with the cursor', async () => {
    const fake = api({
      'GET /api/v1/notices': (request) =>
        request.query.get('after') === 'n-1'
          ? json(page([notice({ id: 'n-0', title: 'An older notice' })]))
          : json(page([notice()], 'n-1')),
    });
    renderApp('/o/a/inbox', fake);
    fireEvent.click(await screen.findByRole('button', { name: 'Show more' }));
    expect(await screen.findByText('An older notice')).toBeTruthy();
    expect(items()).toHaveLength(2);
  });

  it('marks all as read, and the bell reads the count again', async () => {
    let read: FakeRequest | null = null;
    const fake = api({
      'POST /api/v1/notices/read': (request) => {
        read = request;
        return new Response(null, { status: 204 });
      },
    });
    renderApp('/o/a/inbox', fake);
    await screen.findByText('Your vacation was approved');
    await waitFor(() =>
      expect(fake.requests.filter((request) => request.path === '/api/v1/notices/count')).toHaveLength(1),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Mark all as read' }));
    await waitFor(() => expect((read as FakeRequest | null)?.body).toEqual({ all: true }));
    await waitFor(() =>
      expect(fake.requests.filter((request) => request.path === '/api/v1/notices/count')).toHaveLength(2),
    );
    expect(screen.queryAllByText('Unread')).toHaveLength(0);
  });

  it('says when there are none', async () => {
    renderApp('/o/a/inbox', api({ 'GET /api/v1/notices': () => json(page([])) }));
    expect(await screen.findByText('No notifications yet.')).toBeTruthy();
  });

  it('leads to its settings, also when there are none', async () => {
    renderApp('/o/a/inbox', api({ 'GET /api/v1/notices': () => json(page([])) }));
    await screen.findByText('No notifications yet.');
    const link = within(screen.getByRole('main')).getByRole('link', { name: 'Notification settings' });
    expect(link.getAttribute('href')).toBe('/o/a/settings/notifications');
    expect(screen.queryByRole('button', { name: 'Mark all as read' })).toBeNull();
  });
});
