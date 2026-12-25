/** The admin areas' shell: who sees the links and the sections. */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { json } from './fake-api';
import { apiFor, renderApp, sessionOut } from './render';

const noWorkspaces = { items: [], next_cursor: null, actions: {} };

function adminApi(options: { tenantAdmin?: boolean | 'fails'; instanceAdmin?: boolean } = {}) {
  const me = options.tenantAdmin ?? false;
  return apiFor(sessionOut({ instance_admin: options.instanceAdmin ?? false }), undefined, {
    'GET /api/v1/workspaces': () =>
      json({ ...noWorkspaces, items: [{ id: 'w-1', name: 'Team', time_zone: 'UTC' }], actions: { 'w-1': ['book'] } }),
    'GET /api/v1/notices/count': () => json({ unread: 0 }),
    'GET /api/v1/me': () =>
      me === 'fails'
        ? new Response(null, { status: 500 })
        : json({ user: { id: 'u-alice', groups: [] }, tenant_admin: me }),
    'GET /api/app/v1/organization': () =>
      json({
        id: 'a',
        name: 'Acme',
        require_2fa: 'off',
        default_groups: [],
        invitation_days: 7,
        token_max_days: null,
        language: null,
      }),
    'GET /api/app/v1/organization/groups': () => json({ items: [] }),
    'GET /api/app/v1/organization/members': () => json({ items: [], next_cursor: null }),
    'GET /api/app/v1/organization/invitations': () => json({ items: [] }),
    'GET /api/app/v1/instance': () =>
      json({ instance_name: 'Open Scheduler', sign_up: 'closed', organization_creation: 'instance_admins' }),
    'GET /api/app/v1/instance/users': () => json({ items: [], next_cursor: null }),
  });
}

async function openUserMenu() {
  fireEvent.click(await screen.findByRole('button', { name: 'Alice' }));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the administration on a wide window', () => {
  it('starts at the left, beside the side bar, as every other page', async () => {
    renderApp('/o/a/admin', adminApi({ tenantAdmin: true }));
    const sections = await screen.findByRole('navigation', { name: 'Administration' });
    for (let at = sections.parentElement; at && at !== document.body; at = at.parentElement) {
      expect(getComputedStyle(at).marginLeft).not.toBe('auto');
    }
  });

  it('marks its entry in the side bar on each of its pages, and Advanced on those of Advanced', async () => {
    const app = renderApp('/o/a/admin/members', adminApi({ tenantAdmin: true }));
    const nav = within(await screen.findByRole('navigation', { name: 'Navigation' }));
    const marks = () =>
      ['Products', 'Advanced', 'Organization admin'].map((name) =>
        nav.getByRole('link', { name }).getAttribute('aria-current'),
      );
    await nav.findByRole('link', { name: 'Organization admin' });
    expect(marks()).toEqual([null, null, 'true']);
    app.go('/o/a/admin/organization');
    await waitFor(() => expect(marks()).toEqual([null, null, 'page']));
    app.go('/o/a/admin/products');
    await waitFor(() => expect(marks()).toEqual(['page', null, null]));
    app.go('/o/a/admin/advanced/resources');
    await waitFor(() => expect(marks()).toEqual([null, 'true', null]));
  });
});

describe('the user menu', () => {
  it("links to the organization's administration for its admins", async () => {
    renderApp('/o/a', adminApi({ tenantAdmin: true }));
    await openUserMenu();
    const link = await screen.findByRole('menuitem', { name: 'Administration' });
    expect(link.getAttribute('href')).toBe('/o/a/admin');
  });

  it('has no such link for anyone else, and the workspaces still show when the question fails', async () => {
    renderApp('/o/a', adminApi({ tenantAdmin: 'fails' }));
    await openUserMenu();
    await screen.findByRole('menuitem', { name: 'Account settings' });
    expect(screen.queryByRole('menuitem', { name: 'Administration' })).toBeNull();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    const nav = await screen.findByRole('navigation', { name: 'Navigation' }); // the sidebar lists them (M10 spec §2.4)
    expect(await within(nav).findByRole('link', { name: 'Team' })).toBeTruthy();
  });

  it("links to the instance's administration only for instance admins", async () => {
    const first = renderApp('/o/a', adminApi({ instanceAdmin: true }));
    await openUserMenu();
    expect((await screen.findByRole('menuitem', { name: 'Instance administration' })).getAttribute('href')).toBe(
      '/admin',
    );
    first.unmount();
    renderApp('/o/a', adminApi());
    await openUserMenu();
    await screen.findByRole('menuitem', { name: 'Account settings' });
    expect(screen.queryByRole('menuitem', { name: 'Instance administration' })).toBeNull();
  });
});

describe("the organization's administration", () => {
  it('opens on its first section, which its navigation marks', async () => {
    const app = renderApp('/o/a/admin', adminApi({ tenantAdmin: true }));
    await waitFor(() => expect(app.location()).toBe('/o/a/admin/organization'));
    const nav = await screen.findByRole('navigation', { name: 'Administration' });
    const links = within(nav).getAllByRole('link');
    expect(links.map((link) => link.textContent)).toEqual([
      'Products',
      'Organization',
      'Members',
      'Groups',
      'Roles',
      'Assignments',
      'Workspaces',
      'Resource types',
      'Resources',
      'Calendars',
      'Webhooks',
      'AI',
      'Plugins',
      'Data',
    ]);
    expect(within(nav).getByRole('link', { name: 'Organization' }).getAttribute('aria-current')).toBe('page');
  });

  it('says who may open it to anyone else, and shows no section', async () => {
    renderApp('/o/a/admin/members', adminApi({ tenantAdmin: false }));
    // A workspace's administrators may open it too.
    expect(
      await screen.findByText("Only the organization's administrators and a workspace's administrators can open this."),
    ).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Administration' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Members' })).toBeNull();
    // The way on, as where there's no such page.
    expect(screen.getByRole('link', { name: 'Go to the start page' }).getAttribute('href')).toBe('/');
  });
});

describe("the instance's administration", () => {
  it('opens on its first section for an instance admin', async () => {
    const app = renderApp('/admin', adminApi({ instanceAdmin: true }));
    await waitFor(() => expect(app.location()).toBe('/admin/settings'));
    const nav = await screen.findByRole('navigation', { name: 'Instance administration' });
    expect(
      within(nav)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['Settings', 'Email', 'AI', 'Sign-in providers', 'Organizations', 'Users']);
    expect(within(nav).getByRole('link', { name: 'Settings' }).getAttribute('aria-current')).toBe('page');
  });

  it('is the not-found page for anyone else', async () => {
    renderApp('/admin/users', adminApi());
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Instance administration' })).toBeNull();
  });
});
