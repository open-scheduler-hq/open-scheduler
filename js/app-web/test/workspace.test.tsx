import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { type Ref, useImperativeHandle } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CALENDAR_VIEWS } from '../../elements/src/calendar-options';
import { VIEWS } from '../../elements/src/options';
import { CALENDAR_SCALES, TIMELINE_SCALES } from '../src/pages/workspace-url';
import { json, refused } from './fake-api';
import { expectSaysRefusals } from './refusals';
import { apiFor, renderApp, sessionOut } from './render';
import { productOut, world } from './shelf';

/** The last props each mocked view got. */
const seen = vi.hoisted(() => ({
  props: {} as Record<string, Record<string, unknown>>,
  reload: vi.fn(async () => {}),
}));

vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => (props: Record<string, unknown>) => {
    seen.props[name] = props;
    return <div data-testid={name} />;
  };
  const balances = (props: Record<string, unknown> & { ref?: Ref<unknown> }) => {
    useImperativeHandle(props.ref, () => ({ reload: seen.reload }));
    seen.props[`balances:${String(props.className)}`] = props;
    return <div data-testid={`balances:${String(props.className)}`} />;
  };
  return { Timeline: view('timeline'), BookingList: view('list'), BookingForm: view('form'), Balances: balances };
});
vi.mock('@open-scheduler/react/calendar', () => ({
  Calendar: (props: Record<string, unknown>) => {
    seen.props.calendar = props;
    return <div data-testid="calendar" />;
  },
}));

const workspace = {
  id: 'w-1',
  name: 'Team',
  time_zone: 'Europe/Berlin',
  description: 'Who is away when',
  metadata: {},
  external_id: null,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
};

function api(session = sessionOut()) {
  return apiFor(session, undefined, {
    'GET /api/v1/workspaces': () => json({ items: [workspace], next_cursor: null, actions: { 'w-1': ['book'] } }),
    'GET /api/v1/workspaces/{workspace_id}': () => json(workspace),
    'GET /api/v1/notices/count': () => json({ unread: 0 }),
  });
}

function props(name: string): Record<string, unknown> & { [key: string]: unknown } {
  const found = seen.props[name];
  if (!found) throw new Error(`no ${name} rendered`);
  return found;
}

function fire(name: string, handler: string, detail: unknown): Event {
  const event = new CustomEvent('told', { cancelable: true, detail });
  act(() => void (props(name)[handler] as (event: Event) => unknown)(event));
  return event;
}

