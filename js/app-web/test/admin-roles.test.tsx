/** The roles (part G plan, Task 4, decisions 5 and 6). */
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
        json([pluginOut('demo', { 'demo.permission.comment': 'Comment on bookings' }), pluginOut('tickets')]),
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

  it("make a role with core's and plugins' permissions, and open it", async () => {
    const app = api({
      'POST /api/v1/roles': (request) =>
        json(roleOut({ id: 'r-new', ...(request.body as { name: string; permissions: string[] }) }), 201),
      'GET /api/v1/roles/{role_id}': () => json(roleOut({ id: 'r-new', name: 'Desk' })),
    });
    const rendered = renderApp('/o/a/admin/roles', app);
    fireEvent.click(await screen.findByRole('button', { name: 'New role' }));
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Desk' } });
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'The front desk' } });
    const core = await screen.findByRole('group', { name: 'Scheduling' });
    fireEvent.click(within(core).getByRole('checkbox', { name: /^See workspaces/ }));
    // M8 part D decision 30: the handover permission has its own name and sentence.
    expect(
      within(core)
        .getByRole('checkbox', { name: /^Hand loans over/ })
        .closest('label')?.textContent,
    ).toContain('Checks bookings out and takes them back');
    const demo = screen.getByRole('group', { name: 'demo' });
    fireEvent.click(await within(demo).findByRole('checkbox', { name: /Comment on bookings/ }));
    const tickets = screen.getByRole('group', { name: 'tickets' });
    expect(within(tickets).getByRole('checkbox', { name: /tickets\.close/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Create role' }));
    await waitFor(() => expect(rendered.location()).toBe('/o/a/admin/roles/r-new'));
    expect(sent(app.requests, 'POST', '/api/v1/roles').map((request) => request.body)).toEqual([
      { name: 'Desk', description: 'The front desk', permissions: ['workspace.view', 'demo.comment'] },
    ]);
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
    fireEvent.click(await screen.findByRole('button', { name: 'New role' }));
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Admin' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create role' }));
    await waitFor(() => expect(screen.getByLabelText('Name').getAttribute('aria-invalid')).toBe('true'));
    fireEvent.click(screen.getByRole('button', { name: 'Create role' }));
    const permissions = screen.getByRole('group', { name: 'Permissions' });
    await waitFor(() => expect(permissions.getAttribute('aria-invalid')).toBe('true'));
  });

  it("show a refusal to give a permission the admin doesn't hold", async () => {
    renderApp('/o/a/admin/roles', api({ 'POST /api/v1/roles': () => refused(403, 'forbidden') }));
    fireEvent.click(await screen.findByRole('button', { name: 'New role' }));
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Desk' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create role' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/only give or take away what you hold/);
  });
});

describe("a role's page", () => {
  it('sends only what changed', async () => {
    const app = api({
      'PATCH /api/v1/roles/{role_id}': (request) => json({ ...ROLES[2], ...(request.body as object) }),
    });
    renderApp('/o/a/admin/roles/r-lab', app);
    await screen.findByRole('heading', { name: 'Lab lead', level: 1 });
    fireEvent.click(await screen.findByRole('checkbox', { name: /^Book for others/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(sent(app.requests, 'PATCH', '/api/v1/roles/r-lab').map((request) => request.body)).toEqual([
      { permissions: ['workspace.view', 'booking.book_any', 'booking.approve'] },
    ]);
    // Review I3: the saved form is drawn again, so the focus goes to what says it's saved.
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Saved.'));
  });

  it("shows the last admin's refusal when tenant.admin leaves the only role giving it", async () => {
    renderApp(
      '/o/a/admin/roles/r-admin',
      api({ 'PATCH /api/v1/roles/{role_id}': () => refused(409, 'role_assignment.last_admin') }),
    );
    await screen.findByRole('heading', { name: 'Admin', level: 1 });
    fireEvent.click(await screen.findByRole('checkbox', { name: /^Administer the organization/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toBeTruthy();
    expect(screen.queryByText('Saved.')).toBeNull();
  });

  it("lists where it's assigned, by whom and where", async () => {
    renderApp(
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
    const table = await screen.findByRole('table', { name: 'Assigned to' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((row) => [...row.querySelectorAll('td')].map((cell) => cell.textContent))).toEqual([
      ['Crew', 'Lab'],
      ['Bob', 'Whole organization'],
      ['Former member', "A workspace you can't see"],
    ]);
    expect(screen.getByRole('link', { name: 'Manage assignments' }).getAttribute('href')).toBe(
      '/o/a/admin/assignments',
    );
  });

  it("says when a role is still assigned and can't be deleted, and deletes one that isn't", async () => {
    let inUse = true;
    const rendered = renderApp(
      '/o/a/admin/roles/r-lab',
      api({
        'DELETE /api/v1/roles/{role_id}': () =>
          inUse ? refused(409, 'role.in_use') : new Response(null, { status: 204 }),
      }),
    );
    await screen.findByRole('heading', { name: 'Lab lead', level: 1 });
    fireEvent.click(screen.getByRole('button', { name: 'Delete role' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete Lab lead' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/still assigned/);
    inUse = false;
    fireEvent.click(screen.getByRole('button', { name: 'Delete role' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete Lab lead' }));
    await waitFor(() => expect(rendered.location()).toBe('/o/a/admin/roles'));
  });

  it('asks about deleting a preset role by the name the page shows', async () => {
    renderApp('/o/a/admin/roles/r-member', api({}, { session: german }));
    await screen.findByRole('heading', { name: 'Mitglied', level: 1 });
    fireEvent.click(await screen.findByRole('button', { name: 'Rolle löschen' }));
    expect(screen.getByRole('button', { name: 'Ja, Mitglied löschen' })).toBeTruthy();
  });

  it('says when the role is gone', async () => {
    renderApp('/o/a/admin/roles/r-gone', api());
    expect(await screen.findByText("This role doesn't exist any more.")).toBeTruthy();
    expect(screen.getByRole('link', { name: 'All roles' }).getAttribute('href')).toBe('/o/a/admin/roles');
  });
});
