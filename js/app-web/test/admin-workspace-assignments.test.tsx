/**
 * A workspace's assignments: the roles given in this workspace,
 * read with its `workspace_id`; adding one with the workspace fixed; removing after a question, a refusal in its row.
 * The organization's admins pick and see groups; an admin of the workspace only gets no group choice, starts at "A
 * member", reads names from the people list (never the members or groups) and sees a group's assignment as "A group".
 */
import type { Schemas } from '@open-scheduler/core';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { adminApi, GROUPS, memberOut, ROLES, sent, workspaceOut } from './admin';
import { type Handler, json, refused } from './fake-api';
import { renderApp } from './render';

type Assignment = Schemas['RoleAssignmentOut'];
const LAB = workspaceOut('w-lab', 'Lab');
const BASE = '/o/a/admin/advanced/workspaces/w-lab/assignments';

function assignment(id: string, roleId: string, principal: Assignment['principal']): Assignment {
  return {
    id,
    role_id: roleId,
    role: ROLES.find((item) => item.id === roleId) ?? ROLES[0],
    principal,
    workspace_id: 'w-lab',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  } as Assignment;
}

const GROUP = GROUPS[0] as (typeof GROUPS)[number];
const ASSIGNMENTS = [
  assignment('a-bob', 'r-lab', { kind: 'user', id: 'u-bob' }),
  assignment('a-group', 'r-member', { kind: 'group', id: GROUP.id }),
  assignment('a-all', 'r-member', { kind: 'everyone', id: null }),
];

function api(options: { tenantAdmin?: boolean; admin?: boolean } = {}, routes: Record<string, Handler> = {}) {
  return adminApi({
    'GET /api/v1/me': () => json({ user: { id: 'u-alice', groups: [] }, tenant_admin: options.tenantAdmin ?? true }),
    'GET /api/v1/workspaces': () =>
      json({ items: [LAB], next_cursor: null, actions: { 'w-lab': options.admin === false ? ['view'] : ['admin'] } }),
    'GET /api/v1/workspaces/{workspace_id}': () => json(LAB),
    'GET /api/v1/roles': () => json({ items: ROLES, next_cursor: null }),
    'GET /api/v1/role-assignments': () => json({ items: ASSIGNMENTS, next_cursor: null }),
    'POST /api/v1/role-assignments': (request) =>
      json({ ...assignment('a-new', 'r-lab', { kind: 'everyone', id: null }), ...(request.body as object) }, 201),
    'DELETE /api/v1/role-assignments/{role_assignment_id}': () => new Response(null, { status: 204 }),
    'GET /api/app/v1/organization/members': () =>
      json({ items: [memberOut({ id: 'u-bob', display_name: 'Bob' })], next_cursor: null }),
    'GET /api/app/v1/organization/groups': () => json({ items: GROUPS, next_cursor: null }),
    'GET /api/app/v1/organization/people': () =>
      json({ items: [{ id: 'u-bob', display_name: 'Bob (people)', kind: 'user' }], next_cursor: null }),
    ...routes,
  });
}

async function rows(): Promise<string[][]> {
  const table = await screen.findByRole('table', { name: 'Assignments' });
  await waitFor(() => expect(table.querySelectorAll('tbody tr').length).toBeGreaterThan(0));
  return [...table.querySelectorAll('tbody tr')].map((row) =>
    [...row.querySelectorAll('td')].slice(0, 2).map((cell) => cell.textContent ?? ''),
  );
}

