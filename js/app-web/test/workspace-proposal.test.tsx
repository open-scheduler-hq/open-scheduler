/**
 * An assistant's proposal on a workspace's page: `?proposal=<id>` opens the booking form with
 * the draft, or a dialog to cancel a booking. Saving, the form's Close, "Cancel booking" and "Keep it" delete the
 * proposal; Escape only drops the parameter. The views and the form are mocked, as in `workspace-book-it`.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FakeRequest } from './fake-api';
import { json, refused } from './fake-api';
import { apiFor, renderApp, sessionOut } from './render';

const seen = vi.hoisted(() => ({ props: {} as Record<string, Record<string, unknown>> }));

vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => (props: Record<string, unknown>) => {
    seen.props[name] = props;
    return <div data-testid={name} />;
  };
  return { Timeline: view('timeline'), BookingList: view('list'), BookingForm: view('form'), Balances: view('b') };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div /> }));

function workspace(id: string) {
  return {
    id,
    name: `Team ${id}`,
    time_zone: 'Europe/Berlin',
    description: null,
    metadata: {},
    external_id: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };
}

const common = {
  id: 'p-1',
  workspace_id: 'w-1',
  created_at: '2026-12-11T10:00:00Z',
  expires_at: '2026-12-18T10:00:00Z',
  link: null,
};

const draft = {
  booking_type_id: 't-1',
  resources: [{ resource_id: 'r-anna' }],
  start: '2026-12-23T00:00:00+01:00',
  end: '2026-12-24T00:00:00+01:00',
  description: null,
  fields: {},
  tentative: false,
  rule: null,
};

const bookingProposal = {
  ...common,
  kind: 'booking',
  draft,
  labels: { booking_type: 'Vacation', granularity: 'half_day', resources: { 'r-anna': 'Anna Schmidt' } },
  check: { ok: true, warnings: [], usage: [], errors: [] },
  booking: null,
};

const cancelProposal = {
  ...common,
  kind: 'cancel',
  draft: null,
  labels: null,
  check: null,
  booking: {
    id: 'b-1',
    booking_type_id: 't-1',
    label: 'Vacation',
    start: '2027-01-11T00:00:00+01:00',
    end: '2027-01-12T00:00:00+01:00',
    resources: [{ id: 'r-anna', name: 'Anna Schmidt' }],
    status: 'approved',
    tentative: false,
    description: null,
    private: false,
  },
};

function api(proposal: (request: FakeRequest) => Response, requests: FakeRequest[] = [], booking = false) {
  const record = (answer: (request: FakeRequest) => Response) => (request: FakeRequest) => {
    requests.push(request);
    return answer(request);
  };
  return apiFor(sessionOut(), undefined, {
    'GET /api/v1/workspaces/{workspace_id}': (request) => json(workspace(request.params.workspace_id ?? '')),
    'GET /api/v1/notices/count': () => json({ unread: 0 }),
    'GET /api/v1/plugins/ai/status': () => json({ setup: false, booking, mcp: true }),
    'GET /api/v1/plugins/ai/proposals/{proposal_id}': record(proposal),
    'DELETE /api/v1/plugins/ai/proposals/{proposal_id}': record(() => new Response(null, { status: 204 })),
    'POST /api/v1/bookings/{booking_id}/cancel': record(() => json({ id: 'b-1', status: 'cancelled' })),
  });
}

function deleted(requests: FakeRequest[]) {
  return requests.filter((request) => request.method === 'DELETE').map((request) => request.params.proposal_id);
}

beforeEach(() => {
  seen.props = {};
  window.localStorage.clear();
});

describe('a booking proposal', () => {
  it('opens the form with the draft and its line, even when the AI books nothing (status.booking false)', async () => {
    renderApp(
      '/o/a/w/w-1?proposal=p-1',
      api(() => json(bookingProposal)),
    );
    await screen.findByTestId('form');
    expect(seen.props.form?.draft).toEqual(draft);
    expect(screen.getByText('Vacation for Anna Schmidt, December 23')).toBeTruthy();
    expect(screen.getByText('An assistant proposed this booking. Check it, then save it.')).toBeTruthy();
  });

  it.each([
    ['onBookingSaved', { booking: {}, created: true }],
    ['onSeriesSaved', { series: {}, created: true }],
    ['onClose', {}],
  ])('%s deletes the proposal and drops the parameter', async (handler, detail) => {
    const requests: FakeRequest[] = [];
    const app = renderApp(
      '/o/a/w/w-1?proposal=p-1&view=list',
      api(() => json(bookingProposal), requests),
    );
    await screen.findByTestId('form');
    const call = seen.props.form?.[handler] as (event: CustomEvent) => void;
    call(new CustomEvent('x', { detail }));
    await waitFor(() => expect(deleted(requests)).toEqual(['p-1']));
    await waitFor(() => expect(screen.queryByTestId('form')).toBeNull());
    // The router moves in a transition, which may come after the form's removal under load.
    await waitFor(() => expect(app.location()).toBe('/o/a/w/w-1?view=list'));
  });

  it('Escape drops the parameter and keeps the proposal', async () => {
    const requests: FakeRequest[] = [];
    const app = renderApp(
      '/o/a/w/w-1?proposal=p-1',
      api(() => json(bookingProposal), requests),
    );
    await screen.findByTestId('form');
    fireEvent.keyDown(await screen.findByRole('dialog'), { key: 'Escape' }); // it opens in an effect, after its form
    await waitFor(() => expect(screen.queryByTestId('form')).toBeNull());
    await waitFor(() => expect(app.location()).toBe('/o/a/w/w-1')); // the router moves in a transition
    expect(deleted(requests)).toEqual([]);
  });

  it('of another workspace opens that workspace’s page with the parameter', async () => {
    const app = renderApp(
      '/o/a/w/w-1?proposal=p-1',
      api(() => json({ ...bookingProposal, workspace_id: 'w-2' })),
    );
    await waitFor(() => expect(app.location()).toBe('/o/a/w/w-2?proposal=p-1'));
    await screen.findByTestId('form');
  });

  it('that is gone says so', async () => {
    const app = renderApp(
      '/o/a/w/w-1?proposal=p-1',
      api(() => refused(404, 'ai.proposal_not_found')),
    );
    expect(await screen.findByText('This proposal is gone: saved, discarded or older than seven days.')).toBeTruthy();
    expect(screen.queryByTestId('form')).toBeNull();
    await waitFor(() => expect(app.location()).toBe('/o/a/w/w-1'));
  });
});

describe('a proposal that can’t be read', () => {
  it('says why on a 5xx, keeps the parameter, and reads it again on "Try again"', async () => {
    let calls = 0;
    const app = renderApp(
      '/o/a/w/w-1?proposal=p-1',
      api(() => {
        calls += 1;
        return calls === 1 ? json({ detail: 'Bad gateway' }, 502) : json(bookingProposal);
      }),
    );
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/proposal/i);
    await waitFor(() => expect(app.location()).toBe('/o/a/w/w-1?proposal=p-1'));
    fireEvent.click(within(alert.closest('.read-problem') as HTMLElement).getByRole('button', { name: 'Try again' }));
    await screen.findByTestId('form');
    expect(seen.props.form?.draft).toEqual(draft);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('a cancel proposal', () => {
  it('shows the booking; “Cancel booking” cancels it, then deletes the proposal', async () => {
    const requests: FakeRequest[] = [];
    const app = renderApp(
      '/o/a/w/w-1?proposal=p-1',
      api(() => json(cancelProposal), requests),
    );
    expect(await screen.findByText('Vacation: Anna Schmidt')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel booking' }));
    await waitFor(() => expect(deleted(requests)).toEqual(['p-1']));
    expect(requests.some((request) => request.method === 'POST' && request.params.booking_id === 'b-1')).toBe(true);
    expect(await screen.findByText('The booking is cancelled.')).toBeTruthy();
    await waitFor(() => expect(app.location()).toBe('/o/a/w/w-1')); // the router moves in a transition
  });

  it('“Keep it” deletes only the proposal', async () => {
    const requests: FakeRequest[] = [];
    renderApp(
      '/o/a/w/w-1?proposal=p-1',
      api(() => json(cancelProposal), requests),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Keep it' }));
    await waitFor(() => expect(deleted(requests)).toEqual(['p-1']));
    expect(requests.some((request) => request.method === 'POST')).toBe(false);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('says when the booking is gone', async () => {
    const requests: FakeRequest[] = [];
    renderApp(
      '/o/a/w/w-1?proposal=p-1',
      api(() => json({ ...cancelProposal, booking: null }), requests),
    );
    expect(await screen.findByText('This booking is gone or no longer active.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Cancel booking' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(deleted(requests)).toEqual(['p-1']));
  });

  it('says a refusal’s sentence and keeps the proposal', async () => {
    const requests: FakeRequest[] = [];
    renderApp(
      '/o/a/w/w-1?proposal=p-1',
      apiFor(sessionOut(), undefined, {
        'GET /api/v1/workspaces/{workspace_id}': () => json(workspace('w-1')),
        'GET /api/v1/notices/count': () => json({ unread: 0 }),
        'GET /api/v1/plugins/ai/status': () => json({ setup: false, booking: false, mcp: true }),
        'GET /api/v1/plugins/ai/proposals/{proposal_id}': () => json(cancelProposal),
        'DELETE /api/v1/plugins/ai/proposals/{proposal_id}': (request) => {
          requests.push(request);
          return new Response(null, { status: 204 });
        },
        'POST /api/v1/bookings/{booking_id}/cancel': () => refused(403, 'forbidden'),
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel booking' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(deleted(requests)).toEqual([]);
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
});

describe('in German', () => {
  it('says the cancel proposal and a gone proposal in German', async () => {
    const german = sessionOut({ user: { ...sessionOut().user, locale: 'de' } });
    const routes = (answer: () => Response) =>
      apiFor(german, undefined, {
        'GET /api/v1/workspaces/{workspace_id}': () => json(workspace('w-1')),
        'GET /api/v1/notices/count': () => json({ unread: 0 }),
        'GET /api/v1/plugins/ai/status': () => json({ setup: false, booking: false, mcp: true }),
        'GET /api/v1/plugins/ai/proposals/{proposal_id}': answer,
      });
    const first = renderApp(
      '/o/a/w/w-1?proposal=p-1',
      routes(() => json(cancelProposal)),
    );
    expect(await screen.findByText('Ein Assistent hat vorgeschlagen, diese Buchung zu stornieren.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Behalten' })).toBeTruthy();
    first.unmount();
    renderApp(
      '/o/a/w/w-1?proposal=p-1',
      routes(() => refused(404, 'ai.proposal_not_found')),
    );
    expect(
      await screen.findByText('Dieser Vorschlag ist nicht mehr da: gespeichert, verworfen oder älter als sieben Tage.'),
    ).toBeTruthy();
  });
});
