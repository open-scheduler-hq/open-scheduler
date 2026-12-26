/**
 * A workspace's blocked periods: the list sorted with the
 * past folded away, times in the workspace's zone (New York, with the browser in Berlin), types and tree entries by
 * name; a new period, in a dialog over the list, of whole days or of wall times; chosen types and entries; gone ones noted, kept through a rename
 * and dropped by a change; a stored period of whole days opening as such; seconds kept through a rename; only changes
 * sent; the server's "end not after start" at the end.
 */

import type { Schemas } from '@open-scheduler/core';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatWhen } from '../src/ui/when';
import { adminApi, bookingTypeOut, resourceOut, STAMPS, sent, workspaceOut } from './admin';
import { choose, mouse, setDay } from './controls';
import { type Handler, json, problem, refused } from './fake-api';
import { closedSaying, opened, openRow } from './over-list';
import { renderApp } from './render';

const NY = 'America/New_York';
const LAB = { ...workspaceOut('w-lab', 'Lab'), time_zone: NY };
const BASE = '/o/a/admin/advanced/workspaces/w-lab/blocked-periods';
const ZONE = process.env.TZ;
const NOTE = 'It names 1 entry that no longer exists; saving a change to this list drops it.';

function period(
  overrides: Partial<Schemas['BlockedPeriodOut']> & { id: string; name: string; start: string; end: string },
): Schemas['BlockedPeriodOut'] {
  return {
    workspace_id: 'w-lab',
    booking_type_ids: [],
    node_ids: [],
    on_violation: 'reject',
    description: null,
    metadata: {},
    external_id: null,
    ...STAMPS,
    ...overrides,
  };
}

const SUMMER = period({
  id: 'p-summer',
  name: 'Summer shutdown',
  start: '2026-07-01T04:00:00Z',
  end: '2026-07-04T04:00:00Z',
});
const NOW = period({
  id: 'p-now',
  name: 'Maintenance',
  start: '2026-06-15T13:30:00Z',
  end: '2026-06-15T19:00:00Z',
  booking_type_ids: ['bt-lab'],
  node_ids: ['n-scope'],
  on_violation: 'warn',
});
const SPRING = period({
  id: 'p-spring',
  name: 'Spring audit',
  start: '2026-03-02T05:00:00Z',
  end: '2026-03-03T05:00:00Z',
});
const WINTER = period({
  id: 'p-winter',
  name: 'Winter audit',
  start: '2026-01-05T05:00:00Z',
  end: '2026-01-06T05:00:00Z',
});
const GONE = period({
  id: 'p-gone',
  name: 'Audit',
  start: '2026-08-10T17:30:15Z',
  end: '2026-08-10T19:00:00Z',
  booking_type_ids: ['bt-vac', 'bt-gone'],
  node_ids: ['n-scope', 'n-gone'],
});
const PERIODS = [GONE, WINTER, SUMMER, NOW, SPRING];

const NODES = [
  { id: 'n-site', workspace_id: 'w-lab', parent_id: null, position: 0, label: 'Site', resource_id: null },
  { id: 'n-scope', workspace_id: 'w-lab', parent_id: 'n-site', position: 0, label: null, resource_id: 'r-scope' },
  { id: 'n-van', workspace_id: 'w-lab', parent_id: null, position: 1, label: null, resource_id: 'r-van' },
];

function api(routes: Record<string, Handler> = {}) {
  let periods = PERIODS;
  return adminApi({
    'GET /api/v1/me': () => json({ user: { id: 'u-alice', groups: [] }, tenant_admin: true }),
    'GET /api/v1/workspaces': () => json({ items: [LAB], next_cursor: null, actions: { 'w-lab': ['admin'] } }),
    'GET /api/v1/workspaces/{workspace_id}': () => json(LAB),
    'GET /api/v1/booking-types': () =>
      json({
        items: [
          bookingTypeOut({ id: 'bt-vac', name: 'Vacation' }),
          bookingTypeOut({ id: 'bt-lab', name: 'Lab booking' }),
        ],
        next_cursor: null,
      }),
    'GET /api/v1/workspaces/{workspace_id}/nodes': () => json(NODES),
    'GET /api/v1/resources': () =>
      json({
        items: [
          resourceOut({ id: 'r-scope', name: 'Microscope', resource_type_id: 'rt' }),
          resourceOut({ id: 'r-van', name: 'Van', resource_type_id: 'rt' }),
        ],
        next_cursor: null,
      }),
    'GET /api/v1/blocked-periods': () => json({ items: periods, next_cursor: null }),
    'GET /api/v1/blocked-periods/{blocked_period_id}': (request) => {
      const found = periods.find((item) => item.id === request.params.blocked_period_id);
      return found ? json(found) : refused(404, 'not_found');
    },
    'POST /api/v1/blocked-periods': (request) => {
      const made = period({ id: 'p-new', name: 'x', start: '', end: '', ...(request.body as object) });
      periods = [...periods, made];
      return json(made, 201);
    },
    'PATCH /api/v1/blocked-periods/{blocked_period_id}': (request) => {
      const id = request.params.blocked_period_id;
      periods = periods.map((item) => (item.id === id ? { ...item, ...(request.body as object) } : item));
      return json(periods.find((item) => item.id === id));
    },
    'DELETE /api/v1/blocked-periods/{blocked_period_id}': () => new Response(null, { status: 204 }),
    ...routes,
  });
}

