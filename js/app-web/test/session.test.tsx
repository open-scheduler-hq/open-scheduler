import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import type { Connection } from '../src/api/connection';
import { unwrap } from '../src/api/problems';
import { AccountLayout, OrganizationLayout, RequireSession, SignedInLayout } from '../src/routing/guards';
import { useClients, useSession } from '../src/session/session';
import { json, refused } from './fake-api';
import { apiFor, renderApp, renderTree, sessionOut } from './render';

/** Holds back the texts of a language, as a slow line does. */
const texts = vi.hoisted(() => ({ wait: null as Promise<void> | null }));
vi.mock('../src/i18n', async (original) => {
  const real = await original<typeof import('../src/i18n')>();
  return { ...real, bringTexts: (tag: string) => (texts.wait ?? Promise.resolve()).then(() => real.bringTexts(tag)) };
});

const ORG = 'x-open-scheduler-organization';

/** An organization page that reads the workspaces once, as a real one would. */
function Reader() {
  const { library } = useClients();
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    unwrap(library.GET('/v1/workspaces')).then(
      (page) => setCount(page.items.length),
      () => setCount(-1),
    );
  }, [library]);
  return <p>read {count ?? '…'}</p>;
}

/** A page with its own state, and a button that rereads the session. */
function Counter() {
  const { reload } = useSession();
  const [count, setCount] = useState(0);
  return (
    <>
      <button type="button" onClick={() => setCount((value) => value + 1)}>
        count {count}
      </button>
      <button type="button" onClick={() => void reload()}>
        reload
      </button>
    </>
  );
}

function SignOut() {
  const { signOut } = useSession();
  return (
    <button type="button" onClick={() => void signOut()}>
      sign out
    </button>
  );
}

/** Hands over the page's connection. */
function Connected(props: { onConnection: (connection: Connection) => void }) {
  props.onConnection(useClients().connection);
  return null;
}

/** A page that saves the notification settings once, and says how it went. */
function Writer() {
  const { app } = useClients();
  const { session } = useSession();
  const [result, setResult] = useState('…');
  const save = () =>
    unwrap(app.PUT('/v1/me/notifications', { body: { settings: [] } })).then(
      () => setResult('saved'),
      (error: unknown) => setResult(`refused ${(error as { problem?: { code?: string } }).problem?.code ?? '?'}`),
    );
  return (
    <>
      <button type="button" onClick={() => void save()}>
        save
      </button>
      <p>result {result}</p>
      <p>signed in as {session?.user.display_name ?? 'nobody'}</p>
    </>
  );
}

const tree = (
  <Routes>
    <Route element={<RequireSession />}>
      <Route element={<SignedInLayout />}>
        <Route path="/o/:org" element={<OrganizationLayout />}>
          <Route index element={<Reader />} />
          <Route path="counter" element={<Counter />} />
        </Route>
        <Route element={<AccountLayout />}>
          <Route path="/settings/second-factor" element={<p>second factor page</p>} />
          <Route path="/welcome" element={<p>welcome page</p>} />
        </Route>
      </Route>
      <Route path="/" element={<p>start page</p>} />
    </Route>
    <Route path="/sign-in" element={<p>sign-in page</p>} />
  </Routes>
);

