/** The roles. */

import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { adminApi, memberOut, namesRoutes, ROLES, roleOut, sent } from './admin';
import { type Handler, json, problem, refused } from './fake-api';
import { renderApp, sessionOut } from './render';

const CORE = [
  'tenant.admin',
  'workspace.view',
  'workspace.admin',
  'booking.book_own',
  'booking.book_any',
  'booking.approve',
  'booking.self_approve',
  'booking.view_private',
  'booking.override_rules',
  'booking.handover',
];

const PERMISSIONS = [
  ...CORE.map((name) => ({ name, presets: [], plugin: null })),
  { name: 'demo.comment', presets: ['member'], plugin: 'demo' },
  { name: 'tickets.close', presets: [], plugin: 'tickets' },
];

function pluginOut(name: string, messages: Record<string, string> = {}) {
  return {
    name,
    version: '1.0.0',
    builtin: false,
    routes: false,
    permissions: [],
    field_types: [],
    rule_kinds: [],
    field_types_without_settings: [],
    rule_kinds_without_settings: [],
    templates: [],
    messages,
    notice_kinds: [],
    channels: [],
    ui: null,
  };
}

function api(routes: Record<string, Handler> = {}, options: Parameters<typeof adminApi>[1] = {}) {
  return adminApi(
    {
      ...namesRoutes([memberOut({ id: 'u-bob', display_name: 'Bob' })]),
      'GET /api/v1/plugins': () =>
        json([
          pluginOut('demo', { 'demo.permission.comment': 'Comment on bookings', 'demo.plugin.name': 'Demo desk' }),
          pluginOut('tickets'),
        ]),
      'GET /api/v1/roles/permissions': () => json(PERMISSIONS),
      'GET /api/v1/roles/{role_id}': (request) => {
        const role = ROLES.find((item) => item.id === request.params.role_id);
        return role ? json(role) : refused(404, 'not_found');
      },
      'GET /api/v1/role-assignments': () => json({ items: [], next_cursor: null }),
      ...routes,
    },
    options,
  );
}

const german = sessionOut({ user: { ...sessionOut().user, locale: 'de' } });