beforeEach(() => {
  seen.props = {};
  seen.reload.mockClear();
  window.localStorage.clear(); // a remembered view outranks the workspace's default
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('the scales', () => {
  it("are the elements' own", () => {
    expect(TIMELINE_SCALES).toEqual(VIEWS);
    expect(CALENDAR_SCALES).toEqual(CALENDAR_VIEWS);
  });
});

describe('the workspaces page', () => {
  it('lists the workspaces, each linking to its page', async () => {
    renderApp('/o/a', api());
    expect(await screen.findByText('Who is away when')).toBeTruthy();
    const link = within(screen.getByRole('main')).getByRole('link', { name: 'Team' });
    expect(link.getAttribute('href')).toBe('/o/a/w/w-1');
  });

  it('says who creates workspaces when there are none', async () => {
    renderApp(
      '/o/a',
      apiFor(sessionOut(), undefined, { 'GET /api/v1/workspaces': () => json({ items: [], next_cursor: null }) }),
    );
    expect(await screen.findByText(/No workspaces yet/)).toBeTruthy();
  });

  it('leads who runs an organization without products to them', async () => {
    const none = {
      products: [productOut('shelf.desks', 'Desks', { added: false, workspace_id: null })],
      workspaces: [],
    };
    const other = renderApp('/o/a', world(none));
    expect(await screen.findByText(/No workspaces yet/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Choose a product' })).toBeNull();
    other.unmount();
    renderApp('/o/a', world({ ...none, tenantAdmin: true }));
    // The start page asks first what wasn't answered yet (the country, the time zone), then for the products: a first
    // run that was left goes on there, not past its questions.
    expect((await screen.findByRole('link', { name: 'Choose a product' })).getAttribute('href')).toBe('/o/a/start');
    expect(screen.queryByText(/An administrator of the organization creates them/)).toBeNull();
  });
});

describe('a workspace', () => {
  it("shows the timeline of the workspace in the person's language and zone", async () => {
    const tz = sessionOut({ user: { ...sessionOut().user, locale: 'de-DE', time_zone: 'Europe/Vienna' } });
    renderApp('/o/a/w/w-1', api(tz));
    await screen.findByTestId('timeline');
    expect(props('timeline')).toMatchObject({
      workspace: 'w-1',
      apiBase: '/api',
      locale: 'de-DE',
      timeZone: 'Europe/Vienna',
      theme: 'auto',
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Team' })).toBeTruthy();
    const headers = (props('timeline').getHeaders as () => Record<string, string>)();
    expect(headers['X-Open-Scheduler-Organization']).toBe('a');
    expect(headers['X-CSRF-Token']).toBe('token-1');
  });

  it("keeps the view's scale and date in the address, without a new history entry", async () => {
    const app = renderApp('/o/a/w/w-1?view=timeline', api());
    await screen.findByTestId('timeline');
    fire('timeline', 'onViewChange', { view: 'week', date: '2026-12-14' });
    await waitFor(() => expect(app.location()).toBe('/o/a/w/w-1?view=timeline&scale=week&date=2026-12-14'));
    expect(app.how()).toBe('REPLACE');
    expect(props('timeline')).toMatchObject({ view: 'week', date: '2026-12-14' });
  });

  it('keeps whose bookings the calendar shows in the address, over its moves and another view', async () => {
    const app = renderApp('/o/a/w/w-1?view=calendar&resources=r-1', api());
    await screen.findByTestId('calendar');
    expect(props('calendar').resources).toEqual(['r-1']);
    fire('calendar', 'onResourcesChange', { resources: ['r-2', 'r-3'] });
    await waitFor(() => expect(props('calendar').resources).toEqual(['r-2', 'r-3']));
    expect(app.how()).toBe('REPLACE');
    fire('calendar', 'onViewChange', { view: 'week', date: '2026-12-14' });
    const asked = () => new URL(app.location(), 'http://app.test').searchParams;
    await waitFor(() => expect(asked().get('date')).toBe('2026-12-14'));
    expect(asked().get('resources')).toBe('r-2,r-3');

    const views = within(screen.getByRole('group', { name: 'View' }));
    fireEvent.click(views.getByRole('button', { name: 'List' }));
    await screen.findByTestId('list');
    expect(asked().has('resources')).toBe(false);
    fireEvent.click(views.getByRole('button', { name: 'Calendar' }));
    await screen.findByTestId('calendar');
    expect(asked().get('resources')).toBe('r-2,r-3');
    fire('calendar', 'onResourcesChange', { resources: [] });
    await waitFor(() => expect(asked().has('resources')).toBe(false));
    expect(props('calendar').resources).toBeUndefined();
  });

  it('does not bring back a pick that was given up, after Back and Forward either', async () => {
    const app = renderApp('/o/a/w/w-1?view=calendar&resources=r-1', api());
    await screen.findByTestId('calendar');
    const views = within(screen.getByRole('group', { name: 'View' }));
    fireEvent.click(views.getByRole('button', { name: 'List' }));
    await screen.findByTestId('list');
    await app.go(-1);
    await screen.findByTestId('calendar');
    expect(props('calendar').resources).toEqual(['r-1']);
    fire('calendar', 'onResourcesChange', { resources: [] });
    await waitFor(() => expect(app.location()).not.toContain('resources'));
    await app.go(1);
    await screen.findByTestId('list');
    fireEvent.click(views.getByRole('button', { name: 'Calendar' }));
    await screen.findByTestId('calendar');
    expect(app.location()).not.toContain('resources');
  });

  it('keeps both of two changes the calendar reports before the address is drawn again', async () => {
    const app = renderApp('/o/a/w/w-1?view=calendar&scale=month', api());
    await screen.findByTestId('calendar');
    const told = props('calendar') as Record<string, (event: { detail: unknown }) => void>;
    act(() => {
      told.onResourcesChange?.({ detail: { resources: ['r-1'] } });
      told.onViewChange?.({ detail: { view: 'week', date: '2026-12-14' } });
      told.onResourcesChange?.({ detail: { resources: ['r-2'] } });
    });
    const asked = () => new URL(app.location(), 'http://app.test').searchParams;
    await waitFor(() => expect(asked().get('resources')).toBe('r-2'));
    expect(asked().get('scale')).toBe('week');
    expect(asked().get('date')).toBe('2026-12-14');
  });

  it('starts at the workspace’s own view, and the address wins', async () => {
    const views = { default: 'list', range: 'month' };
    const fake = apiFor(sessionOut(), undefined, {
      'GET /api/v1/workspaces': () => json({ items: [workspace], next_cursor: null, actions: { 'w-1': ['book'] } }),
      'GET /api/v1/workspaces/{workspace_id}': () => json({ ...workspace, views }),
      'GET /api/v1/notices/count': () => json({ unread: 0 }),
    });
    renderApp('/o/a/w/w-1', fake);
    await screen.findByTestId('list');
    expect(screen.queryByTestId('timeline')).toBeNull();
    expect(screen.getByRole('button', { name: 'List' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('leaves the range to the element when the address names no scale', async () => {
    renderApp('/o/a/w/w-1?view=calendar', api());
    await screen.findByTestId('calendar');
    expect(props('calendar')).not.toHaveProperty('view');
  });

  it('keeps the filter across the views, and gives the list neither scale nor date', async () => {
    renderApp('/o/a/w/w-1?view=timeline&scale=week&date=2026-12-14', api());
    await screen.findByTestId('timeline');
    const filter = { resourceTypes: ['person'] };
    fire('timeline', 'onFilterChange', { filter });
    fireEvent.click(screen.getByRole('button', { name: 'Calendar' }));
    await screen.findByTestId('calendar');
    expect(props('calendar').filter).toEqual(filter);
    expect(screen.getByRole('button', { name: 'Calendar' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'List' }));
    await screen.findByTestId('list');
    expect(props('list').filter).toEqual(filter);
    expect(props('list')).not.toHaveProperty('view');
    expect(props('list')).not.toHaveProperty('date');
  });

  it("ends the session when an element's request says so, coming back here", async () => {
    const app = renderApp('/o/a/w/w-1?view=list', api());
    await screen.findByTestId('list');
    fire('list', 'onError', {
      problem: { status: 401, title: '', code: 'auth.required', detail: '', params: {} },
      message: 'x',
    });
    await waitFor(() => expect(app.location()).toBe('/sign-in?next=%2Fo%2Fa%2Fw%2Fw-1%3Fview%3Dlist'));
  });

  it.each(['timeline', 'calendar', 'list'])(
    'says what the %s refuses once: over it, until a change is saved',
    async (view) => {
      renderApp(`/o/a/w/w-1?view=${view}`, api());
      const shown = await screen.findByTestId(view);
      const refused = fire(view, 'onBookingRejected', {
        problem: { status: 409, title: '', code: 'booking.conflict', detail: '', params: {} },
        message: 'Someone booked this meanwhile.',
      });
      expect(refused.defaultPrevented).toBe(true); // else the element says it too
      const said = await screen.findByRole('alert');
      expect(said.textContent).toBe('Someone booked this meanwhile.');
      expect(said.compareDocumentPosition(shown) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      fire(view, 'onBookingSaved', { booking: {}, warnings: [], created: false });
      await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    },
  );

  it.each(['timeline', 'calendar', 'list'])(
    'says each refusal of the %s anew, and a failed read until the next that works',
    async (view) => {
      renderApp(`/o/a/w/w-1?view=${view}`, api());
      await screen.findByTestId(view);
      await expectSaysRefusals(() => props(view));
    },
  );

  it('forgets a failed read with the view it was of', async () => {
    renderApp('/o/a/w/w-1?view=timeline', api());
    await screen.findByTestId('timeline');
    fire('timeline', 'onError', { problem: { status: 503, code: 'database.busy' }, message: 'Busy just now.' });
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: 'List' }));
    await screen.findByTestId('list');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('leaves what the booking form couldn’t read to the form, which says it', async () => {
    renderApp('/o/a/w/w-1', api());
    await screen.findByTestId('timeline');
    fireEvent.click(screen.getByRole('button', { name: 'New booking' }));
    const dialog = await screen.findByRole('dialog', { name: 'New booking' });
    fire('form', 'onError', { problem: { status: 503, code: 'database.busy' }, message: 'Busy just now.' });
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('forgets a refusal with the view it was of', async () => {
    renderApp('/o/a/w/w-1?view=timeline', api());
    await screen.findByTestId('timeline');
    const problem = { status: 409, title: '', code: 'booking.conflict', detail: '', params: {} };
    fire('timeline', 'onBookingRejected', { problem, message: 'Someone booked this meanwhile.' });
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: 'List' }));
    await screen.findByTestId('list');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('forgets a refusal once a booking is made in the form', async () => {
    renderApp('/o/a/w/w-1?view=timeline', api());
    await screen.findByTestId('timeline');
    const problem = { status: 409, title: '', code: 'booking.conflict', detail: '', params: {} };
    fire('timeline', 'onBookingRejected', { problem, message: 'Someone booked this meanwhile.' });
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: 'New booking' }));
    await screen.findByRole('dialog', { name: 'New booking' });
    fire('form', 'onBookingSaved', { booking: {}, warnings: [], created: true });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('names no "Loading…" beside the refusal of a workspace the person may not view', async () => {
    const fake = api();
    fake.route('GET /api/v1/workspaces/{workspace_id}', () => refused(403, 'forbidden'));
    renderApp('/o/a/w/w-1', fake);
    await screen.findByRole('alert');
    const heading = screen.getByRole('heading', { level: 1 });
    expect(heading.textContent).toBe('Workspace');
    await waitFor(() => expect(document.title).toBe('Workspace · Open Scheduler')); // it follows the heading
  });

  it('opens the booking form in a dialog, which Escape and the form close', async () => {
    renderApp('/o/a/w/w-1', api());
    await screen.findByTestId('timeline');
    fireEvent.click(screen.getByRole('button', { name: 'New booking' }));
    const dialog = await screen.findByRole('dialog', { name: 'New booking' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(props('form')).toMatchObject({ workspace: 'w-1', apiBase: '/api' });
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'New booking' }));
    await screen.findByRole('dialog', { name: 'New booking' });
    fire('form', 'onBookingSaved', { booking: {}, warnings: [], created: true });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});

describe('?book=', () => {
  it('keeps the resource in the open form as the view behind it moves', async () => {
    const app = renderApp('/o/a/w/w-1?view=timeline&book=r-1', api());
    await screen.findByTestId('form');
    fire('timeline', 'onViewChange', { view: 'week', date: '2026-12-14' });
    await waitFor(() => expect(app.location()).toContain('date=2026-12-14'));
    expect(app.location()).toContain('book=r-1');
    expect(props('form').resources).toEqual(['r-1']);
  });

  it('opens the new-booking dialog with the resource picked, and closing it drops ?book= from the address', async () => {
    const app = renderApp('/o/a/w/w-1?book=r-1', api());
    const dialog = await screen.findByRole('dialog', { name: 'New booking' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    await waitFor(() => expect(props('form')).toMatchObject({ workspace: 'w-1', resources: ['r-1'] }));
    fire('form', 'onClose', {});
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(app.location()).not.toContain('book='));
    expect(app.how()).toBe('REPLACE');
    fireEvent.click(screen.getByRole('button', { name: 'New booking' }));
    await screen.findByRole('dialog', { name: 'New booking' });
    await waitFor(() => expect(props('form').resources).toBeUndefined());
  });
});

describe('balances', () => {
  const QUOTA = { id: 'q-1', workspace_id: 'w-1', name: 'Annual leave', booking_type_ids: ['bt'] };

  function withQuotas(quotas: unknown[]) {
    return apiFor(sessionOut(), undefined, {
      'GET /api/v1/workspaces': () => json({ items: [workspace], next_cursor: null, actions: { 'w-1': ['book'] } }),
      'GET /api/v1/workspaces/{workspace_id}': () => json(workspace),
      'GET /api/v1/notices/count': () => json({ unread: 0 }),
      'GET /api/v1/quotas': () => json({ items: quotas, next_cursor: null }),
      'GET /api/v1/me': () => json({ user: { id: 'u-alice', groups: [] }, tenant_admin: false }),
      'GET /api/v1/resources': (request) =>
        json({
          items:
            request.query.get('user_id') === 'u-alice' ? [{ id: 'r-alice', name: 'Alice', user_id: 'u-alice' }] : [],
          next_cursor: null,
        }),
      'GET /api/v1/workspaces/{workspace_id}/nodes': () =>
        json([
          { id: 'n-0', workspace_id: 'w-1', parent_id: null, position: 0, label: 'Team', resource_id: null },
          { id: 'n-1', workspace_id: 'w-1', parent_id: 'n-0', position: 0, label: null, resource_id: 'r-alice' },
        ]),
    });
  }

  it("shows the person's own balances on the workspace's page when it has quotas", async () => {
    renderApp('/o/a/w/w-1', withQuotas([QUOTA]));
    await screen.findByTestId('balances:own-balances');
    expect(props('balances:own-balances')).toMatchObject({
      workspace: 'w-1',
      resource: 'r-alice',
      apiBase: '/api',
      locale: 'en',
    });
  });

  it('says why they couldn’t be read until they are, whatever the timeline reads meanwhile', async () => {
    renderApp('/o/a/w/w-1', withQuotas([QUOTA]));
    await screen.findByTestId('balances:own-balances');
    const problem = { status: 503, code: 'database.busy' };
    fire('balances:own-balances', 'onError', { problem, message: 'Busy just now.' });
    expect((await screen.findByRole('alert')).textContent).toBe('Busy just now.');
    fire('timeline', 'onLoaded', {});
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    fire('timeline', 'onError', { problem, message: 'Busy just now.' }); // once, though neither could be read
    await act(async () => {});
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    fire('timeline', 'onLoaded', {});
    fire('balances:own-balances', 'onLoaded', {});
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('reads them again after changes made elsewhere, over the view’s stream and none of their own', async () => {
    renderApp('/o/a/w/w-1', withQuotas([QUOTA]));
    await screen.findByTestId('balances:own-balances');
    expect(props('balances:own-balances').live).toBeUndefined();
    for (const [name, view] of [
      ['timeline', 'Timeline'],
      ['calendar', 'Calendar'],
      ['list', 'List'],
    ] as const) {
      fireEvent.click(await screen.findByRole('button', { name: view }));
      await screen.findByTestId(name);
      seen.reload.mockClear();
      fire(name, 'onLiveChange', {});
      fire(name, 'onLiveChange', {});
      expect(seen.reload).not.toHaveBeenCalled(); // a burst waits until it is over
      await waitFor(() => expect(seen.reload).toHaveBeenCalledTimes(1));
    }
  });

  it('shows none without quotas', async () => {
    renderApp('/o/a/w/w-1', withQuotas([]));
    await screen.findByTestId('timeline');
    await waitFor(() => expect(screen.queryByTestId('balances:own-balances')).toBeNull());
  });

  it('shows the balances of the one person the form books, beside it, and none for two', async () => {
    renderApp('/o/a/w/w-1', withQuotas([QUOTA]));
    await screen.findByTestId('balances:own-balances');
    fireEvent.click(screen.getByRole('button', { name: 'New booking' }));
    await screen.findByRole('dialog', { name: 'New booking' });
    expect(screen.queryByTestId('balances:booking-balances')).toBeNull();
    act(() => fire('form', 'onDraftChange', { bookingType: 'bt', resources: ['r-bob'] }));
    await screen.findByTestId('balances:booking-balances');
    expect(props('balances:booking-balances')).toMatchObject({ workspace: 'w-1', resource: 'r-bob' });
    act(() => fire('form', 'onDraftChange', { bookingType: 'bt', resources: ['r-bob', 'r-van'] }));
    await waitFor(() => expect(screen.queryByTestId('balances:booking-balances')).toBeNull());
  });
});
