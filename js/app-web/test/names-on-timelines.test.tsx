/**
 * On every page with a timeline a row's name opens what it is in a dialog over it (`?resource=<id>`), as a name in a
 * list does, and closing it is back where one was.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { resourceOut } from './admin';
import { adminWorld } from './equipment-admin';
import { type Handler, json, refused } from './fake-api';
import { leaveWorld } from './leave';
import { planningWorld } from './planning';
import { apiFor, renderApp, sessionOut } from './render';

const seen = vi.hoisted(() => ({ props: {} as Record<string, unknown> }));

vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => () => <div data-testid={name} />;
  const Timeline = (props: Record<string, unknown>) => {
    seen.props = props;
    return <div data-testid="timeline" />;
  };
  return { Timeline, BookingList: view('list'), BookingForm: view('form'), Balances: view('balances') };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div data-testid="calendar" /> }));

const PRESSED = resourceOut({ id: 'x-1', name: 'What was pressed', resource_type_id: 'rt-x' });
const more: Record<string, Handler> = {
  'GET /api/v1/resources/{resource_id}': () => json(PRESSED),
  'GET /api/v1/resource-types/{resource_type_id}': () => refused(404, 'http.not_found'),
};
const TEAM = { id: 'w-1', name: 'Team', time_zone: 'Europe/Berlin', description: '', metadata: {}, external_id: null };

const PAGES: [name: string, at: string, api: () => ReturnType<typeof apiFor>][] = [
  ['Rooms', '/o/a/equipment/calendar?show=timeline', () => adminWorld({ more })],
  ['Leave’s team calendar', '/o/a/leave/calendar', () => leaveWorld({ more })],
  ['Planning’s schedule', '/o/a/planning', () => planningWorld({ more })],
  [
    'a workspace',
    '/o/a/w/w-1?view=timeline',
    () =>
      apiFor(sessionOut(), undefined, {
        'GET /api/v1/workspaces': () => json({ items: [TEAM], next_cursor: null, actions: { 'w-1': ['book'] } }),
        'GET /api/v1/workspaces/{workspace_id}': () => json(TEAM),
        'GET /api/v1/notices/count': () => json({ unread: 0 }),
        ...more,
      }),
  ],
];

beforeEach(() => {
  seen.props = {};
  window.localStorage.clear();
});

it.each(PAGES)('opens it on %s', async (_, at, api) => {
  const view = renderApp(at, api());
  await screen.findByTestId('timeline');
  expect(seen.props.openResources).toBe(true);
  const event = new CustomEvent('os-open-resource', { detail: { resource: 'x-1' } });
  act(() => (seen.props.onOpenResource as (event: Event) => void)(event));
  const dialog = await screen.findByRole('dialog', { name: 'What was pressed' });
  expect(view.location()).toBe(`${at}${at.includes('?') ? '&' : '?'}resource=x-1`);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(view.location()).toBe(at);
});

it.each(PAGES)(
  'keeps it open on %s as the timeline says that it moved, which it does a moment later',
  async (_, at, api) => {
    const view = renderApp(at, api());
    await screen.findByTestId('timeline');
    const tell = (prop: string, type: string, detail: object) =>
      act(() => (seen.props[prop] as (event: Event) => void)(new CustomEvent(type, { detail })));
    tell('onOpenResource', 'os-open-resource', { resource: 'x-1' });
    const dialog = await screen.findByRole('dialog', { name: 'What was pressed' });
    const day = new Date('2027-06-07T00:00:00');
    const span = { start: day, end: day, visibleStart: day, visibleEnd: day };
    tell('onViewChange', 'os-view-change', { view: 'week', date: '2027-06-07', ...span });
    await waitFor(() => expect(view.location()).toContain('date=2027-06-07'));
    expect(view.location()).toContain('resource=x-1');
    expect(screen.getByRole('dialog', { name: 'What was pressed' })).toBe(dialog);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(view.location()).toContain('date=2027-06-07'));
    expect(view.location()).not.toContain('resource');
  },
);
