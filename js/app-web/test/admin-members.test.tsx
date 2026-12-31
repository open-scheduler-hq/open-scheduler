/** The members and invitations. */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MemberOut } from '../src/api/types';
import {
  adminApi,
  assignmentOut,
  invitationOut,
  keptBeyondThePage,
  memberOut,
  namesRoutes,
  page,
  ROLES,
  roleOut,
  sent,
} from './admin';
import { choose, chosen, menuEntry, mouse, openRowMenu, pressInMenu } from './controls';
import { type FakeRequest, type Handler, json, problem, refused } from './fake-api';
import { renderApp, sessionOut, statusOut } from './render';

const MEMBERS: MemberOut[] = [
  memberOut({
    id: 'u-alice',
    display_name: 'Alice',
    totp: true,
    last_sign_in_at: '2026-12-07T09:00:00Z',
    last_sign_in_how: 'password',
  }),
  memberOut({
    id: 'u-bob',
    display_name: 'Bob',
    groups: ['g-crew', 'g-corp'],
    last_sign_in_at: '2026-12-06T09:00:00Z',
    last_sign_in_how: 'oidc:test-id',
  }),
  memberOut({ id: 'u-carol', display_name: 'Carol', disabled: true }),
  memberOut({
    id: 'u-dave',
    display_name: 'Dave',
    last_sign_in_at: '2026-12-05T09:00:00Z',
    last_sign_in_how: 'passkey',
  }),
];

const PENDING = invitationOut({
  id: 'i-hank',
  email: 'hank@x.example',
  groups: ['g-crew'],
  roles: [{ role_id: 'r-member', workspace_id: 'w-team' }],
  invited_by: 'u-alice',
});
const ENDED = invitationOut({ id: 'i-ivy', email: 'ivy@x.example', ended: true, invited_by: 'u-gone' });

function api(routes: Record<string, Handler> = {}, options: { smtp?: boolean } = {}) {
  return adminApi(
    {
      ...namesRoutes(MEMBERS),
      'GET /api/app/v1/organization/invitations': () => json({ items: [PENDING, ENDED] }),
      ...routes,
    },
    {
      status: statusOut({ smtp: options.smtp ?? true, providers: [{ slug: 'test-id', name: 'Test ID' }] }),
      session: sessionOut(),
    },
  );
}

async function membersTable() {
  return screen.findByRole('table', { name: 'Members' });
}

function rowOf(table: HTMLElement, name: string): HTMLElement {
  const cell = within(table).getByText(name, { selector: 'strong' });
  const row = cell.closest('tr');
  if (!row) throw new Error(`no row for ${name}`);
  return row;
}

/** Opens a row's "Groups", which is off until the groups' names are read. */
async function openGroups(row: HTMLElement) {
  await openRowMenu(row);
  await waitFor(() => expect(menuEntry('Groups')?.getAttribute('aria-disabled')).toBeNull());
  await pressInMenu('Groups');
}

