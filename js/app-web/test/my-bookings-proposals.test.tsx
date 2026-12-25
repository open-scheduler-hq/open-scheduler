/**
 * "Proposals (n)" on My bookings: an assistant's open proposals with their summaries, "Open"
 * to the workspace's page with `?proposal=`, and "Discard"; nothing without proposals or without the plugin.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { booking, page, VACATION, WORKSPACE } from './bookings';
import { type FakeRequest, json, refused } from './fake-api';
import { apiFor, renderApp, sessionOut } from './render';

function summary(id: string, text: string) {
  return {
    id,
    kind: 'booking',
    workspace_id: 'w-1',
    created_at: '2026-12-11T10:00:00Z',
    expires_at: '2026-12-18T10:00:00Z',
    summary: text,
  };
}

function api(proposals: () => Response, requests: FakeRequest[] = []) {
  return apiFor(sessionOut(), undefined, {
    'GET /api/v1/workspaces': () => json(page([WORKSPACE])),
    'GET /api/v1/notices/count': () => json({ unread: 0 }),
    'GET /api/v1/booking-types': () => json(page([VACATION])),
    'GET /api/v1/resources': () => json(page([])),
    'GET /api/v1/bookings': () => json(page([booking()], null, { users: [], allowed: {} })),
    'GET /api/v1/plugins/ai/proposals': proposals,
    'DELETE /api/v1/plugins/ai/proposals/{proposal_id}': (request) => {
      requests.push(request);
      return new Response(null, { status: 204 });
    },
  });
}

describe('proposals on My bookings', () => {
  it('lists them with Open and Discard; Discard deletes and the count drops', async () => {
    const requests: FakeRequest[] = [];
    renderApp(
      '/o/a/my',
      api(
        () =>
          json({
            items: [
              summary('p-1', 'Vacation: Anna Schmidt, 2026-12-23 to 2026-12-24'),
              summary('p-2', 'Cancel Vacation: Anna Schmidt, 2027-01-11'),
            ],
          }),
        requests,
      ),
    );
    const section = (await screen.findByRole('heading', { name: 'Proposals (2)' })).closest('section');
    if (!section) throw new Error('no section');
    expect(within(section).getByText('Vacation: Anna Schmidt, 2026-12-23 to 2026-12-24')).toBeTruthy();
    const open = within(section).getAllByRole('link', { name: 'Open' });
    expect(open[0]?.getAttribute('href')).toBe('/o/a/w/w-1?proposal=p-1');
    fireEvent.click(within(section).getAllByRole('button', { name: 'Discard' })[0] as HTMLElement);
    await waitFor(() => expect(requests.map((request) => request.params.proposal_id)).toEqual(['p-1']));
    expect(await screen.findByRole('heading', { name: 'Proposals (1)' })).toBeTruthy();
    expect(screen.queryByText('Vacation: Anna Schmidt, 2026-12-23 to 2026-12-24')).toBeNull();
  });

  it.each([
    ['none', () => json({ items: [] })],
    ['no plugin', () => refused(404, 'not_found')],
  ])('shows nothing with %s', async (_name, answer) => {
    renderApp('/o/a/my', api(answer));
    // The bookings are read.
    await waitFor(() => expect(within(screen.getByRole('main')).getByRole('listitem')).toBeTruthy());
    expect(screen.queryByRole('heading', { name: /Proposals/ })).toBeNull();
  });
});
