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

  it('make a group and open it', async () => {
    const app = api({
      'POST /api/app/v1/organization/groups': (request) =>
        json(groupOut({ id: 'g-new', ...(request.body as { name: string; description?: string }) }), 201),
    });
    const rendered = renderApp('/o/a/admin/groups', app);
    fireEvent.click(await screen.findByRole('button', { name: 'New group' }));
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Desk' } });
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'The front desk' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create group' }));
    await waitFor(() => expect(rendered.location()).toBe('/o/a/admin/groups/g-new'));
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
    await membersList();
    const said = screen.getByText(/^Only people with an account can be in a group\./);
    // Without People, from Members.
    expect(within(said).getByRole('link', { name: 'Invite the others in Members' }).getAttribute('href')).toBe(
      '/o/a/admin/members',
    );
  });

  it('leads to People to invite the others, where it is set up', async () => {
    const people = { 'GET /api/v1/plugins/products/directory': () => json({ ready: true, can: [PEOPLE_INVITE] }) };
    renderApp('/o/a/admin/groups/g-crew', api(people));
    const link = await screen.findByRole('link', { name: 'Invite the others in People' });
    expect(link.getAttribute('href')).toBe('/o/a/people');
    expect(screen.queryByRole('link', { name: 'Invite the others in Members' })).toBeNull();
  });

  it('adds a member through the picker, sending the active members and the new one', async () => {
    const app = api({
      'PUT /api/app/v1/organization/groups/{group_id}/members': (request) =>
        json({ ...CREW, member_ids: (request.body as { user_ids: string[] }).user_ids }),
    });
    renderApp('/o/a/admin/groups/g-crew', app);
    await membersList();
    fireEvent.change(screen.getByRole('combobox', { name: 'Add a member' }), { target: { value: 'da' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Dave' }));
    await waitFor(() =>
      expect(names(screen.getByRole('list', { name: 'Members of the group' }))).toEqual(['Bob', 'Dave']),
    );
    expect(sent(app.requests, 'PUT', '/api/app/v1/organization/groups/g-crew/members').map((r) => r.body)).toEqual([
      { user_ids: ['u-bob', 'u-dave'] },
    ]);
  });

  it("doesn't offer those in the group already", async () => {
    renderApp('/o/a/admin/groups/g-crew', api());
    await membersList();
    fireEvent.change(screen.getByRole('combobox', { name: 'Add a member' }), { target: { value: 'a' } });
    const options = within(await screen.findByRole('listbox')).getAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual(['Alice', 'Dave']);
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
    // The page says so, and the focus goes on to the next member, else to the picker.
    expect(screen.getByText('Bob was removed from the group.')).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('combobox', { name: 'Add a member' })));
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
    await membersList();
    fireEvent.change(screen.getByRole('combobox', { name: 'Add a member' }), { target: { value: 'er' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Erin' }));
    await waitFor(() =>
      expect(names(screen.getByRole('list', { name: 'Members of the group' }))).toEqual(['Bob', 'Erin']),
    );
    expect(screen.getByText('Erin was added to the group.')).toBeTruthy();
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
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Ground crew' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('heading', { name: 'Ground crew', level: 1 })).toBeTruthy();
    expect(sent(app.requests, 'PATCH', '/api/app/v1/organization/groups/g-crew').map((r) => r.body)).toEqual([
      { name: 'Ground crew' },
    ]);
    // The saved form is drawn again, so the focus goes to what says it's saved.
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Saved.'));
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
    expect((screen.getByLabelText('Name') as HTMLInputElement).readOnly).toBe(true);
    expect(screen.queryByRole('combobox', { name: 'Add a member' })).toBeNull();
    expect(within(list).queryByRole('button')).toBeNull();
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'From the directory' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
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