/** Removes a member through the row's menu, which asks first. */
async function removeMember(row: HTMLElement, name: string) {
  await openRowMenu(row);
  await pressInMenu('Remove');
  await pressInMenu(`Yes, remove ${name}`);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the members', () => {
  it('show each member with their groups, second factor, last sign-in and state', async () => {
    renderApp('/o/a/admin/members', api());
    const table = await membersTable();
    const alice = rowOf(table, 'Alice');
    expect(within(alice).getByText('You')).toBeTruthy();
    expect(within(alice).getByText('alice@x.example')).toBeTruthy();
    expect(within(alice).getByText('On')).toBeTruthy();
    expect(within(alice).getByText(/with a password/)).toBeTruthy();
    const bob = rowOf(table, 'Bob');
    expect(await within(bob).findByText('Crew, Corp')).toBeTruthy(); // named by a read of its own
    expect(within(bob).getByText(/with Test ID/)).toBeTruthy();
    expect(within(rowOf(table, 'Carol')).getByText('Disabled')).toBeTruthy();
    expect(within(rowOf(table, 'Carol')).getByText('Never')).toBeTruthy();
    expect(within(rowOf(table, 'Dave')).getByText(/passkey/)).toBeTruthy();
  });

  it('are searched and paged', async () => {
    const app = api({
      'GET /api/app/v1/organization/members': (request) => {
        if (request.query.get('limit') === '200') return json({ items: MEMBERS, next_cursor: null });
        if (request.query.get('q')) return json({ items: [MEMBERS[1]], next_cursor: null });
        return request.query.get('cursor') === 'c2'
          ? json({ items: MEMBERS.slice(2), next_cursor: null })
          : json({ items: MEMBERS.slice(0, 2), next_cursor: 'c2' });
      },
    });
    renderApp('/o/a/admin/members', app);
    const table = await membersTable();
    expect(within(table).queryByText('Carol', { selector: 'strong' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(within(screen.getByRole('table', { name: 'Members' })).getByText('Carol')).toBeTruthy());
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search members' }), { target: { value: 'bo' } });
    await waitFor(() =>
      expect(
        within(screen.getByRole('table', { name: 'Members' })).queryByText('Alice', { selector: 'strong' }),
      ).toBeNull(),
    );
    const searched = app.requests.filter((request) => request.query.get('q'));
    expect(searched.map((request) => request.query.get('q'))).toEqual(['bo']);
  });

  it("change a member's groups, keeping the synced ones they're in", async () => {
    const app = api({
      'PATCH /api/app/v1/organization/members/{user_id}': (request) =>
        json({ ...MEMBERS[1], groups: (request.body as { groups: string[] }).groups }),
    });
    renderApp('/o/a/admin/members', app);
    const bob = rowOf(await membersTable(), 'Bob');
    await openGroups(bob);
    const dialog = await screen.findByRole('dialog', { name: 'Groups of Bob' });
    const corp = within(dialog).getByRole('checkbox', { name: /Corp/ }) as HTMLInputElement;
    expect(corp.disabled).toBe(true);
    expect(corp.checked).toBe(true);
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Crew' }));
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /Old/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(
      sent(app.requests, 'PATCH', '/api/app/v1/organization/members/u-bob').map((request) => request.body),
    ).toEqual([{ groups: ['g-old', 'g-corp'] }]);
    const row = rowOf(screen.getByRole('table', { name: 'Members' }), 'Bob');
    expect(within(row).getByText('Old, Corp')).toBeTruthy();
    expect(screen.getByText('The groups of Bob were saved.')).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(within(row).getByRole('button', { name: /^Actions/ })));
  });

  it.each([
    ['forbidden', 403, /You can only give or take away what you hold yourself/],
    ['member.last_admin', 409, /without an admin/],
    ['group.synced', 409, /./],
  ])('show a refused group change (%s) in the dialog and leave the row as it was', async (code, status, text) => {
    renderApp(
      '/o/a/admin/members',
      api({ 'PATCH /api/app/v1/organization/members/{user_id}': () => refused(status, code) }),
    );
    const bob = rowOf(await membersTable(), 'Bob');
    await openGroups(bob);
    const dialog = await screen.findByRole('dialog', { name: 'Groups of Bob' });
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Crew' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toMatch(text);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(within(rowOf(screen.getByRole('table', { name: 'Members' }), 'Bob')).getByText('Crew, Corp')).toBeTruthy();
  });

  it('remove a member after asking, and move the focus to the next row', async () => {
    const app = api({ 'DELETE /api/app/v1/organization/members/{user_id}': () => new Response(null, { status: 204 }) });
    renderApp('/o/a/admin/members', app);
    const bob = rowOf(await membersTable(), 'Bob');
    await removeMember(bob, 'Bob');
    await waitFor(() =>
      expect(
        within(screen.getByRole('table', { name: 'Members' })).queryByText('Bob', { selector: 'strong' }),
      ).toBeNull(),
    );
    expect(sent(app.requests, 'DELETE', '/api/app/v1/organization/members/u-bob')).toHaveLength(1);
    const carol = rowOf(screen.getByRole('table', { name: 'Members' }), 'Carol');
    expect(carol.contains(document.activeElement)).toBe(true);
    expect(screen.getByText('Bob was removed.')).toBeTruthy();
  });

  it.each([
    ['member.last_admin', 409, /without an admin/],
    ['forbidden', 403, /You can only give or take away what you hold yourself/],
  ])('show a refused removal (%s) in the row, which stays', async (code, status, text) => {
    renderApp(
      '/o/a/admin/members',
      api({ 'DELETE /api/app/v1/organization/members/{user_id}': () => refused(status, code) }),
    );
    const bob = rowOf(await membersTable(), 'Bob');
    await removeMember(bob, 'Bob');
    const row = rowOf(screen.getByRole('table', { name: 'Members' }), 'Bob');
    expect((await within(row).findByRole('alert')).textContent).toMatch(text);
  });
});

