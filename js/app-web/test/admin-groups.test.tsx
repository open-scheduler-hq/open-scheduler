/** The groups. */

import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GroupOut } from '../src/api/types';
import { PEOPLE_INVITE } from '../src/people/directory';
import { adminApi, GROUPS, groupOut, memberOut, namesRoutes, ROLES, sent } from './admin';
import { wayBack } from './back';
import { type Handler, json, refused } from './fake-api';
import { renderApp } from './render';

const MEMBERS = [
  memberOut({ id: 'u-alice', display_name: 'Alice' }),
  memberOut({ id: 'u-bob', display_name: 'Bob' }),
  memberOut({ id: 'u-carol', display_name: 'Carol', disabled: true }),
  memberOut({ id: 'u-dave', display_name: 'Dave' }),
];

const CREW = groupOut({ id: 'g-crew', name: 'Crew', description: 'The crew', member_ids: ['u-bob', 'u-carol'] });

function api(routes: Record<string, Handler> = {}, groups: GroupOut[] = [CREW, ...GROUPS.slice(1)]) {
  return adminApi({
    ...namesRoutes(MEMBERS),
    'GET /api/app/v1/organization/groups': () => json({ items: groups }),
    'GET /api/app/v1/organization/people': () =>
      json({
        items: MEMBERS.filter((member) => !member.disabled).map(({ id, display_name }) => ({ id, display_name })),
        next_cursor: null,
      }),
    'GET /api/v1/role-assignments': () => json({ items: [], next_cursor: null }),
    ...routes,
  });
}

async function membersList() {
  return screen.findByRole('list', { name: 'Members of the group' });
}

/** The group's own fields, opened from its page. */
async function openEdit(): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  return screen.findByRole('dialog', { name: /^Edit / });
}

/** The dialog that adds members. */
async function openAdd(): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole('button', { name: 'Add members' }));
  return screen.findByRole('dialog', { name: 'Add members' });
}

/** Finds `name` by `text` in the dialog and picks them. */
async function pick(dialog: HTMLElement, text: string, name: string) {
  fireEvent.change(within(dialog).getByRole('combobox', { name: 'New members' }), { target: { value: text } });
  fireEvent.click(await screen.findByRole('option', { name }));
  await waitFor(() => expect(within(dialog).getByRole('button', { name })).toBeTruthy());
}

function names(list: HTMLElement): string[] {
  return within(list)
    .queryAllByRole('listitem')
    .map((item) => item.querySelector('strong')?.textContent ?? '');
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the groups', () => {
  it('list each group with its description, members and source', async () => {
    renderApp('/o/a/admin/groups', api());
    const table = await screen.findByRole('table', { name: 'Groups' });
    const crew = within(table).getByRole('link', { name: 'Crew' }).closest('tr') as HTMLElement;
    expect(within(crew).getByText('The crew')).toBeTruthy();
    expect(within(crew).getByText('2 members')).toBeTruthy();
    expect(within(crew).getByText('Set here')).toBeTruthy();
    const corp = within(table).getByRole('link', { name: 'Corp' }).closest('tr') as HTMLElement;
    expect(within(corp).getByText('From Test ID')).toBeTruthy();
    expect(within(corp).getByText('1 member')).toBeTruthy();
    const old = within(table).getByRole('link', { name: 'Old' }).closest('tr') as HTMLElement;
    expect(within(old).getByText('From gone')).toBeTruthy();
  });

  it('make a group over the list, which then shows it', async () => {
    const groups = [CREW];
    const app = api({
      'GET /api/app/v1/organization/groups': () => json({ items: [...groups] }),
      'POST /api/app/v1/organization/groups': (request) => {
        const made = groupOut({ id: 'g-new', ...(request.body as { name: string; description?: string }) });
        groups.push(made);
        return json(made, 201);
      },
    });
    const rendered = renderApp('/o/a/admin/groups', app);
    const table = await screen.findByRole('table', { name: 'Groups' });
    fireEvent.click(await screen.findByRole('button', { name: 'New group' }));
    const dialog = await screen.findByRole('dialog', { name: 'New group' });
    expect(table.isConnected).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Desk' } });
    fireEvent.change(within(dialog).getByLabelText('Description'), { target: { value: 'The front desk' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create group' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // Still the list, never blank; the new one's link has the focus, so that its members are one press away.
    expect(table.isConnected).toBe(true);
    expect(rendered.location()).toBe('/o/a/admin/groups');
    expect(screen.getByText('Desk was created. Open it to add members.')).toBeTruthy();
    const link = await within(table).findByRole('link', { name: 'Desk' });
    expect(link.getAttribute('href')).toBe('/o/a/admin/groups/g-new');
    await waitFor(() => expect(document.activeElement).toBe(link));
    expect(sent(app.requests, 'POST', '/api/app/v1/organization/groups').map((request) => request.body)).toEqual([
      { name: 'Desk', description: 'The front desk' },
    ]);
  });

  it('show a taken name at the field', async () => {
    renderApp(
      '/o/a/admin/groups',
      api({ 'POST /api/app/v1/organization/groups': () => refused(409, 'group.name_taken') }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'New group' }));
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Crew' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create group' }));
    await waitFor(() => expect(screen.getByLabelText('Name').getAttribute('aria-invalid')).toBe('true'));
  });
});