function rowsOf(table: HTMLElement): string[][] {
  return [...table.querySelectorAll('tbody tr')].map((row) =>
    [...row.querySelectorAll('td')].slice(0, 5).map((cell) => (cell.textContent ?? '').trim()),
  );
}

function patches(fake: ReturnType<typeof api>) {
  return fake.requests.filter((request) => request.method === 'PATCH').map((request) => request.body);
}

beforeEach(() => {
  process.env.TZ = 'Europe/Berlin';
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-06-15T12:00:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
  process.env.TZ = ZONE;
});

describe('the blocked periods list', () => {
  it('lists current and coming periods by start, in the workspace’s zone, with types and entries by name', async () => {
    renderApp(BASE, api());
    const table = await screen.findByRole('table', { name: 'Blocked periods' });
    expect(screen.getByText('Times are in this workspace’s time zone, America/New_York.')).toBeTruthy();
    expect(rowsOf(table)).toEqual([
      ['Maintenance', formatWhen(NOW.start, NOW.end, 'en', NY), 'Lab booking', 'Microscope', 'Warns'],
      [
        'Summer shutdown',
        formatWhen(SUMMER.start, SUMMER.end, 'en', NY),
        'Every booking type',
        'The whole tree',
        'Refuses',
      ],
      ['Audit', formatWhen(GONE.start, GONE.end, 'en', NY), 'Vacation', 'Microscope', 'Refuses'],
    ]);
    expect(formatWhen(SUMMER.start, SUMMER.end, 'en', NY).replace(/\s/g, ' ')).toBe('Jul 1 – 3, 2026');
    expect(screen.getByRole('link', { name: 'Maintenance' }).getAttribute('href')).toBe(`${BASE}/p-now`);
  });

  it('folds the past ones away, newest first', async () => {
    renderApp(BASE, api());
    const folded = await screen.findByRole('button', { name: 'Past periods', expanded: false });
    expect(screen.queryByRole('table', { name: 'Past periods' })).toBeNull();
    fireEvent.click(folded);
    const past = await screen.findByRole('table', { name: 'Past periods' });
    expect(rowsOf(past).map((row) => row[0])).toEqual(['Spring audit', 'Winter audit']);
  });

  it('asks before deleting one', async () => {
    const fake = api();
    renderApp(BASE, fake);
    const table = await screen.findByRole('table', { name: 'Blocked periods' });
    const row = screen.getByRole('link', { name: 'Summer shutdown' }).closest('tr') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Delete' }));
    fireEvent.click(within(row).getByRole('button', { name: 'Delete this period' }));
    await waitFor(() => expect(rowsOf(table)).toHaveLength(2));
    expect(sent(fake.requests, 'DELETE', '/api/v1/blocked-periods/p-summer')).toHaveLength(1);
  });
});

