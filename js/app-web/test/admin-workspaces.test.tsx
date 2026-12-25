/**
 * The workspaces in the admin area: the list with what the admin may do in each,
 * an empty one, a workspace's page (its settings, the template export, deleting it), and what a page says when the
 * admin may not change or view one.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adminApi, sent, workspaceOut } from './admin';
import { choose, chosen, mouse } from './controls';
import { type Handler, json, refused } from './fake-api';
import { renderApp } from './render';

const TEAM = { ...workspaceOut('w-team', 'Team'), description: 'The whole team' };
const LAB = { ...workspaceOut('w-lab', 'Lab'), time_zone: 'UTC' };
const ODD = workspaceOut('w-odd', 'R&D/Lab: 2');

function api(routes: Record<string, Handler> = {}) {
  return adminApi({
    'GET /api/v1/workspaces': (request) =>
      request.query.get('cursor') === 'c2'
        ? json({ items: [LAB, ODD], next_cursor: null, actions: { 'w-lab': ['view'], 'w-odd': ['view', 'admin'] } })
        : json({ items: [TEAM], next_cursor: 'c2', actions: { 'w-team': ['view', 'book', 'admin'] } }),
    'GET /api/v1/workspaces/{workspace_id}': (request) => {
      const found = [TEAM, LAB, ODD].find((item) => item.id === request.params.workspace_id);
      return found ? json(found) : refused(404, 'not_found');
    },
    ...routes,
  });
}

function rowOf(name: string): HTMLElement {
  const row = within(screen.getByRole('main')).getByRole('link', { name }).closest('tr');
  if (!row) throw new Error(`no row for ${name}`);
  return row;
}

let downloads: { name: string; blob: Blob }[] = [];

beforeEach(() => {
  downloads = [];
  let last: Blob | null = null;
  vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
    ...new Intl.DateTimeFormat('en', { timeZone: 'UTC' }).resolvedOptions(),
    timeZone: 'Europe/Berlin',
  });
  vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
    last = blob as Blob;
    return 'blob:test';
  });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    if (last) downloads.push({ name: this.download, blob: last });
  });
});

afterEach(() => vi.restoreAllMocks());

describe('the workspaces in the admin area', () => {
  it('lists every page’s workspaces with their time zone and description', async () => {
    const fake = api();
    renderApp('/o/a/admin/advanced/workspaces', fake);
    await screen.findByRole('link', { name: 'Lab' });
    const cells = (name: string) => [...rowOf(name).querySelectorAll('td')].slice(0, 3).map((cell) => cell.textContent);
    expect(cells('Team')).toEqual(['Team', 'Europe/Berlin', 'The whole team']);
    expect(cells('Lab')).toEqual(['Lab', 'UTC', '']);
    expect(within(screen.getByRole('main')).getByRole('link', { name: 'Team' }).getAttribute('href')).toBe(
      '/o/a/admin/advanced/workspaces/w-team',
    );
    expect(screen.getByRole('link', { name: 'New workspace' }).getAttribute('href')).toBe(
      '/o/a/admin/advanced/workspaces/new',
    );
    const reads = sent(fake.requests, 'GET', '/api/v1/workspaces').filter(
      (request) => request.query.get('limit') === '200',
    );
    expect(reads.every((request) => request.query.get('include') === 'actions')).toBe(true);
  });

  it('says whose workspaces show when there are none', async () => {
    renderApp(
      '/o/a/admin/advanced/workspaces',
      api({ 'GET /api/v1/workspaces': () => json({ items: [], next_cursor: null, actions: {} }) }),
    );
    expect(await screen.findByText('You see the workspaces your roles let you view.')).toBeTruthy();
  });

  it('creates an empty one in the browser’s time zone and opens it', async () => {
    const fake = api({
      'POST /api/v1/workspaces': (request) =>
        json({ ...workspaceOut('w-new', 'Rooms'), ...(request.body as object) }, 201),
      'GET /api/v1/workspaces/{workspace_id}': () => json(workspaceOut('w-new', 'Rooms')),
    });
    const app = renderApp('/o/a/admin/advanced/workspaces/new', fake);
    expect(((await screen.findByLabelText('Empty')) as HTMLInputElement).checked).toBe(true);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: ' Rooms ' } });
    expect((screen.getByLabelText('Time zone') as HTMLSelectElement).value).toBe('Europe/Berlin');
    fireEvent.click(screen.getByRole('button', { name: 'Create workspace' }));
    await waitFor(() => expect(app.location()).toBe('/o/a/admin/advanced/workspaces/w-new'));
    expect(sent(fake.requests, 'POST', '/api/v1/workspaces')[0]?.body).toEqual({
      name: 'Rooms',
      time_zone: 'Europe/Berlin',
      description: null,
    });
  });

  it('sends only what changed and starts again from the answer', async () => {
    let stored = TEAM;
    const fake = api({
      'GET /api/v1/workspaces/{workspace_id}': () => json(stored),
      'PATCH /api/v1/workspaces/{workspace_id}': (request) => {
        stored = { ...stored, ...(request.body as object) };
        return json(stored);
      },
    });
    renderApp('/o/a/admin/advanced/workspaces/w-team', fake);
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Crew' } });
    fireEvent.change(screen.getByLabelText('Time zone'), { target: { value: 'UTC' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const saved = await screen.findByText('Saved.');
    await waitFor(() => expect(document.activeElement).toBe(saved));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Team' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent(fake.requests, 'PATCH', '/api/v1/workspaces/w-team')).toHaveLength(2));
    expect(sent(fake.requests, 'PATCH', '/api/v1/workspaces/w-team').map((request) => request.body)).toEqual([
      { name: 'Crew', time_zone: 'UTC' },
      { name: 'Team' },
    ]);
  });

  it('saves the views as one object: the host’s part kept as it is, a cleared choice left out', async () => {
    const host = { app: { colors: ['red', ['blue']] }, other: null };
    let stored = { ...TEAM, views: { range: 'month', group_by: 'department', utilization: 'percent', host } };
    const fake = api({
      'GET /api/v1/workspaces/{workspace_id}': () => json(stored),
      'PATCH /api/v1/workspaces/{workspace_id}': (request) => {
        stored = { ...stored, ...(request.body as object) };
        return json(stored);
      },
    });
    renderApp('/o/a/admin/advanced/workspaces/w-team', fake);
    const views = await screen.findByRole('region', { name: 'Views' });
    expect((within(views).getByLabelText('Range') as HTMLSelectElement).value).toBe('month');
    expect((within(views).getByLabelText('Group by') as HTMLInputElement).value).toBe('department');
    fireEvent.change(within(views).getByLabelText('Starting view'), { target: { value: 'calendar' } });
    fireEvent.change(within(views).getByLabelText('Range'), { target: { value: '' } });
    fireEvent.change(within(views).getByLabelText('Utilization strip'), { target: { value: 'left' } });
    fireEvent.click(within(views).getByRole('button', { name: 'Save views' }));
    await waitFor(() => expect(sent(fake.requests, 'PATCH', '/api/v1/workspaces/w-team')).toHaveLength(1));
    expect(sent(fake.requests, 'PATCH', '/api/v1/workspaces/w-team')[0]?.body).toEqual({
      views: { default: 'calendar', group_by: 'department', utilization: 'left', host },
    });
    expect(await within(views).findByText('Saved.')).toBeTruthy();
  });

  it('takes its time zone and its views from their lists with a mouse', async () => {
    mouse();
    let stored = { ...TEAM, views: { range: 'month' } };
    const fake = api({
      'GET /api/v1/workspaces/{workspace_id}': () => json(stored),
      'PATCH /api/v1/workspaces/{workspace_id}': (request) => {
        stored = { ...stored, ...(request.body as object) };
        return json(stored);
      },
    });
    renderApp('/o/a/admin/advanced/workspaces/w-team', fake);
    const views = within(await screen.findByRole('region', { name: 'Views' }));
    expect(chosen(views.getByLabelText('Range'))).toBe('Month');
    await choose(views.getByLabelText('Starting view'), 'Calendar');
    await choose(views.getByLabelText('Range'), 'Default');
    fireEvent.click(views.getByRole('button', { name: 'Save views' }));
    await waitFor(() => expect(sent(fake.requests, 'PATCH', '/api/v1/workspaces/w-team')).toHaveLength(1));
    await choose(screen.getByLabelText('Time zone'), 'Asia/Tokyo');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent(fake.requests, 'PATCH', '/api/v1/workspaces/w-team')).toHaveLength(2));
    expect(sent(fake.requests, 'PATCH', '/api/v1/workspaces/w-team').map((request) => request.body)).toEqual([
      { views: { default: 'calendar' } },
      { time_zone: 'Asia/Tokyo' },
    ]);
  });

  it('lets only the workspace’s administrators change it', async () => {
    renderApp('/o/a/admin/advanced/workspaces/w-lab', api());
    expect(await screen.findByText('Only this workspace’s administrators can change it.')).toBeTruthy();
    for (const label of ['Name', 'Time zone', 'Description', 'Include the tree’s resources']) {
      expect((screen.getByLabelText(label) as HTMLInputElement).disabled).toBe(true);
    }
    for (const name of ['Save', 'Download template', 'Delete this workspace']) {
      expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(true);
    }
  });

  it('downloads its template, with the tree’s resources when asked, under a name a file can hold', async () => {
    const fake = api({
      'GET /api/v1/workspaces/{workspace_id}/template': (request) =>
        json({ name: request.params.workspace_id, resources: request.query.get('resources') }),
    });
    renderApp('/o/a/admin/advanced/workspaces/w-odd', fake);
    fireEvent.click(await screen.findByLabelText('Include the tree’s resources'));
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Download template' }) as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Download template' }));
    await waitFor(() => expect(downloads).toHaveLength(1));
    const [file] = downloads;
    if (!file) throw new Error('nothing downloaded');
    expect(file.name).toBe('R&D-Lab- 2.json');
    expect(JSON.parse(await file.blob.text())).toEqual({ name: 'w-odd', resources: 'true' });
    expect(sent(fake.requests, 'GET', '/api/v1/workspaces/w-odd/template')[0]?.query.get('resources')).toBe('true');
  });

  it('deletes it only once its name is typed, and says so on the list', async () => {
    const fake = api({ 'DELETE /api/v1/workspaces/{workspace_id}': () => new Response(null, { status: 204 }) });
    const app = renderApp('/o/a/admin/advanced/workspaces/w-team', fake);
    const open = await screen.findByRole('button', { name: 'Delete this workspace' });
    await waitFor(() => expect((open as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(open);
    const dialog = within(await screen.findByRole('dialog', { name: 'Delete the workspace Team?' }));
    expect(dialog.getByText(/its bookings and series/)).toBeTruthy();
    const confirm = dialog.getByRole('button', { name: 'Delete' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(dialog.getByLabelText('Type the workspace’s name: Team'), { target: { value: 'team' } });
    expect(confirm.disabled).toBe(true);
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent(fake.requests, 'DELETE', '/api/v1/workspaces/w-team')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Delete this workspace' }));
    const again = within(await screen.findByRole('dialog', { name: 'Delete the workspace Team?' }));
    fireEvent.change(again.getByLabelText('Type the workspace’s name: Team'), { target: { value: 'Team' } });
    fireEvent.click(again.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(app.location()).toBe('/o/a/admin/advanced/workspaces'));
    const status = await screen.findByText('Workspace Team deleted.');
    await waitFor(() => expect(document.activeElement).toBe(status));
  });

  describe('a product’s workspace (M10 spec §2.5)', () => {
    const DESKS = { ...workspaceOut('w-desks', 'Desk board'), product: 'shelf.desks' };
    const product = {
      id: 'shelf.desks',
      plugin: 'shelf',
      // A message key, as the server sends it; one of the app's own stands for the plugin's text here.
      name: 'app.nav.products',
      description: '',
      pages: [],
      home: null,
      added: true,
      enabled: true,
      workspace_id: 'w-desks',
    };
    const withProduct = (routes: Record<string, Handler> = {}) =>
      api({
        'GET /api/app/v1/products': () => json([product]),
        'GET /api/v1/workspaces': () =>
          json({
            items: [TEAM, DESKS],
            next_cursor: null,
            actions: { 'w-team': ['view', 'admin'], 'w-desks': ['view', 'admin'] },
          }),
        'GET /api/v1/workspaces/{workspace_id}': () => json(DESKS),
        ...routes,
      });

    it('is marked with its product on the list', async () => {
      renderApp('/o/a/admin/advanced/workspaces', withProduct());
      const row = await waitFor(() => rowOf('Desk board'));
      expect(await within(row).findByText('Products')).toBeTruthy(); // the products are read beside the list
      expect(within(rowOf('Team')).queryByText('Products')).toBeNull();
    });

    it('is deleted with its product’s data, under Admin → Products, not here', async () => {
      renderApp('/o/a/admin/advanced/workspaces/w-desks', withProduct());
      const where = await screen.findByRole('link', { name: 'Admin → Products' });
      expect(where.getAttribute('href')).toBe('/o/a/admin/products');
      expect(screen.getByText(/holds the product Products:/)).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Delete this workspace' })).toBeNull();
    });
  });

  it('says a workspace that’s gone is gone', async () => {
    renderApp('/o/a/admin/advanced/workspaces/w-nope', api());
    expect(await screen.findByText('This workspace is gone.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'All workspaces' }).getAttribute('href')).toBe(
      '/o/a/admin/advanced/workspaces',
    );
  });

  it('says how to see a workspace the admin’s roles don’t let them view', async () => {
    renderApp(
      '/o/a/admin/advanced/workspaces/w-hidden',
      api({ 'GET /api/v1/workspaces/{workspace_id}': () => refused(403, 'forbidden') }),
    );
    const sentence = 'Your roles don’t let you view this workspace: give yourself a role in it under Assignments.';
    const paragraph = await screen.findByText(
      (_, element) => element?.tagName === 'P' && element.textContent === sentence,
    );
    expect(within(paragraph).getByRole('link', { name: 'Assignments' }).getAttribute('href')).toBe(
      '/o/a/admin/assignments',
    );
  });
});