describe('the administrators', () => {
  const [, member] = ROLES;
  const OWNER = roleOut({
    id: 'r-owner',
    name: 'Owner',
    preset: 'owner',
    permissions: ['tenant.admin', 'workspace.view', 'workspace.admin', 'booking.view_private'],
  });
  /** A role of the organization's own that administers it too, listed before the preset. */
  const BOSS = roleOut({ id: 'r-boss', name: 'Boss', permissions: ['tenant.admin'] });
  /** The preset "Admin" as the library makes it: it administers workspaces, not the organization. */
  const ADMIN = roleOut({ id: 'r-admin', name: 'Admin', preset: 'admin', permissions: ['workspace.admin'] });
  const GIVEN = [
    assignmentOut('a-alice', OWNER, 'u-alice'),
    assignmentOut('a-crew', OWNER, 'g-crew'), // Bob is in Crew
    assignmentOut('a-carol', ADMIN, 'u-carol'),
    ...(member ? [assignmentOut('a-dave', member, 'u-dave')] : []),
  ];

  const routes = (given = GIVEN, more: Record<string, Handler> = {}) =>
    api({
      'GET /api/v1/roles': () => page([ADMIN, BOSS, OWNER, ...ROLES.slice(1)]),
      'GET /api/v1/role-assignments': () => page(given),
      ...more,
    });
  const table = () => screen.getByRole('table', { name: 'Members' });
  const marked = () =>
    ['Alice', 'Bob', 'Carol', 'Dave'].filter((name) => within(rowOf(table(), name)).queryByText('Organization admin'));
  const asked = () => within(screen.getByRole('menu')).getByRole('presentation').textContent;

  it('are marked, also those who are through a group, and it says so', async () => {
    const app = routes();
    renderApp('/o/a/admin/members', app);
    await membersTable();
    await waitFor(() => expect(marked()).toEqual(['Alice', 'Bob']));
    expect(await within(rowOf(table(), 'Bob')).findByText('Through the group Crew')).toBeTruthy();
    expect(within(rowOf(table(), 'Alice')).queryByText(/Through/)).toBeNull();
    // Only what is given for the whole organization is read.
    const reads = sent(app.requests, 'GET', '/api/v1/role-assignments');
    expect(reads.map((request) => request.query.get('tenant_wide'))).toEqual(['true']);
    // Nothing of Bob's own to take away: he is one through his group.
    await openRowMenu(rowOf(table(), 'Bob'));
    expect(menuEntry('Groups')).toBeTruthy();
    expect(menuEntry('Make an organization admin')).toBeNull();
    expect(menuEntry('Take administration away')).toBeNull();
  });

  it('are all of the members where everyone has the role', async () => {
    renderApp('/o/a/admin/members', routes([assignmentOut('a-all', OWNER, null)]));
    await membersTable();
    await waitFor(() => expect(marked()).toEqual(['Alice', 'Bob', 'Carol', 'Dave']));
    expect(within(rowOf(table(), 'Dave')).getByText('As everyone here')).toBeTruthy();
  });

  it('get the preset role that administers the organization, after a question that says what it allows', async () => {
    const app = routes(GIVEN, {
      'POST /api/v1/role-assignments': () => json(assignmentOut('a-new', OWNER, 'u-dave'), 201),
    });
    renderApp('/o/a/admin/members', app);
    await membersTable();
    await waitFor(() => expect(marked()).toEqual(['Alice', 'Bob']));
    await openRowMenu(rowOf(table(), 'Dave'));
    await waitFor(() => expect(menuEntry('Make an organization admin')).toBeTruthy());
    await pressInMenu('Make an organization admin');
    expect(asked()).toMatch(/^Dave gets the role “Owner” for the whole organization/);
    expect(asked()).toMatch(/members, products, locations, roles and settings/);
    expect(asked()).toMatch(/also see private details/);
    expect(menuEntry('No')).toBeTruthy();
    expect(sent(app.requests, 'POST', '/api/v1/role-assignments')).toHaveLength(0);
    await pressInMenu('Yes, make them an organization admin');
    expect(await screen.findByText('Dave administers the organization now.')).toBeTruthy();
    expect(sent(app.requests, 'POST', '/api/v1/role-assignments').map((request) => request.body)).toEqual([
      { role_id: 'r-owner', principal: { kind: 'user', id: 'u-dave' }, workspace_id: null },
    ]);
    expect(marked()).toEqual(['Alice', 'Bob', 'Dave']);
    expect(rowOf(table(), 'Dave').contains(document.activeElement)).toBe(true);
  });

  it('lose every role of their own that administers the organization, and no other', async () => {
    const given = [
      ...GIVEN,
      assignmentOut('a-dave-1', OWNER, 'u-dave'),
      assignmentOut('a-dave-2', BOSS, 'u-dave'),
      assignmentOut('a-dave-3', OWNER, 'u-dave', 'w-lab'),
    ];
    const app = routes(given, {
      'DELETE /api/v1/role-assignments/{role_assignment_id}': () => new Response(null, { status: 204 }),
    });
    renderApp('/o/a/admin/members', app);
    await membersTable();
    await waitFor(() => expect(marked()).toEqual(['Alice', 'Bob', 'Dave']));
    await openRowMenu(rowOf(table(), 'Dave'));
    await pressInMenu('Take administration away');
    expect(asked()).toMatch(
      /^Dave then loses what this role allows, such as changing members, products, locations and roles/,
    );
    await pressInMenu('Yes, take it away');
    expect(await screen.findByText('Dave doesn’t administer the organization any more.')).toBeTruthy();
    const gone = app.requests.filter((request) => request.method === 'DELETE').map((request) => request.path);
    expect(gone).toEqual(['/api/v1/role-assignments/a-dave-1', '/api/v1/role-assignments/a-dave-2']);
    expect(marked()).toEqual(['Alice', 'Bob']);
  });

  it('stay one through their group when only their own is taken away, and are told so before and after', async () => {
    const app = routes([...GIVEN, assignmentOut('a-bob', OWNER, 'u-bob')], {
      'DELETE /api/v1/role-assignments/{role_assignment_id}': () => new Response(null, { status: 204 }),
    });
    renderApp('/o/a/admin/members', app);
    await membersTable();
    await waitFor(() => expect(marked()).toEqual(['Alice', 'Bob']));
    await screen.findByText('Crew, Corp');
    await openRowMenu(rowOf(table(), 'Bob'));
    await pressInMenu('Take administration away');
    expect(asked()).toBe('Bob keeps it through the group Crew, until they leave it.');
    await pressInMenu('Yes, take it away');
    expect(await screen.findByText('Bob still administers the organization, through the group Crew.')).toBeTruthy();
    expect(marked()).toEqual(['Alice', 'Bob']);
  });

  it.each([
    [
      'Dave',
      'Make an organization admin',
      'Yes, make them an organization admin',
      'forbidden',
      403,
      /only give or take away/,
    ],
    ['Alice', 'Take administration away', 'Yes, take it away', 'role_assignment.last_admin', 409, /leave no one/],
  ])('%s: a refusal shows in the row, which stays as it is', async (name, action, yes, code, status, text) => {
    renderApp(
      '/o/a/admin/members',
      routes(GIVEN, {
        'POST /api/v1/role-assignments': () => refused(status, code),
        'DELETE /api/v1/role-assignments/{role_assignment_id}': () => refused(status, code),
      }),
    );
    await membersTable();
    await waitFor(() => expect(marked()).toEqual(['Alice', 'Bob']));
    await openRowMenu(rowOf(table(), name));
    await waitFor(() => expect(menuEntry(action)).toBeTruthy());
    await pressInMenu(action);
    await pressInMenu(yes);
    expect((await within(rowOf(table(), name)).findByRole('alert')).textContent).toMatch(text);
    expect(marked()).toEqual(['Alice', 'Bob']);
  });

  it('who take their own away are told what they lose, and leave the page', async () => {
    let admin = true;
    renderApp(
      '/o/a/admin/members',
      routes([...GIVEN, assignmentOut('a-dave', OWNER, 'u-dave')], {
        'GET /api/v1/me': () =>
          json({ user: { id: 'u-alice', display_name: 'Alice', groups: [] }, tenant_admin: admin }),
        'DELETE /api/v1/role-assignments/{role_assignment_id}': () => {
          admin = false;
          return new Response(null, { status: 204 });
        },
      }),
    );
    await membersTable();
    await waitFor(() => expect(marked()).toEqual(['Alice', 'Bob', 'Dave']));
    await openRowMenu(rowOf(table(), 'Alice'));
    await pressInMenu('Take administration away');
    expect(asked()).toMatch(/^You then lose what this role allows, such as opening the administration/);
    await pressInMenu('Yes, take it away');
    await waitFor(() => expect(screen.queryByRole('table', { name: 'Members' })).toBeNull());
  });

  it("stay unmarked, with the page as it was, while who administers can't be read", async () => {
    renderApp(
      '/o/a/admin/members',
      routes(GIVEN, { 'GET /api/v1/role-assignments': () => refused(429, 'too_many_requests') }),
    );
    await membersTable();
    expect((await screen.findByRole('alert')).textContent).toMatch(/Too many requests/);
    expect(marked()).toEqual([]);
    await openRowMenu(rowOf(table(), 'Dave'));
    expect(menuEntry('Remove')).toBeTruthy();
    expect(menuEntry('Make an organization admin')).toBeNull();
  });
});