describe('the session', () => {
  it('reads the session before a page that needs one decides, so a signed-in person never passes the sign-in page', async () => {
    const later = (response: Response) => new Promise<Response>((resolve) => setTimeout(() => resolve(response), 30));
    const api = apiFor(sessionOut(), undefined, {
      'GET /api/app/v1/session': () => later(json(sessionOut())),
      'GET /api/v1/workspaces': () => json({ items: [], next_cursor: null, actions: {} }),
      'GET /api/v1/notices/count': () => json({ unread: 0 }),
    });
    const app = renderApp('/welcome', api);
    await screen.findByRole('heading', { level: 1, name: 'Welcome, Alice' });
    expect(app.visited()).toEqual(['/welcome']);
  });

  it("makes an organization entered the session's current one, once, and its page's first request names it", async () => {
    const api = apiFor(sessionOut({ current_organization: 'a' }), undefined, {
      'PUT /api/app/v1/session/organization': (request) =>
        json(sessionOut({ current_organization: (request.body as { organization_id: string }).organization_id })),
      'GET /api/v1/workspaces': () => json({ items: [], next_cursor: null }),
    });
    renderTree('/o/b', api, tree);
    expect(await screen.findByText('read 0')).toBeTruthy();
    const switches = api.requests.filter((request) => request.path === '/api/app/v1/session/organization');
    expect(switches.map((request) => request.body)).toEqual([{ organization_id: 'b' }]);
    expect(switches[0]?.headers.get('x-csrf-token')).toBe('token-1');
    expect(switches[0]?.headers.get(ORG)).toBeNull();
    const read = api.requests.find((request) => request.path === '/api/v1/workspaces');
    expect(read?.headers.get(ORG)).toBe('b');
  });

  it("keeps a page's state when the session is read again", async () => {
    const api = apiFor(sessionOut());
    renderTree('/o/a/counter', api, tree);
    fireEvent.click(await screen.findByRole('button', { name: 'count 0' }));
    fireEvent.click(screen.getByRole('button', { name: 'reload' }));
    await waitFor(() => expect(api.requests.filter((r) => r.path === '/api/app/v1/session')).toHaveLength(2));
    expect(screen.getByRole('button', { name: 'count 1' })).toBeTruthy();
  });

  describe('from one organization to another', () => {
    const of = (request: { headers: Headers }) => request.headers.get(ORG);

    it('draws the page anew', async () => {
      const app = renderTree('/o/a/counter', apiFor(sessionOut()), tree);
      fireEvent.click(await screen.findByRole('button', { name: 'count 0' }));
      app.go('/o/b/counter');
      expect(screen.getByRole('button', { name: 'count 0' })).toBeTruthy();
    });

    it('shows nothing in the header of the one before', async () => {
      const api = apiFor(sessionOut(), undefined, {
        'GET /api/v1/notices/count': (request) =>
          of(request) === 'a' ? json({ unread: 3 }) : new Promise<Response>(() => undefined),
      });
      const app = renderTree('/o/a/counter', api, tree);
      expect(await screen.findByRole('link', { name: 'Notifications, 3 unread' })).toBeTruthy();
      app.go('/o/b/counter');
      expect(screen.getByRole('link', { name: /^Notifications/ }).getAttribute('aria-label')).toBe('Notifications');
    });

    it('reads what is open over the page again', async () => {
      const api = apiFor(sessionOut(), undefined, {
        'GET /api/v1/bookings/{booking_id}': () => refused(404, 'booking.not_found'),
      });
      const read = () => api.requests.filter(({ path }) => path === '/api/v1/bookings/b-1').map(of);
      const app = renderTree('/o/a/counter?booking=b-1', api, tree);
      await waitFor(() => expect(read()).toEqual(['a']));
      await screen.findByRole('dialog');
      app.go('/o/b/counter?booking=b-1');
      await waitFor(() => expect(read()).toEqual(['a', 'b']));
    });

    it('tries a switch that failed again when the person comes back from the account’s pages', async () => {
      const api = apiFor(sessionOut(), undefined, {
        'PUT /api/app/v1/session/organization': () => refused(503, 'unavailable'),
      });
      const switches = () => api.requests.filter(({ path }) => path === '/api/app/v1/session/organization');
      const app = renderTree('/o/b/counter', api, tree);
      await waitFor(() => expect(switches()).toHaveLength(1));
      app.go('/settings/second-factor');
      await screen.findByText('second factor page');
      app.go('/o/b/counter');
      await waitFor(() => expect(switches()).toHaveLength(2));
    });
  });

  it('sends a person whose organization asks for a second factor to set one up, with the reason', async () => {
    const api = apiFor(sessionOut(), undefined, {
      'GET /api/v1/workspaces': () => refused(403, 'second_factor.setup_required'),
    });
    const app = renderTree('/o/a', api, tree);
    await waitFor(() => expect(app.location()).toBe('/settings/second-factor'));
    expect(await screen.findByText('Your organization asks you to set up a second factor first.')).toBeTruthy();
  });

  it('sends a person without an organization to the welcome page', async () => {
    const api = apiFor(sessionOut(), undefined, { 'GET /api/v1/workspaces': () => refused(403, 'organization.none') });
    const app = renderTree('/o/a', api, tree);
    await waitFor(() => expect(app.location()).toBe('/welcome'));
  });

  it('rereads the session and goes to the start page when the person left the organization', async () => {
    let member = true;
    const api = apiFor(null, undefined, {
      'GET /api/app/v1/session': () =>
        json(sessionOut(member ? {} : { organizations: [{ id: 'b', name: 'Beta' }], current_organization: 'b' })),
      'GET /api/v1/workspaces': () => {
        member = false;
        return refused(403, 'organization.not_member');
      },
    });
    const app = renderTree('/o/a', api, tree);
    await waitFor(() => expect(app.location()).toBe('/'));
    expect(api.requests.filter((r) => r.path === '/api/app/v1/session')).toHaveLength(2);
  });

  it('sends a person whose session ended to sign in, once, coming back to the page', async () => {
    const api = apiFor(sessionOut(), undefined, { 'GET /api/v1/workspaces': () => refused(401, 'auth.required') });
    const app = renderTree('/o/a?view=list', api, tree);
    await waitFor(() => expect(app.location()).toBe('/sign-in?next=%2Fo%2Fa%3Fview%3Dlist'));
    expect(app.current()?.key).toBeTruthy();
  });

  it('signs out: the session ends at the server and the sign-in page opens', async () => {
    const api = apiFor(sessionOut(), undefined, {
      'POST /api/app/v1/auth/logout': () => new Response(null, { status: 204 }),
    });
    const app = renderTree(
      '/o/a',
      api,
      <Routes>
        <Route path="/o/:org" element={<SignOut />} />
        <Route path="/sign-in" element={<p>sign-in page</p>} />
      </Routes>,
    );
    const button = await screen.findByRole('button', { name: 'sign out' });
    await act(async () => fireEvent.click(button));
    await waitFor(() => expect(app.location()).toBe('/sign-in'));
    const out = api.requests.find((request) => request.path === '/api/app/v1/auth/logout');
    expect(out?.headers.get('x-csrf-token')).toBe('token-1');
  });

  describe('a write refused for its CSRF token', () => {
    const bob = sessionOut({
      user: { ...sessionOut().user, id: 'u-bob', email: 'bob@x.example', display_name: 'Bob' },
      csrf_token: 'token-2',
    });

    async function save(next: ReturnType<typeof sessionOut>) {
      let reads = 0;
      let writes = 0;
      const api = apiFor(sessionOut(), undefined, {
        'GET /api/app/v1/session': () => json(++reads === 1 ? sessionOut() : next),
        'PUT /api/app/v1/me/notifications': () =>
          ++writes === 1 ? refused(403, 'csrf.failed') : json({ settings: [] }),
      });
      renderTree(
        '/o/a',
        api,
        <Routes>
          <Route path="/o/:org" element={<Writer />} />
        </Routes>,
      );
      await screen.findByText('signed in as Alice');
      await act(async () => fireEvent.click(screen.getByRole('button', { name: 'save' })));
      await waitFor(() => expect(screen.queryByText('result …')).toBeNull());
      return { api, writes: () => writes };
    }

    it('is sent again when the same person signed in again elsewhere', async () => {
      const { api, writes } = await save(sessionOut({ csrf_token: 'token-3' }));
      await screen.findByText('result saved');
      expect(writes()).toBe(2);
      const sent = api.requests.filter((request) => request.path === '/api/app/v1/me/notifications');
      expect(sent.map((request) => request.headers.get('x-csrf-token'))).toEqual(['token-1', 'token-3']);
    });

    it('is not sent as someone else who signed in meanwhile: the page shows the refusal and the new person', async () => {
      const { writes } = await save(bob);
      await screen.findByText('result refused csrf.failed');
      expect(writes()).toBe(1);
      await screen.findByText('signed in as Bob');
    });

    it('has the new person and their token at the same moment, however long their texts take', async () => {
      let brought = () => {};
      let here: Connection | null = null;
      const now = () => [here?.person, here?.csrfToken];
      let reads = 0;
      const api = apiFor(sessionOut(), undefined, {
        'GET /api/app/v1/session': () => json(++reads === 1 ? sessionOut() : bob),
        'PUT /api/app/v1/me/notifications': () => refused(403, 'csrf.failed'),
      });
      const page = (
        <>
          <Connected
            onConnection={(connection) => {
              here = connection;
            }}
          />
          <Writer />
        </>
      );
      renderTree(
        '/o/a',
        api,
        <Routes>
          <Route path="/o/:org" element={page} />
        </Routes>,
      );
      await screen.findByText('signed in as Alice');
      expect(now()).toEqual([sessionOut().user.id, 'token-1']);
      texts.wait = new Promise((resolve) => {
        brought = resolve;
      });
      try {
        await act(async () => fireEvent.click(screen.getByRole('button', { name: 'save' })));
        await waitFor(() => expect(reads).toBe(2));
        await act(async () => undefined);
        expect(now()).toEqual([sessionOut().user.id, 'token-1']);
      } finally {
        texts.wait = null;
        brought();
      }
      await screen.findByText('signed in as Bob');
      expect(now()).toEqual([bob.user.id, 'token-2']);
    });
  });
});