describe("a group's page", () => {
  it('shows its members, a disabled one tagged, with the note on saving', async () => {
    renderApp('/o/a/admin/groups/g-crew', api());
    await screen.findByRole('heading', { name: 'Crew', level: 1 });
    const list = await membersList();
    expect(names(list)).toEqual(['Bob', 'Carol']);
    expect(within(within(list).getAllByRole('listitem')[1] as HTMLElement).getByText('Disabled')).toBeTruthy();
    expect(screen.getByText('Disabled members leave the group with the next change to its members.')).toBeTruthy();
  });

  it('says that only accounts can be in a group, and where to invite the others', async () => {
    renderApp('/o/a/admin/groups/g-crew', api());
    const said = within(await openAdd()).getByText(/^Only people with an account can be in a group\./);
    // Without People, from Members.
    expect(within(said).getByRole('link', { name: 'Invite the others in Members' }).getAttribute('href')).toBe(
      '/o/a/admin/members',
    );
  });

  it('leads to People to invite the others, where it is set up', async () => {
    const people = { 'GET /api/v1/plugins/products/directory': () => json({ ready: true, can: [PEOPLE_INVITE] }) };
    renderApp('/o/a/admin/groups/g-crew', api(people));
    await openAdd();
    const link = await screen.findByRole('link', { name: 'Invite the others in People' });
    expect(link.getAttribute('href')).toBe('/o/a/people');
    expect(screen.queryByRole('link', { name: 'Invite the others in Members' })).toBeNull();
  });

  it('adds the members picked, sending the active members and the new ones together', async () => {
    const app = api({
      'PUT /api/app/v1/organization/groups/{group_id}/members': (request) =>
        json({ ...CREW, member_ids: (request.body as { user_ids: string[] }).user_ids }),
    });
    renderApp('/o/a/admin/groups/g-crew', app);
    await membersList();
    const dialog = await openAdd();
    await pick(dialog, 'al', 'Alice');
    await pick(dialog, 'da', 'Dave');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(names(await membersList())).toEqual(['Bob', 'Alice', 'Dave']);
    expect(sent(app.requests, 'PUT', '/api/app/v1/organization/groups/g-crew/members').map((r) => r.body)).toEqual([
      { user_ids: ['u-bob', 'u-alice', 'u-dave'] },
    ]);
    expect(screen.getByText('Alice and Dave were added to the group.')).toBeTruthy();
    // The focus goes to the first of them.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Remove Alice' })));
  });

  it("doesn't offer those in the group already, nor those picked", async () => {
    renderApp('/o/a/admin/groups/g-crew', api());
    const dialog = await openAdd();
    const box = within(dialog).getByRole('combobox', { name: 'New members' });
    const offered = async () =>
      within(await screen.findByRole('listbox'))
        .getAllByRole('option')
        .map((option) => option.textContent);
    fireEvent.change(box, { target: { value: 'a' } });
    expect(await offered()).toEqual(['Alice', 'Dave']);
    fireEvent.click(screen.getByRole('option', { name: 'Alice' }));
    fireEvent.change(box, { target: { value: 'a' } });
    expect(await offered()).toEqual(['Dave']);
  });

  it('says when nobody is found, and when there are more than it lists', async () => {
    let more = false;
    renderApp(
      '/o/a/admin/groups/g-crew',
      api({
        'GET /api/app/v1/organization/people': () =>
          json({ items: more ? [{ id: 'u-bob', display_name: 'Bob' }] : [], next_cursor: more ? 'c2' : null }),
      }),
    );
    const dialog = await openAdd();
    const box = within(dialog).getByRole('combobox', { name: 'New members' });
    fireEvent.change(box, { target: { value: 'zoe' } });
    expect(await within(dialog).findByText('No one found.')).toBeTruthy();
    more = true;
    fireEvent.change(box, { target: { value: 'b' } });
    expect(
      await within(dialog).findByText(
        'Everyone found so far is already here, but there are more matches. Type more of the name.',
      ),
    ).toBeTruthy();
  });

  it('asks for someone before adding nobody, and before those picked are given up', async () => {
    const app = api();
    renderApp('/o/a/admin/groups/g-crew', app);
    const dialog = await openAdd();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
    await waitFor(() =>
      expect(within(dialog).getByRole('combobox', { name: 'New members' }).getAttribute('aria-invalid')).toBe('true'),
    );
    expect(within(dialog).getByText('Pick a member.')).toBeTruthy();
    await pick(dialog, 'da', 'Dave');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(names(await membersList())).toEqual(['Bob', 'Carol']);
    expect(sent(app.requests, 'PUT', '/api/app/v1/organization/groups/g-crew/members')).toEqual([]);
  });

  it('removes a member, sending the rest', async () => {
    const app = api({
      'PUT /api/app/v1/organization/groups/{group_id}/members': (request) =>
        json({ ...CREW, member_ids: (request.body as { user_ids: string[] }).user_ids }),
    });
    renderApp('/o/a/admin/groups/g-crew', app);
    const list = await membersList();
    fireEvent.click(within(list).getByRole('button', { name: 'Remove Bob' }));
    expect(await screen.findByText('The group has no members.')).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Members of the group' })).toBeNull();
    expect(sent(app.requests, 'PUT', '/api/app/v1/organization/groups/g-crew/members').map((r) => r.body)).toEqual([
      { user_ids: [] },
    ]);
    // The page says so, and the focus goes on to the next member, else to what it says.
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Bob was removed from the group.'));
  });

  it('moves the focus to the next member after removing one', async () => {
    const two = { ...CREW, member_ids: ['u-bob', 'u-dave'] };
    renderApp(
      '/o/a/admin/groups/g-crew',
      api(
        {
          'PUT /api/app/v1/organization/groups/{group_id}/members': (request) =>
            json({ ...two, member_ids: (request.body as { user_ids: string[] }).user_ids }),
        },
        [two, ...GROUPS.slice(1)],
      ),
    );
    const list = await membersList();
    fireEvent.click(within(list).getByRole('button', { name: 'Remove Bob' }));
    await waitFor(() => expect(names(screen.getByRole('list', { name: 'Members of the group' }))).toEqual(['Dave']));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Remove Dave' })));
  });

  it('names a member added who joined after the page was read', async () => {
    // Someone the names didn't know yet read "Former member" right after being added.
    const erin = { id: 'u-erin', display_name: 'Erin' };
    renderApp(
      '/o/a/admin/groups/g-crew',
      api({
        'GET /api/app/v1/organization/people': () => json({ items: [erin], next_cursor: null }),
        'PUT /api/app/v1/organization/groups/{group_id}/members': (request) =>
          json({ ...CREW, member_ids: (request.body as { user_ids: string[] }).user_ids }),
      }),
    );
    const dialog = await openAdd();
    await pick(dialog, 'er', 'Erin');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(names(await membersList())).toEqual(['Bob', 'Erin']);
    expect(screen.getByText('Erin was added to the group.')).toBeTruthy();
  });

  it.each([
    ['forbidden', 403, /only give or take away what you hold/],
    ['member.last_admin', 409, /without an admin/],
  ])('shows a refused addition (%s) in the dialog, with those picked still there', async (code, status, text) => {
    renderApp(
      '/o/a/admin/groups/g-crew',
      api({ 'PUT /api/app/v1/organization/groups/{group_id}/members': () => refused(status, code) }),
    );
    const dialog = await openAdd();
    await pick(dialog, 'da', 'Dave');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
    expect((await within(dialog).findByRole('alert')).textContent).toMatch(text);
    expect(within(dialog).getByRole('button', { name: 'Dave' })).toBeTruthy();
  });

  it.each([
    ['forbidden', 403, /only give or take away what you hold/],
    ['member.last_admin', 409, /without an admin/],
  ])('shows a refused change of members (%s) and keeps them as they were', async (code, status, text) => {
    renderApp(
      '/o/a/admin/groups/g-crew',
      api({ 'PUT /api/app/v1/organization/groups/{group_id}/members': () => refused(status, code) }),
    );
    const list = await membersList();
    fireEvent.click(within(list).getByRole('button', { name: 'Remove Bob' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(text);
    expect(names(screen.getByRole('list', { name: 'Members of the group' }))).toEqual(['Bob', 'Carol']);
  });

  it('renames, sending only what changed', async () => {
    const app = api({
      'PATCH /api/app/v1/organization/groups/{group_id}': (request) => json({ ...CREW, ...(request.body as object) }),
    });
    renderApp('/o/a/admin/groups/g-crew', app);
    await screen.findByRole('heading', { name: 'Crew', level: 1 });
    expect(screen.getByText('The crew')).toBeTruthy();
    const dialog = await openEdit();
    expect((within(dialog).getByLabelText('Description') as HTMLTextAreaElement).value).toBe('The crew');
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Ground crew' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByRole('heading', { name: 'Ground crew', level: 1 })).toBeTruthy();
    expect(sent(app.requests, 'PATCH', '/api/app/v1/organization/groups/g-crew').map((r) => r.body)).toEqual([
      { name: 'Ground crew' },
    ]);
    expect(screen.getByText('Saved.')).toBeTruthy();
  });

  it('sends nothing when nothing was changed, and says so', async () => {
    const app = api();
    renderApp('/o/a/admin/groups/g-crew', app);
    const dialog = await openEdit();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText('Nothing changed.')).toBeTruthy();
    expect(sent(app.requests, 'PATCH', '/api/app/v1/organization/groups/g-crew')).toEqual([]);
  });

  it('shows a synced group without renaming, adding or removing, but its description can change', async () => {
    // Decision 8: only a synced group's name and members are its provider's.
    const app = api({
      'PATCH /api/app/v1/organization/groups/{group_id}': (request) =>
        json({ ...(GROUPS[1] as GroupOut), ...(request.body as object) }),
    });
    renderApp('/o/a/admin/groups/g-corp', app);
    await screen.findByRole('heading', { name: 'Corp', level: 1 });
    const list = await membersList();
    expect(names(list)).toEqual(['Bob']);
    expect(screen.getByText(/Test ID sets this group's members/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add members' })).toBeNull();
    expect(within(list).queryByRole('button')).toBeNull();
    const dialog = await openEdit();
    expect((within(dialog).getByLabelText('Name') as HTMLInputElement).readOnly).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('Description'), { target: { value: 'From the directory' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(sent(app.requests, 'PATCH', '/api/app/v1/organization/groups/g-corp').map((r) => r.body)).toEqual([
        { description: 'From the directory' },
      ]),
    );
  });

  it('lists the roles given to the group and gives one', async () => {
    const assignment = {
      id: 'a-1',
      role_id: 'r-lab',
      role: ROLES[2],
      principal: { kind: 'group', id: 'g-crew' },
      workspace_id: 'w-lab',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    };
    const app = api({
      'GET /api/v1/role-assignments': (request) => {
        expect(request.query.get('principal_kind')).toBe('group');
        expect(request.query.get('principal_id')).toBe('g-crew');
        return json({ items: [assignment], next_cursor: null });
      },
      'POST /api/v1/role-assignments': (request) =>
        json({ ...assignment, id: 'a-2', ...(request.body as object), role: ROLES[1] }, 201),
    });
    renderApp('/o/a/admin/groups/g-crew', app);
    const table = await screen.findByRole('table', { name: 'Roles of the group' });
    await waitFor(() => expect(within(table).getByText('Lab lead')).toBeTruthy());
    expect(within(table).getByText('Lab')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Give a role' }));
    const form = await screen.findByRole('dialog', { name: 'Give a role' });
    expect(within(form).queryByLabelText('Who')).toBeNull();
    fireEvent.change(within(form).getByLabelText('Role'), { target: { value: 'r-member' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Add' }));
    await waitFor(() =>
      expect(within(screen.getByRole('table', { name: 'Roles of the group' })).getByText('Member')).toBeTruthy(),
    );
    expect(sent(app.requests, 'POST', '/api/v1/role-assignments').map((r) => r.body)).toEqual([
      { role_id: 'r-member', principal: { kind: 'group', id: 'g-crew' }, workspace_id: null },
    ]);
    // A row of this list has nothing to press: the line over it says so and takes the focus.
    await waitFor(() => expect(document.activeElement?.textContent).toBe('The role was given.'));
    expect(screen.getByRole('region', { name: 'Roles' }).contains(document.activeElement)).toBe(true);
  });

  it('deletes the group after asking, or shows why it may not', async () => {
    let lastAdmin = true;
    const rendered = renderApp(
      '/o/a/admin/groups/g-crew',
      api({
        'DELETE /api/app/v1/organization/groups/{group_id}': () =>
          lastAdmin ? refused(409, 'member.last_admin') : new Response(null, { status: 204 }),
      }),
    );
    await screen.findByRole('heading', { name: 'Crew', level: 1 });
    fireEvent.click(screen.getByRole('button', { name: 'Delete group' }));
    expect(screen.getByText(/^Quotas then no longer count this group/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete Crew' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/without an admin/);
    lastAdmin = false;
    fireEvent.click(screen.getByRole('button', { name: 'Delete group' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete Crew' }));
    await waitFor(() => expect(rendered.location()).toBe('/o/a/admin/groups'));
  });

  it('says when the group is gone', async () => {
    renderApp('/o/a/admin/groups/g-gone', api());
    expect(await screen.findByText("This group doesn't exist any more.")).toBeTruthy();
    expect(wayBack('Back to Groups')).toBe('/o/a/admin/groups');
  });

  it('says so when the group was deleted elsewhere meanwhile', async () => {
    renderApp(
      '/o/a/admin/groups/g-crew',
      api({ 'PUT /api/app/v1/organization/groups/{group_id}/members': () => refused(404, 'not_found') }),
    );
    const list = await membersList();
    fireEvent.click(within(list).getByRole('button', { name: 'Remove Bob' }));
    expect(await screen.findByText("This group doesn't exist any more.")).toBeTruthy();
  });
});
