/** The instance's organizations and users. */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InstanceOrganizationOut, InstanceUserOut } from '../src/api/types';
import { me } from './account';
import { cancelConfirmation, confirmPassword, keptBeyondThePage, onceRefused, sent } from './admin';
import { choose, menuEntry, mouse, openRowMenu, pressInMenu } from './controls';
import { type FakeRequest, type Handler, json, problem, refused } from './fake-api';
import { apiFor, renderApp, sessionOut, statusOut } from './render';

function organizationOut(
  id: string,
  name: string,
  overrides: Partial<InstanceOrganizationOut> = {},
): InstanceOrganizationOut {
  return { id, name, members: 2, auto_join_domains: [], created_at: '2026-01-01T00:00:00Z', ...overrides };
}

function userOut(id: string, name: string, overrides: Partial<InstanceUserOut> = {}): InstanceUserOut {
  return {
    id,
    email: `${name.toLowerCase()}@x.example`,
    display_name: name,
    email_verified: true,
    instance_admin: false,
    disabled: false,
    totp: false,
    organizations: [{ id: 'a', name: 'Acme' }],
    created_at: '2026-01-01T00:00:00Z',
    last_sign_in_at: null,
    ...overrides,
  };
}

const ORGANIZATIONS = [
  organizationOut('a', 'Acme', { members: 3, auto_join_domains: ['acme.example'] }),
  organizationOut('b', 'Beta'),
  organizationOut('c', 'Gamma'),
];

const USERS = [
  userOut('u-alice', 'Alice', { instance_admin: true, totp: true, last_sign_in_at: '2026-12-07T09:00:00Z' }),
  userOut('u-bob', 'Bob', {
    totp: true,
    organizations: [
      { id: 'a', name: 'Acme' },
      { id: 'b', name: 'Beta' },
    ],
  }),
  userOut('u-carol', 'Carol', { disabled: true }),
  userOut('u-dave', 'Dave', { email_verified: false, organizations: [] }),
];

function api(routes: Record<string, Handler> = {}) {
  return apiFor(sessionOut({ instance_admin: true }), statusOut(), {
    'GET /api/v1/me': () => json({ user: { id: 'u-alice', display_name: 'Alice', groups: [] }, tenant_admin: false }),
    'GET /api/app/v1/me': () => json(me({ id: 'u-alice', email: 'alice@x.example', totp: true })),
    'GET /api/app/v1/me/identities': () => json({ items: [] }),
    'POST /api/app/v1/auth/confirm': () => json({ until: '2026-12-08T12:05:00Z' }),
    'GET /api/app/v1/instance/organizations': (request) => {
      const q = request.query.get('q');
      if (q)
        return json({ items: ORGANIZATIONS.filter((item) => item.name.toLowerCase().includes(q)), next_cursor: null });
      return request.query.get('cursor') === 'c2'
        ? json({ items: ORGANIZATIONS.slice(2), next_cursor: null })
        : json({ items: ORGANIZATIONS.slice(0, 2), next_cursor: 'c2' });
    },
    'GET /api/app/v1/instance/users': (request) => {
      const q = request.query.get('q');
      if (q) {
        return json({ items: USERS.filter((item) => item.display_name.toLowerCase().includes(q)), next_cursor: null });
      }
      return request.query.get('cursor') === 'c2'
        ? json({ items: USERS.slice(3), next_cursor: null })
        : json({ items: USERS.slice(0, 3), next_cursor: 'c2' });
    },
    ...routes,
  });
}

function rowOf(table: HTMLElement, name: string): HTMLElement {
  const cell = within(table).getByText(name, { selector: 'strong' });
  const row = cell.closest('tr');
  if (!row) throw new Error(`no row for ${name}`);
  return row;
}

async function organizations() {
  return screen.findByRole('table', { name: 'Organizations' });
}

