import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { away } from '../src/routing/away';
import { IDENTITY, me } from './account';
import { choose, mouse, setDay } from './controls';
import { type FakeRequest, json, refused } from './fake-api';
import { apiFor, renderApp, sessionOut, statusOut } from './render';

const CHROME_MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const FIREFOX_LINUX = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';

function session(overrides: Record<string, unknown> = {}) {
  return {
    id: 's-1',
    how: 'password',
    address: '192.0.2.10',
    user_agent: CHROME_MAC,
    created_at: '2026-12-01T08:00:00Z',
    last_seen_at: '2026-12-08T09:00:00Z',
    current: true,
    ...overrides,
  };
}

function token(overrides: Record<string, unknown> = {}) {
  return {
    id: 't-1',
    name: 'Reports',
    hint: 'abcd1234',
    organization_id: 'a',
    organization_name: 'Acme',
    read_only: true,
    created_at: '2026-11-01T00:00:00Z',
    last_used_at: null,
    ends_at: '2027-02-01T00:00:00Z',
    ...overrides,
  };
}

function api(routes: Parameters<typeof apiFor>[2] = {}, status = statusOut(), signedIn = sessionOut()) {
  return apiFor(signedIn, status, {
    'GET /api/v1/workspaces': () => json({ items: [], next_cursor: null, actions: {} }),
    'GET /api/v1/notices/count': () => json({ unread: 0 }),
    'GET /api/app/v1/me': () => json(me()),
    'GET /api/app/v1/me/identities': () => json({ items: [] }),
    'POST /api/app/v1/auth/confirm': () => json({ until: '2026-12-08T12:05:00Z' }),
    ...routes,
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the sessions', () => {
  it('lists each with its device, address and last use, and which is this one', async () => {
    renderApp(
      '/settings/sessions',
      api({
        'GET /api/app/v1/me/sessions': () =>
          json({
            items: [
              session(),
              session({ id: 's-2', current: false, user_agent: FIREFOX_LINUX, address: '198.51.100.7' }),
            ],
          }),
      }),
    );
    const rows = await screen.findAllByRole('listitem', { name: /on/ });
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain('Chrome on macOS');
    expect(rows[0]?.textContent).toContain('This one');
    expect(rows[0]?.textContent).toContain('192.0.2.10');
    expect(rows[1]?.textContent).toContain('Firefox on Linux');
    expect(rows[1]?.textContent).toContain('198.51.100.7');
    expect(within(rows[0] as HTMLElement).queryByRole('button', { name: 'Sign out' })).toBeNull();
  });

  it('ends another session, and every other one', async () => {
    const seen: FakeRequest[] = [];
    let items = [session(), session({ id: 's-2', current: false }), session({ id: 's-3', current: false })];
    renderApp(
      '/settings/sessions',
      api({
        'GET /api/app/v1/me/sessions': () => json({ items }),
        'DELETE /api/app/v1/me/sessions/{session_id}': (request) => {
          seen.push(request);
          items = items.filter((item) => item.id !== request.params.session_id);
          return new Response(null, { status: 204 });
        },
        'DELETE /api/app/v1/me/sessions': (request) => {
          seen.push(request);
          items = items.filter((item) => item.current);
          return new Response(null, { status: 204 });
        },
      }),
    );
    const rows = await screen.findAllByRole('listitem', { name: /on/ });
    fireEvent.click(within(rows[1] as HTMLElement).getByRole('button', { name: 'Sign out' }));
    fireEvent.click(within(rows[1] as HTMLElement).getByRole('button', { name: 'Sign it out' }));
    await waitFor(() => expect(screen.getAllByRole('listitem', { name: /on/ })).toHaveLength(2));
    expect(seen[0]?.params.session_id).toBe('s-2');
    fireEvent.click(screen.getByRole('button', { name: 'Sign out everywhere else' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sign out the others' }));
    await waitFor(() => expect(screen.getAllByRole('listitem', { name: /on/ })).toHaveLength(1));
    expect(seen.map((request) => request.path)).toEqual(['/api/app/v1/me/sessions/s-2', '/api/app/v1/me/sessions']);
    expect(screen.queryByRole('button', { name: 'Sign out everywhere else' })).toBeNull();
  });
});

describe('the API tokens', () => {
  it('makes one in the chosen organization, shows it once, and not after leaving the page', async () => {
    const seen: FakeRequest[] = [];
    let items = [token()];
    const app = renderApp(
      '/settings/tokens',
      api({
        'GET /api/app/v1/me/tokens': () => json({ items }),
        'POST /api/app/v1/me/tokens': (request) => {
          seen.push(request);
          const made = token({
            id: 't-2',
            name: 'Sync',
            organization_id: 'b',
            organization_name: 'Beta',
            read_only: false,
          });
          items = [...items, made];
          return json({ ...made, token: 'osat_secret-value' }, 201);
        },
      }),
    );
    expect(await screen.findByText('Reports')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'New token' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Sync' } });
    fireEvent.change(screen.getByLabelText('Organization it acts in'), { target: { value: 'b' } });
    fireEvent.click(screen.getByRole('button', { name: 'Make the token' }));
    const shown = (await screen.findByLabelText('Your new token')) as HTMLInputElement;
    expect(shown.value).toBe('osat_secret-value');
    expect(shown.readOnly).toBe(true);
    // On the page, once the dialog has gone; opening it again and leaving it doesn't lose the token.
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(shown));
    screen.getByRole('button', { name: 'New token' }).focus();
    fireEvent.click(screen.getByRole('button', { name: 'New token' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'New token' })).getByText('Cancel'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect((screen.getByLabelText('Your new token') as HTMLInputElement).value).toBe('osat_secret-value');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'New token' }));
    expect(screen.getByText(/shown only once/)).toBeTruthy();
    expect(seen[0]?.body).toEqual({ name: 'Sync', organization_id: 'b', read_only: false });
    expect(await screen.findByText('Sync')).toBeTruthy();
    fireEvent.click(screen.getByRole('link', { name: 'Profile' }));
    await screen.findByLabelText('Name');
    fireEvent.click(screen.getByRole('link', { name: 'API tokens' }));
    expect(await screen.findByText('Sync')).toBeTruthy();
    expect(screen.queryByLabelText('Your new token')).toBeNull();
    await waitFor(() => expect(app.location()).toBe('/settings/tokens'));
  });

  it('says a token’s last day, as the form asks for it, when that is today, and when it is over', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-07-01T10:00:00Z'));
    const items = [
      token({ id: 't-1', name: 'Today', ends_at: '2026-07-01T22:00:00Z' }), // midnight in Berlin
      token({ id: 't-2', name: 'At noon', ends_at: '2026-07-01T14:00:00Z' }), // the organization's limit
      token({ id: 't-3', name: 'Tomorrow', ends_at: '2026-07-02T22:00:00Z' }),
      token({ id: 't-4', name: 'Never', ends_at: null }),
      token({ id: 't-5', name: 'Over', ends_at: '2026-07-01T10:00:00Z' }), // this very moment
      token({ id: 't-6', name: 'Long over', ends_at: '2026-05-31T22:00:00Z' }),
    ];
    const signedIn = sessionOut({ user: { ...sessionOut().user, time_zone: 'Europe/Berlin' } });
    renderApp('/settings/tokens', api({ 'GET /api/app/v1/me/tokens': () => json({ items }) }, statusOut(), signedIn));
    const row = async (name: string) => (await screen.findByText(name)).closest('li')?.textContent;
    expect(await row('Today')).toContain('Ends today');
    expect(await row('At noon')).toContain('Ends today');
    expect(await row('Tomorrow')).toContain('Ends Jul 2, 2026');
    expect(await row('Never')).toContain("Doesn't end");
    expect(await row('Over')).toContain('Ended Jul 1, 2026');
    expect(await row('Long over')).toContain('Ended May 31, 2026');
    vi.useRealTimers();
  });

  it('sends the organization it was made in, read-only, and the end of the chosen day', async () => {
    const seen: FakeRequest[] = [];
    renderApp(
      '/settings/tokens',
      api(
        {
          'GET /api/app/v1/me/tokens': () => json({ items: [] }),
          'POST /api/app/v1/me/tokens': (request) => {
            seen.push(request);
            return json({ ...token(), token: 'osat_x' }, 201);
          },
        },
        statusOut(),
        sessionOut({ user: { ...sessionOut().user, time_zone: 'Europe/Berlin' } }),
      ),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'New token' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Reports' } });
    fireEvent.click(screen.getByLabelText('Read-only'));
    fireEvent.change(screen.getByLabelText('Last day'), { target: { value: '2027-01-31' } });
    fireEvent.click(screen.getByRole('button', { name: 'Make the token' }));
    await waitFor(() => expect(seen).toHaveLength(1));
    // The end of 31 January in the person's zone.
    expect(seen[0]?.body).toEqual({
      name: 'Reports',
      organization_id: 'a',
      read_only: true,
      ends_at: '2027-01-31T23:00:00.000Z',
    });
  });

  it('offers a new token once the list is read, so the button never moves away from under a press', async () => {
    let answer = () => {};
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const read = async () => {
      await held;
      return json({ items: [] });
    };
    renderApp('/settings/tokens', api({ 'GET /api/app/v1/me/tokens': read }));
    await screen.findByRole('heading', { level: 1, name: 'API tokens' });
    expect(screen.queryByRole('button', { name: 'New token' })).toBeNull(); // where it will stand isn't known yet
    answer();
    await screen.findByText('You have no API tokens.');
    expect(screen.getAllByRole('button', { name: 'New token' })).toHaveLength(1);
  });

  it('takes the organization, "Read-only" and the last day, typed key by key, with a mouse', async () => {
    mouse();
    const seen: FakeRequest[] = [];
    renderApp(
      '/settings/tokens',
      api(
        {
          'GET /api/app/v1/me/tokens': () => json({ items: [] }),
          'POST /api/app/v1/me/tokens': (request) => {
            seen.push(request);
            return json({ ...token(), token: 'osat_x' }, 201);
          },
        },
        statusOut(),
        sessionOut({ user: { ...sessionOut().user, time_zone: 'Europe/Berlin' } }),
      ),
    );
    expect(await screen.findByText('You have no API tokens.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'New token' })); // the one, under what isn't there yet
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Reports' } });
    await choose(screen.getByLabelText('Organization it acts in'), 'Beta');
    fireEvent.click(screen.getByLabelText('Read-only'));
    await setDay(screen.getByRole('group', { name: 'Last day' }), '2027-01-31');
    fireEvent.click(screen.getByRole('button', { name: 'Make the token' }));
    await waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0]?.body).toEqual({
      name: 'Reports',
      organization_id: 'b',
      read_only: true,
      ends_at: '2027-01-31T23:00:00.000Z',
    });
    const shown = await screen.findByLabelText('Your new token');
    await waitFor(() => expect(document.activeElement).toBe(shown));
  });

  it('revokes one after asking', async () => {
    let items = [token(), token({ id: 't-2', name: 'Sync' })];
    renderApp(
      '/settings/tokens',
      api({
        'GET /api/app/v1/me/tokens': () => json({ items }),
        'DELETE /api/app/v1/me/tokens/{token_id}': (request) => {
          items = items.filter((item) => item.id !== request.params.token_id);
          return new Response(null, { status: 204 });
        },
      }),
    );
    const row = (await screen.findByText('Sync')).closest('li') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Revoke' }));
    fireEvent.click(within(row).getByRole('button', { name: 'Revoke the token' }));
    await waitFor(() => expect(screen.queryByText('Sync')).toBeNull());
    expect(screen.getByText('Reports')).toBeTruthy();
  });
});

describe('the ways to sign in', () => {
  const PROVIDERS = statusOut({
    providers: [
      { slug: 'example-id', name: 'Example ID' },
      { slug: 'other-id', name: 'Other ID' },
    ],
  });

  it('unlinks a provider through a confirmation', async () => {
    const seen: FakeRequest[] = [];
    let linked = [IDENTITY];
    renderApp(
      '/settings/sign-in',
      api(
        {
          'GET /api/app/v1/me/identities': () => json({ items: linked }),
          'DELETE /api/app/v1/me/identities/{identity_id}': (request) => {
            seen.push(request);
            if (seen.length === 1) return refused(403, 'reauth.required');
            if (seen.length === 2) {
              linked = [];
              return new Response(null, { status: 204 });
            }
            return refused(409, 'identity.last_way');
          },
        },
        PROVIDERS,
      ),
    );
    const row = (await screen.findByText('Example ID')).closest('li') as HTMLElement;
    expect(row.textContent).toContain('alice@x.example');
    fireEvent.click(within(row).getByRole('button', { name: 'Unlink' }));
    const dialog = await screen.findByRole('dialog', { name: 'Confirm it’s you' });
    fireEvent.change(await within(dialog).findByLabelText('Password'), { target: { value: 'correct horse' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(screen.queryByText('alice@x.example')).toBeNull());
    expect(seen.map((request) => request.params.identity_id)).toEqual(['i-1', 'i-1']);
  });

  it('says why a provider can’t be unlinked', async () => {
    renderApp(
      '/settings/sign-in',
      api(
        {
          'GET /api/app/v1/me/identities': () => json({ items: [IDENTITY] }),
          'DELETE /api/app/v1/me/identities/{identity_id}': () => refused(409, 'identity.last_way'),
        },
        PROVIDERS,
      ),
    );
    const row = (await screen.findByText('Example ID')).closest('li') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Unlink' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      "That's your last way to sign in. Set a password or add another provider first.",
    );
  });

  it('links another provider by going to it', async () => {
    const go = vi.spyOn(away, 'go').mockImplementation(() => undefined);
    const seen: FakeRequest[] = [];
    renderApp(
      '/settings/sign-in',
      api(
        {
          'GET /api/app/v1/me/identities': () => json({ items: [IDENTITY] }),
          'POST /api/app/v1/me/identities/{slug}': (request) => {
            seen.push(request);
            return json({ redirect: 'https://id.example/authorize?state=1' });
          },
        },
        PROVIDERS,
      ),
    );
    await screen.findByText('Example ID');
    expect(screen.queryByRole('button', { name: 'Link Example ID' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Link Other ID' }));
    await waitFor(() => expect(go).toHaveBeenCalledWith('https://id.example/authorize?state=1'));
    expect(seen[0]?.params.slug).toBe('other-id');
    expect(seen[0]?.body).toEqual({ next: '/settings/sign-in' });
  });
});

describe('the notification settings', () => {
  function preferences(cells: Record<string, Record<string, boolean>>) {
    return {
      channels: ['inbox', 'email.email', 'chat.post'],
      kinds: Object.entries(cells).map(([kind, channels]) => ({ kind, email_default: true, channels })),
    };
  }

  const KIND = 'booking.requested';
  const START = {
    [KIND]: { inbox: true, 'email.email': true, 'chat.post': false },
    'acme.kind': { inbox: true, 'email.email': false, 'chat.post': false },
  };
  const box = (name: string) => screen.getByRole('checkbox', { name }) as HTMLInputElement;
  const said = () => screen.getByRole('main').querySelector('[role="status"]')?.textContent;

  /** The page in `b`, over a server that keeps what is sent; `answer` may hold an answer back, or refuse instead. */
  async function opened(answer: (index: number) => Promise<Response | undefined> = async () => undefined) {
    const kept: Record<string, Record<string, boolean>> = structuredClone(START);
    const seen: FakeRequest[] = [];
    renderApp(
      '/o/b/settings/notifications',
      api({
        'GET /api/app/v1/me/notifications': () => json(preferences(kept)),
        'PUT /api/app/v1/me/notifications': async (request) => {
          seen.push(request);
          const refusal = await answer(seen.length - 1);
          if (refusal) return refusal;
          const { settings } = request.body as { settings: { kind: string; channel: string; enabled: boolean }[] };
          for (const { kind, channel, enabled } of settings) kept[kind] = { ...kept[kind], [channel]: enabled };
          return json(preferences(kept));
        },
        'PUT /api/app/v1/session/organization': () => json(sessionOut({ current_organization: 'b' })),
      }),
    );
    await screen.findByLabelText('A booking waits for approval: Inbox');
    return { kept, seen, sent: () => seen.flatMap((request) => (request.body as { settings: unknown[] }).settings) };
  }

  it('keeps a channel’s name of one word on one line, as “E-Mail” is', async () => {
    await opened();
    const wraps = (name: string) => getComputedStyle(screen.getByRole('columnheader', { name })).whiteSpace;
    expect(wraps('Email')).toBe('nowrap');
    expect(wraps('Another way')).not.toBe('nowrap');
  });

  it('shows a box per kind and channel, and saves each as it is pressed, in this organization', async () => {
    const { seen } = await opened();
    // A plugin's kind and channel without a text of their own are in the app's words, not their codes.
    expect(box('Other notifications: Another way').checked).toBe(false);
    expect(screen.getByRole('main').textContent).not.toMatch(/acme\.kind|chat\.post/);
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    fireEvent.click(box('A booking waits for approval: Inbox'));
    expect(box('A booking waits for approval: Inbox').checked).toBe(false);
    await waitFor(() => expect(said()).toBe('Saved.'));
    expect(seen.map((request) => request.body)).toEqual([
      { settings: [{ kind: KIND, channel: 'inbox', enabled: false }] },
    ]);
    expect(seen[0]?.headers.get('X-Open-Scheduler-Organization')).toBe('b');
    expect(box('A booking waits for approval: Inbox').checked).toBe(false);
  });

  it('names its groups, and a box is read out with the group it is in', async () => {
    await opened();
    const table = screen.getByRole('table');
    const groups = within(table).getAllByRole('rowheader');
    expect(groups.map((header) => header.textContent)).toEqual([
      'To approve',
      'A booking waits for approval',
      'Others',
      'Other notifications',
    ]);
    const first = groups[0] as HTMLTableCellElement;
    expect([first.scope, first.colSpan]).toEqual(['rowgroup', 4]);
    expect(first.closest('tbody')?.contains(box('A booking waits for approval: Inbox'))).toBe(true);
    expect(first.closest('tbody')?.contains(box('Other notifications: Inbox'))).toBe(false);
  });

  it('sends quick presses one after the other, and shows each until all are saved', async () => {
    const done: (() => void)[] = [];
    const { kept, seen, sent } = await opened(
      () =>
        new Promise((resolve) => {
          done.push(() => resolve(undefined));
        }),
    );
    fireEvent.click(box('A booking waits for approval: Inbox'));
    fireEvent.click(box('Other notifications: Email'));
    fireEvent.click(box('A booking waits for approval: Email'));
    fireEvent.click(box('A booking waits for approval: Email')); // and back
    const shown = () =>
      ['A booking waits for approval: Inbox', 'Other notifications: Email', 'A booking waits for approval: Email'].map(
        (name) => box(name).checked,
      );
    for (let index = 0; index < 4; index += 1) {
      await waitFor(() => expect(done).toHaveLength(index + 1));
      expect(seen).toHaveLength(index + 1); // the next one waits for this one's answer
      expect(shown()).toEqual([false, true, true]);
      expect(said()).toBe('');
      await act(async () => done[index]?.());
    }
    await waitFor(() => expect(said()).toBe('Saved.'));
    expect(shown()).toEqual([false, true, true]);
    expect(sent()).toEqual([
      { kind: KIND, channel: 'inbox', enabled: false },
      { kind: 'acme.kind', channel: 'email.email', enabled: true },
      { kind: KIND, channel: 'email.email', enabled: false },
      { kind: KIND, channel: 'email.email', enabled: true },
    ]);
    expect(kept).toEqual({
      [KIND]: { inbox: false, 'email.email': true, 'chat.post': false },
      'acme.kind': { inbox: true, 'email.email': true, 'chat.post': false },
    });
  });

  it('puts a refused box back and says which and why, also when the next one is saved', async () => {
    const { kept } = await opened(async (index) => (index === 0 ? refused(429, 'too_many_requests') : undefined));
    fireEvent.click(box('A booking waits for approval: Inbox'));
    fireEvent.click(box('Other notifications: Email'));
    await waitFor(() => expect(kept['acme.kind']?.['email.email']).toBe(true));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/^“A booking waits for approval: Inbox” wasn’t saved\. Too many requests\./);
    await waitFor(() => expect(box('A booking waits for approval: Inbox').checked).toBe(true));
    expect(box('Other notifications: Email').checked).toBe(true);
    expect(said()).toBe('');
    // The next press starts anew.
    fireEvent.click(box('A booking waits for approval: Inbox'));
    await waitFor(() => expect(said()).toBe('Saved.'));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(box('A booking waits for approval: Inbox').checked).toBe(false);
  });
});
