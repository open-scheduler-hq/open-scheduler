/**
 * The Today view and remembered views (M8 spec §8.4): with `views.host.today` the
 * switch has "Today", a list of today's bookings in the workspace's zone sorted by type and resource; a phone starts
 * there; each person's last view per workspace opens next time.
 */
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NARROW_PX } from '../src/shell/narrow';
import { json } from './fake-api';
import { apiFor, renderApp, sessionOut } from './render';

const seen = vi.hoisted(() => ({ props: {} as Record<string, Record<string, unknown>> }));

vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => (props: Record<string, unknown>) => {
    seen.props[name] = props;
    return <div data-testid={name} />;
  };
  return { Timeline: view('timeline'), BookingList: view('list'), BookingForm: view('form'), Balances: view('b') };
});
vi.mock('@open-scheduler/react/calendar', () => ({
  Calendar: () => <div data-testid="calendar" />,
}));

const workspace = {
  id: 'w-1',
  name: 'Team',
  time_zone: 'Europe/Berlin',
  description: null,
  views: { default: 'timeline', range: 'month', host: { today: true } },
  metadata: {},
  external_id: null,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
};

function api(views: Record<string, unknown> = workspace.views, user = 'u-alice') {
  return apiFor(sessionOut({ user: { ...sessionOut().user, id: user } }), undefined, {
    'GET /api/v1/workspaces/{workspace_id}': () => json({ ...workspace, views }),
    'GET /api/v1/notices/count': () => json({ unread: 0 }),
    'GET /api/v1/quotas': () => json({ items: [], next_cursor: null }),
  });
}

function narrowScreen(narrow: boolean) {
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (query: string) =>
      ({
        matches: narrow && query.includes(`max-width: ${NARROW_PX - 0.02}px`),
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
      }) as unknown as MediaQueryList,
  );
}

beforeEach(() => {
  seen.props = {};
  window.localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the Today view', () => {
  it('lists today in the workspace’s zone, sorted by type then resource, without the person’s zone', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-03-10T23:30:00Z')); // 00:30 on the 11th in Berlin
    renderApp('/o/a/w/w-1', api());
    fireEvent.click(await screen.findByRole('button', { name: 'Today' }));
    await screen.findByTestId('list');
    const list = seen.props.list as Record<string, unknown>;
    expect([list.from, list.to, list.sort]).toEqual(['2027-03-11', '2027-03-11', ['typeName', 'resources']]);
    expect(list).not.toHaveProperty('timeZone');
    expect(screen.getByRole('button', { name: 'Today' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('isn’t offered without `views.host.today`', async () => {
    renderApp('/o/a/w/w-1?view=today', api({ default: 'timeline' }));
    await screen.findByTestId('timeline');
    expect(screen.queryByRole('button', { name: 'Today' })).toBeNull();
  });

  it('is where a phone starts when nothing is remembered', async () => {
    narrowScreen(true);
    renderApp('/o/a/w/w-1', api());
    await screen.findByTestId('list');
    expect(screen.getByRole('button', { name: 'Today' }).getAttribute('aria-pressed')).toBe('true');
  });
});

describe('a remembered view', () => {
  it('opens next time for the same person, and not for another', async () => {
    const first = renderApp('/o/a/w/w-1', api());
    fireEvent.click(await screen.findByRole('button', { name: 'Calendar' }));
    await screen.findByTestId('calendar');
    act(() => first.unmount());
    const again = renderApp('/o/a/w/w-1', api());
    await screen.findByTestId('calendar');
    act(() => again.unmount());
    renderApp('/o/a/w/w-1', api(workspace.views, 'u-bob'));
    await screen.findByTestId('timeline');
  });

  it('is the view the address named, too', async () => {
    const first = renderApp('/o/a/w/w-1?view=list', api());
    await screen.findByTestId('list');
    act(() => first.unmount());
    renderApp('/o/a/w/w-1', api());
    await screen.findByTestId('list');
    await waitFor(() => expect(window.localStorage.getItem('os.view.u-alice.w-1')).toBe('list'));
  });
});
