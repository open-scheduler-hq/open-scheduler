/** The assignments. */
import type { Schemas } from '@open-scheduler/core';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CORE_PERMISSIONS } from '../src/admin/permissions';
import { adminApi, memberOut, namesRoutes, page, ROLES, roleOut, sent } from './admin';
import { choose, mouse } from './controls';
import { type Handler, json, refused } from './fake-api';
import { renderApp, sessionOut } from './render';

type Assignment = Schemas['RoleAssignmentOut'];

function assignment(
  id: string,
  roleId: string,
  principal: Assignment['principal'],
  workspaceId: string | null,
): Assignment {
  const role = ROLES.find((item) => item.id === roleId) ?? ROLES[0];
  return {
    id,
    role_id: roleId,
    role,
    principal,
    workspace_id: workspaceId,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  } as Assignment;
}

const ASSIGNMENTS: Assignment[] = [
  assignment('a-1', 'r-admin', { kind: 'user', id: 'u-alice' }, null),
  assignment('a-2', 'r-member', { kind: 'everyone', id: null }, 'w-team'),
  assignment('a-3', 'r-lab', { kind: 'group', id: 'g-crew' }, 'w-lab'),
  assignment('a-4', 'r-lab', { kind: 'group', id: 'g-gone' }, 'w-hidden'),
  assignment('a-5', 'r-member', { kind: 'user', id: 'u-gone' }, null),
];

function api(routes: Record<string, Handler> = {}, options: Parameters<typeof adminApi>[1] = {}) {
  return adminApi(
    {
      ...namesRoutes([
        memberOut({ id: 'u-alice', display_name: 'Alice' }),
        memberOut({ id: 'u-bob', display_name: 'Bob' }),
      ]),
      'GET /api/v1/role-assignments': (request) => {
        if (request.query.get('workspace_id')) throw new Error('filtered on the server');
        return request.query.get('cursor') === 'c2'
          ? json({ items: ASSIGNMENTS.slice(3), next_cursor: null })
          : json({ items: ASSIGNMENTS.slice(0, 3), next_cursor: 'c2' });
      },
      'GET /api/app/v1/organization/people': () =>
        json({ items: [{ id: 'u-bob', display_name: 'Bob' }], next_cursor: null }),
      ...routes,
    },
    options,
  );
}

async function table() {
  return screen.findByRole('table', { name: 'Assignments' });
}

function rows(element: HTMLElement): string[][] {
  return within(element)
    .getAllByRole('row', { hidden: true })
    .slice(1)
    .map((row) => [...row.querySelectorAll('td')].slice(0, 3).map((cell) => cell.textContent ?? ''));
}

