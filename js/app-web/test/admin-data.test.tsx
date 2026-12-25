/**
 * The organization's data in the admin area: the bookings, resources and
 * balances CSV exports, each query in the UI's language (German with semicolons), bookings' days as the workspace's
 * midnights, each file saved under the server's name, refusals at their form; nothing when the server's `csv` is off.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { adminApi, pluginOut, sent, workspaceOut } from './admin';
import { choose, chosen, dayOf, mouse, setDay } from './controls';
import { type Handler, json, refused } from './fake-api';
import { renderApp, sessionOut } from './render';

const ZONE = process.env.TZ;
const TEAM = workspaceOut('w-team', 'Team');
const NEW_YORK = { ...workspaceOut('w-ny', 'New York'), time_zone: 'America/New_York' };

function csv(name: string): Response {
  return new Response('Name;Start\n', {
    status: 200,
    headers: { 'content-type': 'text/csv', 'content-disposition': `attachment; filename="${name}"` },
  });
}

function api(routes: Record<string, Handler> = {}, session = sessionOut()) {
  return adminApi(
    {
      'GET /api/v1/plugins': () => json([pluginOut('csv', { builtin: true })]),
      'GET /api/v1/workspaces': () => json({ items: [TEAM, NEW_YORK], next_cursor: null, actions: {} }),
      'GET /api/v1/quotas': (request) =>
        json({
          items:
            request.query.get('workspace_id') === 'w-ny'
              ? [{ id: 'q-ny', name: 'Vacation NY' }]
              : [{ id: 'q-team', name: 'Vacation' }],
          next_cursor: null,
        }),
      'GET /api/v1/plugins/csv/bookings': () => csv('bookings-team.csv'),
      'GET /api/v1/plugins/csv/resources': () => csv('resources.csv'),
      'GET /api/v1/plugins/csv/balances': () => csv('balances.csv'),
      ...routes,
    },
    { session },
  );
}

let downloads: string[] = [];

beforeAll(() => {
  process.env.TZ = 'Europe/Berlin';
});

afterAll(() => {
  process.env.TZ = ZONE;
});

beforeEach(() => {
  downloads = [];
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-03-15T12:00:00Z'));
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    downloads.push(this.download);
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function form(name: string) {
  return within(screen.getByRole('form', { name }));
}

function query(fake: ReturnType<typeof api>, path: string) {
  const [request] = sent(fake.requests, 'GET', path);
  if (!request) throw new Error(`nothing sent to ${path}`);
  const entries: Record<string, string | string[]> = {};
  for (const key of new Set(request.query.keys())) {
    const values = request.query.getAll(key);
    entries[key] = values.length > 1 ? values : (values[0] ?? '');
  }
  return entries;
}

describe('the bookings export', () => {
  it('sends the workspace’s midnights of this month, the checked statuses, and saves the server’s file', async () => {
    const fake = api();
    renderApp('/o/a/admin/data', fake);
    const bookings = await screen.findByRole('form', { name: 'Bookings' });
    const select = within(bookings).getByLabelText('Workspace') as HTMLSelectElement;
    await waitFor(() => expect(select.options.length).toBe(2));
    fireEvent.change(select, { target: { value: 'w-ny' } });
    expect((form('Bookings').getByLabelText('First day') as HTMLInputElement).value).toBe('2026-03-01');
    expect((form('Bookings').getByLabelText('Last day') as HTMLInputElement).value).toBe('2026-03-31');
    fireEvent.click(form('Bookings').getByLabelText('Requested'));
    fireEvent.click(form('Bookings').getByLabelText('Confirmed'));
    fireEvent.click(form('Bookings').getByRole('button', { name: 'Download bookings' }));
    await waitFor(() => expect(downloads).toEqual(['bookings-team.csv']));
    expect(query(fake, '/api/v1/plugins/csv/bookings')).toEqual({
      workspace_id: 'w-ny',
      from: '2026-03-01T05:00:00.000Z',
      to: '2026-04-01T04:00:00.000Z',
      status: ['requested', 'confirmed'],
      locale: 'en',
    });
  });

  it('sends the workspace, the days and the statuses picked with a mouse', async () => {
    mouse();
    const fake = api();
    renderApp('/o/a/admin/data', fake);
    await screen.findByRole('form', { name: 'Bookings' });
    await choose(form('Bookings').getByLabelText('Workspace'), 'New York');
    await setDay(form('Bookings').getByLabelText('First day'), '2026-02-02');
    await setDay(form('Bookings').getByLabelText('Last day'), '2026-02-28');
    fireEvent.click(form('Bookings').getByLabelText('Declined'));
    fireEvent.click(form('Bookings').getByRole('button', { name: 'Download bookings' }));
    await waitFor(() => expect(downloads).toEqual(['bookings-team.csv']));
    expect(query(fake, '/api/v1/plugins/csv/bookings')).toEqual({
      workspace_id: 'w-ny',
      from: '2026-02-02T05:00:00.000Z',
      to: '2026-03-01T05:00:00.000Z',
      status: 'declined',
      locale: 'en',
    });
  });

  it('asks in German with semicolons under German', async () => {
    const fake = api({}, sessionOut({ user: { ...sessionOut().user, locale: 'de-DE' } }));
    renderApp('/o/a/admin/data', fake);
    const bookings = await screen.findByRole('form', { name: 'Buchungen' });
    await waitFor(() =>
      expect((within(bookings).getByLabelText('Arbeitsbereich') as HTMLSelectElement).value).toBe('w-team'),
    );
    fireEvent.click(within(bookings).getByRole('button', { name: 'Buchungen herunterladen' }));
    await waitFor(() => expect(downloads).toHaveLength(1));
    const sentQuery = query(fake, '/api/v1/plugins/csv/bookings');
    expect(sentQuery.locale).toBe('de');
    expect(sentQuery.delimiter).toBe('semicolon');
    expect(sentQuery.status).toBeUndefined();
  });

  it('shows a window that’s too long at the last day, and a refusal at its form', async () => {
    let answer: Response = refused(422, 'validation_failed', {
      errors: [{ path: ['to'], code: 'time.window_too_large', params: { max_days: 366 } }],
    });
    const fake = api({ 'GET /api/v1/plugins/csv/bookings': () => answer });
    renderApp('/o/a/admin/data', fake);
    await screen.findByRole('form', { name: 'Bookings' });
    await waitFor(() => expect(form('Bookings').getAllByRole('option').length).toBeGreaterThan(0));
    fireEvent.click(form('Bookings').getByRole('button', { name: 'Download bookings' }));
    const last = form('Bookings').getByLabelText('Last day');
    await waitFor(() => expect(last.getAttribute('aria-invalid')).toBe('true'));
    expect(form('Bookings').getByText('The time range is too long: at most 366 days.')).toBeTruthy();
    answer = refused(403, 'forbidden');
    fireEvent.click(form('Bookings').getByRole('button', { name: 'Download bookings' }));
    expect((await form('Bookings').findByRole('alert')).textContent).toContain('You don’t have permission');
    expect(downloads).toEqual([]);
  });
});

describe('the resources and balances exports', () => {
  it('sends every workspace’s resources without a workspace, or one workspace’s', async () => {
    const fake = api();
    renderApp('/o/a/admin/data', fake);
    await screen.findByRole('form', { name: 'Resources' });
    expect((form('Resources').getByLabelText('Every workspace’s resources') as HTMLInputElement).checked).toBe(true);
    fireEvent.click(form('Resources').getByRole('button', { name: 'Download resources' }));
    await waitFor(() => expect(downloads).toEqual(['resources.csv']));
    expect(query(fake, '/api/v1/plugins/csv/resources')).toEqual({ locale: 'en' });
  });

  it('sends one workspace’s resources once it is chosen', async () => {
    mouse();
    const fake = api();
    renderApp('/o/a/admin/data', fake);
    await screen.findByRole('form', { name: 'Resources' });
    const every = form('Resources').getByLabelText('Every workspace’s resources') as HTMLInputElement;
    fireEvent.click(form('Resources').getByLabelText('One workspace’s resources'));
    expect(every.checked).toBe(false);
    await choose(form('Resources').getByLabelText('Workspace'), 'New York');
    fireEvent.click(form('Resources').getByRole('button', { name: 'Download resources' }));
    await waitFor(() => expect(downloads).toEqual(['resources.csv']));
    expect(query(fake, '/api/v1/plugins/csv/resources')).toEqual({ workspace_id: 'w-ny', locale: 'en' });
  });

  it('sends the quota and the day picked with a mouse', async () => {
    mouse();
    const fake = api();
    renderApp('/o/a/admin/data', fake);
    await screen.findByRole('form', { name: 'Balances' });
    await choose(form('Balances').getByLabelText('Workspace'), 'New York');
    const quota = await form('Balances').findByLabelText('Quota');
    await waitFor(() => expect(chosen(quota)).toBe('Vacation NY'));
    const day = form('Balances').getByLabelText('On');
    expect(dayOf(day)).toBe('2026-03-15');
    await setDay(day, '2026-12-31');
    fireEvent.click(form('Balances').getByRole('button', { name: 'Download balances' }));
    await waitFor(() => expect(downloads).toEqual(['balances.csv']));
    expect(query(fake, '/api/v1/plugins/csv/balances')).toEqual({ quota_id: 'q-ny', date: '2026-12-31', locale: 'en' });
  });

  it('reads the chosen workspace’s quotas and sends the quota and the day', async () => {
    const fake = api();
    renderApp('/o/a/admin/data', fake);
    await screen.findByRole('form', { name: 'Balances' });
    const workspace = form('Balances').getByLabelText('Workspace') as HTMLSelectElement;
    await waitFor(() => expect(workspace.options.length).toBe(2));
    fireEvent.change(workspace, { target: { value: 'w-ny' } });
    const quota = (await form('Balances').findByLabelText('Quota')) as HTMLSelectElement;
    await waitFor(() => expect([...quota.options].map((option) => option.text)).toEqual(['Vacation NY']));
    expect((form('Balances').getByLabelText('On') as HTMLInputElement).value).toBe('2026-03-15');
    fireEvent.click(form('Balances').getByRole('button', { name: 'Download balances' }));
    await waitFor(() => expect(downloads).toEqual(['balances.csv']));
    expect(query(fake, '/api/v1/plugins/csv/balances')).toEqual({ quota_id: 'q-ny', date: '2026-03-15', locale: 'en' });
    expect(sent(fake.requests, 'GET', '/api/v1/quotas').map((request) => request.query.get('workspace_id'))).toContain(
      'w-ny',
    );
  });
});

describe('the balances’ quotas belong to the chosen workspace', () => {
  it('shows the read’s refusal with a retry and offers no other workspace’s quota', async () => {
    const fake = api({
      'GET /api/v1/quotas': (request) =>
        request.query.get('workspace_id') === 'w-ny'
          ? new Response('down', { status: 503 })
          : json({ items: [{ id: 'q-team', name: 'Vacation' }], next_cursor: null }),
    });
    renderApp('/o/a/admin/data', fake);
    await screen.findByRole('form', { name: 'Balances' });
    const quota = () => form('Balances').queryByLabelText('Quota') as HTMLSelectElement | null;
    await waitFor(() => expect(quota()?.options.length).toBe(1));
    fireEvent.change(form('Balances').getByLabelText('Workspace'), { target: { value: 'w-ny' } });
    expect(await form('Balances').findByRole('alert')).toBeTruthy();
    expect(quota()).toBeNull();
    expect(form('Balances').getByRole('button', { name: 'Try again' })).toBeTruthy();
    expect((form('Balances').getByRole('button', { name: 'Download balances' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    fireEvent.click(form('Balances').getByRole('button', { name: 'Download balances' }));
    expect(sent(fake.requests, 'GET', '/api/v1/plugins/csv/balances')).toEqual([]);
  });

  it('offers nothing while the chosen workspace’s quotas are read', async () => {
    let answer: (response: Response) => void = () => undefined;
    // Made before the request, so that it can be answered whenever the request arrives.
    const newYork = new Promise<Response>((resolve) => {
      answer = resolve;
    });
    const fake = api({
      'GET /api/v1/quotas': (request) =>
        request.query.get('workspace_id') === 'w-ny'
          ? newYork
          : json({ items: [{ id: 'q-team', name: 'Vacation' }], next_cursor: null }),
    });
    renderApp('/o/a/admin/data', fake);
    await screen.findByRole('form', { name: 'Balances' });
    await waitFor(() => expect(form('Balances').queryByLabelText('Quota')).not.toBeNull());
    fireEvent.change(form('Balances').getByLabelText('Workspace'), { target: { value: 'w-ny' } });
    await waitFor(() => expect(form('Balances').queryByLabelText('Quota')).toBeNull());
    expect((form('Balances').getByRole('button', { name: 'Download balances' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    answer(json({ items: [{ id: 'q-ny', name: 'Vacation NY' }], next_cursor: null }));
    const quota = (await form('Balances').findByLabelText('Quota')) as HTMLSelectElement;
    expect([...quota.options].map((option) => option.text)).toEqual(['Vacation NY']);
  });
});

describe('without CSV exports on the server', () => {
  it('says they’re off and shows no form', async () => {
    renderApp('/o/a/admin/data', api({ 'GET /api/v1/plugins': () => json([]) }));
    expect(await screen.findByText('CSV exports are turned off on this server.')).toBeTruthy();
    expect(screen.queryByRole('form')).toBeNull();
  });
});

describe('a workspace’s data (part H2)', () => {
  const NY_BASE = '/o/a/admin/advanced/workspaces/w-ny/data';
  const one = (routes: Record<string, Handler> = {}) =>
    api({
      'GET /api/v1/workspaces': () =>
        json({ items: [TEAM, NEW_YORK], next_cursor: null, actions: { 'w-ny': ['admin'] } }),
      'GET /api/v1/workspaces/{workspace_id}': () => json(NEW_YORK),
      ...routes,
    });

  it('exports the workspace’s bookings without asking which workspace', async () => {
    const fake = one();
    renderApp(NY_BASE, fake);
    const bookings = await screen.findByRole('form', { name: 'Bookings' });
    expect(within(bookings).queryByLabelText('Workspace')).toBeNull();
    fireEvent.click(within(bookings).getByRole('button', { name: 'Download bookings' }));
    await waitFor(() => expect(downloads).toEqual(['bookings-team.csv']));
    expect(query(fake, '/api/v1/plugins/csv/bookings')).toEqual({
      workspace_id: 'w-ny',
      from: '2026-03-01T05:00:00.000Z',
      to: '2026-04-01T04:00:00.000Z',
      locale: 'en',
    });
  });

  it('exports the workspace’s resources only', async () => {
    const fake = one();
    renderApp(NY_BASE, fake);
    const resources = await screen.findByRole('form', { name: 'Resources' });
    expect(within(resources).queryByLabelText('Every workspace’s resources')).toBeNull();
    fireEvent.click(within(resources).getByRole('button', { name: 'Download resources' }));
    await waitFor(() => expect(downloads).toEqual(['resources.csv']));
    expect(query(fake, '/api/v1/plugins/csv/resources')).toEqual({ workspace_id: 'w-ny', locale: 'en' });
  });

  it('offers the workspace’s quotas, on the workspace’s today', async () => {
    // 03:30 UTC: the 15th in Berlin, still the 14th in New York.
    vi.setSystemTime(new Date('2026-03-15T03:30:00Z'));
    const fake = one();
    renderApp(NY_BASE, fake);
    const balances = await screen.findByRole('form', { name: 'Balances' });
    expect(within(balances).queryByLabelText('Workspace')).toBeNull();
    const quota = (await within(balances).findByLabelText('Quota')) as HTMLSelectElement;
    await waitFor(() => expect([...quota.options].map((option) => option.text)).toEqual(['Vacation NY']));
    expect((within(balances).getByLabelText('On') as HTMLInputElement).value).toBe('2026-03-14');
    fireEvent.click(within(balances).getByRole('button', { name: 'Download balances' }));
    await waitFor(() => expect(downloads).toEqual(['balances.csv']));
    expect(query(fake, '/api/v1/plugins/csv/balances')).toEqual({ quota_id: 'q-ny', date: '2026-03-14', locale: 'en' });
  });

  it('says when CSV exports are off', async () => {
    renderApp(NY_BASE, one({ 'GET /api/v1/plugins': () => json([]) }));
    expect(await screen.findByText('CSV exports are turned off on this server.')).toBeTruthy();
    expect(screen.queryByRole('form', { name: 'Bookings' })).toBeNull();
  });
});
