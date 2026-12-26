/**
 * The substitutes (`/o/<id>/settings/substitutes`): the rows naming the person,
 * with names; a member adds one by a colleague's exact email, in one workspace or all, from a day to a day, and
 * deletes one; an admin also chooses whose rows they see and add, and picks people by name. Refusals say why.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pluginOut } from './admin';
import { choose, mouse, setDay } from './controls';
import { type FakeRequest, json, productsMessages, refused } from './fake-api';
import { apiFor, renderApp, sessionOut } from './render';

const TEAM = { id: 'w-1', name: 'Team' };

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'as-1',
    user_id: 'u-alice',
    substitute_id: 'u-bob',
    workspace_id: 'w-1',
    start: '2026-12-21',
    end: '2027-01-03',
    note: 'Holidays',
    created_at: '2026-12-01T09:00:00Z',
    updated_at: '2026-12-01T09:00:00Z',
    ...overrides,
  };
}

function api(routes: Parameters<typeof apiFor>[2] = {}, admin = false) {
  return apiFor(sessionOut(), undefined, {
    'GET /api/v1/workspaces': () => json({ items: [TEAM], next_cursor: null, actions: { 'w-1': ['book'] } }),
    'GET /api/v1/notices/count': () => json({ unread: 0 }),
    'GET /api/v1/me': () => json({ id: 'u-alice', groups: [], tenant_admin: admin }),
    'GET /api/v1/approval-substitutes': () =>
      json({
        items: [
          row(),
          row({ id: 'as-2', user_id: 'u-carol', substitute_id: 'u-alice', workspace_id: null, note: null }),
        ],
        next_cursor: null,
        users: { 'u-alice': 'Alice', 'u-bob': 'Bob', 'u-carol': 'Carol' },
      }),
    ...routes,
  });
}

const PAGE = '/o/a/settings/substitutes';

// The rows' days are fixed: today is before them all, so none has ended (only the clock is fake).
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-12T10:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the substitutes', () => {
  it('lists the rows naming the person, with names, workspaces and days', async () => {
    renderApp(PAGE, api());
    await screen.findByText('Holidays');
    const rows = screen.getAllByRole('listitem');
    const mine = rows.find((item) => item.textContent?.includes('Holidays')) as HTMLElement;
    expect(mine.textContent).toContain('Bob approves for Alice');
    expect(await within(mine).findByText('Team')).toBeTruthy(); // the workspaces are read beside the rows
    const theirs = rows.find((item) => item.textContent?.includes('Carol'));
    expect(theirs?.textContent).toContain('Alice approves for Carol');
    expect(theirs?.textContent).toContain('Everywhere');
  });

  it('adds one by a colleague’s exact email, in a workspace, from a day to a day', async () => {
    const seen: FakeRequest[] = [];
    let looked: FakeRequest | null = null;
    renderApp(
      PAGE,
      api({
        'POST /api/app/v1/organization/member-lookup': (request) => {
          looked = request;
          return json({ id: 'u-dana', name: 'Dana' });
        },
        'POST /api/v1/approval-substitutes': (request) => {
          seen.push(request);
          return json(row({ id: 'as-3', substitute_id: 'u-dana' }), 201);
        },
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Add a stand-in' }));
    fireEvent.change(screen.getByLabelText('Colleague’s email'), { target: { value: 'dana@x.example' } });
    await within(screen.getByLabelText('For requests in')).findByRole('option', { name: 'Team' }); // read beside the form
    fireEvent.change(screen.getByLabelText('For requests in'), { target: { value: 'w-1' } });
    fireEvent.change(screen.getByLabelText('First day'), { target: { value: '2026-12-21' } });
    fireEvent.change(screen.getByLabelText('Last day'), { target: { value: '2027-01-03' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(seen).toHaveLength(1));
    expect((looked as FakeRequest | null)?.body).toEqual({ email: 'dana@x.example' });
    expect(seen[0]?.body).toEqual({
      substitute_id: 'u-dana',
      workspace_id: 'w-1',
      start: '2026-12-21',
      end: '2027-01-03',
      note: null,
    });
    expect(seen[0]?.headers.get('X-Open-Scheduler-Organization')).toBe('a');
    // The dialog goes, the list stays, and the line that says it has the focus: this list doesn't have the new one.
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Saved.'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('Holidays')).toBeTruthy();
  });

  it('finds a colleague with an account by name among the people a member can see; anyone else by email', async () => {
    const seen: FakeRequest[] = [];
    const person = (id: string, name: string, user_id: string | null) => ({
      id,
      name,
      user_id,
      resource_type_id: 'rt',
    });
    renderApp(
      PAGE,
      api({
        'GET /api/v1/resources': () =>
          json({
            items: [
              person('r-1', 'Alice Archer', 'u-alice'),
              person('r-2', 'Grace Lee', 'u-grace'),
              person('r-3', 'Graham No-Account', null),
            ],
            next_cursor: null,
          }),
        'POST /api/v1/approval-substitutes': (request) => {
          seen.push(request);
          return json(row({ id: 'as-3', substitute_id: 'u-grace' }), 201);
        },
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Add a stand-in' }));
    expect(screen.queryByLabelText('Colleague’s email')).toBeNull();
    fireEvent.change(screen.getByLabelText('Stand-in'), { target: { value: 'gra' } });
    expect(await screen.findAllByRole('option', { name: /Gra/ })).toHaveLength(1);
    fireEvent.click(screen.getByRole('option', { name: 'Grace Lee' }));
    expect(await within(screen.getByRole('dialog')).findByText('Grace Lee')).toBeTruthy();
    expect(screen.getByLabelText('Choose another stand-in')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('First day'), { target: { value: '2026-12-21' } });
    fireEvent.change(screen.getByLabelText('Last day'), { target: { value: '2027-01-03' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0]?.body).toMatchObject({ substitute_id: 'u-grace', workspace_id: null });

    fireEvent.click(await screen.findByRole('button', { name: 'Add a stand-in' }));
    fireEvent.click(screen.getByRole('button', { name: 'Not on the list? Use their email' }));
    expect(screen.getByLabelText('Colleague’s email')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Choose from the list' }));
    expect(screen.getByLabelText('Stand-in')).toBeTruthy();
  });

  it('offers a new one once the list is read, so the button never moves away from under a press', async () => {
    let answer = () => {};
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const read = async () => {
      await held;
      return json({ items: [], next_cursor: null, users: {} });
    };
    renderApp(PAGE, api({ 'GET /api/v1/approval-substitutes': read }));
    await screen.findByRole('heading', { level: 1, name: 'Stand-ins while I’m away' });
    expect(screen.queryByRole('button', { name: 'Add a stand-in' })).toBeNull(); // its place isn't known yet
    answer();
    await screen.findByText('No stand-ins.');
    // Once it is known, too, whether the form can ask by name.
    expect(await screen.findAllByRole('button', { name: 'Add a stand-in' })).toHaveLength(1);
  });

  it('adds one with a mouse: the workspace from its list, the days typed key by key', async () => {
    mouse();
    const seen: FakeRequest[] = [];
    renderApp(
      PAGE,
      api({
        'POST /api/app/v1/organization/member-lookup': () => json({ id: 'u-dana', name: 'Dana' }),
        'POST /api/v1/approval-substitutes': (request) => {
          seen.push(request);
          return json(row({ id: 'as-3', substitute_id: 'u-dana' }), 201);
        },
      }),
    );
    const mine = (await screen.findByText('Holidays')).closest('li') as HTMLElement;
    await within(mine).findByText('Team'); // the workspaces are read, so the list has them
    fireEvent.click(screen.getByRole('button', { name: 'Add a stand-in' }));
    fireEvent.change(screen.getByLabelText('Colleague’s email'), { target: { value: 'dana@x.example' } });
    await choose(screen.getByLabelText('For requests in'), 'Team');
    await setDay(screen.getByRole('group', { name: 'First day' }), '2026-12-21');
    await setDay(screen.getByRole('group', { name: 'Last day' }), '2027-01-03');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0]?.body).toEqual({
      substitute_id: 'u-dana',
      workspace_id: 'w-1',
      start: '2026-12-21',
      end: '2027-01-03',
      note: null,
    });
  });

  it('adds one for all workspaces, and says when the email is nobody it knows', async () => {
    const seen: FakeRequest[] = [];
    let found = false;
    renderApp(
      PAGE,
      api({
        'POST /api/app/v1/organization/member-lookup': () =>
          found ? json({ id: 'u-dana', name: 'Dana' }) : refused(404, 'member.not_found'),
        'POST /api/v1/approval-substitutes': (request) => {
          seen.push(request);
          return json(row({ id: 'as-3', workspace_id: null }), 201);
        },
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Add a stand-in' }));
    fireEvent.change(screen.getByLabelText('Colleague’s email'), { target: { value: 'nobody@x.example' } });
    fireEvent.change(screen.getByLabelText('First day'), { target: { value: '2026-12-21' } });
    fireEvent.change(screen.getByLabelText('Last day'), { target: { value: '2026-12-22' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('No member of this organization has that email.')).toBeTruthy();
    expect(seen).toHaveLength(0);
    found = true;
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0]?.body).toMatchObject({ substitute_id: 'u-dana', workspace_id: null });
  });

  it('shows the refusals’ messages', async () => {
    renderApp(
      PAGE,
      api({
        'POST /api/app/v1/organization/member-lookup': () => json({ id: 'u-alice', name: 'Alice' }),
        'POST /api/v1/approval-substitutes': () =>
          json(
            {
              status: 422,
              title: 'Unprocessable',
              code: 'validation_failed',
              detail: 'x',
              params: {},
              errors: [{ code: 'substitute.self', path: ['substitute_id'], params: {} }],
            },
            422,
          ),
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Add a stand-in' }));
    fireEvent.change(screen.getByLabelText('Colleague’s email'), { target: { value: 'alice@x.example' } });
    fireEvent.change(screen.getByLabelText('First day'), { target: { value: '2026-12-21' } });
    fireEvent.change(screen.getByLabelText('Last day'), { target: { value: '2026-12-22' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/can’t be your own stand-in|yourself/i)).toBeTruthy();
  });

  it('deletes one', async () => {
    let deleted: string | null = null;
    renderApp(
      PAGE,
      api({
        'DELETE /api/v1/approval-substitutes/{approval_substitute_id}': (request) => {
          deleted = request.path;
          return new Response(null, { status: 204 });
        },
      }),
    );
    await screen.findByText('Holidays');
    const mine = screen.getAllByRole('listitem').find((item) => item.textContent?.includes('Holidays')) as HTMLElement;
    fireEvent.click(within(mine).getByRole('button', { name: 'Delete' }));
    expect(deleted).toBeNull(); // it asks first
    fireEvent.click(within(mine).getByRole('button', { name: 'Yes, delete it' }));
    await waitFor(() => expect(deleted).toBe('/api/v1/approval-substitutes/as-1'));
    await waitFor(() => expect(screen.queryByText('Holidays')).toBeNull());
  });

  it('says a refusal in the plugins’ texts, which come after it', async () => {
    let answer: (response: Response) => void = () => undefined;
    const plugins = new Promise<Response>((resolve) => {
      answer = resolve;
    });
    renderApp(
      PAGE,
      api({
        'GET /api/v1/plugins': async () => (await plugins).clone(), // read for their UI modules, then for their texts
        'DELETE /api/v1/approval-substitutes/{approval_substitute_id}': () => refused(409, 'products.location_in_use'),
      }),
    );
    const mine = (await screen.findByText('Holidays')).closest('li') as HTMLElement;
    fireEvent.click(within(mine).getByRole('button', { name: 'Delete' }));
    fireEvent.click(within(mine).getByRole('button', { name: 'Yes, delete it' }));
    expect((await screen.findByRole('alert')).textContent).toBe('products.location_in_use (detail)');
    answer(json([pluginOut('open-scheduler-products', { builtin: true, messages: productsMessages() })]));
    expect(await screen.findByText('People work at this location: move them to another one first.')).toBeTruthy();
    expect(screen.queryByText('products.location_in_use (detail)')).toBeNull();
  });

  it('hides the rows that ended before today until asked', async () => {
    const fake = api();
    fake.route('GET /api/v1/approval-substitutes', () =>
      json({
        items: [row(), row({ id: 'as-old', start: '2025-07-01', end: '2025-07-14', note: 'Summer' })],
        next_cursor: null,
        users: { 'u-alice': 'Alice', 'u-bob': 'Bob' },
      }),
    );
    renderApp(PAGE, fake);
    await screen.findByText('Holidays');
    expect(screen.queryByText('Summer')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show ended (1)' }));
    expect(await screen.findByText('Summer')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Hide ended' }));
    await waitFor(() => expect(screen.queryByText('Summer')).toBeNull());
  });

  it('says who can read a note', async () => {
    renderApp(PAGE, api());
    fireEvent.click(await screen.findByRole('button', { name: 'Add a stand-in' }));
    const note = screen.getByLabelText('Note');
    const hint = document.getElementById(note.getAttribute('aria-describedby')?.split(' ')[0] ?? '');
    expect(hint?.textContent).toBe('Who is away, the stand-in and the administrators can read this note.');
  });

  it('lets an admin choose whose rows they see and add, picking people by name', async () => {
    const lists: FakeRequest[] = [];
    const seen: FakeRequest[] = [];
    const fake = api(
      {
        'GET /api/app/v1/organization/people': () =>
          json({
            items: [
              { id: 'u-carol', display_name: 'Carol' },
              { id: 'u-dana', display_name: 'Dana' },
            ],
            next_cursor: null,
          }),
        'GET /api/v1/approval-substitutes': (request) => {
          lists.push(request);
          return json({ items: [], next_cursor: null, users: {} });
        },
        'POST /api/v1/approval-substitutes': (request) => {
          seen.push(request);
          return json(row({ user_id: 'u-carol', substitute_id: 'u-dana' }), 201);
        },
      },
      true,
    );
    renderApp(PAGE, fake);
    const whose = await screen.findByRole('combobox', { name: 'Whose stand-ins' });
    await screen.findByRole('button', { name: 'Add a stand-in' });
    expect(fake.requests.filter((request) => request.path === '/api/v1/resources')).toHaveLength(0); // not needed
    fireEvent.change(whose, { target: { value: 'Car' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Carol' }));
    await waitFor(() => expect(lists.at(-1)?.query.get('user')).toBe('u-carol'));
    fireEvent.click(screen.getByRole('button', { name: 'Add a stand-in' }));
    expect(screen.queryByLabelText('Colleague’s email')).toBeNull();
    const substitute = screen.getByRole('combobox', { name: 'Stand-in' });
    fireEvent.change(substitute, { target: { value: 'Da' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Dana' }));
    fireEvent.change(screen.getByLabelText('First day'), { target: { value: '2026-12-21' } });
    fireEvent.change(screen.getByLabelText('Last day'), { target: { value: '2026-12-22' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0]?.body).toMatchObject({ user_id: 'u-carol', substitute_id: 'u-dana' });
  });

  it('offers a new one once it knows how the person names a colleague', async () => {
    let answer: (response: Response) => void = () => undefined;
    const me = new Promise<Response>((resolve) => {
      answer = resolve;
    });
    renderApp(PAGE, api({ 'GET /api/v1/me': async () => (await me).clone() })); // the shell asks too
    await screen.findByText('Holidays');
    expect(screen.queryByRole('button', { name: 'Add a stand-in' })).toBeNull();
    answer(json({ id: 'u-alice', groups: [], tenant_admin: true }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add a stand-in' }));
    expect(screen.getByRole('combobox', { name: 'Stand-in' })).toBeTruthy();
    expect(screen.queryByLabelText('Colleague’s email')).toBeNull();
  });

  it('asks for the email when what the person may do can’t be read', async () => {
    renderApp(PAGE, api({ 'GET /api/v1/me': () => json({}, 500) }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add a stand-in' }));
    expect(screen.getByLabelText('Colleague’s email')).toBeTruthy();
  });

  it('calls no workspace unknown until the workspaces are read', async () => {
    let answer: (response: Response) => void = () => undefined;
    const workspaces = new Promise<Response>((resolve) => {
      answer = resolve;
    });
    const fake = api({ 'GET /api/v1/workspaces': async () => (await workspaces).clone() }); // the shell reads them too
    fake.route('GET /api/v1/approval-substitutes', () =>
      json({
        items: [row(), row({ id: 'as-2', workspace_id: 'w-hidden', note: 'Elsewhere' })],
        next_cursor: null,
        users: { 'u-alice': 'Alice', 'u-bob': 'Bob' },
      }),
    );
    renderApp(PAGE, fake);
    const mine = (await screen.findByText('Holidays')).closest('li') as HTMLElement;
    const elsewhere = screen.getByText('Elsewhere').closest('li') as HTMLElement;
    expect(screen.queryByText('Unknown')).toBeNull();
    expect(within(mine).queryByText('Everywhere')).toBeNull();
    answer(json({ items: [TEAM], next_cursor: null, actions: { 'w-1': ['book'] } }));
    expect(await within(mine).findByText('Team')).toBeTruthy();
    expect(within(elsewhere).getByText('Unknown')).toBeTruthy(); // one the person may not see
  });

  it('says a workspace is unknown when the workspaces can’t be read', async () => {
    renderApp(PAGE, api({ 'GET /api/v1/workspaces': () => refused(503, 'server.unavailable') }));
    const mine = (await screen.findByText('Holidays')).closest('li') as HTMLElement;
    expect(await within(mine).findByText('Unknown')).toBeTruthy();
  });

  it('is a section of the organization’s settings', async () => {
    renderApp('/o/a/settings/substitutes', api());
    // M10 spec §2.4: renamed "Stand-ins while I’m away".
    expect(await screen.findByRole('link', { name: 'Stand-ins while I’m away' })).toBeTruthy();
    expect(await screen.findByRole('heading', { level: 1, name: 'Stand-ins while I’m away' })).toBeTruthy();
  });
});