function rowWith(element: HTMLElement, who: string): HTMLElement {
  const row = within(element)
    .getAllByRole('row')
    .find((item) => item.querySelectorAll('td')[1]?.textContent === who);
  if (!row) throw new Error(`no row for ${who}`);
  return row;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the assignments', () => {
  it('name every role, principal and scope, over every page, the gone and hidden ones too', async () => {
    renderApp('/o/a/admin/assignments', api());
    const list = await table();
    await waitFor(() => expect(rows(list)).toHaveLength(5));
    expect(rows(list)).toEqual([
      ['Admin', 'Alice', 'Whole organization'],
      ['Member', 'Everyone', 'Team'],
      ['Lab lead', 'Crew', 'Lab'],
      ['Lab lead', 'Former group', "A workspace you can't see"],
      ['Member', 'Former member', 'Whole organization'],
    ]);
  });

  it('name the preset roles that keep their default names in the language shown', async () => {
    const german = sessionOut({ user: { ...sessionOut().user, locale: 'de' } });
    renderApp('/o/a/admin/assignments', api({}, { session: german }));
    const list = await screen.findByRole('table', { name: 'Zuweisungen' });
    await waitFor(() => expect(rows(list)).toHaveLength(5));
    expect(rows(list).map((row) => row[0])).toEqual(['Administrator', 'Mitglied', 'Lab lead', 'Lab lead', 'Mitglied']);
  });

  it('are filtered by scope on the page', async () => {
    const app = api();
    renderApp('/o/a/admin/assignments', app);
    const list = await table();
    await waitFor(() => expect(rows(list)).toHaveLength(5));
    const filter = screen.getByLabelText('Show');
    fireEvent.change(filter, { target: { value: 'w-lab' } });
    expect(rows(await table()).map((row) => row[1])).toEqual(['Crew']);
    fireEvent.change(filter, { target: { value: 'organization' } });
    expect(rows(await table()).map((row) => row[1])).toEqual(['Alice', 'Former member']);
    fireEvent.change(filter, { target: { value: '' } });
    expect(rows(await table())).toHaveLength(5);
    expect(app.requests.some((request) => request.query.has('workspace_id'))).toBe(false);
  });

  it('are filtered and added with a mouse, everything picked from its list', async () => {
    mouse();
    const app = api({
      'POST /api/v1/role-assignments': (request) => {
        const body = request.body as { role_id: string; principal: Assignment['principal']; workspace_id: string };
        return json(assignment('a-new', body.role_id, body.principal, body.workspace_id), 201);
      },
    });
    renderApp('/o/a/admin/assignments', app);
    await waitFor(async () => expect(rows(await table())).toHaveLength(5));
    const filter = screen.getByLabelText('Show');
    await choose(filter, 'Lab');
    expect(rows(await table()).map((row) => row[1])).toEqual(['Crew']);
    await choose(filter, 'Everything');
    fireEvent.click(screen.getByRole('button', { name: 'Add an assignment' }));
    const form = await screen.findByRole('dialog', { name: 'Add an assignment' });
    await choose(within(form).getByLabelText('Role'), 'Lab lead');
    await choose(within(form).getByLabelText('Who'), 'A group');
    await choose(within(form).getByLabelText('Group'), 'Crew');
    await choose(within(form).getByLabelText('Where'), 'Team');
    fireEvent.click(within(form).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add an assignment' })).toBeNull());
    expect(sent(app.requests, 'POST', '/api/v1/role-assignments').map((request) => request.body)).toEqual([
      { role_id: 'r-lab', principal: { kind: 'group', id: 'g-crew' }, workspace_id: 'w-team' },
    ]);
  });

  it.each([
    ['a member picked by name', 'user'],
    ['a group', 'group'],
    ['everyone', 'everyone'],
  ])('are added for %s', async (_, kind) => {
    const app = api({
      'POST /api/v1/role-assignments': (request) => {
        const body = request.body as {
          role_id: string;
          principal: Assignment['principal'];
          workspace_id: string | null;
        };
        return json(assignment('a-new', body.role_id, body.principal, body.workspace_id), 201);
      },
    });
    renderApp('/o/a/admin/assignments', app);
    await table();
    fireEvent.click(screen.getByRole('button', { name: 'Add an assignment' }));
    const form = await screen.findByRole('dialog', { name: 'Add an assignment' });
    fireEvent.change(within(form).getByLabelText('Role'), { target: { value: 'r-lab' } });
    fireEvent.change(within(form).getByLabelText('Who'), { target: { value: kind } });
    if (kind === 'user') {
      fireEvent.change(within(form).getByRole('combobox', { name: 'Member' }), { target: { value: 'bo' } });
      fireEvent.click(await screen.findByRole('option', { name: 'Bob' }));
      expect(within(form).getByText('Bob')).toBeTruthy();
    }
    if (kind === 'group') fireEvent.change(within(form).getByLabelText('Group'), { target: { value: 'g-crew' } });
    fireEvent.change(within(form).getByLabelText('Where'), { target: { value: 'w-lab' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add an assignment' })).toBeNull());
    const principal = {
      user: { kind: 'user', id: 'u-bob' },
      group: { kind: 'group', id: 'g-crew' },
      everyone: { kind: 'everyone' },
    }[kind];
    expect(sent(app.requests, 'POST', '/api/v1/role-assignments').map((request) => request.body)).toEqual([
      { role_id: 'r-lab', principal, workspace_id: 'w-lab' },
    ]);
    expect(rows(await table()).length).toBe(6);
    // The page says so, and the focus goes to the new one's row.
    expect(screen.getByText('The role was given.')).toBeTruthy();
    const added = (await table()).querySelector('tr[data-row="a-new"]');
    await waitFor(() => expect(added?.contains(document.activeElement)).toBe(true));
  });

  it('are added while the list shows another workspace: what says so takes the focus', async () => {
    const app = api({
      'POST /api/v1/role-assignments': () =>
        json(assignment('a-new', 'r-lab', { kind: 'everyone', id: null }, null), 201),
    });
    renderApp('/o/a/admin/assignments', app);
    await waitFor(async () => expect(rows(await table())).toHaveLength(5));
    fireEvent.change(screen.getByLabelText('Show'), { target: { value: 'w-lab' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add an assignment' }));
    const form = await screen.findByRole('dialog', { name: 'Add an assignment' });
    // The list stays as it was under the dialog.
    expect(rows(screen.getByRole('table', { name: 'Assignments', hidden: true })).map((row) => row[1])).toEqual([
      'Crew',
    ]);
    fireEvent.change(within(form).getByLabelText('Role'), { target: { value: 'r-lab' } });
    fireEvent.change(within(form).getByLabelText('Who'), { target: { value: 'everyone' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(document.activeElement?.textContent).toBe('The role was given.'));
    expect((screen.getByLabelText('Show') as HTMLSelectElement).value).toBe('w-lab');
    expect(rows(await table()).map((row) => row[1])).toEqual(['Crew']);
  });

  it('ask before a member picked is given up, and go back to the button', async () => {
    renderApp('/o/a/admin/assignments', api());
    await table();
    const button = screen.getByRole('button', { name: 'Add an assignment' });
    button.focus();
    fireEvent.click(button);
    const form = await screen.findByRole('dialog', { name: 'Add an assignment' });
    fireEvent.change(within(form).getByLabelText('Who'), { target: { value: 'user' } });
    fireEvent.change(within(form).getByRole('combobox', { name: 'Member' }), { target: { value: 'bo' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Bob' }));
    fireEvent.click(within(form).getByRole('button', { name: 'Cancel' }));
    expect(await within(form).findByText('Discard your changes?')).toBeTruthy();
    fireEvent.click(within(form).getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(button);
  });

  describe('say under the role chosen what it allows', () => {
    const DESK = roleOut({
      id: 'r-hr',
      name: 'HR',
      permissions: [
        'workspace.view',
        'products.people_manage',
        'products.location_manage',
        'booking_type.manage:leave',
      ],
    });
    const OWNER = roleOut({ id: 'r-owner', name: 'Owner', preset: 'owner', permissions: [...CORE_PERMISSIONS] });
    const NONE = roleOut({ id: 'r-none', name: 'Empty', permissions: [] });

    async function opened() {
      renderApp('/o/a/admin/assignments', api({ 'GET /api/v1/roles': () => page([...ROLES, DESK, OWNER, NONE]) }));
      await table();
      fireEvent.click(screen.getByRole('button', { name: 'Add an assignment' }));
      return screen.findByRole('dialog', { name: 'Add an assignment' });
    }
    /** What a screen reader reads with the field: its hint. */
    const said = (form: HTMLElement) => {
      const described = within(form).getByLabelText('Role').getAttribute('aria-describedby') ?? '';
      return described
        .split(' ')
        .map((id) => document.getElementById(id)?.textContent ?? '')
        .join('');
    };
    const pick = (form: HTMLElement, label: string, value: string) =>
      fireEvent.change(within(form).getByLabelText(label), { target: { value } });

    it('and, for the whole organization, what it doesn’t', async () => {
      const form = await opened();
      expect(said(form)).toBe('');
      pick(form, 'Role', 'r-member');
      expect(said(form)).toBe(
        'It allows: See workspaces · Book for themselves. They can’t change members, products or locations.',
      );
      // In one workspace nobody expects it to.
      pick(form, 'Where', 'w-lab');
      expect(said(form)).toBe('It allows: See workspaces · Book for themselves.');
    });

    it('with what a product adds, by its own words', async () => {
      const form = await opened();
      pick(form, 'Role', 'r-hr');
      expect(said(form)).toBe(
        'It allows: See workspaces · Manage people · Manage locations · Set up some booking types. ' +
          'They can’t change members or products.',
      );
      // What holds only for the whole organization isn't promised for one workspace.
      pick(form, 'Where', 'w-lab');
      expect(said(form)).toBe('It allows: See workspaces · Set up some booking types.');
    });

    it('in one sentence when it is everything', async () => {
      const form = await opened();
      pick(form, 'Role', 'r-owner');
      expect(said(form)).toMatch(/^It allows everything: members, products, locations, roles and settings/);
      expect(said(form)).not.toMatch(/can’t/);
      pick(form, 'Where', 'w-lab');
      expect(said(form)).toMatch(/^It allows: See workspaces · Administer workspaces/);
      expect(said(form)).not.toMatch(/Administer the organization/);
    });

    it('for an administrator without private details, and for a role that allows nothing', async () => {
      const form = await opened();
      pick(form, 'Role', 'r-admin');
      expect(said(form)).toBe('It allows: Administer the organization · Administer workspaces.');
      pick(form, 'Role', 'r-none');
      expect(said(form)).toBe('It allows nothing here. They can’t change members, products or locations.');
      pick(form, 'Where', 'w-lab');
      expect(said(form)).toBe('It allows nothing here.');
    });
  });

  it('ask for a member before adding one for a member', async () => {
    const app = api();
    renderApp('/o/a/admin/assignments', app);
    await table();
    fireEvent.click(screen.getByRole('button', { name: 'Add an assignment' }));
    const form = await screen.findByRole('dialog', { name: 'Add an assignment' });
    fireEvent.change(within(form).getByLabelText('Who'), { target: { value: 'user' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Add' }));
    expect(await within(form).findByText('Pick a member.')).toBeTruthy();
    expect(sent(app.requests, 'POST', '/api/v1/role-assignments')).toHaveLength(0);
  });

  it('start without a role, and ask for one before adding', async () => {
    // The first role (often Admin, for the whole organization) was given when none was chosen.
    const app = api();
    renderApp('/o/a/admin/assignments', app);
    await table();
    fireEvent.click(screen.getByRole('button', { name: 'Add an assignment' }));
    const form = await screen.findByRole('dialog', { name: 'Add an assignment' });
    const role = within(form).getByLabelText('Role') as HTMLSelectElement;
    expect(role.value).toBe('');
    expect(role.selectedOptions[0]?.textContent).toBe('Choose a role');
    fireEvent.change(within(form).getByLabelText('Who'), { target: { value: 'everyone' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Add' }));
    expect(await within(form).findByText('Choose a role.')).toBeTruthy();
    expect(sent(app.requests, 'POST', '/api/v1/role-assignments')).toHaveLength(0);
  });

  it("show a refusal to give what the admin doesn't hold in the form, and add nothing", async () => {
    renderApp('/o/a/admin/assignments', api({ 'POST /api/v1/role-assignments': () => refused(403, 'forbidden') }));
    const list = await table();
    await waitFor(() => expect(rows(list)).toHaveLength(5));
    fireEvent.click(screen.getByRole('button', { name: 'Add an assignment' }));
    const form = await screen.findByRole('dialog', { name: 'Add an assignment' });
    fireEvent.change(within(form).getByLabelText('Role'), { target: { value: 'r-lab' } });
    fireEvent.change(within(form).getByLabelText('Who'), { target: { value: 'everyone' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Add' }));
    expect((await within(form).findByRole('alert')).textContent).toMatch(/only give or take away what you hold/);
    expect(rows(screen.getByRole('table', { name: 'Assignments', hidden: true }))).toHaveLength(5);
  });

  it('are removed after asking', async () => {
    const app = api({
      'DELETE /api/v1/role-assignments/{role_assignment_id}': () => new Response(null, { status: 204 }),
    });
    renderApp('/o/a/admin/assignments', app);
    const list = await table();
    await waitFor(() => expect(rows(list)).toHaveLength(5));
    const crew = rowWith(list, 'Crew');
    fireEvent.click(within(crew).getByRole('button', { name: 'Remove' }));
    fireEvent.click(within(crew).getByRole('button', { name: 'Yes, remove it' }));
    await waitFor(() => expect(rows(screen.getByRole('table', { name: 'Assignments' }))).toHaveLength(4));
    expect(sent(app.requests, 'DELETE', '/api/v1/role-assignments/a-3')).toHaveLength(1);
    // The focus goes on to a row next to the one removed.
    await waitFor(() => expect(document.activeElement?.closest('tr[data-row]')).not.toBeNull());
    expect(screen.getByRole('table', { name: 'Assignments' }).contains(document.activeElement)).toBe(true);
  });

  it.each([
    ['role_assignment.last_admin', 409, /no one with administrator rights/],
    ['forbidden', 403, /only give or take away what you hold/],
  ])('show a refused removal (%s) in the row, which stays', async (code, status, text) => {
    renderApp(
      '/o/a/admin/assignments',
      api({ 'DELETE /api/v1/role-assignments/{role_assignment_id}': () => refused(status, code) }),
    );
    const list = await table();
    await waitFor(() => expect(rows(list)).toHaveLength(5));
    const alice = rowWith(list, 'Alice');
    fireEvent.click(within(alice).getByRole('button', { name: 'Remove' }));
    fireEvent.click(within(alice).getByRole('button', { name: 'Yes, remove it' }));
    expect((await within(alice).findByRole('alert')).textContent).toMatch(text);
    expect(rows(screen.getByRole('table', { name: 'Assignments' }))).toHaveLength(5);
  });

  it('read the list again when the assignment was gone already', async () => {
    let reads = 0;
    renderApp(
      '/o/a/admin/assignments',
      api({
        'GET /api/v1/role-assignments': (request) => {
          if (!request.query.get('cursor')) reads += 1;
          const items = reads > 1 ? ASSIGNMENTS.filter((item) => item.id !== 'a-3') : ASSIGNMENTS;
          return json({ items, next_cursor: null });
        },
        'DELETE /api/v1/role-assignments/{role_assignment_id}': () => refused(404, 'not_found'),
      }),
    );
    const list = await table();
    await waitFor(() => expect(rows(list)).toHaveLength(5));
    const crew = rowWith(list, 'Crew');
    fireEvent.click(within(crew).getByRole('button', { name: 'Remove' }));
    fireEvent.click(within(crew).getByRole('button', { name: 'Yes, remove it' }));
    await waitFor(() => expect(rows(screen.getByRole('table', { name: 'Assignments' }))).toHaveLength(4));
    expect(reads).toBe(2);
  });
});