describe('the invitations', () => {
  async function invitationsTable() {
    return screen.findByRole('table', { name: 'Invitations' });
  }

  function invitationRow(table: HTMLElement, email: string): HTMLElement {
    const row = within(table).getByText(email).closest('tr');
    if (!row) throw new Error(`no row for ${email}`);
    return row;
  }

  async function openInvite() {
    const button = await screen.findByRole('button', { name: 'Invite someone' });
    button.focus();
    fireEvent.click(button);
    return within(await screen.findByRole('dialog', { name: 'Invite someone' })).getByRole('textbox', {
      name: 'Email',
    });
  }

  const inviteDialog = () => screen.queryByRole('dialog', { name: 'Invite someone' });

  function addRole(index: number, role: string, where: string) {
    fireEvent.click(screen.getByRole('button', { name: 'Add a role' }));
    const row = screen.getByRole('group', { name: `Role ${index}` });
    fireEvent.change(within(row).getByLabelText('Role'), { target: { value: role } });
    fireEvent.change(within(row).getByLabelText('Where'), { target: { value: where } });
  }

  it('list the pending and the ended ones, each with a new link and withdrawing', async () => {
    renderApp('/o/a/admin/members', api());
    const table = await invitationsTable();
    const hank = invitationRow(table, 'hank@x.example');
    expect(within(hank).getByText('Crew')).toBeTruthy();
    expect(within(hank).getByText('Member in Team')).toBeTruthy();
    expect(within(hank).getByText('Alice')).toBeTruthy();
    const ivy = invitationRow(table, 'ivy@x.example');
    expect(within(ivy).getByText('Ended')).toBeTruthy();
    for (const row of [hank, ivy]) {
      await openRowMenu(row);
      expect(menuEntry('New link')).toBeTruthy();
      expect(menuEntry('Withdraw')).toBeTruthy();
    }
  });

  it('start a new role row without a role, and refuse it at the row until one is chosen', async () => {
    // The first role (often Admin, for the whole organization) was given when none was chosen.
    const app = api();
    renderApp('/o/a/admin/members', app);
    fireEvent.change(await openInvite(), { target: { value: 'judy@x.example' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add a role' }));
    const row = screen.getByRole('group', { name: 'Role 1' });
    const role = within(row).getByLabelText('Role') as HTMLSelectElement;
    expect(role.value).toBe('');
    expect(role.selectedOptions[0]?.textContent).toBe('Choose a role');
    fireEvent.click(screen.getByRole('button', { name: 'Invite' }));
    await waitFor(() => expect(role.getAttribute('aria-invalid')).toBe('true'));
    expect(within(row).getByText('Choose a role.')).toBeTruthy();
    expect(sent(app.requests, 'POST', '/api/app/v1/organization/invitations')).toHaveLength(0);
  });

  it('invite with groups set here and roles in a workspace and in the whole organization, emailed', async () => {
    const app = api({
      'POST /api/app/v1/organization/invitations': (request) =>
        json(invitationOut({ id: 'i-new', ...(request.body as { email: string }) }), 201),
    });
    renderApp('/o/a/admin/members', app);
    fireEvent.change(await openInvite(), { target: { value: 'judy@x.example' } });
    const groups = screen.getByRole('group', { name: 'Groups' });
    expect((within(groups).getByRole('checkbox', { name: /Corp/ }) as HTMLInputElement).disabled).toBe(true);
    expect((within(groups).getByRole('checkbox', { name: /Old/ }) as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(within(groups).getByRole('checkbox', { name: 'Crew' }));
    addRole(1, 'r-member', 'w-lab');
    addRole(2, 'r-lab', '');
    fireEvent.click(screen.getByRole('button', { name: 'Invite' }));
    expect(await screen.findByText('Invitation emailed to judy@x.example.')).toBeTruthy();
    expect(sent(app.requests, 'POST', '/api/app/v1/organization/invitations').map((request) => request.body)).toEqual([
      {
        email: 'judy@x.example',
        groups: ['g-crew'],
        roles: [
          { role_id: 'r-member', workspace_id: 'w-lab' },
          { role_id: 'r-lab', workspace_id: null },
        ],
      },
    ]);
    // The dialog has gone, and the focus goes to the new one's row.
    await waitFor(() => expect(inviteDialog()).toBeNull());
    const row = invitationRow(await invitationsTable(), 'judy@x.example');
    await waitFor(() => expect(document.activeElement).toBe(within(row).getByRole('button', { name: /^Actions for/ })));
  });

  it('keep the list under the dialog, and go back to its button when nothing is invited', async () => {
    const app = api();
    renderApp('/o/a/admin/members', app);
    const table = await invitationsTable();
    const email = await openInvite();
    expect(table.isConnected).toBe(true);
    // Nothing entered: it closes at once.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(inviteDialog()).toBeNull());
    expect(email.isConnected).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Invite someone' }));
    // Something was: it asks first, and what was given up isn't there the next time.
    fireEvent.change(await openInvite(), { target: { value: 'judy@x.example' } });
    addRole(1, 'r-member', '');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(inviteDialog()).toBeNull());
    expect(((await openInvite()) as HTMLInputElement).value).toBe('');
    expect(screen.queryByRole('group', { name: 'Role 1' })).toBeNull();
    expect(sent(app.requests, 'POST', '/api/app/v1/organization/invitations')).toHaveLength(0);
  });

  it('invite with a mouse, the role and where it holds picked from their lists', async () => {
    mouse();
    const app = api({
      'POST /api/app/v1/organization/invitations': (request) =>
        json(invitationOut({ id: 'i-new', ...(request.body as { email: string }) }), 201),
    });
    renderApp('/o/a/admin/members', app);
    fireEvent.change(await openInvite(), { target: { value: 'judy@x.example' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add a role' }));
    const row = screen.getByRole('group', { name: 'Role 1' });
    expect(chosen(within(row).getByLabelText('Role'))).toBe('Choose a role');
    await choose(within(row).getByLabelText('Role'), 'Lab lead');
    await choose(within(row).getByLabelText('Where'), 'Lab');
    fireEvent.click(screen.getByRole('button', { name: 'Invite' }));
    expect(await screen.findByText('Invitation emailed to judy@x.example.')).toBeTruthy();
    expect(sent(app.requests, 'POST', '/api/app/v1/organization/invitations').map((request) => request.body)).toEqual([
      { email: 'judy@x.example', groups: [], roles: [{ role_id: 'r-lab', workspace_id: 'w-lab' }] },
    ]);
  });

  it("make the link at once when email isn't set up, and show it only until the page is left", async () => {
    const app = api(
      {
        'POST /api/app/v1/organization/invitations': (request) =>
          json(invitationOut({ id: 'i-new', ...(request.body as { email: string }) }), 201),
        'POST /api/app/v1/organization/invitations/{invitation_id}/link': () =>
          json({ link: 'https://x.example/invitation#code=abc' }),
      },
      { smtp: false },
    );
    const rendered = renderApp('/o/a/admin/members', app);
    fireEvent.change(await openInvite(), { target: { value: 'judy@x.example' } });
    fireEvent.click(screen.getByRole('button', { name: 'Invite' }));
    expect(await screen.findByText("Email isn't set up: copy the link and send it yourself.")).toBeTruthy();
    const link = (await screen.findByLabelText('Invitation link for judy@x.example')) as HTMLInputElement;
    expect(link.value).toBe('https://x.example/invitation#code=abc');
    expect(sent(app.requests, 'POST', '/api/app/v1/organization/invitations/i-new/link')).toHaveLength(1);
    // The page has it, not the dialog: closing that takes nothing away, and the focus goes to the link.
    await waitFor(() => expect(inviteDialog()).toBeNull());
    expect(screen.getByRole('main').contains(link)).toBe(true);
    await waitFor(() => expect(document.activeElement).toBe(link));
    await waitFor(() => expect(rendered.location()).toBe('/o/a/admin/members'));
    expect(keptBeyondThePage(rendered.location())).not.toContain('code=abc');
    fireEvent.click(screen.getByRole('link', { name: 'Groups' }));
    await screen.findByRole('heading', { name: 'Groups', level: 1 });
    fireEvent.click(screen.getByRole('link', { name: 'Members' }));
    await membersTable();
    expect(screen.queryByLabelText('Invitation link for judy@x.example')).toBeNull();
  });

  it('say so on the page when the invitation is there and its link is refused', async () => {
    const app = api(
      {
        'POST /api/app/v1/organization/invitations': (request) =>
          json(invitationOut({ id: 'i-new', ...(request.body as { email: string }) }), 201),
        'POST /api/app/v1/organization/invitations/{invitation_id}/link': () => refused(403, 'forbidden'),
      },
      { smtp: false },
    );
    renderApp('/o/a/admin/members', app);
    fireEvent.change(await openInvite(), { target: { value: 'judy@x.example' } });
    fireEvent.click(screen.getByRole('button', { name: 'Invite' }));
    // Sent again, the invitation would be refused as there already: the dialog closes, and the row has "New link".
    await waitFor(() => expect(inviteDialog()).toBeNull());
    expect(screen.getByRole('alert').textContent).toMatch(/only give or take away what you hold/);
    const row = invitationRow(await invitationsTable(), 'judy@x.example');
    await waitFor(() => expect(document.activeElement).toBe(within(row).getByRole('button', { name: /^Actions for/ })));
  });

  it.each([
    ['invitation.pending', /has an invitation already/],
    ['member.exists', /a member of the organization already/],
  ])('show a refused address (%s) at the email field', async (code, text) => {
    // A refusal about the address belongs at its field.
    renderApp('/o/a/admin/members', api({ 'POST /api/app/v1/organization/invitations': () => refused(409, code) }));
    const email = await openInvite();
    fireEvent.change(email, { target: { value: 'bob@x.example' } });
    fireEvent.click(screen.getByRole('button', { name: 'Invite' }));
    await waitFor(() => expect(email.getAttribute('aria-invalid')).toBe('true'));
    expect(
      document.getElementById(email.getAttribute('aria-describedby')?.split(' ').at(-1) ?? '')?.textContent,
    ).toMatch(text);
    expect((email as HTMLInputElement).value).toBe('bob@x.example');
  });

  it.each([
    ['invitation.limit', 429],
    ['forbidden', 403],
  ])('show a refused invitation (%s) and keep what was typed', async (code, status) => {
    renderApp('/o/a/admin/members', api({ 'POST /api/app/v1/organization/invitations': () => refused(status, code) }));
    fireEvent.change(await openInvite(), { target: { value: 'bob@x.example' } });
    fireEvent.click(screen.getByRole('button', { name: 'Invite' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent?.length).toBeGreaterThan(0);
    if (code === 'forbidden') expect(alert.textContent).toMatch(/only give or take away what you hold/);
    expect((screen.getByRole('textbox', { name: 'Email' }) as HTMLInputElement).value).toBe('bob@x.example');
  });

  it('show a refused role at its row', async () => {
    renderApp(
      '/o/a/admin/members',
      api({
        'POST /api/app/v1/organization/invitations': () =>
          json(
            problem(422, 'validation_failed', {
              errors: [{ code: 'reference.not_found', path: ['body', 'roles', 0, 'role_id'], params: {} }],
            }),
            422,
          ),
      }),
    );
    fireEvent.change(await openInvite(), { target: { value: 'judy@x.example' } });
    addRole(1, 'r-member', '');
    fireEvent.click(screen.getByRole('button', { name: 'Invite' }));
    const row = screen.getByRole('group', { name: 'Role 1' });
    await waitFor(() => expect(within(row).getByLabelText('Role').getAttribute('aria-invalid')).toBe('true'));
  });

  it.each([true, false])('say whom the new link is for when it was sent from People (%s)', async (fromPeople) => {
    const app = api({
      'GET /api/app/v1/organization/invitations': () =>
        json({ items: [invitationOut({ id: 'i-pia', email: 'pia@x.example', from_people: fromPeople })] }),
      'POST /api/app/v1/organization/invitations/{invitation_id}/link': () =>
        json({ link: 'https://x.example/invitation#code=new' }),
    });
    renderApp('/o/a/admin/members', app);
    await openRowMenu(invitationRow(await invitationsTable(), 'pia@x.example'));
    await pressInMenu('New link');
    expect(await screen.findByText(/^This link is shown only now/)).toBeTruthy();
    const note = 'Give it only to this person: it connects their account to their entry in People.';
    expect(Boolean(screen.queryByText(note, { exact: false }))).toBe(fromPeople);
  });

  it('make a new link for an ended invitation, shown once', async () => {
    const app = api({
      'POST /api/app/v1/organization/invitations/{invitation_id}/link': () =>
        json({ link: 'https://x.example/invitation#code=new' }),
    });
    const rendered = renderApp('/o/a/admin/members', app);
    await openRowMenu(invitationRow(await invitationsTable(), 'ivy@x.example'));
    await pressInMenu('New link');
    const link = (await screen.findByLabelText('Invitation link for ivy@x.example')) as HTMLInputElement;
    expect(link.value).toBe('https://x.example/invitation#code=new');
    expect(link.readOnly && !link.disabled).toBe(true); // it can be selected by hand where it can't be copied
    expect(keptBeyondThePage(rendered.location())).not.toContain('code=new');
  });

  it('show a refused new link in its row', async () => {
    renderApp(
      '/o/a/admin/members',
      api({ 'POST /api/app/v1/organization/invitations/{invitation_id}/link': () => refused(403, 'forbidden') }),
    );
    const row = invitationRow(await invitationsTable(), 'hank@x.example');
    await openRowMenu(row);
    await pressInMenu('New link');
    expect((await within(row).findByRole('alert')).textContent).toMatch(/only give or take away what you hold/);
  });

  it('withdraw an invitation after asking', async () => {
    const seen: FakeRequest[] = [];
    renderApp(
      '/o/a/admin/members',
      api({
        'DELETE /api/app/v1/organization/invitations/{invitation_id}': (request) => {
          seen.push(request);
          return new Response(null, { status: 204 });
        },
      }),
    );
    const row = invitationRow(await invitationsTable(), 'hank@x.example');
    await openRowMenu(row);
    await pressInMenu('Withdraw');
    await pressInMenu('Yes, withdraw it');
    await waitFor(() => expect(screen.queryByText('hank@x.example')).toBeNull());
    expect(seen.map((request) => request.params.invitation_id)).toEqual(['i-hank']);
    // The focus goes on to a row next to the one withdrawn.
    await waitFor(() => expect(document.activeElement?.closest('tr[data-row]')).not.toBeNull());
    expect((await invitationsTable()).contains(document.activeElement)).toBe(true);
  });
});