function rolesRoute(roles: ReturnType<typeof roleOut>[]): Record<string, Handler> {
  return { 'GET /api/v1/roles': () => json({ items: roles, next_cursor: null }) };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the roles', () => {
  it('list each role with its preset and how many permissions it has', async () => {
    renderApp('/o/a/admin/roles', api());
    const table = await screen.findByRole('table', { name: 'Roles' });
    const admin = within(table).getByRole('link', { name: 'Admin' }).closest('tr') as HTMLElement;
    expect(within(admin).getByText('Preset: Admin')).toBeTruthy();
    expect(within(admin).getByText('2 permissions')).toBeTruthy();
    const lab = within(table).getByRole('link', { name: 'Lab lead' });
    expect(lab.getAttribute('href')).toBe('/o/a/admin/roles/r-lab');
  });

  it('show a preset role that keeps its default name in the language shown, a renamed one as named', async () => {
    const roles = [
      roleOut({ id: 'r-admin', name: 'Admin', preset: 'admin' }),
      roleOut({ id: 'r-crew', name: 'Crew', preset: 'member' }), // renamed
      roleOut({ id: 'r-own', name: 'Member' }), // the organization's own, which took the name the preset gave up
    ];
    renderApp('/o/a/admin/roles', api(rolesRoute(roles), { session: german }));
    const table = await screen.findByRole('table', { name: 'Rollen' });
    expect(
      within(table)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['Administrator', 'Crew', 'Member']);
  });

  it('mark the preset role when one of the organization reads the same, in the list and where a role is chosen', async () => {
    const roles = [
      roleOut({ id: 'r-member', name: 'Member', preset: 'member' }),
      roleOut({ id: 'r-own', name: 'Mitglied' }),
    ];
    const list = renderApp('/o/a/admin/roles', api(rolesRoute(roles), { session: german }));
    const table = await screen.findByRole('table', { name: 'Rollen' });
    expect(within(table).getByRole('link', { name: 'Mitglied' }).getAttribute('href')).toBe('/o/a/admin/roles/r-own');
    expect(within(table).getByRole('link', { name: 'Mitglied (Vorlage)' }).getAttribute('href')).toBe(
      '/o/a/admin/roles/r-member',
    );
    list.unmount();
    renderApp('/o/a/admin/assignments', api(rolesRoute(roles), { session: german }));
    fireEvent.click(await screen.findByRole('button', { name: 'Zuweisung hinzufügen' }));
    const choice = (await screen.findByLabelText('Rolle')) as HTMLSelectElement;
    expect([...choice.options].map((option) => option.text)).toEqual([
      'Rolle wählen',
      'Mitglied (Vorlage)',
      'Mitglied',
    ]);
  });

  it('add the missing preset roles and say what changed', async () => {
    const app = api({
      'POST /api/v1/roles/presets': () =>
        json([
          { ...roleOut({ id: 'r-viewer', name: 'Viewer', preset: 'viewer' }), created: true, gained: [] },
          { ...ROLES[0], created: false, gained: ['demo.comment'] },
          { ...ROLES[1], created: false, gained: [] },
        ]),
    });
    renderApp('/o/a/admin/roles', app);
    fireEvent.click(await screen.findByRole('button', { name: 'Add missing preset roles' }));
    expect(await screen.findByText('Added: Viewer. Brought up to date: Admin.')).toBeTruthy();
    expect(sent(app.requests, 'POST', '/api/v1/roles/presets')).toHaveLength(1);
  });

  it('say when the preset roles were already up to date', async () => {
    renderApp(
      '/o/a/admin/roles',
      api({ 'POST /api/v1/roles/presets': () => json([{ ...ROLES[0], created: false, gained: [] }]) }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Add missing preset roles' }));
    expect(await screen.findByText('The preset roles are up to date.')).toBeTruthy();
  });

  it("make a role with core's and plugins' permissions over the list, which then shows it", async () => {
    const roles = [...ROLES];
    const app = api({
      'GET /api/v1/roles': () => json({ items: [...roles], next_cursor: null }),
      'POST /api/v1/roles': (request) => {
        const made = roleOut({ id: 'r-new', ...(request.body as { name: string; permissions: string[] }) });
        roles.push(made);
        return json(made, 201);
      },
    });
    const rendered = renderApp('/o/a/admin/roles', app);
    const table = await screen.findByRole('table', { name: 'Roles' });
    fireEvent.click(await screen.findByRole('link', { name: 'New role' }));
    const dialog = await screen.findByRole('dialog', { name: 'New role' });
    fireEvent.change(await within(dialog).findByLabelText('Name'), { target: { value: 'Desk' } });
    fireEvent.change(within(dialog).getByLabelText('Description'), { target: { value: 'The front desk' } });
    const core = await within(dialog).findByRole('group', { name: 'Scheduling' });
    fireEvent.click(within(core).getByRole('checkbox', { name: /^See workspaces/ }));
    // The handover permission has its own name and sentence.
    expect(
      within(core)
        .getByRole('checkbox', { name: /^Hand loans over/ })
        .closest('label')?.textContent,
    ).toContain('Checks bookings out and takes them back');
    const demo = within(dialog).getByRole('group', { name: 'Demo desk' });
    fireEvent.click(await within(demo).findByRole('checkbox', { name: /Comment on bookings/ }));
    const tickets = within(dialog).getByRole('group', { name: 'tickets' });
    expect(within(tickets).getByRole('checkbox', { name: /tickets\.close/ })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create role' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent(app.requests, 'POST', '/api/v1/roles').map((request) => request.body)).toEqual([
      { name: 'Desk', description: 'The front desk', permissions: ['workspace.view', 'demo.comment'] },
    ]);
    expect(rendered.location()).toBe('/o/a/admin/roles');
    expect(screen.getByText('Desk was created.')).toBeTruthy();
    expect(table.isConnected).toBe(true);
    const link = await within(table).findByRole('link', { name: 'Desk' });
    await waitFor(() => expect(document.activeElement).toBe(link));
    // What was said is over once a dialog opens again.
    fireEvent.click(screen.getByRole('link', { name: 'New role' }));
    await screen.findByRole('dialog', { name: 'New role' });
    expect(screen.queryByText('Desk was created.')).toBeNull();
  });

  it('show a taken name at the field and a refused permission at the permissions', async () => {
    let round = 0;
    renderApp(
      '/o/a/admin/roles',
      api({
        'POST /api/v1/roles': () => {
          round += 1;
          return round === 1
            ? refused(409, 'role.name_taken', { params: { name: 'Admin' } })
            : json(
                problem(422, 'validation_failed', {
                  errors: [{ code: 'value.invalid', path: ['permissions', 0], params: {} }],
                }),
                422,
              );
        },
      }),
    );
    fireEvent.click(await screen.findByRole('link', { name: 'New role' }));
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Admin' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create role' }));
    await waitFor(() => expect(screen.getByLabelText('Name').getAttribute('aria-invalid')).toBe('true'));
    fireEvent.click(screen.getByRole('button', { name: 'Create role' }));
    const permissions = screen.getByRole('group', { name: 'Permissions' });
    await waitFor(() => expect(permissions.getAttribute('aria-invalid')).toBe('true'));
  });

  it('have an address for a new one, which closes to the list', async () => {
    const rendered = renderApp('/o/a/admin/roles/new', api());
    const dialog = await screen.findByRole('dialog', { name: 'New role' });
    await within(dialog).findByLabelText('Name');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(rendered.location()).toBe('/o/a/admin/roles');
  });

  it("show a refusal to give a permission the admin doesn't hold", async () => {
    renderApp('/o/a/admin/roles', api({ 'POST /api/v1/roles': () => refused(403, 'forbidden') }));
    fireEvent.click(await screen.findByRole('link', { name: 'New role' }));
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Desk' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create role' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/only give or take away what you hold/);
  });
});

