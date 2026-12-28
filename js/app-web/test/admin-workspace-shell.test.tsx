/**
 * A workspace's admin area and who may open the admin area: the workspace's own
 * navigation beside its settings, and admins of only some workspaces, who see "Workspaces" alone.
 */
import { createRegistry, type SettingsPanelContribution } from '@open-scheduler/core';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { adminApi, sent, workspaceOut } from './admin';
import { type Handler, json, refused } from './fake-api';
import { renderApp } from './render';

const TEAM = workspaceOut('w-team', 'Team');
const LAB = workspaceOut('w-lab', 'Lab');

/** `tenantAdmin`: whether `GET /v1/me` says so; `admin`: the workspaces whose actions include `admin`. */
function api(options: { tenantAdmin?: boolean; admin?: readonly string[] } = {}, routes: Record<string, Handler> = {}) {
  const admin = options.admin ?? ['w-team', 'w-lab'];
  const actions = (id: string) => (admin.includes(id) ? ['book', 'admin'] : ['book']);
  return adminApi({
    'GET /api/v1/me': () => json({ user: { id: 'u-alice', groups: [] }, tenant_admin: options.tenantAdmin ?? true }),
    'GET /api/v1/workspaces': () =>
      json({
        items: [TEAM, LAB],
        next_cursor: null,
        actions: { 'w-team': actions('w-team'), 'w-lab': actions('w-lab') },
      }),
    'GET /api/v1/workspaces/{workspace_id}': (request) => {
      if (request.params.workspace_id === 'w-shut') return refused(403, 'forbidden');
      const found = [TEAM, LAB].find((item) => item.id === request.params.workspace_id);
      return found ? json(found) : refused(404, 'not_found');
    },
    ...routes,
  });
}

function panelHost() {
  const registry = createRegistry();
  registry.add('settingsPanels', {
    id: 'demo.space',
    plugin: 'demo-ui',
    scope: 'workspace',
    title: 'Demo per workspace',
    mount: () => undefined,
  } as SettingsPanelContribution);
  return { registry };
}

afterEach(() => vi.restoreAllMocks());

