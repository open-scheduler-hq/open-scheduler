/**
 * What a person may see can change with what they do in the admin area: a role given, taken or changed, a group's
 * members. The navigation then lists the workspaces they may view now, without reading the page again.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { adminApi, assignmentOut, GROUPS, memberOut, namesRoutes, ROLES, workspaceOut } from './admin';
import { json, refused } from './fake-api';
import { renderApp } from './render';

const TEAM = workspaceOut('w-team', 'Team');
const LAB = workspaceOut('w-lab', 'Lab');
const CREW = GROUPS[0] as (typeof GROUPS)[number];
const LEAD = ROLES[2] as (typeof ROLES)[number];

/** The Lab may be viewed from the first write on, whatever it is. */
function api() {
  let written = false;
  const write = (body: unknown, status = 200) => {
    written = true;
    return status === 204 ? new Response(null, { status }) : json(body, status);
  };
  const given = assignmentOut('a-1', LEAD, 'u-bob', 'w-team');
  return adminApi({
    ...namesRoutes([
      memberOut({ id: 'u-bob', display_name: 'Bob' }),
      memberOut({ id: 'u-dave', display_name: 'Dave' }),
    ]),
    'GET /api/v1/workspaces': () =>
      json({
        items: written ? [TEAM, LAB] : [TEAM],
        next_cursor: null,
        actions: { 'w-team': ['view', 'admin'], ...(written ? { 'w-lab': ['view'] } : {}) },
      }),
    'GET /api/v1/workspaces/{workspace_id}': () => json(TEAM),
    'GET /api/v1/plugins': () => json([]),
    'GET /api/v1/roles/permissions': () =>
      json([
        { name: 'workspace.view', presets: [], plugin: null },
        { name: 'booking.approve', presets: [], plugin: null },
        { name: 'booking.book_any', presets: [], plugin: null },
      ]),
    'GET /api/v1/roles/{role_id}': (request) => {
      const role = ROLES.find((item) => item.id === request.params.role_id);
      return role ? json(role) : refused(404, 'not_found');
    },
    'GET /api/v1/role-assignments': () => json({ items: [given], next_cursor: null }),
    'GET /api/app/v1/organization/groups': () => json({ items: GROUPS, next_cursor: null }),
    'GET /api/app/v1/organization/people': () =>
      json({ items: [{ id: 'u-dave', display_name: 'Dave' }], next_cursor: null }),
    'POST /api/v1/role-assignments': () => write(assignmentOut('a-2', LEAD, null, 'w-team'), 201),
    'DELETE /api/v1/role-assignments/{role_assignment_id}': () => write(null, 204),
    'PATCH /api/v1/roles/{role_id}': (request) => write({ ...LEAD, ...(request.body as object) }),
    'DELETE /api/v1/roles/{role_id}': () => write(null, 204),
    'PUT /api/app/v1/organization/groups/{group_id}/members': (request) =>
      write({ ...CREW, member_ids: (request.body as { user_ids: string[] }).user_ids }),
    'DELETE /api/app/v1/organization/groups/{group_id}': () => write(null, 204),
  });
}

async function press(name: string) {
  fireEvent.click(await screen.findByRole('button', { name }));
}

/** Gives a role to `everyone`, or to the group whose page it is. */
async function give(open: string) {
  await press(open);
  const dialog = within(await screen.findByRole('dialog', { name: open }));
  fireEvent.change(dialog.getByLabelText('Role'), { target: { value: 'r-lab' } });
  const who = dialog.queryByLabelText('Who');
  if (who) fireEvent.change(who, { target: { value: 'everyone' } });
  fireEvent.click(dialog.getByRole('button', { name: 'Add' }));
}

async function takeAway() {
  await press('Remove');
  await press('Yes, remove it');
}

const TEAM_ADMIN = '/o/a/admin/advanced/workspaces/w-team/assignments';

describe('the navigation’s workspaces', () => {
  it.each<[string, string, () => Promise<void>]>([
    ['a role is given', '/o/a/admin/assignments', () => give('Add an assignment')],
    ['a role is taken away', '/o/a/admin/assignments', takeAway],
    ['a role is given in a workspace', TEAM_ADMIN, () => give('Add an assignment')],
    ['a role is taken away in a workspace', TEAM_ADMIN, takeAway],
    ['a role is given to a group', '/o/a/admin/groups/g-crew', () => give('Give a role')],
    ['a member leaves a group', '/o/a/admin/groups/g-crew', () => press('Remove Bob')],
    [
      'a member joins a group',
      '/o/a/admin/groups/g-crew',
      async () => {
        await press('Add members');
        const dialog = within(await screen.findByRole('dialog', { name: 'Add members' }));
        fireEvent.change(dialog.getByRole('combobox', { name: 'New members' }), { target: { value: 'da' } });
        fireEvent.click(await screen.findByRole('option', { name: 'Dave' }));
        await dialog.findByRole('button', { name: 'Dave' });
        fireEvent.click(dialog.getByRole('button', { name: 'Add' }));
      },
    ],
    [
      'a group is deleted',
      '/o/a/admin/groups/g-crew',
      async () => {
        await press('Delete group');
        await press('Yes, delete Crew');
      },
    ],
    [
      'a role’s permissions change',
      '/o/a/admin/roles/r-lab',
      async () => {
        fireEvent.click(await screen.findByRole('checkbox', { name: /^Book for others/ }));
        await press('Save');
      },
    ],
    [
      'a role is deleted',
      '/o/a/admin/roles/r-lab',
      async () => {
        await press('Delete role');
        await press('Yes, delete Lab lead');
      },
    ],
  ])('are read again when %s', async (_, path, act) => {
    renderApp(path, api());
    // By its address: under an open dialog the navigation has no roles.
    const others = () => [...document.querySelectorAll('nav a[href^="/o/a/w/"]')].map((link) => link.textContent);
    await waitFor(() => expect(others()).toEqual(['Team']));
    await act();
    await waitFor(() => expect(others()).toEqual(['Team', 'Lab']));
  });
});
