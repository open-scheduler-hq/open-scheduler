/** The members and invitations. */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MemberOut } from '../src/api/types';
import { adminApi, invitationOut, keptBeyondThePage, memberOut, namesRoutes, sent } from './admin';
import { choose, chosen, mouse } from './controls';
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

async function openRowActions(row: HTMLElement) {
  const fold = within(row).queryByRole('button', { name: /^Actions for/ });
  if (fold) fireEvent.click(fold);
}

/** Opens a row's "Groups", which is off until the groups' names are read. */
async function openGroups(row: HTMLElement) {
  const groups = within(row).getByRole('button', { name: 'Groups' }) as HTMLButtonElement;
  await waitFor(() => expect(groups.disabled).toBe(false));
  fireEvent.click(groups);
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
    await openRowActions(bob);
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
    expect(within(rowOf(screen.getByRole('table', { name: 'Members' }), 'Bob')).getByText('Old, Corp')).toBeTruthy();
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
    await openRowActions(bob);
    await openGroups(bob);
    const dialog = await screen.findByRole('dialog', { name: 'Groups of Bob' });
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Crew' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toMatch(text);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(within(rowOf(screen.getByRole('table', { name: 'Members' }), 'Bob')).getByText('Crew, Corp')).toBeTruthy();
  });

  it('remove a member after asking, and move the focus to the next row', async () => {
    const app = api({ 'DELETE /api/app/v1/organization/members/{user_id}': () => new Response(null, { status: 204 }) });
    renderApp('/o/a/admin/members', app);
    const bob = rowOf(await membersTable(), 'Bob');
    await openRowActions(bob);
    fireEvent.click(within(bob).getByRole('button', { name: 'Remove' }));
    fireEvent.click(within(bob).getByRole('button', { name: 'Yes, remove Bob' }));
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

  it('move the focus past a button that is off, as "Groups" is while the names are read', async () => {
    renderApp(
      '/o/a/admin/members',
      api({
        'GET /api/app/v1/organization/groups': () => new Promise<Response>(() => undefined), // still being read
        'DELETE /api/app/v1/organization/members/{user_id}': () => new Response(null, { status: 204 }),
      }),
    );
    const bob = rowOf(await membersTable(), 'Bob');
    fireEvent.click(within(bob).getByRole('button', { name: 'Remove' }));
    fireEvent.click(within(bob).getByRole('button', { name: 'Yes, remove Bob' }));
    expect(await screen.findByText('Bob was removed.')).toBeTruthy();
    const carol = rowOf(screen.getByRole('table', { name: 'Members' }), 'Carol');
    expect((within(carol).getByRole('button', { name: 'Groups' }) as HTMLButtonElement).disabled).toBe(true);
    await waitFor(() => expect(document.activeElement).toBe(within(carol).getByRole('button', { name: 'Remove' })));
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
    await openRowActions(bob);
    fireEvent.click(within(bob).getByRole('button', { name: 'Remove' }));
    fireEvent.click(within(bob).getByRole('button', { name: 'Yes, remove Bob' }));
    const row = rowOf(screen.getByRole('table', { name: 'Members' }), 'Bob');
    expect((await within(row).findByRole('alert')).textContent).toMatch(text);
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
    fireEvent.click(await screen.findByRole('button', { name: 'Invite someone' }));
    return screen.findByRole('textbox', { name: 'Email' });
  }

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
      expect(within(row).getByRole('button', { name: 'New link' })).toBeTruthy();
      expect(within(row).getByRole('button', { name: 'Withdraw' })).toBeTruthy();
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
    expect(invitationRow(await invitationsTable(), 'judy@x.example')).toBeTruthy();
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
    await waitFor(() => expect(rendered.location()).toBe('/o/a/admin/members'));
    expect(keptBeyondThePage(rendered.location())).not.toContain('code=abc');
    fireEvent.click(screen.getByRole('link', { name: 'Groups' }));
    await screen.findByRole('heading', { name: 'Groups', level: 1 });
    fireEvent.click(screen.getByRole('link', { name: 'Members' }));
    await membersTable();
    expect(screen.queryByLabelText('Invitation link for judy@x.example')).toBeNull();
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

  it('make a new link for an ended invitation, shown once', async () => {
    const app = api({
      'POST /api/app/v1/organization/invitations/{invitation_id}/link': () =>
        json({ link: 'https://x.example/invitation#code=new' }),
    });
    const rendered = renderApp('/o/a/admin/members', app);
    fireEvent.click(
      within(invitationRow(await invitationsTable(), 'ivy@x.example')).getByRole('button', { name: 'New link' }),
    );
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
    fireEvent.click(within(row).getByRole('button', { name: 'New link' }));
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
    fireEvent.click(within(row).getByRole('button', { name: 'Withdraw' }));
    fireEvent.click(within(row).getByRole('button', { name: 'Yes, withdraw it' }));
    await waitFor(() => expect(screen.queryByText('hank@x.example')).toBeNull());
    expect(seen.map((request) => request.params.invitation_id)).toEqual(['i-hank']);
    // The focus goes on to a row next to the one withdrawn.
    await waitFor(() => expect(document.activeElement?.closest('tr[data-row]')).not.toBeNull());
    expect((await invitationsTable()).contains(document.activeElement)).toBe(true);
  });
});