describe('a workspace’s assignments for the organization’s admins', () => {
  it('lists the roles given in this workspace, groups and members by name', async () => {
    const fake = api();
    renderApp(BASE, fake);
    expect(await rows()).toEqual([
      ['Lab lead', 'Bob'],
      ['Member', GROUP.name],
      ['Member', 'Everyone'],
    ]);
    expect(sent(fake.requests, 'GET', '/api/v1/role-assignments').map((r) => r.query.get('workspace_id'))).toEqual([
      'w-lab',
    ]);
  });

  it("says that the organization's roles reach this workspace too, linking to them", async () => {
    renderApp(BASE, api());
    await rows();
    const hint = screen.getByText(/Roles given for the whole organization reach this workspace too/);
    expect(within(hint).getByRole('link', { name: 'Assignments' }).getAttribute('href')).toBe('/o/a/admin/assignments');
  });

  it('adds one for a group with the workspace fixed', async () => {
    const fake = api();
    renderApp(BASE, fake);
    await rows();
    fireEvent.click(screen.getByRole('button', { name: 'Add an assignment' }));
    const form = await screen.findByRole('dialog', { name: 'Add an assignment' });
    expect(within(form).queryByLabelText('Where')).toBeNull();
    expect((within(form).getByLabelText('Who') as HTMLSelectElement).value).toBe('group');
    fireEvent.change(within(form).getByLabelText('Role'), { target: { value: 'r-lab' } });
    expect(within(form).getByText('It allows: See workspaces · Approve bookings.')).toBeTruthy();
    fireEvent.change(within(form).getByLabelText('Group'), { target: { value: GROUP.id } });
    fireEvent.click(within(form).getByRole('button', { name: 'Add' }));
    await waitFor(() =>
      expect(sent(fake.requests, 'POST', '/api/v1/role-assignments').map((request) => request.body)).toEqual([
        { role_id: 'r-lab', principal: { kind: 'group', id: GROUP.id }, workspace_id: 'w-lab' },
      ]),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText('The role was given.')).toBeTruthy();
    await waitFor(() => expect(document.activeElement?.closest('tr[data-row]')?.textContent).toContain(GROUP.name));
  });

  it('removes one after asking, and shows a refusal in its row', async () => {
    let refuse = true;
    const fake = api(
      {},
      {
        'DELETE /api/v1/role-assignments/{role_assignment_id}': () =>
          refuse ? refused(403, 'forbidden') : new Response(null, { status: 204 }),
      },
    );
    renderApp(BASE, fake);
    await rows();
    const row = () => screen.getByText('Everyone').closest('tr') as HTMLElement;
    fireEvent.click(within(row()).getByRole('button', { name: 'Remove' }));
    fireEvent.click(within(row()).getByRole('button', { name: 'Yes, remove it' }));
    expect(await within(row()).findByText(/You can only give or take away what you hold yourself\./)).toBeTruthy();
    refuse = false;
    fireEvent.click(within(row()).getByRole('button', { name: 'Remove' }));
    fireEvent.click(within(row()).getByRole('button', { name: 'Yes, remove it' }));
    await waitFor(() => expect(screen.queryByText('Everyone')).toBeNull());
  });

  it('says what they may give when the server forbids it', async () => {
    renderApp(BASE, api({}, { 'POST /api/v1/role-assignments': () => refused(403, 'forbidden') }));
    await rows();
    fireEvent.click(screen.getByRole('button', { name: 'Add an assignment' }));
    const form = await screen.findByRole('dialog', { name: 'Add an assignment' });
    fireEvent.change(within(form).getByLabelText('Role'), { target: { value: 'r-lab' } });
    fireEvent.change(within(form).getByLabelText('Who'), { target: { value: 'everyone' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Add' }));
    expect(await within(form).findByText('You can only give or take away what you hold yourself.')).toBeTruthy();
  });
});

describe('a workspace’s assignments for an admin of the workspace only', () => {
  it("says that the organization's roles reach this workspace too, without a link it can't open", async () => {
    renderApp(BASE, api({ tenantAdmin: false }));
    await rows();
    const hint = screen.getByText(/Roles given for the whole organization reach this workspace too/);
    expect(within(hint).queryByRole('link')).toBeNull();
  });

  it('offers no group, starts at a member, and names people from the people list', async () => {
    const fake = api({ tenantAdmin: false });
    renderApp(BASE, fake);
    expect(await rows()).toEqual([
      ['Lab lead', 'Bob (people)'],
      ['Member', 'A group'],
      ['Member', 'Everyone'],
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Add an assignment' }));
    const form = await screen.findByRole('dialog', { name: 'Add an assignment' });
    const who = within(form).getByLabelText('Who') as HTMLSelectElement;
    expect(who.value).toBe('user');
    expect([...who.options].map((option) => option.value)).toEqual(['user', 'everyone']);
    fireEvent.change(within(form).getByLabelText('Role'), { target: { value: 'r-lab' } });
    fireEvent.change(within(form).getByRole('combobox', { name: 'Member' }), { target: { value: 'bo' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Bob (people)' }));
    fireEvent.click(within(form).getByRole('button', { name: 'Add' }));
    await waitFor(() =>
      expect(sent(fake.requests, 'POST', '/api/v1/role-assignments').map((request) => request.body)).toEqual([
        { role_id: 'r-lab', principal: { kind: 'user', id: 'u-bob' }, workspace_id: 'w-lab' },
      ]),
    );
    expect(sent(fake.requests, 'GET', '/api/app/v1/organization/members')).toHaveLength(0);
    expect(sent(fake.requests, 'GET', '/api/app/v1/organization/groups')).toHaveLength(0);
  });
});

describe('a workspace’s assignments without the right to administer it', () => {
  it('says only its administrators can see them, and reads nothing', async () => {
    const fake = api({ admin: false });
    renderApp(BASE, fake);
    expect(await screen.findByText('Only the workspace’s administrators can see its assignments.')).toBeTruthy();
    expect(sent(fake.requests, 'GET', '/api/v1/role-assignments')).toHaveLength(0);
  });
});