describe('a role', () => {
  const editor = (name: string) => screen.findByRole('dialog', { name: `Edit ${name}` });
  /** The list under the dialog, which hides it from who can't see. */
  const list = () => screen.getByRole('table', { name: 'Roles', hidden: true });

  it('opens over the list from its row, at an address of its own, and Back closes it', async () => {
    const rendered = renderApp('/o/a/admin/roles', api());
    const table = await screen.findByRole('table', { name: 'Roles' });
    const link = within(table).getByRole('link', { name: 'Lab lead' });
    link.focus();
    fireEvent.click(link);
    const dialog = await editor('Lab lead');
    expect(rendered.location()).toBe('/o/a/admin/roles/r-lab');
    expect(table.isConnected).toBe(true);
    await within(dialog).findByLabelText('Name');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(rendered.location()).toBe('/o/a/admin/roles');
    expect(table.isConnected).toBe(true);
    expect(document.activeElement).toBe(link);
  });

  it('sends only what changed, and the focus goes back to its row', async () => {
    let lab = ROLES[2] as ReturnType<typeof roleOut>;
    const app = api({
      'GET /api/v1/roles': () => json({ items: [ROLES[0], ROLES[1], lab], next_cursor: null }),
      'PATCH /api/v1/roles/{role_id}': (request) => {
        lab = { ...lab, ...(request.body as object) };
        return json(lab);
      },
    });
    const rendered = renderApp('/o/a/admin/roles/r-lab', app);
    const dialog = await editor('Lab lead');
    fireEvent.click(await within(dialog).findByRole('checkbox', { name: /^Book for others/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText('Saved.')).toBeTruthy();
    expect(rendered.location()).toBe('/o/a/admin/roles');
    expect(sent(app.requests, 'PATCH', '/api/v1/roles/r-lab').map((request) => request.body)).toEqual([
      { permissions: ['workspace.view', 'booking.book_any', 'booking.approve'] },
    ]);
    const row = within(list()).getByRole('link', { name: 'Lab lead' }).closest('tr') as HTMLElement;
    expect(await within(row).findByText('3 permissions')).toBeTruthy();
    await waitFor(() => expect(row.contains(document.activeElement)).toBe(true));
  });

  it('sends nothing when nothing was changed, and says so', async () => {
    const app = api();
    renderApp('/o/a/admin/roles/r-lab', app);
    const dialog = await editor('Lab lead');
    await within(dialog).findByLabelText('Name');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText('Nothing changed.')).toBeTruthy();
    expect(sent(app.requests, 'PATCH', '/api/v1/roles/r-lab')).toEqual([]);
  });

  it("shows the last admin's refusal when tenant.admin leaves the only role giving it", async () => {
    renderApp(
      '/o/a/admin/roles/r-admin',
      api({ 'PATCH /api/v1/roles/{role_id}': () => refused(409, 'role_assignment.last_admin') }),
    );
    const dialog = await editor('Admin');
    fireEvent.click(await within(dialog).findByRole('checkbox', { name: /^Administer the organization/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBeTruthy();
    expect(screen.queryByText('Saved.')).toBeNull();
  });

  it("lists where it's assigned, by whom and where", async () => {
    const rendered = renderApp(
      '/o/a/admin/roles/r-lab',
      api({
        'GET /api/v1/role-assignments': (request) => {
          expect(request.query.get('role_id')).toBe('r-lab');
          const base = {
            role_id: 'r-lab',
            role: ROLES[2],
            created_at: '2026-01-01T00:00:00Z',
            updated_at: '2026-01-01T00:00:00Z',
          };
          return json({
            items: [
              { ...base, id: 'a-1', principal: { kind: 'group', id: 'g-crew' }, workspace_id: 'w-lab' },
              { ...base, id: 'a-2', principal: { kind: 'user', id: 'u-bob' }, workspace_id: null },
              { ...base, id: 'a-3', principal: { kind: 'user', id: 'u-gone' }, workspace_id: 'w-hidden' },
            ],
            next_cursor: null,
          });
        },
      }),
    );
    const dialog = await editor('Lab lead');
    const table = await within(dialog).findByRole('table', { name: 'Assigned to' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((row) => [...row.querySelectorAll('td')].map((cell) => cell.textContent))).toEqual([
      ['Crew', 'Lab'],
      ['Bob', 'Whole organization'],
      ['Former member', "A workspace you can't see"],
    ]);
    // The way to the assignments asks first when something was changed here.
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /^Book for others/ }));
    fireEvent.click(within(dialog).getByRole('link', { name: 'Manage assignments' }));
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(rendered.location()).toBe('/o/a/admin/assignments'));
  });

  it("says when a role is still assigned and can't be deleted, and deletes one that isn't", async () => {
    let inUse = true;
    const rendered = renderApp(
      '/o/a/admin/roles/r-lab',
      api({
        'GET /api/v1/roles': () => json({ items: inUse ? ROLES : ROLES.slice(0, 2), next_cursor: null }),
        'DELETE /api/v1/roles/{role_id}': () =>
          inUse ? refused(409, 'role.in_use') : new Response(null, { status: 204 }),
      }),
    );
    const dialog = await editor('Lab lead');
    const press = async () => {
      fireEvent.click(await within(dialog).findByRole('button', { name: 'Delete role' }));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Yes, delete Lab lead' }));
    };
    await press();
    expect((await within(dialog).findByRole('alert')).textContent).toMatch(/still assigned/);
    inUse = false;
    // What was changed goes with it: nothing asks.
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Lab' } });
    await press();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(rendered.location()).toBe('/o/a/admin/roles');
    await waitFor(() => expect(within(list()).queryByRole('link', { name: 'Lab lead' })).toBeNull());
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Lab lead was deleted.'));
  });

  it('asks about deleting a preset role by the name the list shows', async () => {
    renderApp('/o/a/admin/roles/r-member', api({}, { session: german }));
    const dialog = await screen.findByRole('dialog', { name: 'Mitglied bearbeiten' });
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Rolle löschen' }));
    expect(within(dialog).getByRole('button', { name: 'Ja, Mitglied löschen' })).toBeTruthy();
  });

  it('says when the role is gone, over the list', async () => {
    const rendered = renderApp('/o/a/admin/roles/r-gone', api());
    const dialog = await screen.findByRole('dialog', { name: 'Edit role' });
    expect(await within(dialog).findByText("This role doesn't exist any more.")).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'Save' })).toBeNull();
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Close' })[0] as HTMLElement);
    await waitFor(() => expect(rendered.location()).toBe('/o/a/admin/roles'));
    expect(within(await screen.findByRole('table', { name: 'Roles' })).getAllByRole('link')).toHaveLength(3);
  });
});