async function users() {
  return screen.findByRole('table', { name: 'Users' });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the instance's organizations", () => {
  it('are listed, paged and searched', async () => {
    const app = api();
    renderApp('/admin/organizations', app);
    const table = await organizations();
    const acme = rowOf(table, 'Acme');
    expect(within(acme).getByText('3')).toBeTruthy();
    expect(within(acme).getByText('acme.example')).toBeTruthy();
    expect(within(table).queryByText('Gamma', { selector: 'strong' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() =>
      expect(within(screen.getByRole('table', { name: 'Organizations' })).getByText('Gamma')).toBeTruthy(),
    );
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search organizations' }), { target: { value: 'be' } });
    await waitFor(() =>
      expect(
        within(screen.getByRole('table', { name: 'Organizations' })).queryByText('Acme', { selector: 'strong' }),
      ).toBeNull(),
    );
    expect(app.requests.filter((request) => request.query.get('q')).map((request) => request.query.get('q'))).toEqual([
      'be',
    ]);
  });

  it('are made with an existing user as the owner', async () => {
    const app = api({
      'POST /api/app/v1/instance/organizations': (request) =>
        json({ ...organizationOut('d', (request.body as { name: string }).name), link: null }, 201),
    });
    renderApp('/admin/organizations', app);
    const table = await organizations();
    fireEvent.click(await screen.findByRole('button', { name: 'New organization' }));
    const form = await screen.findByRole('dialog', { name: 'New organization' });
    fireEvent.change(within(form).getByLabelText('Name'), { target: { value: 'Delta' } });
    fireEvent.change(within(form).getByRole('combobox', { name: 'User' }), { target: { value: 'bo' } });
    // Each user is offered with their email, so two of the same name can be told apart.
    fireEvent.click(await screen.findByRole('option', { name: 'Bob (bob@x.example)' }));
    fireEvent.click(within(form).getByRole('button', { name: 'Create organization' }));
    expect(await screen.findByText('Delta was created.')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // The list stays and has it on top, with the focus on it.
    expect(table.isConnected).toBe(true);
    await waitFor(() => expect(rowOf(table, 'Delta').contains(document.activeElement)).toBe(true));
    expect(table.querySelector('tbody tr')?.textContent).toContain('Delta');
    expect(sent(app.requests, 'POST', '/api/app/v1/instance/organizations').map((request) => request.body)).toEqual([
      { name: 'Delta', owner: { user_id: 'u-bob' } },
    ]);
  });

  it('are made with an email as the owner, whose invitation link shows once', async () => {
    mouse();
    const app = api({
      'POST /api/app/v1/instance/organizations': (request) =>
        json(
          {
            ...organizationOut('d', (request.body as { name: string }).name),
            link: 'https://x.example/invitation#code=own',
          },
          201,
        ),
    });
    const rendered = renderApp('/admin/organizations', app);
    fireEvent.click(await screen.findByRole('button', { name: 'New organization' }));
    const form = await screen.findByRole('dialog', { name: 'New organization' });
    fireEvent.change(within(form).getByLabelText('Name'), { target: { value: 'Delta' } });
    await choose(within(form).getByLabelText('Owner'), 'An email address');
    fireEvent.change(within(form).getByLabelText('Email'), { target: { value: 'erin@x.example' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Create organization' }));
    const link = (await screen.findByLabelText('Owner invitation link for erin@x.example')) as HTMLInputElement;
    expect(link.value).toBe('https://x.example/invitation#code=own');
    expect(keptBeyondThePage(rendered.location())).not.toContain('code=own');
    // The page has the link, not the dialog, which has gone.
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(link));
    expect(sent(app.requests, 'POST', '/api/app/v1/instance/organizations').map((request) => request.body)).toEqual([
      { name: 'Delta', owner: { email: 'erin@x.example' } },
    ]);
  });

  it('owned by the admin, reread the session', async () => {
    const app = api({
      'POST /api/app/v1/instance/organizations': () => json({ ...organizationOut('d', 'Delta'), link: null }, 201),
      'GET /api/app/v1/instance/users': () => json({ items: USERS, next_cursor: null }),
    });
    renderApp('/admin/organizations', app);
    fireEvent.click(await screen.findByRole('button', { name: 'New organization' }));
    const form = await screen.findByRole('dialog', { name: 'New organization' });
    const before = sent(app.requests, 'GET', '/api/app/v1/session').length;
    fireEvent.change(within(form).getByLabelText('Name'), { target: { value: 'Delta' } });
    fireEvent.change(within(form).getByRole('combobox', { name: 'User' }), { target: { value: 'al' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Alice (alice@x.example)' }));
    fireEvent.click(within(form).getByRole('button', { name: 'Create organization' }));
    await screen.findByText('Delta was created.');
    await waitFor(() => expect(sent(app.requests, 'GET', '/api/app/v1/session').length).toBeGreaterThan(before));
  });

  it('ask before an owner picked is lost', async () => {
    renderApp('/admin/organizations', api());
    fireEvent.click(await screen.findByRole('button', { name: 'New organization' }));
    const form = await screen.findByRole('dialog', { name: 'New organization' });
    fireEvent.change(within(form).getByRole('combobox', { name: 'User' }), { target: { value: 'bo' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Bob (bob@x.example)' }));
    fireEvent.click(within(form).getByRole('button', { name: 'Cancel' }));
    expect(within(form).getByText('Discard your changes?')).toBeTruthy();
    fireEvent.click(within(form).getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // Opened again, it has nothing of the one before.
    fireEvent.click(screen.getByRole('button', { name: 'New organization' }));
    const again = await screen.findByRole('dialog', { name: 'New organization' });
    expect(within(again).queryByText('Bob (bob@x.example)')).toBeNull();
  });

  it('ask for an owner before sending', async () => {
    const app = api();
    renderApp('/admin/organizations', app);
    fireEvent.click(await screen.findByRole('button', { name: 'New organization' }));
    const form = await screen.findByRole('dialog', { name: 'New organization' });
    fireEvent.change(within(form).getByLabelText('Name'), { target: { value: 'Delta' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Create organization' }));
    expect(await within(form).findByText('Pick a user.')).toBeTruthy();
    expect(sent(app.requests, 'POST', '/api/app/v1/instance/organizations')).toHaveLength(0);
  });

  it('save auto-join domains from lines, and show a refused one at the field', async () => {
    let round = 0;
    const app = api({
      'PATCH /api/app/v1/instance/organizations/{organization_id}': (request) => {
        round += 1;
        if (round === 1) {
          return json(
            problem(422, 'validation_failed', {
              errors: [{ code: 'domain.invalid', path: ['body', 'auto_join_domains', 1], params: {} }],
            }),
            422,
          );
        }
        return json({ ...ORGANIZATIONS[0], ...(request.body as object) });
      },
    });
    renderApp('/admin/organizations', app);
    const acme = rowOf(await organizations(), 'Acme');
    await openRowMenu(acme);
    await pressInMenu('Auto-join domains');
    const dialog = await screen.findByRole('dialog', { name: 'Auto-join domains of Acme' });
    const field = within(dialog).getByLabelText('Auto-join domains');
    fireEvent.change(field, { target: { value: 'acme.example\n bad domain \n\nacme.test' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(field.getAttribute('aria-invalid')).toBe('true'));
    fireEvent.change(field, { target: { value: 'acme.example\nacme.test' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent(app.requests, 'PATCH', '/api/app/v1/instance/organizations/a').map((request) => request.body)).toEqual([
      { auto_join_domains: ['acme.example', 'bad domain', 'acme.test'] },
      { auto_join_domains: ['acme.example', 'acme.test'] },
    ]);
    expect(
      within(rowOf(screen.getByRole('table', { name: 'Organizations' }), 'Acme')).getByText('acme.example, acme.test'),
    ).toBeTruthy();
  });

  it('rename, through the confirmation when asked', async () => {
    const seen: FakeRequest[] = [];
    renderApp(
      '/admin/organizations',
      api({
        'PATCH /api/app/v1/instance/organizations/{organization_id}': onceRefused(
          (request) => json({ ...ORGANIZATIONS[1], ...(request.body as object) }),
          seen,
        ),
      }),
    );
    const beta = rowOf(await organizations(), 'Beta');
    await openRowMenu(beta);
    await pressInMenu('Rename');
    const dialog = await screen.findByRole('dialog', { name: 'Rename Beta' });
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Beta Labs' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await confirmPassword();
    await waitFor(() =>
      expect(within(screen.getByRole('table', { name: 'Organizations' })).getByText('Beta Labs')).toBeTruthy(),
    );
    expect(seen.map((request) => request.body)).toEqual([{ name: 'Beta Labs' }, { name: 'Beta Labs' }]);
    // Through both dialogs, the focus comes back to the row's actions.
    const row = rowOf(screen.getByRole('table', { name: 'Organizations' }), 'Beta Labs');
    expect(document.activeElement).toBe(within(row).getByRole('button', { name: /^Actions for/ }));
  });

  it('keep their name and send nothing when it is saved unchanged', async () => {
    const app = api();
    renderApp('/admin/organizations', app);
    await openRowMenu(rowOf(await organizations(), 'Beta'));
    await pressInMenu('Rename');
    const dialog = await screen.findByRole('dialog', { name: 'Rename Beta' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Nothing changed.')).toBeTruthy();
    expect(app.requests.filter((request) => request.method === 'PATCH')).toEqual([]);
  });

  it('get an owner by email, whose link shows once', async () => {
    const app = api({
      'POST /api/app/v1/instance/organizations/{organization_id}/owner': () =>
        json({ link: 'https://x.example/invitation#code=owner' }),
    });
    renderApp('/admin/organizations', app);
    const beta = rowOf(await organizations(), 'Beta');
    await openRowMenu(beta);
    await pressInMenu('Add an owner');
    const dialog = await screen.findByRole('dialog', { name: 'Add an owner to Beta' });
    fireEvent.change(within(dialog).getByLabelText('Owner'), { target: { value: 'email' } });
    fireEvent.change(within(dialog).getByLabelText('Email'), { target: { value: 'erin@x.example' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add owner' }));
    const link = (await screen.findByLabelText('Owner invitation link for erin@x.example')) as HTMLInputElement;
    expect(link.value).toBe('https://x.example/invitation#code=owner');
    await waitFor(() => expect(document.activeElement).toBe(link));
    expect(
      sent(app.requests, 'POST', '/api/app/v1/instance/organizations/b/owner').map((request) => request.body),
    ).toEqual([{ email: 'erin@x.example' }]);
  });
});

describe("the instance's users", () => {
  it("show each user's flags, paged", async () => {
    renderApp('/admin/users', api());
    const table = await users();
    const alice = rowOf(table, 'Alice');
    expect(within(alice).getByText('You')).toBeTruthy();
    expect(within(alice).getByText('Instance admin')).toBeTruthy();
    expect(within(alice).getByText('On')).toBeTruthy();
    expect(within(rowOf(table, 'Bob')).getByText('Acme, Beta')).toBeTruthy();
    expect(within(rowOf(table, 'Carol')).getByText('Disabled')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    const dave = await waitFor(() => rowOf(screen.getByRole('table', { name: 'Users' }), 'Dave'));
    expect(within(dave).getByText('Not verified')).toBeTruthy();
  });

  it("offer no disable, demote or delete on the admin's own row", async () => {
    renderApp('/admin/users', api());
    const alice = rowOf(await users(), 'Alice');
    // The one left needs no menu.
    expect(within(alice).queryByRole('button', { name: /^Actions for/ })).toBeNull();
    expect(within(alice).queryByRole('button', { name: 'Disable' })).toBeNull();
    expect(within(alice).queryByRole('button', { name: 'Remove instance admin' })).toBeNull();
    expect(within(alice).queryByRole('button', { name: 'Delete' })).toBeNull();
    expect(within(alice).queryByRole('button', { name: 'Reset link' })).toBeTruthy();
  });

  it('disable one, the row updating from the answer', async () => {
    const app = api({
      'PATCH /api/app/v1/instance/users/{user_id}': (request) => json({ ...USERS[1], ...(request.body as object) }),
    });
    renderApp('/admin/users', app);
    const bob = rowOf(await users(), 'Bob');
    await openRowMenu(bob);
    await pressInMenu('Disable');
    await waitFor(() =>
      expect(within(rowOf(screen.getByRole('table', { name: 'Users' }), 'Bob')).getByText('Disabled')).toBeTruthy(),
    );
    expect(sent(app.requests, 'PATCH', '/api/app/v1/instance/users/u-bob').map((request) => request.body)).toEqual([
      { disabled: true },
    ]);
  });

  it('make one an instance admin, and mark an email verified', async () => {
    const app = api({
      'PATCH /api/app/v1/instance/users/{user_id}': (request) => {
        const user = USERS.find((item) => item.id === request.params.user_id) ?? USERS[0];
        return json({ ...user, ...(request.body as object) });
      },
      'GET /api/app/v1/instance/users': () => json({ items: USERS, next_cursor: null }),
    });
    renderApp('/admin/users', app);
    const bob = rowOf(await users(), 'Bob');
    await openRowMenu(bob);
    await pressInMenu('Make instance admin');
    await waitFor(() =>
      expect(
        within(rowOf(screen.getByRole('table', { name: 'Users' }), 'Bob')).getByText('Instance admin'),
      ).toBeTruthy(),
    );
    const dave = rowOf(screen.getByRole('table', { name: 'Users' }), 'Dave');
    await openRowMenu(dave);
    await pressInMenu('Mark email verified');
    await waitFor(() =>
      expect(
        within(rowOf(screen.getByRole('table', { name: 'Users' }), 'Dave')).queryByText('Not verified'),
      ).toBeNull(),
    );
    expect(app.requests.filter((request) => request.method === 'PATCH').map((request) => request.body)).toEqual([
      { instance_admin: true },
      { email_verified: true },
    ]);
  });

  it('show instance.last_admin in the row', async () => {
    renderApp(
      '/admin/users',
      api({
        'PATCH /api/app/v1/instance/users/{user_id}': () => refused(409, 'instance.last_admin'),
        'GET /api/app/v1/instance/users': () =>
          json({ items: [USERS[0], userOut('u-erin', 'Erin', { instance_admin: true })], next_cursor: null }),
      }),
    );
    const erin = rowOf(await users(), 'Erin');
    await openRowMenu(erin);
    await pressInMenu('Remove instance admin');
    expect((await within(erin).findByRole('alert')).textContent).toMatch(/without an administrator/);
  });

  it('give a reset link shown once, but not for a disabled user', async () => {
    const rendered = renderApp(
      '/admin/users',
      api({
        'POST /api/app/v1/instance/users/{user_id}/reset-link': () =>
          json({ link: 'https://x.example/reset-password#code=r' }),
      }),
    );
    const table = await users();
    const carol = rowOf(table, 'Carol');
    await openRowMenu(carol);
    expect(screen.getByRole('menu')).toBeTruthy();
    expect(menuEntry('Reset link')).toBeNull();
    const bob = rowOf(table, 'Bob');
    await openRowMenu(bob);
    await pressInMenu('Reset link');
    const link = (await screen.findByLabelText('Reset link for bob@x.example')) as HTMLInputElement;
    expect(link.value).toBe('https://x.example/reset-password#code=r');
    expect(keptBeyondThePage(rendered.location())).not.toContain('code=r');
  });

  it('remove a second factor after asking, only when there is one', async () => {
    const app = api({
      'DELETE /api/app/v1/instance/users/{user_id}/second-factor': () => new Response(null, { status: 204 }),
    });
    renderApp('/admin/users', app);
    const table = await users();
    const carol = rowOf(table, 'Carol');
    await openRowMenu(carol);
    expect(screen.getByRole('menu')).toBeTruthy();
    expect(menuEntry('Remove second factor')).toBeNull();
    const bob = rowOf(table, 'Bob');
    await openRowMenu(bob);
    await pressInMenu('Remove second factor');
    await pressInMenu('Yes, remove it');
    await waitFor(() =>
      expect(within(rowOf(screen.getByRole('table', { name: 'Users' }), 'Bob')).getByText('Off')).toBeTruthy(),
    );
    expect(sent(app.requests, 'DELETE', '/api/app/v1/instance/users/u-bob/second-factor')).toHaveLength(1);
  });

  it('delete one after asking, and the row leaves', async () => {
    const app = api({ 'DELETE /api/app/v1/instance/users/{user_id}': () => new Response(null, { status: 204 }) });
    renderApp('/admin/users', app);
    const bob = rowOf(await users(), 'Bob');
    await openRowMenu(bob);
    await pressInMenu('Delete');
    await pressInMenu('Yes, delete Bob');
    await waitFor(() =>
      expect(
        within(screen.getByRole('table', { name: 'Users' })).queryByText('Bob', { selector: 'strong' }),
      ).toBeNull(),
    );
    expect(sent(app.requests, 'DELETE', '/api/app/v1/instance/users/u-bob')).toHaveLength(1);
    // The focus goes on to a row next to the one deleted.
    await waitFor(() => expect(document.activeElement?.closest('tr[data-row]')).not.toBeNull());
    expect(screen.getByRole('table', { name: 'Users' }).contains(document.activeElement)).toBe(true);
  });

  it('name the organization a deletion would leave without an admin', async () => {
    renderApp(
      '/admin/users',
      api({
        'DELETE /api/app/v1/instance/users/{user_id}': () =>
          refused(409, 'member.last_admin', { params: { organization_id: 'b' } }),
      }),
    );
    const bob = rowOf(await users(), 'Bob');
    await openRowMenu(bob);
    await pressInMenu('Delete');
    await pressInMenu('Yes, delete Bob');
    expect((await within(bob).findByRole('alert')).textContent).toMatch(/Beta/);
  });

  it('leave the row as it was when the confirmation is cancelled', async () => {
    renderApp(
      '/admin/users',
      api({ 'PATCH /api/app/v1/instance/users/{user_id}': () => refused(403, 'reauth.required') }),
    );
    const bob = rowOf(await users(), 'Bob');
    await openRowMenu(bob);
    await pressInMenu('Disable');
    await cancelConfirmation();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const row = rowOf(screen.getByRole('table', { name: 'Users' }), 'Bob');
    expect(within(row).queryByText('Disabled')).toBeNull();
    expect(within(row).queryByRole('alert')).toBeNull();
  });
});