describe('a new blocked period', () => {
  it('sends the workspace’s day starts for whole days, the long day included', async () => {
    const fake = api();
    const app = renderApp(BASE, fake);
    fireEvent.click(await screen.findByRole('link', { name: 'New blocked period' }));
    const form = within(await opened('New blocked period'));
    expect(app.location()).toBe(`${BASE}/new`);
    fireEvent.change(await form.findByLabelText('Name'), { target: { value: 'Inventory' } });
    expect((screen.getByLabelText('All day') as HTMLInputElement).checked).toBe(true);
    expect(form.getByText('Times are in this workspace’s time zone, America/New_York.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('First day'), { target: { value: '2026-11-01' } });
    fireEvent.change(screen.getByLabelText('Last day'), { target: { value: '2026-11-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create blocked period' }));
    await closedSaying('Added Inventory.', 'Inventory');
    expect(app.location()).toBe(BASE);
    expect(sent(fake.requests, 'POST', '/api/v1/blocked-periods').map((request) => request.body)).toEqual([
      {
        workspace_id: 'w-lab',
        name: 'Inventory',
        start: '2026-11-01T04:00:00.000Z',
        end: '2026-11-02T05:00:00.000Z',
        booking_type_ids: [],
        node_ids: [],
        on_violation: 'reject',
        description: null,
      },
    ]);
  });

  it('sends wall times of the workspace’s zone, one Berlin skips too, and the types and entries chosen', async () => {
    const fake = api();
    renderApp(`${BASE}/new`, fake);
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Night work' } });
    fireEvent.click(screen.getByLabelText('All day'));
    fireEvent.change(screen.getByLabelText('Start'), { target: { value: '2026-03-29T02:30' } });
    fireEvent.change(screen.getByLabelText('End'), { target: { value: '2026-03-29T04:00' } });
    fireEvent.click(screen.getByLabelText('Chosen types'));
    fireEvent.click(screen.getByLabelText('Lab booking'));
    fireEvent.click(screen.getByLabelText('Chosen entries'));
    expect(screen.getByText('An entry covers everything under it.')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Microscope'));
    fireEvent.change(screen.getByLabelText('When a booking falls in it'), { target: { value: 'warn' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create blocked period' }));
    await waitFor(() => expect(sent(fake.requests, 'POST', '/api/v1/blocked-periods')).toHaveLength(1));
    expect(sent(fake.requests, 'POST', '/api/v1/blocked-periods')[0]?.body).toMatchObject({
      start: '2026-03-29T06:30:00.000Z',
      end: '2026-03-29T08:00:00.000Z',
      booking_type_ids: ['bt-lab'],
      node_ids: ['n-scope'],
      on_violation: 'warn',
    });
  });

  it('takes days typed with a mouse, and what happens from its list', async () => {
    mouse();
    const fake = api();
    renderApp(`${BASE}/new`, fake);
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Inventory' } });
    await setDay(screen.getByLabelText('First day'), '2026-11-01');
    await setDay(screen.getByLabelText('Last day'), '2026-11-02');
    await choose(screen.getByLabelText('When a booking falls in it'), 'Allow it with a warning');
    fireEvent.click(screen.getByRole('button', { name: 'Create blocked period' }));
    await waitFor(() => expect(sent(fake.requests, 'POST', '/api/v1/blocked-periods')).toHaveLength(1));
    expect(sent(fake.requests, 'POST', '/api/v1/blocked-periods')[0]?.body).toMatchObject({
      start: '2026-11-01T04:00:00.000Z',
      end: '2026-11-03T05:00:00.000Z',
      on_violation: 'warn',
    });
  });

  it('indents the tree’s entries by depth', async () => {
    renderApp(`${BASE}/new`, api());
    fireEvent.click(await screen.findByLabelText('Chosen entries'));
    const depth = (name: string) => screen.getByLabelText(name).closest('[data-depth]')?.getAttribute('data-depth');
    expect([depth('Site'), depth('Microscope'), depth('Van')]).toEqual(['0', '1', '0']);
  });

  it('refuses “Chosen types” with none chosen before sending', async () => {
    const fake = api();
    renderApp(`${BASE}/new`, fake);
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Nothing' } });
    fireEvent.change(screen.getByLabelText('First day'), { target: { value: '2026-11-01' } });
    fireEvent.change(screen.getByLabelText('Last day'), { target: { value: '2026-11-01' } });
    fireEvent.click(screen.getByLabelText('Chosen types'));
    fireEvent.click(screen.getByRole('button', { name: 'Create blocked period' }));
    expect(await screen.findByText('Choose at least one.')).toBeTruthy();
    expect(sent(fake.requests, 'POST', '/api/v1/blocked-periods')).toHaveLength(0);
  });

  it('unfolds the past ones for one that is over already', async () => {
    renderApp(`${BASE}/new`, api());
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Last week' } });
    fireEvent.change(screen.getByLabelText('First day'), { target: { value: '2026-06-08' } });
    fireEvent.change(screen.getByLabelText('Last day'), { target: { value: '2026-06-09' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create blocked period' }));
    await closedSaying('Added Last week.', 'Last week');
    expect(screen.getByRole('button', { name: 'Past periods', expanded: true })).toBeTruthy();
  });
});

describe('a blocked period’s form', () => {
  it('opens a period of whole days as all day, and sends only what changed', async () => {
    const fake = api();
    renderApp(BASE, fake);
    await openRow('Summer shutdown');
    expect((screen.getByLabelText('All day') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('First day') as HTMLInputElement).value).toBe('2026-07-01');
    expect((screen.getByLabelText('Last day') as HTMLInputElement).value).toBe('2026-07-03');
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Building closed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await closedSaying('Saved.', 'Summer shutdown');
    expect(patches(fake)).toEqual([{ description: 'Building closed' }]);
  });

  it('shows a timed period’s wall times, keeps its seconds through a rename, and drops nothing', async () => {
    const fake = api();
    renderApp(`${BASE}/p-gone`, fake);
    await screen.findByLabelText('Name');
    expect((screen.getByLabelText('All day') as HTMLInputElement).checked).toBe(false);
    expect((screen.getByLabelText('Start') as HTMLInputElement).value).toBe('2026-08-10T13:30');
    expect((screen.getByLabelText('End') as HTMLInputElement).value).toBe('2026-08-10T15:00');
    expect(screen.getAllByText(NOTE)).toHaveLength(2);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Audit (moved)' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await closedSaying('Saved.', 'Audit (moved)');
    expect(patches(fake)).toEqual([{ name: 'Audit (moved)' }]);
  });

  it('fills the days from the stored times when "All day" is ticked, and the times from the days when it isn’t', async () => {
    const fake = api();
    renderApp(`${BASE}/p-gone`, fake);
    fireEvent.click(await screen.findByLabelText('All day'));
    expect((screen.getByLabelText('First day') as HTMLInputElement).value).toBe('2026-08-10');
    expect((screen.getByLabelText('Last day') as HTMLInputElement).value).toBe('2026-08-10');
    fireEvent.click(screen.getByLabelText('All day'));
    expect((screen.getByLabelText('Start') as HTMLInputElement).value).toBe('2026-08-10T13:30');
    expect((screen.getByLabelText('End') as HTMLInputElement).value).toBe('2026-08-10T15:00');
  });

  it('gives a timed period that ends at midnight the day before as its last day', async () => {
    const late = period({ id: 'p-late', name: 'Late', start: '2026-03-10T13:00:00Z', end: '2026-03-12T04:00:00Z' });
    const fake = api({ 'GET /api/v1/blocked-periods/{blocked_period_id}': () => json(late) });
    renderApp(`${BASE}/p-late`, fake);
    expect(((await screen.findByLabelText('End')) as HTMLInputElement).value).toBe('2026-03-12T00:00');
    fireEvent.click(screen.getByLabelText('All day'));
    expect((screen.getByLabelText('First day') as HTMLInputElement).value).toBe('2026-03-10');
    expect((screen.getByLabelText('Last day') as HTMLInputElement).value).toBe('2026-03-11');
  });

  it('opens a whole-day period’s times at its first and after its last day when "All day" is unticked', async () => {
    const fake = api();
    renderApp(`${BASE}/p-summer`, fake);
    fireEvent.click(await screen.findByLabelText('All day'));
    expect((screen.getByLabelText('Start') as HTMLInputElement).value).toBe('2026-07-01T00:00');
    expect((screen.getByLabelText('End') as HTMLInputElement).value).toBe('2026-07-04T00:00');
  });

  it('sends a changed end alone, in the workspace’s zone', async () => {
    const fake = api();
    renderApp(`${BASE}/p-gone`, fake);
    fireEvent.change(await screen.findByLabelText('End'), { target: { value: '2026-08-10T16:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patches(fake)).toEqual([{ end: '2026-08-10T20:00:00.000Z' }]));
  });

  it('drops a gone type when the types change, and leaves the entries alone', async () => {
    const fake = api();
    renderApp(`${BASE}/p-gone`, fake);
    await screen.findByLabelText('Name');
    expect((screen.getByLabelText('Chosen types') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('Vacation') as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByLabelText('Lab booking'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patches(fake)).toEqual([{ booking_type_ids: ['bt-vac', 'bt-lab'] }]));
  });

  it('refuses a change that leaves the chosen entries empty', async () => {
    const fake = api();
    renderApp(`${BASE}/p-gone`, fake);
    await screen.findByLabelText('Name');
    fireEvent.click(screen.getByLabelText('Microscope'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Choose at least one.')).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Where' }).getAttribute('aria-invalid')).toBe('true');
    expect(patches(fake)).toHaveLength(0);
  });

  it.each([
    ['p-gone', 'End'],
    ['p-summer', 'Last day'],
  ])('shows an end not after the start at the end (%s)', async (id, label) => {
    const fake = api({
      'PATCH /api/v1/blocked-periods/{blocked_period_id}': () =>
        json(
          problem(422, 'validation_failed', {
            errors: [{ code: 'value.invalid', path: ['end'], params: { reason: 'not_after_start' } }],
          }),
          422,
        ),
    });
    renderApp(`${BASE}/${id}`, fake);
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Other' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('The end must be after the start.')).toBeTruthy();
    expect(screen.getByLabelText(label).getAttribute('aria-invalid')).toBe('true');
  });

  it('says a period is gone, over the list, also when it went while it was edited', async () => {
    const app = renderApp(
      `${BASE}/p-none`,
      api({ 'PATCH /api/v1/blocked-periods/{blocked_period_id}': () => refused(404, 'not_found') }),
    );
    const dialog = await opened('Blocked periods');
    expect(await within(dialog).findByText('This blocked period is gone.')).toBeTruthy();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(app.location()).toBe(BASE);
    const form = within(await openRow('Audit'));
    fireEvent.change(form.getByLabelText('Name'), { target: { value: 'Other' } });
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    await closedSaying('This blocked period is gone.', 'Audit');
  });
});