describe('admins of only some workspaces (decision 3)', () => {
  const only = () => api({ tenantAdmin: false, admin: ['w-team'] });

  it('opens the admin area on Workspaces, with that link alone and no "New workspace"', async () => {
    const app = renderApp('/o/a/admin', only());
    await waitFor(() => expect(app.location()).toBe('/o/a/admin/advanced/workspaces'));
    const nav = await screen.findByRole('navigation', { name: 'Administration' });
    expect(
      within(nav)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['Workspaces']);
    const list = await screen.findByRole('main');
    expect(await within(list).findByRole('link', { name: 'Team' })).toBeTruthy();
    expect(within(list).getByRole('link', { name: 'Lab' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'New workspace' })).toBeNull();
  });

  it.each([
    ['members', '/api/app/v1/organization/members'],
    ['advanced/workspaces/new', '/api/v1/templates'],
  ])('says /o/a/admin/%s is for the organization’s administrators, without asking the API', async (path, read) => {
    const fake = only();
    renderApp(`/o/a/admin/${path}`, fake);
    expect(await screen.findByText("Only the organization's administrators can open this.")).toBeTruthy();
    expect(sent(fake.requests, 'GET', read)).toHaveLength(0);
  });

  it('gives them "Administration" in the user menu', async () => {
    renderApp('/o/a', only());
    fireEvent.click(await screen.findByRole('button', { name: 'Alice' }));
    expect((await screen.findByRole('menuitem', { name: 'Administration' })).getAttribute('href')).toBe('/o/a/admin');
  });

  it('opens their workspace’s sections', async () => {
    renderApp('/o/a/admin/advanced/workspaces/w-team/tree', only());
    expect(await screen.findByRole('heading', { level: 1, name: 'Tree' })).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Team' })).toBeTruthy();
  });

  it('says the workspace’s name once, over its sections, and "Settings" over its settings', async () => {
    renderApp('/o/a/admin/advanced/workspaces/w-team', only());
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeTruthy();
    expect(screen.getAllByRole('heading', { name: 'Team' })).toHaveLength(1);
    await waitFor(() => expect(document.title).toMatch(/^Settings – Team/));
  });

  it('says what to do about a workspace they can’t view, without a link they can’t open', async () => {
    renderApp('/o/a/admin/advanced/workspaces/w-shut', only());
    expect(await screen.findByText(/Your roles don’t let you view this workspace/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Assignments' })).toBeNull();
  });

  it('reads who they administer again after they delete a workspace', async () => {
    const fake = only();
    fake.route('DELETE /api/v1/workspaces/{workspace_id}', () => new Response(null, { status: 204 }));
    const app = renderApp('/o/a/admin/advanced/workspaces/w-team', fake);
    const open = await screen.findByRole('button', { name: 'Delete this workspace' });
    await waitFor(() => expect((open as HTMLButtonElement).disabled).toBe(false));
    const before = sent(fake.requests, 'GET', '/api/v1/me').length;
    fireEvent.click(open);
    const dialog = within(await screen.findByRole('dialog', { name: 'Delete the workspace Team?' }));
    fireEvent.change(dialog.getByLabelText('Type the workspace’s name: Team'), { target: { value: 'Team' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(app.location()).toBe('/o/a/admin/advanced/workspaces'));
    await waitFor(() => expect(sent(fake.requests, 'GET', '/api/v1/me').length).toBeGreaterThan(before));
  });
});

describe('who may open the admin area', () => {
  it('tells someone who administers nothing who may open it', async () => {
    renderApp('/o/a/admin/advanced/workspaces', api({ tenantAdmin: false, admin: [] }));
    expect(
      await screen.findByText("Only the organization's administrators and a workspace's administrators can open this."),
    ).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Administration' })).toBeNull();
  });

  it('reads no workspaces for the organization’s admins beyond the shell’s own read', async () => {
    const fake = api({ tenantAdmin: true });
    renderApp('/o/a/admin/organization', fake);
    const nav = await screen.findByRole('navigation', { name: 'Administration' });
    expect(within(nav).getAllByRole('link')).toHaveLength(14);
    await waitFor(() => expect(sent(fake.requests, 'GET', '/api/v1/workspaces').length).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sent(fake.requests, 'GET', '/api/v1/workspaces')).toHaveLength(1);
  });
});

describe('a workspace’s own sections (decisions 1 and 2)', () => {
  it('has a back link and a navigation headed by its name, with its settings first and its panels last', async () => {
    renderApp('/o/a/admin/advanced/workspaces/w-team', api(), { plugins: panelHost() });
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Back to Workspaces' }).getAttribute('href')).toBe(
      '/o/a/admin/advanced/workspaces',
    );
    const nav = screen.getByRole('navigation', { name: 'Team' });
    expect(within(nav).getByRole('heading', { level: 2, name: 'Team' })).toBeTruthy();
    await waitFor(() =>
      expect(
        within(nav)
          .getAllByRole('link')
          .map((link) => link.textContent),
      ).toEqual([
        'Settings',
        'Tree',
        'Booking types',
        'Quotas',
        'Blocked periods',
        'Assignments',
        'Data',
        'Print QR codes',
        'Demo per workspace',
      ]),
    );
    const base = '/o/a/admin/advanced/workspaces/w-team';
    expect(within(nav).getByRole('link', { name: 'Settings' }).getAttribute('href')).toBe(base);
    expect(within(nav).getByRole('link', { name: 'Booking types' }).getAttribute('href')).toBe(`${base}/booking-types`);
    expect(within(nav).getByRole('link', { name: 'Demo per workspace' }).getAttribute('href')).toBe(
      `${base}/panels/demo.space`,
    );
    expect(within(nav).getByRole('link', { name: 'Settings' }).getAttribute('aria-current')).toBe('page');
  });

  it('marks only the open section, and names the workspace in the tab’s title', async () => {
    renderApp('/o/a/admin/advanced/workspaces/w-team/quotas', api());
    expect(await screen.findByRole('heading', { level: 1, name: 'Quotas' })).toBeTruthy();
    const nav = screen.getByRole('navigation', { name: 'Team' });
    expect(within(nav).getByRole('link', { name: 'Quotas' }).getAttribute('aria-current')).toBe('page');
    expect(within(nav).getByRole('link', { name: 'Settings' }).getAttribute('aria-current')).toBeNull();
    await waitFor(() => expect(document.title).toMatch(/^Quotas – Team · /));
  });

  it('says a workspace is gone, with the way back', async () => {
    renderApp('/o/a/admin/advanced/workspaces/w-none/tree', api());
    expect(await screen.findByText('This workspace is gone.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Back to Workspaces' })).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 1, name: 'Tree' })).toBeNull();
  });

  it('starts afresh for another workspace', async () => {
    const app = renderApp('/o/a/admin/advanced/workspaces/w-team', api());
    expect(((await screen.findByLabelText('Name')) as HTMLInputElement).value).toBe('Team');
    await app.go('/o/a/admin/advanced/workspaces/w-lab');
    expect(await screen.findByRole('navigation', { name: 'Lab' })).toBeTruthy();
    await waitFor(() => expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Lab'));
  });
});
